// Cloudflare only. The directory carries no seat credentials or game state.
(function () {
  'use strict';
  if (document.documentElement.dataset.runtime !== 'worker') return;
  const $ = id => document.getElementById(id);
  const rows = $('roomsRows');
  let browsing = false;
  let feed = null;
  let selected = null;
  let host = null;

  function render(rooms, cursor) {
    const active = document.activeElement;
    const old = new Map(Array.from(rows.children, el => [el.dataset.id, el]));
    const ordered = [];
    for (const room of rooms) {
      let row = old.get(room.listing_id);
      if (!row) {
        row = document.createElement('div');
        row.className = 'public-room';
        row.dataset.id = room.listing_id;
        row.innerHTML = '<div><strong></strong><small></small></div><span></span><b></b><button type="button">加入</button>';
      }
      old.delete(room.listing_id);
      ordered.push(row);
      row.classList.toggle('ai', room.ai_red_army);
      row.querySelector('strong').textContent = `作戰室 · ${room.label}`;
      row.querySelector('small').textContent = room.requires_red_army ? '最後一席須選紅軍' :
        room.human_capacity === room.human_count + 1 ? '最後一席' : '等待玩家';
      row.querySelector('span').textContent = `${room.ai_red_army ? 'AI' : '真人'} 紅軍｜${room.market_mode === 'all_cards' ? '一般' : '簡單'}`;
      row.querySelector('b').textContent = `真人 ${room.human_count} / ${room.human_capacity}`;
      const button = row.querySelector('button');
      button.id = 'join-' + room.listing_id;
      button.setAttribute('aria-label', `加入作戰室 ${room.label}`);
      button.onclick = () => {
        selected = { room, key: crypto.randomUUID() };
        $('lobby').dataset.joinListing = 'true';
        window.RedlineStartFlow.selectRoom('', room);
      };
    }
    for (const el of old.values()) el.remove();
    ordered.forEach((row, index) => {
      if (row !== rows.children[index]) rows.insertBefore(row, rows.children[index] || null);
    });
    $('roomsMore').hidden = !cursor;
    if (!active.isConnected || (active === $('roomsMore') && !cursor)) $('roomsUpdate').focus({ preventScroll: true });
    $('roomsMessage').textContent = rooms.length ? '' : '目前沒有可加入的公開房間。可以在左側建立作戰室。';
  }

  // A pushed version invalidates the snapshot. Coalesce bursts, including
  // notifications received while a snapshot or another page is in flight.
  async function read(f, more = false) {
    if (feed !== f || f.loading) return;
    f.loading = true;
    clearTimeout(f.retryRead);
    f.retryRead = null;
    $('onlineRooms').setAttribute('aria-busy', 'true');
    const cursor = more ? f.cursor : null;
    let failed = false;
    try {
      const res = await fetch(cursor ? `/rooms?cursor=${encodeURIComponent(cursor)}` : '/rooms', {
        signal: AbortSignal.any([f.abort.signal, AbortSignal.timeout(8000)]),
      });
      if (!res.ok) throw new Error('Directory unavailable');
      const data = await res.json();
      if (feed !== f) return;
      if (data.version < f.version || data.version < f.wanted || (cursor && data.version !== f.version)) {
        f.wanted = Math.max(f.wanted, data.version);
        return;
      }
      f.version = data.version;
      f.rooms = cursor ? f.rooms.concat(data.rooms) : data.rooms;
      f.cursor = data.next_cursor;
      f.delay = 1000;
      render(f.rooms, f.cursor);
    } catch {
      if (feed !== f) return;
      failed = true;
      $('roomsMessage').textContent = '無法取得最新列表，請重試。';
      f.retryRead = setTimeout(() => read(f), f.delay);
      f.delay = Math.min(30000, f.delay * 2);
    } finally {
      f.loading = false;
      if (feed === f) {
        $('onlineRooms').removeAttribute('aria-busy');
        if (!failed && f.wanted > f.version) requestRead(f);
      }
    }
  }

  function requestRead(f) {
    if (f.loading || f.scheduled || f.retryRead) return;
    f.scheduled = setTimeout(() => {
      f.scheduled = null;
      read(f);
    }, 100);
  }

  function subscribe(f) {
    const url = new URL('/rooms/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = f.ws = new WebSocket(url);
    ws.onmessage = event => {
      if (feed !== f || ws !== f.ws) return;
      const { version } = JSON.parse(event.data);
      $('roomsConnection').textContent = '● 即時更新';
      f.backoff = 1000;
      f.wanted = Math.max(f.wanted, version);
      if (f.wanted > f.version) requestRead(f);
    };
    ws.onclose = () => {
      if (feed !== f) return;
      $('roomsConnection').textContent = '正在重新連線…';
      f.retryWs = setTimeout(() => {
        subscribe(f);
        read(f);
      }, f.backoff);
      f.backoff = Math.min(30000, f.backoff * 2);
    };
  }

  function disconnect() {
    if (!feed) return;
    const prior = feed;
    feed = null;
    prior.abort.abort();
    prior.ws.close();
    for (const t of [prior.scheduled, prior.retryWs, prior.retryRead]) clearTimeout(t);
  }

  function syncFeed() {
    if (!browsing || document.hidden) return disconnect();
    if (feed) return;
    rows.replaceChildren();
    $('roomsMore').hidden = true;
    $('roomsConnection').textContent = '連線中…';
    $('roomsMessage').textContent = '取得公開房間中…';
    feed = { abort: new AbortController(), wanted: -1, version: -1, backoff: 1000, delay: 1000 };
    subscribe(feed);
    read(feed);
  }

  function browse(on) {
    browsing = on;
    $('onlineRooms').hidden = !on;
    if (on) {
      selected = null;
      delete $('lobby').dataset.joinListing;
      $('sfPublicSetting').hidden = true;
    }
    syncFeed();
  }
  document.addEventListener('visibilitychange', syncFeed);
  window.addEventListener('pagehide', disconnect);
  window.addEventListener('pageshow', syncFeed);
  $('roomsUpdate').onclick = () => feed && read(feed);
  $('roomsMore').onclick = () => feed && read(feed, true);

  async function post(path, payload) {
    const res = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error('Request failed');
    return res.json();
  }

  async function join(target, name, device) {
    if (target.busy || target !== selected) return;
    if (target.retryUntil && Date.now() >= target.retryUntil) {
      updateLobbyStatus('加入確認已逾時。請聯絡房主確認席位，不要重複加入。');
      return;
    }
    if (!name.trim()) { updateLobbyStatus('請輸入行動代號。'); return; }
    target.retryUntil ??= Date.now() + 120000;
    const button = $('joinRoomBtn');
    target.busy = button.disabled = $('sfBackBtn').disabled = true;
    try {
      const result = await post('/join', {
        name, device_id: device, listing_id: target.room.listing_id, join_request_id: target.key,
      });
      if (target !== selected || window.RedlineSession.current().playerId) return;
      if (result.error) {
        if (result.error === 'Join request conflict') {
          updateLobbyStatus('請使用上次送出的行動代號重試。');
        } else {
          window.RedlineStartFlow.show('entry', true);
          $('sfJoinError').textContent = '房間已滿、已開局或招募已結束，請重新選擇。';
        }
        return;
      }
      selected = null;
      delete $('lobby').dataset.joinListing;
      $('lobby').dataset.hasSeat = 'true';
      return result;
    } catch {
      if (target === selected) updateLobbyStatus('尚未確認加入結果，請以原代號重試。');
    } finally {
      target.busy = button.disabled = $('sfBackBtn').disabled = false;
    }
  }

  function renderHost() {
    if (!host) return;
    const { full, id, failure, busy } = host;
    $('listingControls').hidden = false;
    const message = failure || (full ? '已滿，未列出' :
      id ? `公開招募中 · ${id.slice(0, 6).toUpperCase()}` : '未列出，使用代碼加入');
    if ($('listingStatus').textContent !== message) $('listingStatus').textContent = message;
    $('listingToggle').disabled = busy || (full && !id);
    $('listingToggle').textContent = id ? '停止公開' : '公開招募';
  }

  async function change(action) {
    const h = host;
    if (!h || h.busy) return;
    if (action === 'unpublish') h.stopping = true;
    clearTimeout(h.timer);
    h.busy = true;
    renderHost();
    try {
      const result = await post('/listing', { ...h.auth, action, listing_id: h.id });
      if (h !== host) return;
      if (result.error) {
        h.id = null;
        h.failure = action === 'renew' ? '招募已過期，請重新公開。' : '無法變更招募，請確認房間狀態。';
      } else {
        h.id = result.listing_id;
        h.stopping = false;
        h.failure = result.synced === false ? (h.id ? '列表同步失敗，稍後重試。' : '已停止招募，舊列表將在 90 秒內下架。') : '';
        if (action === 'status' && h.id) h.failure = '正在恢復招募…';
      }
    } catch {
      h.failure = action === 'publish' ? '發布失敗，請重試。' : '無法確認招募狀態，稍後重試。';
    } finally {
      if (h === host) {
        h.busy = false;
        renderHost();
        if (h.id) h.timer = setTimeout(() => change(h.stopping ? 'unpublish' : 'renew'), action === 'status' ? 0 : 30000);
        else if (action === 'status' && h.failure) h.timer = setTimeout(() => change('status'), 30000);
      }
    }
  }

  function stopHosting() {
    clearTimeout(host?.timer);
    host = null;
    $('listingControls').hidden = true;
  }
  function beginHosting(action) {
    const { gameId, playerId, resumeToken } = window.RedlineSession.current();
    host = { auth: { game_id: gameId, player_id: playerId, resume_token: resumeToken } };
    if (action) change(action);
    else renderHost();
  }
  $('listingToggle').onclick = () => change(host.id ? 'unpublish' : 'publish');
  window.RedlineDirectory = {
    browse, join, selection: () => selected, stopHosting,
    prepare(computer) {
      $('sfPublicSetting').hidden = !computer;
      $('sfPublicRoom').checked = false;
    },
    created() {
      if ($('sfPublicSetting').hidden) return;
      $('lobby').dataset.hasSeat = 'true';
      $('sfPublicSetting').hidden = true;
      beginHosting($('sfPublicRoom').checked ? 'publish' : null);
    },
    lobby(data) {
      const seat = window.RedlineSession.current();
      if (seat.playerId) $('lobby').dataset.hasSeat = 'true';
      if (seat.started || data.started || data.control_mode !== 'computer' || data.host_id !== seat.playerId) return stopHosting();
      if (!host || host.auth.game_id !== seat.gameId) beginHosting('status');
      host.full = data.count >= (data.ai_red_army ? 3 : 4);
      renderHost();
    },
  };
})();
