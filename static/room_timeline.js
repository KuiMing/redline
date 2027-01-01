(() => {
  'use strict';

  const pane = document.getElementById('roomTimeline');
  if (!pane) return;

  // Build the controls once. Filtering or receiving a row must not replace the
  // input, its selection, or an in-progress IME composition.
  if (!pane.hasAttribute('aria-label')) pane.setAttribute('aria-label', '戰況與聊天');
  pane.innerHTML = `
    <div id="timelineDivider" role="separator" tabindex="0" data-controller-skip
         aria-label="調整側欄寬度" aria-orientation="vertical" aria-controls="roomTimeline"
         aria-valuemin="240" aria-valuemax="440" aria-valuenow="320"></div>
    <header>
      <strong>戰況與聊天</strong>
      <button type="button" id="timelineCollapse" aria-label="收合側欄">收合 ›</button>
    </header>
    <div class="timeline-filters" role="group" aria-label="篩選訊息">
      <button type="button" id="timelineAll" data-filter="all">全部</button>
      <button type="button" id="timelineActivity" data-filter="activity">動態<span data-unread="activity"></span></button>
      <button type="button" id="timelineChat" data-filter="chat">聊天<span data-unread="chat"></span></button>
    </div>
    <div id="timelineLog" role="log" tabindex="0" data-controller-skip></div>
    <div id="timelineLimit" role="status" hidden>訊息最多 240 字元，請縮短後再送出。</div>
    <div class="timeline-composer">
      <input id="timelineInput" type="text" autocomplete="off" aria-label="房間訊息" aria-describedby="timelineLimit"
             placeholder="輸入訊息" enterkeyhint="send" data-controller-skip>
      <button type="button" id="timelineSend" data-controller-skip>送出</button>
    </div>
    <button type="button" id="timelineExpand">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 6-6 6 6 6m6-12-6 6 6 6"/></svg>
      <span>展開側欄</span>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12h5l3-8 4 16 3-8h5"/></svg>
      <span>動態</span><span data-unread="activity"></span>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v13h-9l-6 4v-4H4z"/></svg>
      <span>聊天</span><span data-unread="chat"></span>
    </button>`;

  const log = pane.querySelector('#timelineLog');
  const input = pane.querySelector('#timelineInput');
  const send = pane.querySelector('#timelineSend');
  const limit = pane.querySelector('#timelineLimit');
  const collapse = pane.querySelector('#timelineCollapse');
  const expand = pane.querySelector('#timelineExpand');
  const divider = pane.querySelector('#timelineDivider');
  const filters = pane.querySelectorAll('[data-filter]');
  const badges = pane.querySelectorAll('[data-unread]');
  const labels = { all: '全部訊息', activity: '動態', chat: '聊天' };
  const MAX_ROWS = 200;
  const rows = [];
  const unread = { activity: new Set(), chat: new Set() };
  let filter = 'all';
  let following = true;
  let composing = false;

  function showCounts() {
    for (const badge of badges) {
      const count = unread[badge.dataset.unread].size;
      badge.textContent = count > 99 ? '99+' : count || '';
    }
  }

  function matches(kind) {
    return filter === 'all' || filter === kind;
  }

  function markRead() {
    if (matches('activity')) unread.activity.clear();
    if (matches('chat')) unread.chat.clear();
    showCounts();
  }

  function atEnd() {
    return log.scrollHeight - log.clientHeight - log.scrollTop <= 3;
  }

  log.addEventListener('scroll', () => {
    if (!log.clientHeight) return;
    following = atEnd();
    if (following) markRead();
  });

  // The command view and the collapsed pane both give the log zero height.
  // Follow new rows on return only if the reader was already at the end.
  function followLatest() {
    if (!log.clientHeight) return;
    if (following || atEnd()) {
      following = true;
      log.scrollTop = log.scrollHeight;
      markRead();
    }
  }
  new ResizeObserver(followLatest).observe(log);

  function selectFilter(kind) {
    filter = kind;
    for (const button of filters) {
      button.setAttribute('aria-pressed', String(button.dataset.filter === kind));
    }
    pane.querySelector('.timeline-composer').hidden = kind === 'activity';
    checkDraft();
    log.setAttribute('aria-label', labels[kind]);
    log.replaceChildren(...rows.filter(row => matches(row.dataset.kind)));
    following = true;
    followLatest();
  }
  for (const button of filters) {
    button.addEventListener('click', () => {
      if (filter !== button.dataset.filter) selectFilter(button.dataset.filter);
    });
  }

  function append(kind, name, text) {
    if (kind !== 'activity' && kind !== 'chat') return;
    const row = document.createElement('div');
    row.dataset.kind = kind;
    const time = document.createElement('time');
    const now = new Date();
    time.dateTime = now.toISOString();
    time.textContent = now.toTimeString().slice(0, 5);
    const title = document.createElement('b');
    title.textContent = name ? `${labels[kind]} · ${name}` : labels[kind];
    const body = document.createElement('div');
    body.textContent = text;
    row.append(time, title, body);

    const visible = matches(kind) && log.clientHeight > 0;
    if (visible) following = atEnd();
    rows.push(row);
    if (rows.length > MAX_ROWS) {
      const oldest = rows.shift();
      unread[oldest.dataset.kind].delete(oldest);
      oldest.remove();
    }
    if (matches(kind)) log.append(row);
    if (visible && following) {
      log.scrollTop = log.scrollHeight;
    } else {
      unread[kind].add(row);
    }
    showCounts();
  }

  // HTML maxlength counts UTF-16 units, but room sockets count trimmed Unicode code points.
  function checkDraft() {
    const tooLong = [...input.value.trim()].length > 240;
    limit.hidden = !tooLong || filter === 'activity';
    send.disabled = tooLong;
    input.setAttribute('aria-invalid', String(tooLong));
    return !tooLong;
  }

  function sendDraft() {
    const text = input.value.trim();
    if (composing || !text || !checkDraft()) return;
    if (window.sendRoomChat?.(text) === true) input.value = '';
    if (document.activeElement === send) input.focus({ preventScroll: true });
  }
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; checkDraft(); });
  input.addEventListener('input', () => { if (!composing) checkDraft(); });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || composing || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) sendDraft();
  });
  send.addEventListener('click', sendDraft);

  collapse.addEventListener('click', () => {
    pane.classList.add('is-collapsed');
    expand.focus({ preventScroll: true });
  });
  expand.addEventListener('click', () => {
    pane.classList.remove('is-collapsed');
    collapse.focus({ preventScroll: true });
    followLatest();
  });

  function resize(width) {
    width = Math.max(240, Math.min(440, Math.round(width)));
    pane.style.setProperty('--timeline-width', `${width}px`);
    divider.setAttribute('aria-valuenow', String(width));
  }

  let drag;
  divider.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    divider.setPointerCapture(event.pointerId);
    // Pointer coordinates are viewport pixels, but the board is a scaled stage.
    const width = pane.offsetWidth;
    drag = { x: event.clientX, width, scale: pane.getBoundingClientRect().width / width };
  });
  divider.addEventListener('pointermove', event => {
    if (event.isPrimary && divider.hasPointerCapture(event.pointerId)) {
      resize(drag.width + (drag.x - event.clientX) / drag.scale);
    }
  });
  divider.addEventListener('keydown', event => {
    const widths = { ArrowLeft: pane.offsetWidth + 10, ArrowRight: pane.offsetWidth - 10, Home: 240, End: 440 };
    if (!Object.hasOwn(widths, event.key)) return;
    event.preventDefault();
    resize(widths[event.key]);
  });

  function reset() {
    rows.length = 0;
    unread.activity.clear();
    unread.chat.clear();
    showCounts();
    input.blur();
    input.value = '';
    composing = false;
    selectFilter('all');
  }

  reset();
  window.RedlineTimeline = { reset, append };
})();
