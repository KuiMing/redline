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

  // Entry artwork and layout hooks. index.html is shared with the local server, so
  // the Worker-only nodes are added here; existing controls are moved, never cloned.
  // Wire coordinates are war_background.jpg pixels (1280 × 720), like the WebGL layer.
  function dressEntry() {
    const svg = (attrs, body) => `<svg ${attrs} aria-hidden="true" focusable="false">${body}</svg>`;
    const node = (className, html = '') => {
      const el = document.createElement('div');
      el.className = className;
      el.innerHTML = html;
      return el;
    };
    const defs = svg('class="we-defs"', `<defs>
      <path id="we-body" d="M6 170C8 146 22 136 46 130C62 126 76 123 84 116L86 104H114L116 116C124 123 138 126 154 130C178 136 192 146 194 170Z"/>
      <path id="we-face" d="M76 64C72 78 70 80 71.5 88C72.5 94 75.5 95 77 95C79 102 82 106 86 110C91 115.5 95 118 100 118C105 118 109 115.5 114 110C118 106 121 102 123 95C124.5 95 127.5 94 128.5 88C130 80 128 78 124 64Z"/>
      <path id="we-cap" d="M52 43C53 29 78 15 100 13C122 15 147 29 148 43C148 51 137 55 128 57.5H72C63 55 52 51 52 43Z"/>
      <path id="we-band" d="M72.5 56H127.5L126 70H74Z"/>
      <path id="we-visor" d="M71 69C84 64.5 116 64.5 129 69C129 78 116 83 100 83C84 83 71 78 71 69Z"/>
      <linearGradient id="we-g-face" x2="1" y2=".15"><stop stop-color="#c8402a"/><stop offset=".3" stop-color="#5a1614"/><stop offset=".62" stop-color="#1b080b"/><stop offset="1" stop-color="#14060a"/></linearGradient>
      <linearGradient id="we-g-body"><stop stop-color="#4a1013"/><stop offset=".45" stop-color="#1b080b"/><stop offset="1" stop-color="#12060a"/></linearGradient>
      <linearGradient id="we-g-ai" x2="0" y2="170" gradientUnits="userSpaceOnUse"><stop stop-color="#ffe0a0"/><stop offset=".5" stop-color="#f5b344"/><stop offset="1" stop-color="#a7610f"/></linearGradient>
      <radialGradient id="we-g-lens"><stop stop-color="#fff"/><stop offset=".3" stop-color="#ffd9a0"/><stop offset=".55" stop-color="#ff5a2c"/><stop offset="1" stop-color="#ff3a1c" stop-opacity="0"/></radialGradient>
      <linearGradient id="we-g-line" gradientUnits="userSpaceOnUse" x2="897"><stop stop-color="#a3120f"/><stop offset=".6" stop-color="#e3261f"/><stop offset="1" stop-color="#ff5b45"/></linearGradient>
      <pattern id="we-p-scan" width="8" height="5" patternUnits="userSpaceOnUse"><rect width="8" height="3.1" fill="#fff"/></pattern>
      <mask id="we-m-scan" maskUnits="userSpaceOnUse" x="-20" y="0" width="240" height="170"><rect x="-20" width="240" height="170" fill="url(#we-p-scan)"/></mask>
      <clipPath id="we-c-1"><rect x="-10" y="35" width="220" height="10"/></clipPath>
      <clipPath id="we-c-2"><rect x="-10" y="100" width="220" height="10"/></clipPath>
      <g id="we-ai" fill="url(#we-g-ai)"><use href="#we-body" fill-opacity=".62"/><use href="#we-face" fill-opacity=".34"/><use href="#we-cap" fill-opacity=".92"/><use href="#we-band" fill-opacity=".45"/><use href="#we-visor"/></g>
      <symbol id="we-i-cap" viewBox="48 10 104 76"><use href="#we-cap"/><use href="#we-visor"/><path d="M74 60H126V65H74Z" opacity=".55"/></symbol>
      <symbol id="we-i-lens" viewBox="0 0 30 24"><circle cx="15" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="15" cy="12" r="3.6"/><path d="M0 12H5M25 12H30" stroke="currentColor" stroke-width="2.2"/></symbol>
    </defs>`);
    const figure = body => svg('class="we-fig" viewBox="0 0 200 170"', body);
    const human = figure(`<g fill="#ffa071" transform="translate(-2.4 -1.5)"><use href="#we-body"/><use href="#we-face"/><use href="#we-cap"/><use href="#we-band"/><use href="#we-visor"/></g>
      <use href="#we-body" fill="url(#we-g-body)"/>
      <path d="M84 116L78 125L97 146L100 134L103 146L122 125L116 116L100 133Z" fill="#35100f"/>
      <path d="M78 125L96 152V170M122 125L104 152V170" fill="none" stroke="#6b1a18" stroke-width="1.5"/>
      <path d="M28 140L57 128L62 133L32 146Z" fill="#d23a2a"/><path d="M172 140L143 128L138 133L168 146Z" fill="#6d1715"/>
      <use href="#we-face" fill="url(#we-g-face)"/><use href="#we-cap" fill="#19070b"/><use href="#we-band" fill="#7c1715"/><use href="#we-visor" fill="#080305"/>
      <path d="M74 72C86 68 104 67.5 114 68.5" fill="none" stroke="#ff9a70" stroke-width="1.3" stroke-linecap="round" opacity=".8"/>
      <path d="M100 27L102.4 33.8L109.5 34L103.9 38.3L105.9 45.1L100 41.1L94.1 45.1L96.1 38.3L90.5 34L97.6 33.8Z" fill="#ffc04a"/>`);
    const ai = figure(`<g mask="url(#we-m-scan)"><use href="#we-ai"/>
        <g class="we-slip"><g clip-path="url(#we-c-1)"><use href="#we-ai" x="11"/></g></g>
        <g class="we-slip b"><g clip-path="url(#we-c-2)"><use href="#we-ai" x="-13"/></g></g></g>
      <path d="M58 94H84M116 94H142" stroke="#ff8a4a" stroke-width="1.4"/>
      <circle cx="100" cy="94" r="11.5" fill="#1a0d06" stroke="#ffcf7c" stroke-width="1.8"/>
      <circle class="we-lens" cx="100" cy="94" r="17" fill="url(#we-g-lens)"/>`);
    const line = (attrs, width, path) => svg(`${attrs} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}"`, `<path d="${path}"/>`);

    for (const [id, art] of [['sfCreateHuman', human], ['sfCreateAi', ai]]) {
      const card = $(id);
      const say = document.createElement('span');
      say.className = 'we-say';
      say.append(...card.children);
      card.append(say);
      card.insertAdjacentHTML('afterbegin', art);
      card.insertAdjacentHTML('beforeend', `<span class="we-go">建立房間${line('', 3.2, 'M8 4l8 8-8 8')}</span>`);
    }
    // The card heading already says 紅軍.
    $('sfCreateAi').querySelector('.we-say > span').textContent = '由電腦操作，不需要真人';

    const entry = $('sfEntry');
    const stage = node('we-stage', '<div class="we-floor"></div><div class="we-art"></div>');
    stage.setAttribute('aria-hidden', 'true');
    stage.append($('sfFx'));
    const deck = node('we-deck');
    deck.append(entry.querySelector('.sf-paths'), $('onlineRooms'));
    const wire = node('we-wire', svg('viewBox="0 0 1280 720" fill="none"', `
      <path class="we-halo" d="M0 497H873L897 473" stroke="#ff2a1c" stroke-width="5"/>
      <path d="M0 497H873L897 473" stroke="url(#we-g-line)" stroke-width="2.4"/>
      <path class="we-pulse" pathLength="1000" d="M0 497H873L897 473C906 462 914 446 921 426S934 392 938 372S946 352 943 343" stroke="#fff1e2" stroke-width="2.4" stroke-linecap="round"/>
      <circle class="we-ring" cx="897" cy="473" r="6" stroke="#ff6a50" stroke-width="1.2"/>
      <path d="M897 467.5L902.5 473L897 478.5L891.5 473Z" fill="#fff1e2"/>`));
    const spine = node('we-spine', 'REDLINE');
    spine.setAttribute('aria-hidden', 'true');
    entry.insertAdjacentHTML('afterbegin', defs);
    entry.append(stage, deck, wire, spine);

    // Room codes live in the list header; errors get their own line above the rows.
    const join = deck.querySelector('.sf-path-join');
    $('onlineRooms').querySelector('header').append(join);
    $('onlineRooms').querySelector('header').after($('sfJoinError'));
    join.querySelector('.lobby-room-row').insertAdjacentHTML('afterbegin',
      line('class="we-key"', 2.2, 'M12 12H22V16.5M17.5 12V15.5M3 12A4.5 4.5 0 1 0 12 12A4.5 4.5 0 1 0 3 12'));
    $('roomsUpdate').innerHTML = `${line('', 2.8, 'M20 12.5A8 8 0 1 1 17.3 6.5L20 9M20.3 3.2V9.2H14.3')}更新`;
    rows.setAttribute('role', 'list');

    // Both settings read as a two-way selector. The switch keeps its role and its
    // own state text; the visible 關／開 pair follows aria-checked.
    $('sfFxMotion').insertAdjacentHTML('beforeend', '<span class="we-seg" aria-hidden="true"><i>關</i><i>開</i></span>');
    const quality = document.createElement('span');
    quality.className = 'we-seg';
    quality.append(...entry.querySelectorAll('[data-sf-fx-quality]'));
    entry.querySelector('.sf-fx-quality').append(quality);
  }
  dressEntry();

  // The page has no viewport meta, so phones lay it out 980px wide. Only the entry
  // is responsive; leaving it restores that width for the fixed game stage.
  const viewport = document.createElement('meta');
  viewport.name = 'viewport';
  function fitViewport(on) {
    if (!on && !viewport.isConnected) return;
    viewport.content = on ? 'width=device-width, initial-scale=1' : 'width=980';
    if (!viewport.isConnected) document.head.append(viewport);
  }

  function connection(text, live = false) {
    $('roomsConnection').textContent = text;
    $('roomsConnection').dataset.live = live;
  }

  function savedSeats() {
    return Object.values(storedRedlineSessions()).filter(s => s?.game_id && s.player_id && s.resume_token);
  }

  // Missing metadata means an old save or a lost publish response. Only an
  // authenticated status response can associate that host with a listing.
  async function findSeat(listingId) {
    const seats = savedSeats();
    const known = seats.find(s => s.listing_id === listingId);
    if (known) return known;
    for (const seat of seats) {
      if (seat.listing_id !== undefined) continue;
      const { game_id, player_id, resume_token } = seat;
      const status = await post('/listing', { game_id, player_id, resume_token, action: 'status' });
      if (status.error === 'Host authentication failed') {
        // A guest cannot query host status. Do not mistake a failed host
        // credential for permission to create another seat in that room.
        const response = await fetch('/lobby/' + encodeURIComponent(game_id), { signal: AbortSignal.timeout(8000) });
        const lobby = await response.json();
        if (!response.ok || !lobby.host_id || lobby.host_id === player_id) throw new Error('Could not verify host');
      } else if (!status.success && !['Game not found', 'Listing unavailable'].includes(status.error)) {
        throw new Error('Could not check listing');
      }
      rememberListing(seat, status.listing_id ?? null);
      if (status.listing_id === listingId) return seat;
    }
    return null;
  }

  async function selectListing(room, returning) {
    const f = feed;
    if (!f || f.selecting) return;
    f.selecting = true;
    $('sfJoinError').textContent = '';
    try {
      const saved = await findSeat(room.listing_id);
      if (feed !== f || window.RedlineSession.current().playerId) return;
      if (saved) {
        const isCurrent = () => {
          const latest = storedRedlineSessions()[saved.game_id];
          return feed === f && !window.RedlineSession.current().playerId &&
            latest?.player_id === saved.player_id && latest.resume_token === saved.resume_token &&
            latest.listing_id === room.listing_id;
        };
        if (await resumeSeat(saved, { isCurrent })) return;
        if (feed === f && !storedRedlineSessions()[saved.game_id]) {
          $('sfJoinError').textContent = '無法確認原席位，請重新選擇房間重試。';
          render(f.rooms, f.cursor);
          return;
        }
        throw new Error('Seat unavailable');
      }
      if (returning) throw new Error('Saved seat changed');
      selected = { room, key: crypto.randomUUID() };
      $('lobby').dataset.joinListing = 'true';
      window.RedlineStartFlow.selectRoom('', room);
    } catch {
      if (feed === f) $('sfJoinError').textContent = '無法確認原席位，請重試或使用原房間代碼返回。';
    } finally {
      f.selecting = false;
    }
  }

  function render(rooms, cursor) {
    const saved = new Set(savedSeats().map(s => s.listing_id));
    const active = document.activeElement;
    const old = new Map(Array.from(rows.children, el => [el.dataset.id, el]));
    const ordered = [];
    for (const room of rooms) {
      let row = old.get(room.listing_id);
      if (!row) {
        row = document.createElement('div');
        row.className = 'public-room';
        row.dataset.id = room.listing_id;
        row.setAttribute('role', 'listitem');
        row.innerHTML = `<div class="room-code"><strong></strong><small></small></div>
          <span class="room-side"><svg aria-hidden="true" focusable="false"><use></use></svg><span></span></span>
          <span class="room-mode"><i aria-hidden="true"></i><span></span></span>
          <span class="room-seats"><span class="room-pips" aria-hidden="true"></span><span>真人 <b></b></span></span>
          <button type="button"></button>`;
      }
      old.delete(room.listing_id);
      ordered.push(row);
      const returning = saved.has(room.listing_id);
      const full = room.market_mode === 'all_cards';
      row.classList.toggle('ai', room.ai_red_army);
      row.classList.toggle('mine', returning);
      row.querySelector('strong').textContent = room.label;
      row.querySelector('small').textContent = room.requires_red_army ? '最後一席須選紅軍' :
        room.human_capacity === room.human_count + 1 ? '最後一席' : '等待玩家';
      row.querySelector('use').setAttribute('href', room.ai_red_army ? '#we-i-lens' : '#we-i-cap');
      row.querySelector('.room-side > span').textContent = room.ai_red_army ? 'AI 紅軍' : '真人紅軍';
      row.querySelector('.room-mode').classList.toggle('full', full);
      row.querySelector('.room-mode > span').textContent = full ? '一般' : '簡單';
      row.querySelector('.room-pips').replaceChildren(...Array.from({ length: room.human_capacity }, (_, seat) => {
        const pip = document.createElement('i');
        if (seat < room.human_count) pip.className = returning && seat === 0 ? 'me' : 'on';
        return pip;
      }));
      row.querySelector('b').textContent = `${room.human_count} / ${room.human_capacity}`;
      const button = row.querySelector('button');
      button.id = 'join-' + room.listing_id;
      button.textContent = returning ? '返回原席' : '加入';
      button.setAttribute('aria-label', `${returning ? '返回原席' : '加入作戰室'} ${room.label}`);
      button.onclick = () => selectListing(room, returning);
    }
    for (const el of old.values()) el.remove();
    ordered.forEach((row, index) => {
      if (row !== rows.children[index]) rows.insertBefore(row, rows.children[index] || null);
    });
    $('roomsMore').hidden = !cursor;
    if (!active.isConnected || (active === $('roomsMore') && !cursor)) $('roomsUpdate').focus({ preventScroll: true });
    $('roomsMessage').textContent = rooms.length ? '' : '目前沒有可加入的公開房間，可以先建立一間。';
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
      connection('即時更新', true);
      f.backoff = 1000;
      f.wanted = Math.max(f.wanted, version);
      if (f.wanted > f.version) requestRead(f);
    };
    ws.onclose = () => {
      if (feed !== f) return;
      connection('正在重新連線…');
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
    connection('連線中…');
    $('roomsMessage').textContent = '取得公開房間中…';
    feed = { abort: new AbortController(), wanted: -1, version: -1, backoff: 1000, delay: 1000 };
    subscribe(feed);
    read(feed);
  }

  function browse(on) {
    browsing = on;
    fitViewport(on);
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

  let releasing = false;
  async function releaseSeat(seat, target, label) {
    const self = target === seat.playerId;
    const prompt = self ? '退出房間並釋出席位？若想保留席位，請改按「返回主畫面」。'
      : `確定移除${label}？此玩家的陣營、根據地與準備狀態將一併清除。`;
    if (releasing || !window.confirm(prompt)) return;
    releasing = true;
    try {
      const result = await post(self ? '/leave' : '/kick', {
        game_id: seat.gameId, player_id: seat.playerId, resume_token: seat.resumeToken,
        target_player_id: self ? undefined : target,
      });
      if (!result.success) {
        updateLobbyStatus(result.error === 'Game already started' ? '遊戲已開始，無法變更席位。' : '無法釋出席位，請確認最新名單。');
        return;
      }
      removeRedlineSession(seat.gameId, target);
      if (self) window.RedlineSession.leaveToHome();
      else await refreshLobbyState('已移除玩家並釋出席位。');
    } catch {
      updateLobbyStatus('尚未確認結果，請查看最新名單後再試。');
    } finally {
      releasing = false;
    }
  }

  function seatControls(data, seat) {
    const cards = $('lobbyRoster').children;
    data.players.forEach(([id, name], index) => {
      if (id === data.host_id || (seat.playerId !== data.host_id && seat.playerId !== id)) return;
      const label = `第 ${index + 1} 席「${name}」`;
      const button = document.createElement('button');
      button.id = 'release-' + id;
      button.type = 'button';
      button.className = 'lobby-mini-btn release-seat';
      button.dataset.controllerNoDefault = '';
      button.textContent = seat.playerId === id ? '退出房間' : '移除';
      if (seat.playerId !== id) button.setAttribute('aria-label', '移除' + label);
      button.onclick = () => releaseSeat(seat, id, label);
      cards[index].appendChild(button);
    });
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
    if (action === 'publish') rememberListing(h.auth, undefined);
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
        rememberListing(h.auth, h.id ?? null);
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
      if (seat.started || data.started || data.control_mode !== 'computer' || !seat.playerId) return stopHosting();
      seatControls(data, seat);
      if (data.host_id !== seat.playerId) return stopHosting();
      if (!host || host.auth.game_id !== seat.gameId) beginHosting('status');
      host.full = data.count >= (data.ai_red_army ? 3 : 4);
      renderHost();
    },
  };
})();
