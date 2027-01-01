let ws = null;
let wsReconnectTimer = null;
let wsReconnectAttempts = 0;
let pendingOutboundActions = [];
let gameId = null;
let playerId = null;
let resumeToken = null;
const REDLINE_DEVICE_ID_KEY = 'redline.device_id.v1';
const REDLINE_SESSIONS_KEY = 'redline.sessions.v1';
const REDLINE_HOME_KEY = 'redline.home.v1'; // 本分頁按過「返回主畫面」：值＝離開的房間代碼（還沒有席位時為空字串）
let previousEras = [];
let availableFactionCategories = [];
let pendingFactionCategory = null;
let pendingFactionChoice = null;
let pendingFactionBaseChoice = null;
let factionSubmitting = false;
let cachedFullMapData = null;
let activeFactionActionModal = null;
let cardPresentationCatalog = null;
let lastEraNotificationKey = null;
let lastEraReactionChoiceId = null;
let eraAchievementDetailsById = {};   // 生效中的時代關卡說明，供釘選卡片重新點開使用
let eraAchievementViewId = null;      // 時代關卡浮窗目前顯示的時代 id
let stageResizeBound = false;
let lobbySyncTimer = null;
let leavingHome = false;       // 已按「返回主畫面」、頁面正在離開：晚到的回應不可再開啟房間或遊戲
let enteringRoom = false;      // 建房或用代碼加入的請求尚未完成，gameId 尚未設定
let latestLobbyState = null;
let lobbyTransientStatus = null;
let factionPickerModalOpen = false;
let factionPickerReturnFocus = null;
let factionPickerPadPhase = 'faction'; // Joy-Con 陣營選擇階段：faction｜variant｜base｜read（見 RedlineFactionPickerPad）
let factionPickerPadBusy = false;
let factionDetailScrollKey = null;    // 右側陣營資訊目前內容（陣營｜根據地）；改變時捲回頂端
let activeChoiceModal = null;
// 多選玩家目標（情報網 A 內鬥放置對象）的勾選暫存：以 choice_id 為鍵，狀態推送重繪 modal 時保留已選玩家。
let multiTargetChoiceSelection = { choiceId: null, ids: [] };
let lastFactionActionResultKey = null;
let activeSharedFactionActionResult = null;
let lastSupportChoiceMapHighlightPayload = null;
let lastEventRevealKey = null;
let lastReactionRevealChoiceId = null;
let lastPlayerErrorModalKey = null;
let outboundActionSequence = 0;
let unavailableActionModalReturnFocus = null;
let supportCardPlayAttemptSequence = 0;
let latestSupportCardPlayAttempt = null;
let lastShownSupportNoTargetAttemptSequence = -1;
let lastShownSupportNoTargetFallbackKey = '';
let lastRedArmyReactionWaitKey = null;
let lastRedArmyReactionCancelKey = null;
let redArmyReactionWaitContext = null;
const selectedPurchaseIndices = new Set();
// 這兩張卡的取消能力只能被動觸發（其他玩家打出可取消的卡牌時自動跳出反應視窗），
// 自己回合主動點「行動」不會取消任何東西，白白浪費這張卡，因此手牌區直接 disable。
const REACTION_ONLY_ACTION_CARDS = new Set(['爆料黑幕', '產業滲透']);

function resizeStage() {
  const scale = Math.min(
    window.innerWidth / 1280,
    window.innerHeight / 720
  );
  document.documentElement.style.setProperty('--stage-scale', String(scale));
  document.documentElement.style.setProperty('--stage-left', `${Math.max(0, (window.innerWidth - 1280 * scale) / 2)}px`);
  document.documentElement.style.setProperty('--stage-top', `${Math.max(0, (window.innerHeight - 720 * scale) / 2)}px`);
}

function layoutGameShell() {
  const hud = document.getElementById('hud');
  const gameShell = document.getElementById('gameShell');
  if (!hud || !gameShell) return;
  const contentTop = hud.offsetTop + hud.offsetHeight + 8;
  gameShell.style.top = `${contentTop}px`;
  gameShell.style.height = `${Math.max(0, 720 - contentTop)}px`;
}

function playerInitialFromInput(name) {
  const trimmed = (name || '').trim();
  return (trimmed[0] || 'H').toUpperCase();
}

function redlineDeviceId() {
  let value = localStorage.getItem(REDLINE_DEVICE_ID_KEY);
  if (!value) {
    value = globalThis.crypto?.randomUUID?.() || `device-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(REDLINE_DEVICE_ID_KEY, value);
  }
  return value;
}

function storedRedlineSessions() {
  try {
    const parsed = JSON.parse(localStorage.getItem(REDLINE_SESSIONS_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

// 「你的行動代號」仍是系統預設：欄位值等於 HTML 預設值（host）或空白，且使用者從未在欄位輸入過。
// 使用者自行輸入的（即使也是 host）一律是自訂名稱：userEdited '1'＝剛輸入、'used'＝輸入的名稱已用於某個席位。
function playerNameIsSystemDefault() {
  const input = document.getElementById('playerName');
  if (!input || input.dataset.userEdited) return false;
  const value = input.value.trim();
  return value === '' || value === input.defaultValue.trim();
}

// 輸入的行動代號已用於這個席位：之後客廳輪流「新增本機玩家」若沒有再輸入就用自動代號；它仍不會被當成系統預設。
function markPlayerNameUsed() {
  const input = document.getElementById('playerName');
  if (input?.dataset.userEdited) input.dataset.userEdited = 'used';
}

// nameAuto：送出時行動代號是否為系統預設（客廳輪流據此把本機席位命名為 P1～P4）；未提供＝沿用同一席位先前的紀錄。
function saveRedlineSession(name = '', nameAuto, listingId) {
  if (!gameId || !playerId || !resumeToken) return;
  const sessions = storedRedlineSessions();
  const previous = sessions[gameId];
  sessions[gameId] = {
    game_id: gameId,
    player_id: playerId,
    resume_token: resumeToken,
    listing_id: listingId ?? (previous?.player_id === playerId ? previous.listing_id : undefined),
    name: String(name || document.getElementById('playerName')?.value || '').trim(),
    name_auto: typeof nameAuto === 'boolean' ? nameAuto : (previous?.player_id === playerId && previous?.name_auto === true),
    saved_at: Date.now(),
  };
  localStorage.setItem(REDLINE_SESSIONS_KEY, JSON.stringify(sessions));
  // 客廳輪流（hot-seat）啟用時另外記住這個席位（同 player_id 只更新 token，不覆寫其他本機席位）。
  window.RedlineHotSeat?.rememberSeat?.(gameId, playerId, resumeToken, sessions[gameId].name, sessions[gameId].name_auto);
}

// A listing is a lookup hint, not a credential. Never replace another tab's newer seat.
function rememberListing(seat, listingId) {
  const sessions = storedRedlineSessions();
  const saved = sessions[seat.game_id];
  if (!saved || saved.player_id !== seat.player_id || saved.resume_token !== seat.resume_token) return;
  if (saved.listing_id === listingId) return;
  saved.listing_id = listingId;
  localStorage.setItem(REDLINE_SESSIONS_KEY, JSON.stringify(sessions));
}

function latestRedlineSession() {
  return Object.values(storedRedlineSessions())
    .filter(session => session?.game_id && session?.player_id && session?.resume_token)
    .sort((a, b) => Number(b.saved_at || 0) - Number(a.saved_at || 0))[0] || null;
}

function removeRedlineSession(roomId, seatId) {
  window.RedlineHotSeat?.forgetSeat?.(roomId, seatId);
  const sessions = storedRedlineSessions();
  if (sessions[roomId]?.player_id !== seatId) return;
  delete sessions[roomId];
  localStorage.setItem(REDLINE_SESSIONS_KEY, JSON.stringify(sessions));
}

/** 本分頁明確返回主畫面後離開的房間代碼；沒有返回過（或已再進入房間／遊戲）→ null。 */
function homeMark() {
  try { return sessionStorage.getItem(REDLINE_HOME_KEY); } catch (_) { return null; }
}

function clearHomeMark() {
  try { sessionStorage.removeItem(REDLINE_HOME_KEY); } catch (_) { /* storage may be blocked */ }
}

/**
 * 作戰室 → 主畫面：整頁走既有 /new-game 入口，大廳輪詢、送出中的請求、陣營視窗與客廳輪流狀態都隨頁面結束。
 * 只離開畫面，不呼叫伺服器：房間、房主、席位、準備狀態與本機重連憑證都保留，主畫面可用原席位返回。
 * 用 replace：瀏覽器上一頁不會回到已停止同步的作戰室。沒有房間也沒有送出中的請求 → false（由開始流程在頁內切換）。
 */
function leaveToHome() {
  if (leavingHome) return true;
  if (!gameId && !enteringRoom) return false;
  leavingHome = true;
  stopLobbySync();
  try { sessionStorage.setItem(REDLINE_HOME_KEY, playerId ? gameId : ''); } catch (_) { /* storage may be blocked */ }
  window.RedlineHotSeat?.prepareRestart?.(); // 與「重新開始」相同：主畫面沿用 Joy-Con 配對，由 P1 導覽
  window.location.replace('/new-game');
  return true;
}

function updateLobbyStatus(statusText = null) {
  const nameInput = document.getElementById('playerName');
  const rosterName = document.getElementById('lobbyRosterName');
  const rosterStatus = document.getElementById('lobbyRosterStatus');
  const avatar = document.querySelector('.lobby-player-card.host .lobby-player-avatar');
  const hint = document.getElementById('lobbyStatusHint');
  const name = (nameInput?.value || 'host').trim() || 'host';
  if (rosterName) rosterName.textContent = name;
  if (avatar) avatar.textContent = playerInitialFromInput(name);
  if (statusText) {
    lobbyTransientStatus = statusText;
    if (rosterStatus) rosterStatus.textContent = statusText;
    if (hint) hint.textContent = statusText;
  }
}

function deriveLobbyHint(lobbyRes) {
  const players = lobbyRes?.players || [];
  const chosen = lobbyRes?.factions || {};
  const ready = lobbyRes?.ready || {};
  const aiRedArmy = !!lobbyRes?.ai_red_army;
  const everyoneChose = players.length > 0 && Object.keys(chosen).length === players.length;
  const everyoneReady = players.length > 0 && players.every(([pid]) => ready[pid]);
  const hasRedArmy = aiRedArmy || Object.values(chosen).includes('red_army');
  if (everyoneChose && everyoneReady && !hasRedArmy) return '房間必須有一名紅軍玩家，才能啟動行動。';
  if (everyoneChose && everyoneReady) return '所有玩家已準備；房主可以啟動行動。';
  if (everyoneChose) return '玩家陣營已選定；等待所有玩家按下準備。';
  const capacity = aiRedArmy ? 3 : 4;
  return `已進入 ${players.length}/${capacity} 人作戰室；等待玩家選擇陣營。`;
}

function renderLobbyRoster(lobbyRes, statusText = null) {
  const roster = document.getElementById('lobbyRoster');
  const hint = document.getElementById('lobbyStatusHint');
  if (!roster || !lobbyRes) {
    updateLobbyStatus(statusText);
    return;
  }

  latestLobbyState = lobbyRes;
  window.RedlineStartFlow?.onRoomSettings?.(lobbyRes); // 房主設定（伺服器權威）：顯示並讓訪客唯讀
  const players = lobbyRes.players || [];
  const chosen = lobbyRes.factions || {};
  const bases = lobbyRes.bases || {};
  const ready = lobbyRes.ready || {};
  const hostId = lobbyRes.host_id;
  const cards = players.map(([pid, name]) => {
    const isHost = pid === hostId;
    const isMe = pid === playerId;
    const faction = chosen[pid];
    const base = bases[pid];
    const role = [isHost ? '房主' : '玩家', isMe ? '你' : null].filter(Boolean).join(' / ');
    const readyText = ready[pid] ? '已準備' : '未準備';
    const factionText = faction
      ? `${factionDisplayName(faction)}${base ? `｜${baseDisplayName(base)}` : ''}`
      : '尚未選擇陣營';
    const status = `${role}｜${readyText}｜${factionText}`;
    return `
      <div class="lobby-player-card ${isHost ? 'host' : ''}${isMe ? ' self' : ''}${ready[pid] ? ' ready' : ''}">
        <div class="lobby-player-avatar">${escapeHtml(playerInitialFromInput(name))}</div>
        <div>
          <strong${isMe ? ' id="lobbyRosterName"' : ''}>${escapeHtml(name)}</strong>
          <span${isMe ? ' id="lobbyRosterStatus"' : ''}>${escapeHtml(status)}</span>
        </div>
      </div>`;
  }).join('');

  const aiRedArmy = !!lobbyRes.ai_red_army;
  // The AI seat shows only a fixed, non-personal label — never any other
  // player's hand/pending-choice/private state (nothing from `players`/
  // `chosen`/`bases` for a human is read here at all).
  const aiSeatCard = aiRedArmy ? `
    <div class="lobby-player-card ai-seat">
      <div class="lobby-player-avatar">AI</div>
      <div>
        <strong>AI 紅軍</strong>
        <span>電腦代打｜無需真人加入</span>
      </div>
    </div>` : '';

  const roomCapacity = aiRedArmy ? 3 : 4;
  const emptySlots = Math.max(0, roomCapacity - players.length);
  const emptyCards = Array.from({length: emptySlots}).map((_, idx) => `
    <div class="lobby-player-card empty">
      <div class="lobby-player-avatar">+</div>
      <div>
        <strong>${idx === 0 ? '等待玩家加入' : '空席位'}</strong>
        <span>${idx === 0 ? '分享房間代碼邀請下一位玩家' : `最多 ${roomCapacity} 位玩家`}</span>
      </div>
    </div>`).join('');

  const focused = roster.contains(document.activeElement) ? document.activeElement.id : '';
  roster.innerHTML = cards + aiSeatCard + emptyCards;
  window.RedlineDirectory?.lobby(lobbyRes);
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  updateLobbyActionControls(lobbyRes);
  // 客廳輪流（hot-seat）：大廳席位列與各席 Joy-Con 監聽只依這份 server /lobby 公開資料重算。
  window.RedlineHotSeat?.onLobbyState?.();
  if (hint) {
    if (statusText) lobbyTransientStatus = statusText;
    const transient = lobbyTransientStatus;
    hint.textContent = transient || deriveLobbyHint(lobbyRes);
  }
}

function lobbyReadiness(lobbyRes = latestLobbyState) {
  const players = lobbyRes?.players || [];
  const chosen = lobbyRes?.factions || {};
  const ready = lobbyRes?.ready || {};
  const hasRoom = !!(gameId && playerId && players.length);
  const isHost = hasRoom && lobbyRes?.host_id === playerId;
  const meChose = !!chosen[playerId];
  const meReady = !!ready[playerId];
  const aiRedArmy = !!lobbyRes?.ai_red_army;
  // With AI Red Army on, the 4th (AI) seat is never a human join — a single
  // human plus the AI is already a complete, startable game.
  const enoughPlayers = players.length >= (aiRedArmy ? 1 : 2);
  const everyoneChose = enoughPlayers && Object.keys(chosen).length === players.length;
  const everyoneReady = enoughPlayers && players.every(([pid]) => ready[pid]);
  const hasRedArmy = aiRedArmy || Object.values(chosen).includes('red_army');
  return {players, chosen, ready, hasRoom, isHost, meChose, meReady, aiRedArmy, enoughPlayers, everyoneChose, everyoneReady, hasRedArmy};
}

function updateLobbyActionControls(lobbyRes = latestLobbyState) {
  const startBtn = document.getElementById('startGameBtn');
  const readyBtn = document.getElementById('toggleReadyBtn');
  const factionPickerBtn = document.getElementById('openFactionPickerBtn');
  const status = lobbyReadiness(lobbyRes);

  if (factionPickerBtn) {
    factionPickerBtn.disabled = !status.hasRoom;
    factionPickerBtn.textContent = status.meChose ? '變更陣營與根據地' : '選擇陣營與根據地';
    factionPickerBtn.title = status.hasRoom
      ? (status.meChose ? '重新開啟選擇視窗並變更陣營或根據地' : '開啟陣營與根據地選擇視窗')
      : '請先建立或進入作戰室';
  }

  if (readyBtn) {
    readyBtn.disabled = !status.hasRoom || !status.meChose;
    readyBtn.textContent = status.meReady ? '取消準備' : '我已準備';
    readyBtn.title = !status.hasRoom
      ? '請先建立或進入作戰室'
      : !status.meChose
        ? '請先選擇陣營與根據地'
        : status.meReady ? '取消你的準備狀態' : '確認準備狀態';
  }

  if (startBtn) {
    startBtn.disabled = !(status.isHost && status.everyoneChose && status.everyoneReady && status.hasRedArmy);
    startBtn.title = !status.hasRoom
      ? '請先建立作戰室'
      : !status.isHost
        ? '只有房主可以啟動行動'
        : !status.enoughPlayers
          ? '至少需要 2 位玩家'
          : !status.everyoneChose
            ? '所有玩家都需要先選擇陣營'
            : !status.everyoneReady
              ? '所有玩家都需要按下準備'
              : !status.hasRedArmy
                ? '房間必須有一名紅軍玩家，才能啟動行動'
                : '所有玩家已準備，可以啟動行動';
  }
}

async function refreshLobbyState(statusText = null) {
  if (!gameId) return null;
  if (statusText) lobbyTransientStatus = statusText;
  const room = gameId;
  const seat = playerId;
  const res = await fetch(`/lobby/${room}`);
  const lobbyRes = await res.json();
  if (leavingHome || room !== gameId || seat !== playerId) return null;
  if (lobbyRes.error) {
    updateLobbyStatus(playerMessageZhTw(lobbyRes.error));
    return null;
  }
  if (window.RedlineDirectory && playerId && res.ok && Array.isArray(lobbyRes.players)
      && !lobbyRes.players.some(([id]) => id === playerId)) {
    removeRedlineSession(gameId, playerId);
    leaveToHome();
    return null;
  }
  await loadFactions();
  if (lobbyRes.started && !ws) {
    updateLobbyStatus('作戰已啟動，正在進入遊戲。');
    connect();
    return lobbyRes;
  }
  const previous = latestLobbyState;
  renderLobbyRoster(lobbyRes, statusText);
  // Keep focus and scroll position on ordinary polling ticks.
  if (factionPickerModalOpen && ['factions', 'bases', 'required_faction_by_player', 'ai_red_army']
    .some(key => JSON.stringify(previous?.[key]) !== JSON.stringify(lobbyRes[key]))) {
    renderFactionPicker();
  }
  return lobbyRes;
}

function startLobbySync() {
  if (leavingHome) return;
  clearHomeMark();
  if (lobbySyncTimer) clearInterval(lobbySyncTimer);
  lobbySyncTimer = setInterval(() => {
    if (!gameId || ws) return;
    refreshLobbyState().catch(err => console.warn('Lobby sync failed', err));
  }, 1500);
}

function stopLobbySync() {
  if (lobbySyncTimer) clearInterval(lobbySyncTimer);
  lobbySyncTimer = null;
}

async function toggleReady() {
  if (!gameId || !playerId) {
    updateLobbyStatus('請先建立或進入作戰室。');
    return;
  }
  const nextReady = !latestLobbyState?.ready?.[playerId];
  const res = await fetch('/ready', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({ game_id: gameId, player_id: playerId, resume_token: resumeToken, ready: nextReady })
  });
  const data = await res.json();
  if (data.error) {
    updateLobbyStatus(playerMessageZhTw(data.error));
    await refreshLobbyState();
    return;
  }
  await refreshLobbyState(nextReady ? '你已標記準備，等待其他玩家。' : '你已取消準備。');
}

function currentRoomCode() {
  return (gameId || document.getElementById('roomId')?.value || '').trim();
}

function syncLobbyRoomCode() {
  const roomInput = document.getElementById('roomId');
  const lobby = document.getElementById('lobby');
  const value = currentRoomCode();
  if (roomInput) roomInput.title = value || '貼上房間代碼後按「進入作戰室」，或按「建立作戰室」建立新房間。';
  if (lobby) lobby.classList.toggle('room-active', !!value);
}


function selectRoomCodeForManualCopy(roomIdValue) {
  const roomInput = document.getElementById('roomId');
  if (roomInput) {
    roomInput.focus();
    roomInput.select();
    roomInput.setSelectionRange(0, roomInput.value.length);
    return;
  }
  const selection = window.getSelection();
  if (selection) selection.removeAllRanges();
}

function copyRoomIdWithExecCommand(roomIdValue) {
  const copyTarget = document.createElement('textarea');
  copyTarget.value = roomIdValue;
  copyTarget.setAttribute('readonly', 'readonly');
  copyTarget.setAttribute('aria-hidden', 'true');
  copyTarget.style.position = 'fixed';
  copyTarget.style.left = '-9999px';
  copyTarget.style.top = '0';
  document.body.appendChild(copyTarget);
  copyTarget.focus();
  copyTarget.select();
  copyTarget.setSelectionRange(0, copyTarget.value.length);
  let copied = false;
  try {
    copied = document.execCommand && document.execCommand('copy');
  } catch (err) {
    copied = false;
  }
  document.body.removeChild(copyTarget);
  return !!copied;
}

// 區網連線資訊（2026-07-19 使用者需求：開房的人要能把 IP:port 告訴其他玩家）
async function loadLanInfo() {
  const input = document.getElementById('lanUrl');
  if (!input) return;
  try {
    const res = await fetch('/server-info');
    const data = await res.json();
    if (data.base_url) {
      // base_url 是後端依這次請求實際連線方式（Host header／反向代理標頭）組出來的
      // 完整網址，部署到 Docker 發布 port 或 Render 這類網域後面時都是對的；
      // 舊的 lan_ip+port 只在裸機直接 uv run 時才靠猜測法補上（見 server-info 註解）。
      input.value = data.base_url;
    } else if (data.lan_ip) {
      input.value = `http://${data.lan_ip}:${data.port}`;
    } else {
      input.value = '無法自動偵測（請查本機 IP，網址為 http://<IP>:' + (data.port || location.port || 8000) + '）';
    }
  } catch (err) {
    input.value = '偵測失敗，請確認伺服器狀態。';
  }
}

async function copyLanUrl() {
  const input = document.getElementById('lanUrl');
  const value = (input?.value || '').trim();
  if (!value.startsWith('http')) {
    updateLobbyStatus('尚未取得區網網址，無法複製。');
    return;
  }
  if (copyRoomIdWithExecCommand(value)) {
    updateLobbyStatus('連線網址已複製，分享給其他玩家後，記得也給他們房間代碼。');
    return;
  }
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
    await navigator.clipboard.writeText(value);
    updateLobbyStatus('連線網址已複製，分享給其他玩家後，記得也給他們房間代碼。');
  } catch (err) {
    updateLobbyStatus(`自動複製失敗，請手動複製：${value}`);
  }
}

async function copyRoomId() {
  const roomIdValue = currentRoomCode();
  if (!roomIdValue) {
    updateLobbyStatus('尚未建立作戰室，沒有可複製的房間代碼。');
    window.__lastRoomCopyResult = { ok: false, method: 'empty', value: '' };
    return;
  }

  if (copyRoomIdWithExecCommand(roomIdValue)) {
    updateLobbyStatus('房間代碼已複製，可以分享給其他玩家。');
    window.__lastRoomCopyResult = { ok: true, method: 'execCommand', value: roomIdValue };
    return;
  }

  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
    await navigator.clipboard.writeText(roomIdValue);
    updateLobbyStatus('房間代碼已複製，可以分享給其他玩家。');
    window.__lastRoomCopyResult = { ok: true, method: 'clipboard', value: roomIdValue };
  } catch (err) {
    selectRoomCodeForManualCopy(roomIdValue);
    updateLobbyStatus('無法自動複製；已選取房間代碼，請按 Ctrl+C / ⌘C 手動複製。');
    window.__lastRoomCopyResult = { ok: false, method: 'manual-select', value: roomIdValue };
  }
}

function initProofSessionFromUrl() {
  if (ws || gameId || playerId) return false;
  const params = new URLSearchParams(window.location.search || '');
  const proofGameId = params.get('game_id');
  const proofPlayerId = params.get('player_id');
  if (!proofGameId || !proofPlayerId) return false;
  gameId = proofGameId;
  playerId = proofPlayerId;
  resumeToken = params.get('resume_token') || null;
  connect();
  return true;
}

// target：從主畫面返回指定房間（既有的本機席位）；未提供＝頁面載入時恢復最近的房間。
async function resumeStoredGame(target = null) {
  // 客廳輪流（hot-seat）：以本分頁已確認（或正在交接）的席位恢復，各席位用自己的 resumeToken。
  const wanted = target || latestRedlineSession();
  const seat = window.RedlineHotSeat?.resumeTarget?.(wanted) || null;
  const hotSeat = !target || seat?.game_id === target.game_id ? seat : null;
  return resumeSeat(hotSeat || wanted, { hotSeat });
}

async function resumeSeat(saved, { hotSeat, isCurrent } = {}) {
  if (!saved) return false;
  const res = await fetch('/resume', {
    method: 'POST',
    signal: isCurrent ? AbortSignal.timeout(8000) : undefined,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      game_id: saved.game_id,
      player_id: saved.player_id,
      resume_token: saved.resume_token,
      device_id: redlineDeviceId(),
    }),
  });
  const data = await res.json();
  if (isCurrent && !isCurrent()) return false;
  if (data.error) {
    if (res.ok && (data.error === 'Game not found' || data.error === 'Player not found in lobby')) {
      removeRedlineSession(saved.game_id, saved.player_id);
    }
    return false;
  }
  if (!res.ok || data.game_id !== saved.game_id || data.player_id !== saved.player_id || !data.resume_token) return false;
  window.RedlineStartFlow?.hide?.();
  gameId = data.game_id;
  playerId = data.player_id;
  resumeToken = data.resume_token;
  const roomInput = document.getElementById('roomId');
  const nameInput = document.getElementById('playerName');
  if (roomInput) roomInput.value = gameId;
  if (nameInput && data.name) nameInput.value = data.name;
  // hot-seat 換席位不改寫單席位的 session 紀錄（席位清單由 hotseat_ui.js 保存）。
  if (!hotSeat) saveRedlineSession(data.name);
  if (data.started) {
    connect({reconnect: true});
  } else {
    await loadFactions();
    startLobbySync();
    const lobbyRes = await refreshLobbyState('已恢復原本的作戰席位。');
    const faction = lobbyRes?.factions?.[playerId];
    const needsBase = faction && !lobbyRes.ready?.[playerId] && !lobbyRes.bases?.[playerId]
      && startingTowns(factionOptionById(faction)).size > 1;
    if (!faction || needsBase) {
      await openFactionPickerModal();
    }
  }
  return true;
}

async function initLobbyControls() {
  resizeStage();
  const params = new URLSearchParams(window.location.search || '');
  const startFresh = params.get('new_game') === '1' || sessionStorage.getItem('redline.start_fresh_once') === '1';
  if (startFresh) {
    sessionStorage.removeItem('redline.start_fresh_once');
    history.replaceState(null, '', window.location.pathname);
    gameId = null;
    playerId = null;
    resumeToken = null;
  } else if (initProofSessionFromUrl()) {
    return;
  }
  if (!stageResizeBound) {
    window.addEventListener('resize', resizeStage);
    stageResizeBound = true;
  }
  if (document.documentElement.dataset.runtime !== 'worker') loadLanInfo();
  const nameInput = document.getElementById('playerName');
  if (nameInput && nameInput.dataset.bound !== '1') {
    nameInput.dataset.bound = '1';
    nameInput.addEventListener('input', () => {
      nameInput.dataset.userEdited = '1';
      lobbyTransientStatus = null;
      updateLobbyStatus();
    });
  }
  const roomInput = document.getElementById('roomId');
  if (roomInput && roomInput.dataset.bound !== '1') {
    roomInput.dataset.bound = '1';
    roomInput.addEventListener('input', syncLobbyRoomCode);
  }
  updateLobbyStatus();
  updateLobbyActionControls();
  syncLobbyRoomCode();
  try {
    // 本分頁明確返回過主畫面：重新整理仍留在主畫面，不自動回到房間（新分頁照舊自動恢復）。
    if (!startFresh && homeMark() === null) await resumeStoredGame();
  } finally {
    // 沒有進入遊戲（大廳）就沒有私密畫面：客廳輪流的預先遮罩解除。
    if (!ws) window.RedlineHotSeat?.onLobby?.();
  }
  // 沒有恢復到任何作戰室：先顯示開始畫面（建立真人／AI 紅軍、或輸入房間代碼加入）。
  if (!ws && !gameId) {
    window.RedlineStartFlow?.show?.();
    if (window.RedlineDirectory && homeMark() && !window.RedlineSession.leftRoom()) {
      document.getElementById('sfJoinError').textContent = '原席位已釋出。若要再玩，請重新加入。';
      sessionStorage.setItem(REDLINE_HOME_KEY, '');
    }
  }
}

// 客廳輪流（hot-seat，hotseat_ui.js）：讀目前席位與大廳狀態。
// 換席位（大廳與遊戲中）一律由 hotseat_ui.js 整頁重新載入，resumeStoredGame 以該席位 resumeToken 重新授權（不只切 DOM）。
window.RedlineSession = {
  current: () => {
    const saved = gameId ? storedRedlineSessions()[gameId] : null;
    const nameAuto = !!saved && saved.player_id === playerId && saved.name_auto === true;
    const name = saved && saved.player_id === playerId ? String(saved.name || '') : '';
    return {gameId, playerId, resumeToken, started: !!ws, lobby: latestLobbyState, nameAuto, name};
  },
  leaveToHome,
  /** 剛離開、仍保有本機席位的房間代碼；沒有則空字串。 */
  leftRoom: () => {
    const code = homeMark();
    return code && storedRedlineSessions()[code] ? code : '';
  },
  /** 本機已有這個房間的席位：以原席位返回（已開局則直接進入遊戲）。回傳是否成功。 */
  rejoin: async (code) => {
    const saved = storedRedlineSessions()[code];
    return saved?.player_id && saved?.resume_token ? resumeStoredGame(saved) : false;
  },
};

async function setActiveGameView(view) {
  const tabs = document.querySelectorAll('.game-tab');
  const views = document.querySelectorAll('.game-view');
  if (!tabs.length || !views.length) return;
  tabs.forEach(tab => tab.classList.toggle('active', tab.dataset.view === view));
  views.forEach(v => v.classList.toggle('active', v.id === `${view}View`));

  if (view === 'map') {
    await ensureStrategicMapMounted();
  }
}

function initTabs() {
  const tabs = document.querySelectorAll('.game-tab');
  const views = document.querySelectorAll('.game-view');
  if (!tabs.length || !views.length) return;

  tabs.forEach(tab => {
    if (!tab.dataset.view) return;
    if (tab.dataset.bound === '1') return;
    tab.dataset.bound = '1';
    tab.addEventListener('click', async () => {
      await setActiveGameView(tab.dataset.view);
    });
  });
}

async function loadFactions() {
  if (availableFactionCategories.length) return availableFactionCategories;
  const res = await fetch('/factions');
  const data = await res.json();
  availableFactionCategories = data.categories || [];
  return availableFactionCategories;
}

async function loadCardPresentationCatalog() {
  if (cardPresentationCatalog) return cardPresentationCatalog;
  const res = await fetch('/card-presentation');
  const data = await res.json();
  cardPresentationCatalog = data.cards || {};
  return cardPresentationCatalog;
}

// 房間已建立之後的步驟：Joy-Con 多席位配置成功才進陣營畫面；失敗時保留配對與房間，只重試配置（不再建立新房間）。
// 回傳 { ok, error? }；按鈕呼叫端忽略回傳值，Joy-Con 自動流程據此顯示可重試的狀態。
async function enterCreatedRoom(isCurrent) {
  const cancelled = () => typeof isCurrent === 'function' && !isCurrent();
  if (cancelled()) return { ok: false, cancelled: true };
  const provisioned = await window.RedlineStartFlow?.afterCreate?.(gameId);
  if (cancelled()) return { ok: false, cancelled: true };
  if (provisioned && provisioned.ok === false) {
    const error = provisioned.error || 'Joy-Con 席位建立失敗，請重試。';
    updateLobbyStatus(error);
    return { ok: false, error };
  }
  const opened = await openFactionPickerModal();
  if (cancelled()) {
    closeFactionPickerModal();
    return { ok: false, cancelled: true };
  }
  if (!opened) {
    const error = '無法開啟陣營選擇，請重試。';
    updateLobbyStatus(error);
    return { ok: false, error };
  }
  window.RedlineStartFlow?.entered?.(gameId);
  updateLobbyStatus(lobbyTransientStatus);
  return { ok: true };
}

// options.codename：Joy-Con 自動建房（行動代號固定為 P1，不讀欄位）。按鈕 onclick 不帶參數，電腦／訪客流程維持原樣。
async function createRoom(options) {
  const isCurrent = options?.isCurrent;
  const cancelled = () => typeof isCurrent === 'function' && !isCurrent();
  // 上一次已建房、只差席位配置或開啟陣營畫面：同一個房間重試，不再建立新房間（避免重複房間／席位）。
  if (gameId && window.RedlineStartFlow?.hasPendingProvision?.(gameId)) {
    await loadFactions();
    startLobbySync();
    return enterCreatedRoom(isCurrent);
  }
  // 建房也要帶「行動代號」：/create 之前不吃名字、建房者永遠叫 host
  //（2026-07-18 自動桌測發現，2026-07-19 修正）。
  const autoName = typeof options?.codename === 'string' ? options.codename : null;
  const creatorName = autoName !== null ? autoName : (document.getElementById('playerName')?.value || '').trim();
  const nameAuto = autoName !== null ? true : playerNameIsSystemDefault();
  // 開始畫面（start_flow_ui.js）選好的房主設定：由伺服器 /create 驗證並保存；沒有走開始畫面則維持原預設。
  const startSettings = window.RedlineStartFlow?.pendingCreate?.() || null;
  const manual = window.RedlineDirectory && startSettings?.control_mode === 'computer';
  const submit = document.getElementById('createRoomBtn');
  const back = document.getElementById('sfBackBtn');
  if (enteringRoom || leavingHome || (manual && submit.disabled)) return;
  if (manual) submit.disabled = back.disabled = true;
  let data;
  enteringRoom = true;
  try {
    const res = await fetch('/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: creatorName, device_id: redlineDeviceId(), ...(startSettings || {}) }),
      ...(manual ? { signal: AbortSignal.timeout(8000) } : {}),
    });
    data = await res.json();
  } catch (err) {
    if (!manual) throw err;
    updateLobbyStatus('尚未確認建房結果，請以原代號重試。');
    return;
  } finally {
    enteringRoom = false;
    if (manual) submit.disabled = back.disabled = false;
  }
  // An automatic request can finish after session recovery or an explicit
  // hide. Never let that late response replace the active session.
  if (cancelled()) return { ok: false, cancelled: true };
  if (data.error || !data.game_id) {
    const error = playerMessageZhTw(data.error || '建立作戰室失敗。');
    updateLobbyStatus(error);
    return { ok: false, error };
  }
  gameId = data.game_id;
  playerId = data.host_id;
  resumeToken = data.resume_token;
  latestLobbyState = null;
  window.RedlineStartFlow?.roomCreated?.(gameId); // 之後任何失敗都從這個房間重試
  saveRedlineSession(creatorName, nameAuto);
  window.RedlineDirectory?.created();
  markPlayerNameUsed();
  const roomInput = document.getElementById('roomId');
  if (roomInput) {
    roomInput.value = gameId;
    syncLobbyRoomCode();
  }
  lobbyTransientStatus = '作戰室已建立；請選擇陣營，或分享房間代碼。';
  await loadFactions();
  startLobbySync();
  return enterCreatedRoom(isCurrent); // Joy-Con 配對到多支：新增 P2～Pn 本機席位並依序綁定，成功才進陣營畫面
}

function startingTowns(option) {
  const towns = new Map();
  for (const group of option?.base_options || []) {
    for (const town of option.base_resolved?.[group] ?? [group]) {
      if (!towns.has(town)) towns.set(town, group);
    }
  }
  return towns;
}

function chooseFaction(factionId) {
  lobbyTransientStatus = null;
  pendingFactionChoice = factionId;
  const towns = startingTowns(factionOptionById(factionId));
  pendingFactionBaseChoice = towns.size === 1 ? towns.keys().next().value : null;
  renderFactionPicker();
}

function factionDraft(lobby) {
  const required = lobby.required_faction_by_player?.[playerId];
  const requiredHint = '房間尚無紅軍；你是最後一個席位，只能選擇紅軍陣營。';
  const taken = new Set(Object.entries(lobby.factions || {})
    .filter(([id]) => id !== playerId).map(([, faction]) => factionCategoryOf(faction)));
  function categoryRestriction({ id, label }) {
    if (id === 'red_army' && lobby.ai_red_army) {
      return { badge: 'AI 控制', reason: 'AI 紅軍已啟用，紅軍席位由電腦控制，玩家不可選擇' };
    }
    const mustChooseRed = required && id !== factionCategoryOf(required);
    if (taken.has(id)) {
      const nextStep = mustChooseRed ? requiredHint : '請重新選擇陣營。';
      return { badge: '已被選走', reason: `「${label}」已被其他玩家選走。${nextStep}` };
    }
    return mustChooseRed ? { reason: requiredHint } : null;
  }

  const restriction = pendingFactionCategory && categoryRestriction(pendingFactionCategory);
  const category = restriction ? null : pendingFactionCategory;
  const option = category?.options.find(opt => opt.id === pendingFactionChoice);
  const towns = startingTowns(option);
  const base = pendingFactionBaseChoice;
  const redTowns = startingTowns(factionOptionById('red_army'));
  function townError(town) {
    if (option?.id !== 'red_army' && redTowns.size === 1 && redTowns.has(town)) {
      return '此根據地保留給紅軍，請改選其他城鎮';
    }
    return Object.entries(lobby.bases || {}).some(([id, other]) => id !== playerId && other === town)
      ? '此根據地已被其他玩家選擇，請重新選擇' : '';
  }

  let hint = restriction?.reason || '';
  if (!hint && !category) hint = required ? requiredHint : '請先選擇你的陣營';
  if (!hint && !option) hint = category.id === 'taiwan' ? '請選擇臺灣路線：綠線或藍線' : '請選擇具體陣營';
  if (!hint && option.base_options?.length) hint = towns.has(base) ? townError(base) : '請選擇根據地';
  const selection = hint ? null : { faction_id: option.id, base_name: base };
  return { category, option, towns, base, categoryRestriction, townError, hint, selection };
}

async function confirmFactionChoice() {
  if (!factionPickerModalOpen || factionSubmitting) return;
  const { selection } = factionDraft(latestLobbyState);
  if (!selection) return;
  factionSubmitting = true;
  document.getElementById('confirmFactionBtn').disabled = true;
  try {
    const res = await fetch('/choose-faction', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ game_id: gameId, player_id: playerId, resume_token: resumeToken, ...selection }),
    });
    const data = await res.json();
    if (data.error) {
      await refreshLobbyState(playerMessageZhTw(data.error));
      return;
    }
    closeFactionPickerModal();
    await refreshLobbyState('陣營已確認，請按下準備。');
  } finally {
    factionSubmitting = false;
    if (factionPickerModalOpen) renderFactionPicker();
  }
}

function factionCategoryOf(factionId) {
  if (factionId === 'red_army') return 'red_army';
  if (['taiwan_green', 'taiwan_blue'].includes(factionId)) return 'taiwan';
  if (['uyghur_family', 'uyghur_istanbul', 'uyghur_munich', 'uyghur_washington', 'uyghur_almaty'].includes(factionId)) return 'uyghur';
  if (['tibet_family', 'tibet_dharamsala', 'tibet_dehradun', 'tibet_chogu'].includes(factionId)) return 'tibet';
  if (['hong_kong', 'manchuria', 'mongol', 'kazakh'].includes(factionId)) return factionId;
  return 'rebel';
}

// 與地圖 iframe（leaflet_game_map_logic.js 的 palette／FACTION_COLOR_OVERRIDE）一致的陣營代表色，
// 供玩家名稱字色使用（2026-07-18 使用者需求：使用者名稱字色＝陣營色）。
// 2026-07-18 依使用者提供的原版桌遊陣營色校正（香港紫/蒙古深藍/藏國綠/哈薩克青綠/維吾爾淺藍/滿洲金黃）。
const FACTION_CATEGORY_COLOR = {
  red_army: '#f04f56', taiwan: '#3fb6ff', hong_kong: '#a855f7', tibet: '#15803d',
  uyghur: '#93c5fd', kazakh: '#14b8a6', mongol: '#2563eb', manchuria: '#eab308', rebel: '#f97316',
};
const FACTION_NAME_COLOR_OVERRIDE = { taiwan_green: '#4ade80', taiwan_blue: '#3fb6ff' };

function factionNameColor(factionId) {
  if (!factionId) return null;
  return FACTION_NAME_COLOR_OVERRIDE[factionId] || FACTION_CATEGORY_COLOR[factionCategoryOf(factionId)] || null;
}

function factionDisplayName(factionId) {
  for (const category of availableFactionCategories) {
    for (const opt of (category.options || [])) {
      if (opt.id !== factionId) continue;
      if (factionId === 'taiwan_green') return '臺灣（綠線）';
      if (factionId === 'taiwan_blue') return '臺灣（藍線）';
      if (category.id === 'uyghur' || category.id === 'tibet') {
        if (opt.id === `${category.id}_family`) return category.label;
        return `${category.label}（${opt.variant || opt.name || opt.id}）`;
      }
      return opt.variant || opt.name || opt.label || opt.id;
    }
  }

  const fallbackNames = {
    red_army: '紅軍',
    taiwan_green: '臺灣（綠線）',
    taiwan_blue: '臺灣（藍線）',
    hong_kong: '香港',
    manchuria: '滿洲',
    mongol: '蒙古',
    kazakh: '哈薩克',
    uyghur_family: '維吾爾',
    uyghur_istanbul: '維吾爾（伊斯坦堡）',
    uyghur_munich: '維吾爾（慕尼黑）',
    uyghur_washington: '維吾爾（華府）',
    uyghur_almaty: '維吾爾（阿拉木圖）',
    tibet_family: '西藏',
    tibet_dharamsala: '西藏（達蘭薩拉）',
    tibet_dehradun: '西藏（德拉敦）',
    tibet_chogu: '西藏（錯古）'
  };
  return fallbackNames[factionId] || factionId || '未選陣營';
}

// 紅軍統戰部/政工部/國安部/中紀委等特殊能力觸發取消反應時，`played_card_name` 是能力
// 名稱，不是真的卡牌，`cardPresentationCatalog` 查不到——改從發動者的陣營資料裡找同名
// 能力的 trigger/effect 文字（跟「我的陣營」頁籤 renderMyFactionView 用的同一份資料）。
function factionAbilityDetailByName(factionId, baseName, abilityName) {
  const opt = factionOptionById(factionId);
  if (!opt) return null;
  const detailSource = (baseName && opt.variant_details) ? (opt.variant_details[baseName] || null) : null;
  const detail = detailSource || opt;
  const selectedBaseData = (detail.bases || []).find(base => base?.name === baseName) || null;
  const rawAbilities = [
    ...((detail.abilities_text || detail.abilities || [])),
    ...((selectedBaseData?.abilities) || []),
  ];
  return rawAbilities.find(item => typeof item === 'object' && item && item.name === abilityName) || null;
}

function factionOptionById(factionId) {
  for (const category of availableFactionCategories) {
    for (const opt of (category.options || [])) {
      if (opt.id === factionId) return opt;
    }
  }
  return null;
}

function humanizeWinCondition(w) {
  if (!w) return '（暫無資料）';
  if (typeof w === 'string') return w;
  if (w.text) return w.text;

  if (w.type === 'count_only') {
    return `回合結束時在${w.scope || '指定區域'}擁有至少 ${w.count} 個有效組織。`;
  }

  if (w.type === 'count_and_required') {
    const required = (w.required_locations || []).join('、');
    return `回合結束時在${w.scope || '指定區域'}擁有至少 ${w.count} 個有效組織，且必須包含 ${required}。`;
  }

  if (w.type === 'default_survival') {
    return w.text || '遊戲結束前未有反共陣營玩家達成勝利條件。';
  }

  if (w.type === 'taiwan_override') {
    return w.text || '若有玩家為台灣陣營，紅軍於回合結束時在臺灣城鎮擁有至少14個有效組織，則紅軍直接獲勝。';
  }

  return JSON.stringify(w, null, 0);
}

function baseDisplayName(baseName) {
  if (!baseName) return '';
  return baseName;
}

const CARD_COLOR_STYLES = {
  '灰': {
    accent: '#9ca3af',
    bg: 'linear-gradient(180deg, rgba(156,163,175,.18) 0%, rgba(255,255,255,.025) 100%)',
    border: 'rgba(156,163,175,.62)',
    title: '#f3f4f6',
    tagBg: 'rgba(156,163,175,.20)',
    tagBorder: 'rgba(156,163,175,.72)',
    tagText: '#f9fafb'
  },
  '銅': {
    accent: '#b87333',
    bg: 'linear-gradient(180deg, rgba(184,115,51,.20) 0%, rgba(255,255,255,.025) 100%)',
    border: 'rgba(184,115,51,.72)',
    title: '#ffd6a3',
    tagBg: 'rgba(184,115,51,.22)',
    tagBorder: 'rgba(184,115,51,.78)',
    tagText: '#ffe1bd'
  },
  '紫': {
    accent: '#a78bfa',
    bg: 'linear-gradient(180deg, rgba(167,139,250,.22) 0%, rgba(255,255,255,.025) 100%)',
    border: 'rgba(167,139,250,.68)',
    title: '#ddd6fe',
    tagBg: 'rgba(167,139,250,.22)',
    tagBorder: 'rgba(167,139,250,.82)',
    tagText: '#ede9fe'
  },
  '青': {
    accent: '#22d3ee',
    bg: 'linear-gradient(180deg, rgba(34,211,238,.18) 0%, rgba(255,255,255,.025) 100%)',
    border: 'rgba(34,211,238,.66)',
    title: '#cffafe',
    tagBg: 'rgba(34,211,238,.20)',
    tagBorder: 'rgba(34,211,238,.78)',
    tagText: '#ecfeff'
  },
  '藍': {
    accent: '#60a5fa',
    bg: 'linear-gradient(180deg, rgba(96,165,250,.18) 0%, rgba(255,255,255,.025) 100%)',
    border: 'rgba(96,165,250,.68)',
    title: '#dbeafe',
    tagBg: 'rgba(96,165,250,.22)',
    tagBorder: 'rgba(96,165,250,.80)',
    tagText: '#eff6ff'
  },
  '綠': {
    accent: '#4ade80',
    bg: 'linear-gradient(180deg, rgba(74,222,128,.18) 0%, rgba(255,255,255,.025) 100%)',
    border: 'rgba(74,222,128,.64)',
    title: '#dcfce7',
    tagBg: 'rgba(74,222,128,.19)',
    tagBorder: 'rgba(74,222,128,.78)',
    tagText: '#f0fdf4'
  },
  '棕': {
    accent: '#a16207',
    bg: 'linear-gradient(180deg, rgba(161,98,7,.22) 0%, rgba(255,255,255,.025) 100%)',
    border: 'rgba(161,98,7,.72)',
    title: '#fde68a',
    tagBg: 'rgba(161,98,7,.23)',
    tagBorder: 'rgba(161,98,7,.82)',
    tagText: '#fef3c7'
  },
  '橘': {
    accent: '#f59e0b',
    bg: 'linear-gradient(180deg, rgba(245,158,11,.20) 0%, rgba(255,255,255,.025) 100%)',
    border: 'rgba(245,158,11,.72)',
    title: '#ffedd5',
    tagBg: 'rgba(245,158,11,.22)',
    tagBorder: 'rgba(245,158,11,.82)',
    tagText: '#fff7ed'
  },
  '紅': {
    accent: '#ef4444',
    bg: 'linear-gradient(180deg, rgba(239,68,68,.18) 0%, rgba(255,255,255,.025) 100%)',
    border: 'rgba(239,68,68,.68)',
    title: '#fee2e2',
    tagBg: 'rgba(239,68,68,.22)',
    tagBorder: 'rgba(239,68,68,.82)',
    tagText: '#fef2f2'
  },
  '奧援': {
    accent: '#f59e0b',
    bg: 'linear-gradient(135deg, rgba(245,158,11,.18), rgba(96,165,250,.10))',
    border: 'rgba(245,158,11,.76)',
    title: '#ffedd5',
    tagBg: 'rgba(245,158,11,.24)',
    tagBorder: 'rgba(245,158,11,.86)',
    tagText: '#fff7ed'
  }
};

function cardColorClass(colorName) {
  const mapping = {
    '灰': 'card-color-gray',
    '銅': 'card-color-copper',
    '紫': 'card-color-purple',
    '青': 'card-color-cyan',
    '藍': 'card-color-blue',
    '綠': 'card-color-green',
    '棕': 'card-color-brown',
    '橘': 'card-color-orange',
    '紅': 'card-color-red',
    '奧援': 'card-color-support',
  };
  return mapping[colorName] || '';
}

function styleVars(style) {
  return [
    `--card-accent:${style.accent}`,
    `--card-bg:${style.bg}`,
    `--card-border:${style.border}`,
    `--card-title:${style.title}`,
    `--tag-bg:${style.tagBg}`,
    `--tag-border:${style.tagBorder}`,
    `--tag-text:${style.tagText}`,
  ].join(';');
}

function cardColorStyle(color) {
  return CARD_COLOR_STYLES[color] || CARD_COLOR_STYLES['灰'];
}

function cardPresentation(cardName) {
  return (cardPresentationCatalog || {})[cardName] || null;
}

function escapeHtml(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function jsSingleQuotedString(value) {
  return `'${String(value || '')
    .replaceAll('\\', '\\\\')
    .replaceAll("'", "\\'")
    .replaceAll('\n', '\\n')}'`;
}

function splitEffectLines(text) {
  return String(text || '')
    .split(/\n+/)
    .map(s => s.trim())
    .filter(Boolean);
}

function splitBadgeItems(text) {
  return String(text || '')
    .split(/[+、]/)
    .map(s => s.trim())
    .filter(Boolean);
}

function renderBadgeList(items, className = '') {
  if (!items.length) return '';
  return `<div class="card-badges ${className}">${items.map(item => `<span class="card-badge">${escapeHtml(item)}</span>`).join('')}</div>`;
}

function staticCardCatalogCount(cardName) {
  const raw = cardPresentation(cardName)?.count_text;
  const parsed = Number.parseInt(String(raw ?? '').trim(), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function liveStaticSupplyForCard(state, cardName) {
  const raw = state?.static_purchase_supply?.[cardName];
  const parsed = Number.parseInt(String(raw ?? '').trim(), 10);
  if (Number.isFinite(parsed)) return parsed;
  return staticCardCatalogCount(cardName);
}

function supportVariantEffectText(info, variantInfo) {
  const variants = info.support_variants;
  if (!Array.isArray(variants) || !variants.length) return null;
  const idx = variantInfo && Number.isInteger(variantInfo.variant_index) ? variantInfo.variant_index : 0;
  const v = variants[idx] || variants[0];
  const tier2Regions = (v.tier2_regions || []).join('/');
  return [
    `III級（${v.tier3_region}主導）：${v.tier3_text}`,
    `II級（${tier2Regions}其一主導）：${v.tier2_text}`,
    `I級（皆未主導）：${v.tier1_text}`,
  ].join('\n');
}

const SUPPORT_CARD_ART_FILES = {
  '英美奧援': ['01_英美奧援_歐洲-天方.png', '02_英美奧援_東洋-臺灣.png'],
  '東洋奧援': ['03_東洋奧援_臺灣-南洋.png', '04_東洋奧援_北國-英美.png'],
  '南洋奧援': ['05_南洋奧援_臺灣-東洋.png', '06_南洋奧援_印度-天方.png'],
  '印度奧援': ['07_印度奧援_南洋-英美.png', '08_印度奧援_天方-北國.png'],
  '天方奧援': ['09_天方奧援_印度-南洋.png', '10_天方奧援_北國-歐洲.png'],
  '歐洲奧援': ['11_歐洲奧援_北國-天方.png', '12_歐洲奧援_英美-南洋.png'],
  '北國奧援': ['13_北國奧援_歐洲-東洋.png', '14_北國奧援_天方-印度.png'],
  '臺灣奧援': ['15_臺灣奧援_東洋-南洋.png', '16_臺灣奧援_英美-歐洲.png'],
  '紅軍奧援': ['17_紅軍奧援_起始牌.png'],
};

function playableCardArtUrl(cardName, variantInfo = null, halfHeight = false) {
  const name = String(cardName || '').trim();
  if (!name || !cardPresentation(name)) return '';
  const artRoot = halfHeight ? '/static/card-art-half-height' : '/static/card-art';
  if (/奧援/.test(name)) {
    const files = SUPPORT_CARD_ART_FILES[name];
    if (!files?.length) return '';
    const requestedIndex = variantInfo && Number.isInteger(variantInfo.variant_index)
      ? variantInfo.variant_index
      : 0;
    const file = files[requestedIndex] || files[0];
    const version = name === '紅軍奧援' ? '?v=action-card-layout-20260811' : '';
    return `${artRoot}/support/${encodeURIComponent(file)}${version}`;
  }
  return `${artRoot}/actions/${encodeURIComponent(name)}.png?v=head-safe-20260726`;
}

function renderCardFace(cardName, zone, isStatic = false, compact = false, countOverride = null, variantInfo = null) {
  const info = cardPresentation(cardName) || {};
  const isSupport = /奧援/.test(cardName);
  const color = info.color || (isSupport ? '奧援' : '灰');
  const colorClass = cardColorClass(color);
  const colorStyle = styleVars(cardColorStyle(color));
  const typeLabel = zone === 'hand' ? '手牌' : (isStatic ? '常設購買區' : '隨機購買區');
  const headerMeta = [info.kind, info.strength, info.cost_text].filter(Boolean).join(' ・ ');
  // 這張牌實體只印一組 II 級門檻地區；有 variantInfo（來自 state 的 hand_variants／
  // purchase_area_variants）時只顯示這張牌自己印的那組，而不是奧援目錄裡兩種變體都列出的
  // 通用文字（2026-07-16 使用者裁決：一張牌只看/只顯示自己印的那組）。
  const effectText = supportVariantEffectText(info, variantInfo) || info.effect_text;
  const effectLines = splitEffectLines(effectText || (isSupport ? '奧援卡，依區域主導者判定 I・II・III 級效果。' : '（暫無資料）'));
  const badgeItems = [];
  // 奧援卡的含義行（「奧援卡」）與徽章（「資源 依效果而定」「隨機購買區」）沒有資訊量，
  // 卻佔掉卡面下方空間，導致天方奧援等三級文字較長的卡 I 級文字被截斷；奧援卡一律省略，
  // 把空間留給完整的 I/II/III 級效果文字。
  if (!isSupport && info.resource_text) {
    badgeItems.push(`資源 ${info.resource_text}`);
  }
  const meaning = (info.meaning_text && !isSupport) ? `<div class="card-meaning">${escapeHtml(info.meaning_text)}</div>` : '';
  // 只在常設購買區顯示即時剩餘供應；手牌與隨機牌庫的目錄張數不是目前供應量，
  // 而且會遮住完整卡面的購買費用。
  const countText = isStatic && !compact
    ? (countOverride != null ? String(countOverride) : info.count_text)
    : null;
  const count = countText ? `<div class="card-count">剩 ${escapeHtml(countText)}</div>` : '';
  const textFace = `
    <div class="card-face ${colorClass}${compact ? ' compact' : ''}" style="${colorStyle}">
      <div class="card-face-top">
        <div class="purchase-card-title">${escapeHtml(cardName)}</div>
        ${count}
      </div>
      <div class="card-face-meta-row">${escapeHtml(headerMeta || (isSupport ? '奧援 ・ 特殊' : typeLabel))}</div>
      <div class="purchase-card-body card-effect-block">
        ${effectLines.slice(0, compact ? 3 : 6).map(line => `<div>${escapeHtml(line)}</div>`).join('')}
      </div>
      ${meaning}
      ${renderBadgeList(badgeItems)}
    </div>`;
  const halfHeight = compact && (zone === 'purchase' || zone === 'hand');
  const artUrl = playableCardArtUrl(cardName, variantInfo, halfHeight);
  if (!artUrl) return textFace;
  return `
    <div class="card-face card-art-face ${colorClass}${compact ? ' compact' : ''}" style="${colorStyle}">
      ${halfHeight && zone === 'hand' ? `<strong class="hand-caption">${escapeHtml(cardName)}</strong>` : ''}
      <img class="playable-card-art-image" src="${artUrl}" alt="${escapeHtml(cardName)}${halfHeight ? '半高' : '完整'}卡面" decoding="async" onerror="this.parentElement.classList.add('playable-card-art-load-failed')">
      ${count}
      <div class="playable-card-art-fallback">${textFace}</div>
    </div>`;
}

let cardPreviewReturnFocus = null;

function closeCardPreview() {
  const overlay = document.getElementById('cardPreviewModal');
  if (!overlay || overlay.style.display === 'none') return;
  overlay.style.display = 'none';
  if (cardPreviewReturnFocus?.isConnected) cardPreviewReturnFocus.focus({preventScroll: true});
  cardPreviewReturnFocus = null;
}

function selectCardDetail(cardElement) {
  const overlay = document.getElementById('cardPreviewModal');
  const preview = document.getElementById('cardPreviewContent');
  if (!overlay || !preview || !(cardElement instanceof HTMLElement)) return;

  const cardName = cardElement.dataset.cardName || '';
  const zone = cardElement.dataset.cardZone || 'purchase';
  const isStatic = cardElement.dataset.cardStatic === 'true';
  const countText = cardElement.dataset.cardCount || null;
  const variantIndex = Number.parseInt(cardElement.dataset.cardVariantIndex || '', 10);
  const variantInfo = Number.isInteger(variantIndex) ? {variant_index: variantIndex} : null;
  if (!cardName) return;

  preview.innerHTML = renderCardFace(cardName, zone, isStatic, false, countText, variantInfo);
  overlay.setAttribute('aria-label', `${cardName} 放大檢視`);
  if (overlay.style.display !== 'flex') cardPreviewReturnFocus = document.activeElement;
  overlay.style.display = 'flex';
  overlay.focus({preventScroll: true});
}

document.addEventListener('keydown', (event) => {
  const preview = document.getElementById('cardPreviewModal');
  if (preview?.style.display === 'flex') {
    // The enlarged card has no controls. Keep Tab off the board behind it.
    if (event.key === 'Tab') {
      event.preventDefault();
      preview.focus({preventScroll: true});
    } else if (event.key === 'Escape') {
      closeCardPreview();
    }
    return;
  }
  if (factionPickerModalOpen && event.key === 'Tab') {
    const focusable = Array.from(document.querySelectorAll('#factionPicker button:not([disabled]), #factionPicker [href], #factionPicker [tabindex]:not([tabindex="-1"])'))
      .filter(element => element instanceof HTMLElement && element.offsetParent !== null);
    if (focusable.length) {
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }
  if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('.card[data-card-zone="purchase"]')) {
    event.preventDefault();
    selectCardDetail(event.target);
  }
  if (event.key === 'Escape') {
    closeEventReveal();
    if (factionPickerModalOpen) closeFactionPickerModal();
  }
});

function factionAbilityText(item) {
  if (typeof item === 'string') {
    if (item.startsWith('【展現實力】')) {
      return item
        .replace(/^【展現實力】/, '展現實力：')
        .replace('，則可獲得', '，獲得')
        .replace(/。$/, '');
    }
    return item;
  }
  const name = item?.name_override || item?.name;
  if (name === '展現實力') {
    return `${name}：${item?.trigger || ''}，${item?.effect || ''}`.replace(/，+$/, '');
  }
  return [name, item?.trigger, item?.effect].filter(Boolean).join('：');
}

function hongKongBaseOverviewItems(faction, currentBase = null) {
  if (!faction || faction.id !== 'hong_kong') return [];
  return (faction.bases || []).map(base => {
    const marker = base.name === currentBase ? '（目前根據地）' : (base.type === 'initial' ? '（初始根據地）' : '（可遷移根據地）');
    const abilities = (base.abilities || []).map(factionAbilityText).join('；') || '無特殊能力';
    return `${baseDisplayName(base.name)}${marker}：${abilities}`;
  });
}

function renderFactionDetails(factionId, selectedBaseName = null, selectedBaseGroupName = null) {
  const panel = document.getElementById('factionDetailPanel');
  const title = document.getElementById('factionDetailTitle');
  const basesEl = document.getElementById('factionDetailBases');
  const abilitiesEl = document.getElementById('factionDetailAbilities');
  const rulesEl = document.getElementById('factionDetailRules');
  const winEl = document.getElementById('factionDetailWin');
  const eraEl = document.getElementById('factionDetailEra');
  if (!panel || !title || !basesEl || !abilitiesEl || !rulesEl || !winEl || !eraEl) return;

  if (!factionId) {
    panel.style.display = 'block';
    resetFactionDetailScroll('');
    title.textContent = '選擇陣營以查看完整資訊';
    basesEl.innerHTML = '<div class="faction-detail-empty">左側選擇陣營後，這裡會顯示可用根據地。</div>';
    abilitiesEl.innerHTML = '<div class="faction-detail-empty">能力與觸發條件會完整顯示在這裡。</div>';
    rulesEl.innerHTML = '<div class="faction-detail-empty">特殊規則與限制會分開列出，方便選擇前比較。</div>';
    winEl.innerHTML = '<div class="faction-detail-empty">同時顯示該陣營的獲勝條件。</div>';
    eraEl.innerHTML = '<div class="faction-detail-empty">同時顯示該陣營的時代關卡與雙方效果。</div>';
    return;
  }

  const opt = factionOptionById(factionId);
  if (!opt) {
    panel.style.display = 'none';
    return;
  }

  const activeDetailBase = selectedBaseName;
  const activeDetailBaseGroup = selectedBaseGroupName;
  const detailSource = (activeDetailBase && opt.variant_details)
    ? (opt.variant_details[activeDetailBase] || null)
    : null;
  const detail = detailSource || opt;
  const selectedBaseData = (detail.bases || []).find(base => base?.name === activeDetailBase) || null;
  const rawAbilities = [
    ...((detail.abilities_text || detail.abilities || [])),
    ...((selectedBaseData?.abilities) || []),
  ];
  const renderFactionDetailItem = factionAbilityText;
  const abilities = rawAbilities.filter(item => !(typeof item === 'object' && item && ['setup', 'restriction'].includes(item.type)));
  const rules = [
    ...(detail.setup_effects || []),
    ...(detail.special_rules || []),
    ...(detail.restrictions || []),
    ...rawAbilities
      .filter(item => typeof item === 'object' && item && ['setup', 'restriction'].includes(item.type))
      .map(renderFactionDetailItem),
  ];
  const wins = detail.win_condition_text
    ? [detail.win_condition_text]
    : (detail.win_conditions || []).map(humanizeWinCondition);

  title.textContent = detailSource ? `${opt.name || factionDisplayName(factionId)}（${detailSource.variant || activeDetailBase}）` : factionDisplayName(factionId);
  const hkBaseOverview = hongKongBaseOverviewItems(detail, activeDetailBase);
  basesEl.innerHTML = hkBaseOverview.length
    ? `<div class="faction-detail-section-title">根據地遷移與能力</div><ul>${hkBaseOverview.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
    : activeDetailBase
      ? `<div class="faction-detail-section-title">根據地</div><ul><li>${baseDisplayName(activeDetailBase)}</li></ul>`
      : (activeDetailBaseGroup ? `<div class="faction-detail-section-title">根據地類別</div><ul><li>${baseDisplayName(activeDetailBaseGroup)}</li></ul>` : '');
  abilitiesEl.innerHTML = `<div class="faction-detail-section-title">能力</div><ul>${abilities.map(a => `<li>${renderFactionDetailItem(a)}</li>`).join('') || '<li>（暫無資料）</li>'}</ul>`;
  rulesEl.innerHTML = `<div class="faction-detail-section-title">規則</div><ul>${rules.map(r => `<li>${r}</li>`).join('') || '<li>（暫無資料）</li>'}</ul>`;
  winEl.innerHTML = `<div class="faction-detail-section-title">獲勝條件</div><ul>${wins.map(w => `<li>${escapeHtml(w)}</li>`).join('') || '<li>（暫無資料）</li>'}</ul>`;
  const eraStage = detail.era_stage || opt.era_stage || null;
  eraEl.innerHTML = eraStage
    ? `<div class="faction-detail-section-title faction-detail-era-heading">時代關卡</div>
       <article class="faction-picker-era-card">
         <div class="faction-picker-era-name">${escapeHtml(eraStage.name || '時代關卡')}</div>
         ${eraStage.summary_text ? `<div class="faction-picker-era-summary">${escapeHtml(eraStage.summary_text)}</div>` : ''}
         <div><strong>觸發條件：</strong>${escapeHtml(eraStage.trigger_text || '（暫無資料）')}</div>
         <div><strong>紅軍壓制：</strong>${escapeHtml(eraStage.success_text || '（暫無資料）')}</div>
         <div><strong>革命反撲：</strong>${escapeHtml(eraStage.fail_text || '（暫無資料）')}</div>
       </article>`
    : `<div class="faction-detail-section-title faction-detail-era-heading">時代關卡</div><div class="faction-detail-empty">此陣營沒有個人時代關卡。</div>`;
  panel.style.display = 'block';
  resetFactionDetailScroll(`${factionId}|${activeDetailBase || ''}`);
}

// 右側陣營資訊的捲動位置：陣營或根據地改變、或重新開啟選擇視窗時回到頂端；同一個選擇的重繪（例如大廳同步）保留目前位置。
function resetFactionDetailScroll(key) {
  const panel = document.getElementById('factionDetailPanel');
  if (!panel || key === factionDetailScrollKey) return;
  factionDetailScrollKey = key;
  panel.scrollTop = 0;
}

async function openFactionPickerModal() {
  if (!gameId || !playerId || leavingHome) return false;
  factionPickerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  await loadFactions();
  const lobbyRes = latestLobbyState || await refreshLobbyState();
  if (!lobbyRes || lobbyRes.error) return false;

  pendingFactionChoice = lobbyRes.factions?.[playerId] || null;
  pendingFactionBaseChoice = lobbyRes.bases?.[playerId] || null;
  pendingFactionCategory = availableFactionCategories.find(category =>
    category.options.some(option => option.id === pendingFactionChoice)
  ) || null;

  factionPickerModalOpen = true;
  factionPickerPadPhase = 'faction'; // 每次開啟都從陣營階段開始（Joy-Con）
  factionDetailScrollKey = null; // 重新開啟：右側資訊從頂端開始
  renderFactionPicker();
  const panel = document.getElementById('factionPicker');
  if (panel) {
    panel.style.display = 'flex';
    panel.setAttribute('aria-hidden', 'false');
  }
  requestAnimationFrame(() => document.getElementById('closeFactionPickerBtn')?.focus());
  return true;
}

function closeFactionPickerModal() {
  factionPickerModalOpen = false;
  pendingFactionCategory = null;
  pendingFactionChoice = null;
  pendingFactionBaseChoice = null;
  setFactionPickerPadPhase('faction');
  const panel = document.getElementById('factionPicker');
  if (panel) {
    panel.style.display = 'none';
    panel.setAttribute('aria-hidden', 'true');
  }
  if (factionPickerReturnFocus?.isConnected) factionPickerReturnFocus.focus();
  factionPickerReturnFocus = null;
}

function renderFactionPicker() {
  const panel = document.getElementById('factionPicker');
  const info = document.getElementById('factionPickerInfo');
  const list = document.getElementById('factionList');
  const variants = document.getElementById('factionVariantList');
  const bases = document.getElementById('factionBaseList');
  const confirmBar = document.getElementById('factionConfirmBar');
  const confirmBtn = document.getElementById('confirmFactionBtn');
  if (!panel || !info || !list || !variants || !bases || !confirmBar || !confirmBtn || !gameId || !playerId) return;

  const { category: activeCategory, option, towns, base, categoryRestriction, townError, hint, selection } = factionDraft(latestLobbyState);
  const activeChoice = option?.id;
  const description = activeChoice
    ? `目前陣營：${factionDisplayName(activeChoice)}${base ? `｜根據地：${baseDisplayName(base)}` : ''}` : '';
  info.textContent = [description, hint].filter(Boolean).join('｜');
  list.innerHTML = '';
  variants.innerHTML = '';
  variants.style.display = 'none';
  bases.innerHTML = '';
  bases.style.display = 'none';
  confirmBar.style.display = selection ? 'block' : 'none';
  confirmBtn.disabled = !selection || factionSubmitting;
  confirmBtn.onclick = confirmFactionChoice;
  renderFactionDetails(activeChoice, base, towns.get(base));

  availableFactionCategories.forEach(category => {
    const btn = document.createElement('button');
    const restriction = categoryRestriction(category);
    btn.className = `faction-choice-btn faction-primary-btn${activeCategory?.id === category.id ? ' active' : ''}`;
    btn.textContent = category.label;
    btn.title = restriction?.reason || '';
    btn.disabled = !!restriction;
    if (restriction?.badge) {
      const badge = document.createElement('span');
      badge.className = 'faction-status';
      badge.textContent = restriction.badge;
      btn.appendChild(badge);
    }
    btn.onclick = () => {
      pendingFactionCategory = category;
      chooseFaction(category.mode === 'direct' ? category.options[0].id : null);
    };
    list.appendChild(btn);
  });

  if (activeCategory && activeCategory.mode !== 'direct') {
    variants.style.display = 'flex';
    activeCategory.options.forEach(opt => {
      const vbtn = document.createElement('button');
      vbtn.className = `faction-choice-btn faction-variant-btn${activeChoice === opt.id ? ' active' : ''}`;
      vbtn.textContent = opt.variant || opt.name || opt.id;
      vbtn.onclick = () => chooseFaction(opt.id);
      variants.appendChild(vbtn);
    });
  }
  if (towns.size) bases.style.display = 'flex';
  for (const town of towns.keys()) {
    const bbtn = document.createElement('button');
    bbtn.className = `base-choice-btn${base === town ? ' active' : ''}`;
    bbtn.dataset.baseTown = town;
    bbtn.textContent = baseDisplayName(town);
    bbtn.title = townError(town);
    bbtn.disabled = !!bbtn.title;
    bbtn.onclick = () => {
      pendingFactionBaseChoice = town;
      renderFactionPicker();
    };
    bases.appendChild(bbtn);
  }
  if (!activeCategory && factionPickerPadPhase !== 'faction') {
    enterFactionPickerPadPhase('faction');
  } else {
    applyFactionPickerPadPhase();
  }
  if (pendingFactionCategory && !activeCategory && document.activeElement === document.body) {
    list.querySelector('button:enabled')?.focus();
  }
}

// ------------------------------------------------------------ 陣營／根據地選擇：Joy-Con 階段流程
// 陣營 →（mode≠direct 類別先選既有具體陣營）→ 根據地 → 閱讀陣營資訊 → A 最終確認。只由 controller_ui.js 的 factionPicker
// scope 呼叫，選擇一律走既有按鈕的 onclick（selectCategory／chooseFaction／選根據地／confirmFactionChoice）；
// 滑鼠／鍵盤流程不經過這裡，不改焦點也不改階段。指令表與提示文字在 controller_core.js（factionPickerCommand／factionPickerHint）。
const FACTION_PICKER_PAD_GROUPS = Object.freeze({
  faction: '#factionList .faction-choice-btn, #closeFactionPickerBtn',
  variant: '#factionVariantList .faction-choice-btn',
  base: '#factionBaseList .base-choice-btn',
  read: '#confirmFactionBtn',
});

/** 方向焦點只停在目前階段的按鈕：其他階段的按鈕標 data-controller-skip（只影響 Joy-Con 焦點集合，不影響滑鼠／鍵盤）。 */
function applyFactionPickerPadPhase() {
  const picker = document.getElementById('factionPicker');
  if (!picker) return;
  picker.dataset.padPhase = factionPickerPadPhase;
  const allowed = FACTION_PICKER_PAD_GROUPS[factionPickerPadPhase];
  picker.querySelectorAll('button').forEach(btn => {
    if (btn.matches(allowed)) btn.removeAttribute('data-controller-skip');
    else btn.setAttribute('data-controller-skip', '');
  });
}

function setFactionPickerPadPhase(phase) {
  factionPickerPadPhase = FACTION_PICKER_PAD_GROUPS[phase] ? phase : 'faction';
  applyFactionPickerPadPhase();
}

function factionPickerPadButtons(selector) {
  return Array.from(document.querySelectorAll(`#factionPicker ${selector}`))
    .filter(btn => !btn.disabled && btn.getClientRects().length > 0);
}

/** 進入某階段時的焦點：該階段已選定（active）的項目優先，其次第一個可用項目；閱讀階段＝既有確認鈕（可用時）。 */
function factionPickerPadTarget(phase, preferTown = null) {
  if (phase === 'read') return factionPickerPadButtons('#confirmFactionBtn')[0] || null;
  const selector = phase === 'faction' ? '#factionList .faction-choice-btn'
    : phase === 'variant' ? '#factionVariantList .faction-choice-btn' : '#factionBaseList .base-choice-btn';
  const buttons = factionPickerPadButtons(selector);
  return (preferTown && buttons.find(btn => btn.dataset.baseTown === preferTown))
    || buttons.find(btn => btn.classList.contains('active')) || buttons[0] || null;
}

function enterFactionPickerPadPhase(phase, preferTown = null) {
  setFactionPickerPadPhase(phase);
  const target = factionPickerPadTarget(factionPickerPadPhase, preferTown);
  const api = window.RedlineController;
  if (target && api && typeof api.focusElement === 'function') api.focusElement(target);
  if (api && typeof api.refreshHud === 'function') api.refreshHud();
}

/** 陣營（或具體陣營）已選定後：有可選根據地 → 根據地階段；沒有 → 直接閱讀（B 會回到陣營）。 */
function enterFactionPickerPadAfterFaction() {
  if (pendingFactionCategory && pendingFactionCategory.mode !== 'direct' && !pendingFactionChoice) {
    enterFactionPickerPadPhase('variant');
  } else if (factionPickerPadButtons('#factionBaseList .base-choice-btn').length) {
    enterFactionPickerPadPhase('base');
  } else {
    enterFactionPickerPadPhase('read');
  }
}

function factionPickerPadHasVariants() {
  return !!pendingFactionCategory && pendingFactionCategory.mode !== 'direct';
}

function factionPickerPadHasBase() {
  return !!document.querySelector('#factionPicker #factionBaseList .base-choice-btn');
}

/** 閱讀階段搖桿上下：只捲動右側陣營資訊面板（夾在 0～最底，不捲整頁或背景）。 */
function scrollFactionDetailByPad(step) {
  const panel = document.getElementById('factionDetailPanel');
  if (!panel) return;
  const max = Math.max(0, panel.scrollHeight - panel.clientHeight);
  const delta = Math.max(60, Math.round(panel.clientHeight * 0.4));
  panel.scrollTop = Math.min(max, Math.max(0, panel.scrollTop + step * delta));
}

async function runFactionPickerPadStep(work) {
  factionPickerPadBusy = true;
  try { await work(); } finally { factionPickerPadBusy = false; }
}

/**
 * controller_ui.js 呼叫：command＝Core.factionPickerCommand 的結果，focusedEl＝目前 Joy-Con 焦點元素。
 * 回傳 true＝已處理（含非同步進行中）；false＝交回既有 modal 流程（例如焦點在「返回作戰室」時的 A）。
 */
function runFactionPickerPadCommand(command, focusedEl) {
  if (!factionPickerModalOpen || !command) return false;
  if (factionPickerPadBusy) return command.cmd !== 'pass'; // 上一步的重繪尚未完成：不疊加輸入
  const phase = factionPickerPadPhase;
  switch (command.cmd) {
    case 'none': return true;
    case 'scroll': scrollFactionDetailByPad(command.step); return true;
    case 'pick': {
      const group = phase === 'faction' ? '#factionList .faction-choice-btn'
        : phase === 'variant' ? '#factionVariantList .faction-choice-btn'
          : phase === 'base' ? '#factionBaseList .base-choice-btn' : null;
      if (!group || !focusedEl || !focusedEl.isConnected || !focusedEl.matches(`#factionPicker ${group}`)) return false;
      if (focusedEl.disabled || typeof focusedEl.onclick !== 'function') return true;
      const handler = focusedEl.onclick;
      runFactionPickerPadStep(async () => {
        await handler.call(focusedEl);
        if (!factionPickerModalOpen) return;
        if (phase === 'base') enterFactionPickerPadPhase('read');
        else enterFactionPickerPadAfterFaction();
      });
      return true;
    }
    case 'confirm': {
      const confirmBtn = factionPickerPadButtons('#confirmFactionBtn')[0];
      if (!confirmBtn || typeof confirmBtn.onclick !== 'function') return true; // 尚不能確認（例如根據地已被選走）：不作用
      const handler = confirmBtn.onclick;
      runFactionPickerPadStep(async () => { await handler.call(confirmBtn); });
      return true;
    }
    case 'back': {
      if (phase === 'read') {
        if (!factionPickerPadHasBase()) {
          enterFactionPickerPadPhase(factionPickerPadHasVariants() ? 'variant' : 'faction');
          return true;
        }
        const town = pendingFactionBaseChoice;
        pendingFactionBaseChoice = null;
        renderFactionPicker();
        enterFactionPickerPadPhase('base', town);
        return true;
      }
      if (phase === 'base') { enterFactionPickerPadPhase(factionPickerPadHasVariants() ? 'variant' : 'faction'); return true; }
      if (phase === 'variant') { enterFactionPickerPadPhase('faction'); return true; }
      return false;
    }
    default: return false;
  }
}

window.RedlineFactionPickerPad = {
  phase: () => factionPickerPadPhase,
  run: runFactionPickerPadCommand,
  /** 提示文字所需的狀態（Core.factionPickerHint 的 opts）。 */
  hintContext: () => ({
    backTo: factionPickerPadHasVariants() ? 'variant' : 'faction',
    canConfirm: factionPickerPadButtons('#confirmFactionBtn').length > 0,
    hasBase: factionPickerPadHasBase(),
  }),
};

async function joinRoom() {
  if (enteringRoom || leavingHome) return;
  const listing = window.RedlineDirectory?.selection();
  const target = (document.getElementById('roomId')?.value || '').trim();
  lobbyTransientStatus = null;
  const roomInput = document.getElementById('roomId');
  if (roomInput) roomInput.value = target;
  syncLobbyRoomCode();
  if (!target && !listing) {
    updateLobbyStatus('請先把房間代碼貼到「建立 / 加入房間代碼」欄位，再按進入作戰室。');
    return;
  }
  const name = document.getElementById('playerName').value;
  const nameAuto = playerNameIsSystemDefault();

  if (listing) {
    const data = await window.RedlineDirectory.join(listing, name, redlineDeviceId());
    if (!data) return;
    return enterJoinedRoom(data.game_id, data, name, nameAuto, listing.room.listing_id);
  }
  const savedSession = storedRedlineSessions()[target] || null;
  const payload = {game_id: target, name, device_id: redlineDeviceId()};
  if (savedSession?.player_id && savedSession?.resume_token) {
    payload.player_id = savedSession.player_id;
    payload.resume_token = savedSession.resume_token;
  } else if (target === gameId && playerId && resumeToken) {
    payload.player_id = playerId;
    payload.resume_token = resumeToken;
  }

  let data;
  enteringRoom = true;
  try {
    const res = await fetch('/join', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload)
    });
    data = await res.json();
  } finally {
    enteringRoom = false;
  }
  if (data.error) {
    if (payload.player_id && data.error === 'Player not found in lobby') {
      removeRedlineSession(target, payload.player_id);
      updateLobbyStatus('原席位已釋出。請再按「進入作戰室」加入新席位。');
      return;
    }
    updateLobbyStatus(playerMessageZhTw(data.error));
    return;
  }

  return enterJoinedRoom(target, data, name, nameAuto);
}

async function enterJoinedRoom(target, data, name, nameAuto, listingId) {
  gameId = target;
  document.getElementById('roomId').value = target;
  syncLobbyRoomCode();
  playerId = data.player_id;
  resumeToken = data.resume_token;
  latestLobbyState = null;
  saveRedlineSession(name, nameAuto, listingId);
  markPlayerNameUsed();
  await loadFactions();
  startLobbySync();
  await openFactionPickerModal();
  updateLobbyStatus('已進入作戰室；請選擇你的陣營與根據地。');
}

async function startGame() {
  // 難度以伺服器保存的房間設定為準；/start 不帶 market_mode，只證明房主身份。
  const res = await fetch('/start', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({game_id: gameId, player_id: playerId, resume_token: resumeToken})
  });

  const data = await res.json();
  if (data.error) {
    updateLobbyStatus(playerMessageZhTw(data.error));
    await refreshLobbyState();
    return;
  }

  connect();
}

// Abstract map removed — replaced by Leaflet


function websocketUrl() {
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${protocol}://${location.host}/ws/${gameId}/${playerId}`;
}

function setSocketDebug(text) {
  const debug = document.getElementById('debugSocketState');
  if (debug) debug.textContent = text;
}

function scheduleReconnect(reason = 'closed') {
  if (!gameId || !playerId) return;
  if (wsReconnectTimer) return;
  const delay = Math.min(5000, 500 + wsReconnectAttempts * 500);
  wsReconnectAttempts += 1;
  setSocketDebug(`websocket:${reason}; reconnecting in ${delay}ms`);
  wsReconnectTimer = setTimeout(() => {
    wsReconnectTimer = null;
    connect({reconnect: true});
  }, delay);
}

function flushPendingOutboundActions() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const queued = pendingOutboundActions.splice(0, pendingOutboundActions.length);
  queued.forEach(({action, payload}) => {
    ws.send(JSON.stringify({action, ...payload}));
  });
}

function connect(options = {}) {
  window.RedlineDirectory?.stopHosting();
  stopLobbySync();
  if (!gameId || !playerId || leavingHome) return;
  clearHomeMark();
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  // 客廳輪流：本機 hot-seat 席位在第一份 state 確認行動者之前一律遮住；其他遊戲不介入。
  window.RedlineHotSeat?.onConnect?.(gameId, playerId);
  if (!options.reconnect) {
    window.RedlineTimeline.reset();
    roomActivityLog = null;
    turnContext = null;
    selectedPurchaseIndices.clear();
  }
  // Keep the seat token first; only this socket consumes room chat, not the map.
  ws = resumeToken ? new WebSocket(websocketUrl(), [resumeToken, 'redline.chat.v1']) : new WebSocket(websocketUrl());

  ws.onopen = () => {
    wsReconnectAttempts = 0;
    setSocketDebug(options.reconnect ? 'websocket:reconnected' : 'websocket:open');
    flushPendingOutboundActions();
  };

  ws.onmessage = async (event) => {
    if (event.currentTarget !== ws) return;
    const state = JSON.parse(event.data);
    if (state.type === 'chat') {
      const players = window.lastGameState?.players || [];
      const seat = players.findIndex(p => p.id === state.player_id);
      const duplicate = players.some(p => p.name === state.name && p.id !== state.player_id);
      const sender = duplicate && seat >= 0 ? `${state.name}（第 ${seat + 1} 席）` : state.name;
      window.RedlineTimeline.append('chat', sender, state.text);
      return;
    }
    window.lastGameState = state;
    observeTurn(state);
    // 客廳輪流：依伺服器權威行動者先套用交接遮罩，再 render（遮罩在畫面更新前就位）。
    window.RedlineHotSeat?.onState?.(state, gameId, playerId);
    // Follow only the main socket, not redraws or duplicate map frames.
    renderRoomActivity(state);
    if (aiPublicHoldRequestedFor !== ws && window.RedlineHotSeat?.wantsAiPublicHold?.(state)) {
      aiPublicHoldRequestedFor = ws; // 每條連線只要求一次；伺服器回的 state 會帶 public_hold: true
      sendAction('ai_public_hold', {enabled: true});
    }
    await render(state);
    syncStrategicMap(state);
  };

  ws.onclose = () => {
    ws = null;
    scheduleReconnect('closed');
  };

  ws.onerror = () => {
    setSocketDebug('websocket:error');
    if (ws) ws.close();
  };

  document.getElementById('lobby').style.display = 'none';
  const gameHud = document.getElementById('hud');
  if (gameHud) gameHud.style.display = 'flex';
  const shell = document.getElementById('gameShell');
  if (shell) shell.style.display = 'block';

  factionPickerModalOpen = false;
  const picker = document.getElementById('factionPicker');
  if (picker) {
    picker.style.display = 'none';
    picker.setAttribute('aria-hidden', 'true');
  }
  resizeStage();
  if (!stageResizeBound) {
    window.addEventListener('resize', resizeStage);
    window.addEventListener('online', () => scheduleReconnect('online'));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING)) {
        scheduleReconnect('visible');
      }
    });
    window.addEventListener('pageshow', () => {
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) scheduleReconnect('pageshow');
    });
    stageResizeBound = true;
  }

  initTabs();
}

let aiPublicHoldRequestedFor = null;

function sendAction(action, payload = {}) {
  if ((action === 'resolve_choice' || action === 'cancel_choice') && !payload.choice_id) {
    payload = {...payload, choice_id: lastGameState?.pending_choice?.choice_id};
  }
  outboundActionSequence += 1;
  setSocketDebug(`sendAction:${action}:readyState=${ws ? ws.readyState : 'null'}`);
  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    pendingOutboundActions.push({action, payload});
    connect({reconnect: true});
    return;
  }
  if (ws.readyState === WebSocket.CONNECTING) {
    pendingOutboundActions.push({action, payload});
    return;
  }
  ws.send(JSON.stringify({action, ...payload}));
}

function purchaseSelectionDetails(state = window.lastGameState || {}) {
  // Set iteration preserves the order in which the player selected cards.  The
  // server applies the same submitted order when sharing propaganda in a batch.
  const indices = [...selectedPurchaseIndices]
    .filter(index => Number.isInteger(index) && index >= 0 && index < (state.purchase_area || []).length
      && !state.purchase_area_restrictions?.[index]);
  const me = (state.players || []).find(player => player.id === playerId) || null;
  const policy = state.purchase_payment_policy || {};
  const flexible = policy.active === true
    && policy.type === 'propaganda_then_money_shortfall'
    && policy.allocation_scope === 'batch';
  const cards = indices.map(index => {
    const cost = state.purchase_area_costs?.[index] || state.purchase_area_payments?.[index] || {money: 0, propaganda: 0};
    return {
      index,
      name: state.purchase_area[index],
      zone: index < 6 ? '常設購買區' : '隨機購買區',
      eligibleForFlexiblePayment: flexible && Number(cost[policy.eligible_cost] || 0) > 0,
      money: Number(cost.money || 0),
      propaganda: Number(cost.propaganda || 0),
    };
  });

  if (flexible && me) {
    const fixedPropaganda = cards.reduce(
      (sum, card) => sum + (card.eligibleForFlexiblePayment ? 0 : card.propaganda),
      0,
    );
    let remainingPropaganda = Math.max(0, Number(me.resources?.propaganda || 0) - fixedPropaganda);
    cards.forEach(card => {
      if (!card.eligibleForFlexiblePayment) return;
      const propagandaPayment = Math.min(remainingPropaganda, card.propaganda);
      const moneyShortfall = card.propaganda - propagandaPayment;
      card.propaganda = propagandaPayment;
      card.money += moneyShortfall;
      remainingPropaganda -= propagandaPayment;
    });
  }

  const total = cards.reduce((sum, card) => ({
    money: sum.money + card.money,
    propaganda: sum.propaganda + card.propaganda,
  }), {money: 0, propaganda: 0});
  const affordable = !!me
    && Number(me.resources?.money || 0) >= total.money
    && Number(me.resources?.propaganda || 0) >= total.propaganda;
  return {indices, cards, total, me, affordable};
}

function purchaseCostText(cost, compact = false) {
  const parts = [];
  const gap = compact ? '' : ' ';
  if (Number(cost.money || 0) > 0) parts.push(`${cost.money}${gap}資金`);
  if (Number(cost.propaganda || 0) > 0) parts.push(`${cost.propaganda}${gap}宣傳`);
  return parts.length ? parts.join(compact ? ' ' : ' ＋ ') : '免費';
}

// Only the game socket records receipts. The map can forward the same snapshot.
let turnContext = null;

function observeTurn(state) {
  const me = state.players?.find(player => player.id === playerId);
  if (!me || !isMyTurnState(state) || state.game_phase !== 'main') {
    turnContext = null;
    return;
  }
  const key = JSON.stringify([gameId, playerId, state.turn]);
  if (turnContext?.key !== key) {
    turnContext = {key, initialCards: null, acted: false, receipts: []};
  }
  const result = state.last_action_result;
  if (result?.purchased_cards?.length && result.payment && !state.error) {
    const names = result.purchased_cards.join('、');
    turnContext.receipts.push(`${names}｜${purchaseCostText(result.payment)} → 棄牌堆`);
  }
  // A reload can start on a provisional hand. Establish the baseline only after the choice settles.
  if (state.pending_choice) return;
  // A draw can replace a played card with one of the same name. Purchases still in
  // the discard pile also count after reload, when the local receipt is gone.
  const cards = JSON.stringify([me.hand, me.deck_count, me.discard_count]);
  turnContext.initialCards ??= cards;
  if (cards !== turnContext.initialCards || state.topdeck_candidates_count
    || state.faction_action_used || state.red_army_action_count || turnContext.receipts.length) {
    turnContext.acted = true;
  }
}

function showPurchaseReceipts() {
  if (!turnContext?.receipts.length || window.lastGameState?.pending_choice) return;
  showActionMessageModal('本回合購買明細',
    turnContext.receipts.join('\n') + '\n新牌先進棄牌堆，通常要洗回牌庫後才有機會抽到。',
    { receipt: true });
}

function purchaseShortfall(cost, me) {
  const money = cost.money - (me?.resources?.money || 0);
  const propaganda = cost.propaganda - (me?.resources?.propaganda || 0);
  return [money > 0 && `${money}資金`, propaganda > 0 && `${propaganda}宣傳`].filter(Boolean).join('、');
}

function turnEndWarnings() {
  const state = window.lastGameState;
  if (!state || !isMyTurnState(state) || state.turn_phase !== 'action') return [];
  const {cards, me} = purchaseSelectionDetails(state);
  const {money, propaganda} = me.resources;
  const lines = [];
  if (cards.length) lines.push(`尚未購買：${cards.map(card => card.name).join('、')}。結束後會取消勾選。`);
  const unused = [money && `資金 ${money}`, propaganda && `宣傳 ${propaganda}`, me.moves_left && `移動 ${me.moves_left}`];
  if (unused.some(Boolean)) lines.push(`結束後將清空：${unused.filter(Boolean).join('、')}。`);
  if (state.pending_topdeck_uses && state.topdeck_candidates_count) lines.push('本回合仍可使用卡牌置頂。');
  if (!turnContext?.acted && me.hand?.length) lines.push(`還有 ${me.hand.length} 張手牌，可先出牌。`);
  if (lines.length) lines.push('未打出的手牌會保留，不足 5 張時會從牌庫補牌。');
  return lines;
}

function requestTurnAdvance() {
  if (!window.RedlineTurnConfirm.required()) sendAction('advance');
}

// Selection can include underfunded cards, but the hint only suggests a card
// the player could pay for on its own. Use the same payment as the market.
function marketOffer(state, index, me) {
  const name = state.purchase_area[index];
  const staticSupply = index < 6 ? liveStaticSupplyForCard(state, name) : null;
  const restriction = state.purchase_area_restrictions?.[index];
  const payment = state.purchase_area_payments?.[index] || state.purchase_area_costs?.[index];
  const effectOnly = name === '分神' || name === '內鬥';
  let blocked = '';
  if (effectOnly) blocked = '不可買 · 效果限定';
  else if (index < 6 && !(staticSupply > 0)) blocked = '已售完';
  else if (restriction) blocked = `不可買 · ${restriction.split('：')[0]}`;
  const shortfall = payment ? purchaseShortfall(payment, me) : '';
  return {name, staticSupply, restriction, effectOnly, blocked, payment, shortfall};
}

function actionHint(state, selection) {
  const {me, cards, affordable, total} = selection;
  const hasHand = me?.hand?.length;
  if (cards.length) {
    if (affordable) return '資源足夠，按「購買」查看明細。';
    return `還差 ${purchaseShortfall(total, me)}，${hasHand ? '可出牌或調整選擇' : '請調整選擇'}。`;
  }
  if (state.pending_topdeck_uses && state.topdeck_candidates_count) return '可按「卡牌置頂」選擇剛買的牌。';
  if (me?.moves_left && Object.keys(state.map?.legal_organization_moves || {}).length) {
    return '還有移動點，可到戰略地圖遷移組織。';
  }
  const available = (state.purchase_area || [])
    .map((_, index) => marketOffer(state, index, me))
    .filter(offer => !offer.blocked && offer.payment && !offer.shortfall);
  if (available.length) {
    const {name, payment} = available[0];
    const example = available.length > 1 ? '可選購綠色標示的牌，例如' : '可買';
    return `${example}「${name}」（${purchaseCostText(payment)}）。`
      + (hasHand ? '也可繼續出牌。' : '結束行動會清空剩餘資源。');
  }
  if (me?.resources?.money || me?.resources?.propaganda) {
    return '目前沒有可買的牌。結束行動會清空剩餘資源。';
  }
  if (!hasHand) return '手牌已用完，確認其他行動後可結束行動。';
  return turnContext?.acted ? '可繼續出牌，或按「結束行動」。' : '輪到你：先看手牌，選擇資源或行動。';
}

function inPurchasePhase(state) {
  // Hong Kong relocation can leave an active game in the 'end' phase.
  const phase = String(state.turn_phase || '').toLowerCase();
  return state.game_phase === 'main' && (phase === 'action' || phase === 'end');
}

function updatePurchaseSelectionControls(state = window.lastGameState || {}) {
  const controls = document.getElementById('purchaseSelectionControls');
  const summary = document.getElementById('purchaseSelectionSummary');
  const clearBtn = document.getElementById('clearPurchaseSelectionBtn');
  const buyBtn = document.getElementById('openPurchaseConfirmBtn');
  if (!controls || !summary || !clearBtn || !buyBtn) return;
  const isPurchaseTurn = inPurchasePhase(state) && isMyTurnState(state);
  controls.style.display = isPurchaseTurn ? 'flex' : 'none';
  if (!isPurchaseTurn) {
    buyBtn.disabled = true;
    summary.textContent = '';
    selectedPurchaseIndices.clear();
    closePurchaseConfirmModal();
    return;
  }
  const selection = purchaseSelectionDetails(state);
  const shortfall = purchaseShortfall(selection.total, selection.me);
  const receipt = document.getElementById('purchaseReceipt');
  const latest = turnContext?.receipts.at(-1);
  receipt.hidden = !latest;
  receipt.disabled = !!state.pending_choice;
  receipt.title = receipt.disabled ? '目前的選擇結束後可查看收據' : '';
  receipt.textContent = latest ? `收據 ${turnContext.receipts.length} ›` : '';
  summary.textContent = selection.cards.length
    ? `已選 ${selection.cards.length} 張｜合計 ${purchaseCostText(selection.total)}｜${shortfall ? '還差 ' + shortfall : '可以購買'}`
    : latest ? `已購買：${latest}` : '';
  summary.title = summary.textContent;
  if (state.turn_phase === 'action' && !pendingChoiceWaitText(state)) {
    setPhaseActionMeta(actionHint(state, selection));
  }
  buyBtn.classList.toggle('purchase-blocked', !!shortfall);
  clearBtn.disabled = selection.cards.length === 0;
  buyBtn.disabled = selection.cards.length === 0 || !selection.affordable;
  buyBtn.textContent = '購買';
  buyBtn.title = shortfall ? `還差 ${shortfall}` : '';
}

function setPurchaseSelected(button, selected) {
  const card = button.closest('.purchase-card-item').querySelector('.card');
  card.classList.toggle('purchase-card-selected', selected);
  button.classList.toggle('is-selected', selected);
  button.setAttribute('aria-pressed', String(selected));
  const label = selected ? '✓ 已選' : button.dataset.offer;
  button.querySelector('.purchase-card-select-label').textContent = label;
  button.setAttribute('aria-label', `${selected ? '已選，再按取消' : label}：${card.dataset.cardName}`);
}

function togglePurchaseSelection(event, index) {
  event.stopPropagation();
  const button = event.currentTarget;
  if (!(button instanceof HTMLButtonElement) || button.disabled) return;
  const selected = !selectedPurchaseIndices.has(index);
  if (selected) selectedPurchaseIndices.add(index);
  else selectedPurchaseIndices.delete(index);
  setPurchaseSelected(button, selected);
  updatePurchaseSelectionControls();
}

function clearPurchaseSelection() {
  selectedPurchaseIndices.clear();
  document.querySelectorAll('.purchase-card-select-button.is-selected').forEach(button => setPurchaseSelected(button, false));
  updatePurchaseSelectionControls();
}

function openPurchaseConfirmModal() {
  const overlay = document.getElementById('purchaseConfirmModal');
  const cardsEl = document.getElementById('purchaseConfirmCards');
  const totalEl = document.getElementById('purchaseConfirmTotal');
  const warningEl = document.getElementById('purchaseConfirmWarning');
  const confirmBtn = document.getElementById('confirmPurchaseBtn');
  if (!overlay || !cardsEl || !totalEl || !warningEl || !confirmBtn) return;
  const selection = purchaseSelectionDetails();
  if (!selection.cards.length) return;
  cardsEl.innerHTML = selection.cards.map(card => `
    <div class="purchase-confirm-card-row">
      <div><strong>${escapeHtml(card.name)}</strong><span>${escapeHtml(card.zone)}</span></div>
      <div class="purchase-confirm-card-cost">${escapeHtml(purchaseCostText(card))}</div>
    </div>`).join('');
  totalEl.textContent = `共 ${selection.cards.length} 張｜合計 ${purchaseCostText(selection.total)}`;
  warningEl.style.display = selection.affordable ? 'none' : 'block';
  warningEl.textContent = selection.affordable ? '' : '資源不足，請取消後調整勾選的卡牌。';
  confirmBtn.disabled = !selection.affordable;
  overlay.style.display = 'flex';
}

function closePurchaseConfirmModal() {
  const overlay = document.getElementById('purchaseConfirmModal');
  if (overlay) overlay.style.display = 'none';
}

function confirmSelectedPurchase() {
  const selection = purchaseSelectionDetails();
  if (!selection.cards.length || !selection.affordable) return;
  closePurchaseConfirmModal();
  clearPurchaseSelection();
  sendAction('buy_cards', {indices: selection.indices});
}

function openDivideTargetSelection(players, onConfirm) {
  const overlay = document.getElementById('factionActionModal');
  const title = document.getElementById('factionActionModalTitle');
  const desc = document.getElementById('factionActionModalDesc');
  const choices = document.getElementById('factionActionModalChoices');
  const hint = document.getElementById('factionActionModalRewardHint');
  const closeBtn = document.getElementById('closeFactionActionModal');
  const oddBtn = document.getElementById('guessOddBtn');
  const evenBtn = document.getElementById('guessEvenBtn');
  if (!overlay || !title || !desc || !choices || !hint || !closeBtn || !players.length) return false;
  if (players.length === 1) {
    onConfirm([players[0].id]);
    return true;
  }
  const maxTargets = Math.min(3, players.length);
  const selectedIds = new Set();
  title.textContent = '離間';
  desc.textContent = `離間：選擇 1 至 ${maxTargets} 位其他玩家`;
  choices.innerHTML = '';
  choices.classList.remove('red-army-action-choices');
  choices.classList.add('divide-target-choices');
  if (oddBtn) oddBtn.style.display = 'none';
  if (evenBtn) evenBtn.style.display = 'none';
  const confirmBtn = document.createElement('button');
  confirmBtn.className = 'modal-choice-btn divide-target-confirm';
  confirmBtn.type = 'button';
  confirmBtn.disabled = true;
  const refreshSelection = () => {
    confirmBtn.disabled = selectedIds.size === 0;
    confirmBtn.textContent = `確認選擇（${selectedIds.size}／${maxTargets}）`;
    hint.textContent = `每位被選擇的玩家棄牌堆各放入 1 張內鬥。已選 ${selectedIds.size}／${maxTargets} 位。`;
  };
  players.forEach((p) => {
    const btn = document.createElement('button');
    btn.className = 'modal-choice-btn divide-target-choice';
    btn.type = 'button';
    btn.textContent = p.name;
    btn.setAttribute('aria-pressed', 'false');
    btn.onclick = () => {
      if (selectedIds.has(p.id)) {
        selectedIds.delete(p.id);
        btn.classList.remove('divide-target-selected');
        btn.setAttribute('aria-pressed', 'false');
      } else if (selectedIds.size < maxTargets) {
        selectedIds.add(p.id);
        btn.classList.add('divide-target-selected');
        btn.setAttribute('aria-pressed', 'true');
      }
      refreshSelection();
    };
    choices.appendChild(btn);
  });
  confirmBtn.onclick = () => {
    if (!selectedIds.size) return;
    onConfirm([...selectedIds]);
    closeFactionActionModal();
  };
  choices.appendChild(confirmBtn);
  refreshSelection();
  closeBtn.onclick = closeFactionActionModal;
  overlay.style.display = 'flex';
  return true;
}

function openCardTargetModal(index, cardName, targetLabel) {
  const state = window.lastGameState || {};
  const players = (state.players || []).filter(p => p.id !== playerId);
  const overlay = document.getElementById('factionActionModal');
  const title = document.getElementById('factionActionModalTitle');
  const desc = document.getElementById('factionActionModalDesc');
  const choices = document.getElementById('factionActionModalChoices');
  const hint = document.getElementById('factionActionModalRewardHint');
  const closeBtn = document.getElementById('closeFactionActionModal');
  const oddBtn = document.getElementById('guessOddBtn');
  const evenBtn = document.getElementById('guessEvenBtn');
  if (!overlay || !title || !desc || !choices || !hint || !closeBtn) return false;

  const actionPayload = {index, mode: 'action'};
  if (cardName === '離間') {
    return openDivideTargetSelection(
      players,
      targetPlayerIds => sendAction('play_card', {...actionPayload, target_player_ids: targetPlayerIds}),
    );
  }
  const requiresRange = new Set(['武裝者', '武裝小隊', '武裝集團', '派遣間諜', '內應間諜']);
  if (players.length === 1) {
    sendAction('play_card', {...actionPayload, target_player_id: players[0].id});
    return true;
  }

  title.textContent = cardName;
  desc.textContent = `${cardName}：請選擇${targetLabel}`;
  if (cardName === '走漏風聲') {
    hint.textContent = '目標玩家會棄掉牌庫頂牌；若該牌購買費用為 1 點以上，從常設購買區移動 1 張內鬥到該玩家棄牌堆。';
  } else if (cardName === '模仿戰術') {
    hint.textContent = '目標玩家會展示牌庫頂牌；本回合你可以使用該牌，使用後會放回該玩家的牌庫頂。';
  } else if (cardName === '合作談判') {
    hint.textContent = '指定的玩家會與你各抽 1 張牌。';
  } else if (requiresRange.has(cardName)) {
    hint.textContent = cardName.startsWith('武裝')
      ? '必須指定有組織位在己方組織 1 格內的其他玩家。'
      : '必須指定有組織位在己方組織 1 格內的其他玩家，並對其組織發動間諜效果。';
  } else {
    hint.textContent = '請選擇目標玩家。';
  }
  choices.innerHTML = '';
  choices.classList.remove('divide-target-choices');
  if (oddBtn) oddBtn.style.display = 'none';
  if (evenBtn) evenBtn.style.display = 'none';

  players.forEach((p) => {
    const btn = document.createElement('button');
    btn.className = 'modal-choice-btn';
    btn.type = 'button';
    btn.textContent = p.name;
    btn.onclick = () => {
      sendAction('play_card', {...actionPayload, target_player_id: p.id});
      overlay.style.display = 'none';
    };
    choices.appendChild(btn);
  });
  closeBtn.onclick = () => { overlay.style.display = 'none'; };
  overlay.style.display = 'flex';
  return true;
}

function turnPlayerId(state) {
  return window.RedlineHotSeatCore.currentPlayer(state)?.id;
}

function isMyTurnState(state = window.lastGameState) {
  return !!playerId && turnPlayerId(state) === playerId;
}

function isSatisfiedStaleEventBuildChoice(state = window.lastGameState) {
  const choice = state?.pending_choice || null;
  if (!choice || choice.choice_key !== 'event_build_organization') return false;
  const owner = (state.players || []).find(p => p.id === choice.player_id) || null;
  if (!owner) return false;
  return (choice.towns || []).some(entry => {
    const town = entry?.town;
    return !!(town && Number(owner.orgs?.[town] || 0) > 0);
  });
}

function pendingChoiceWaitText(state = window.lastGameState) {
  const me = (state?.players || []).find(p => p.id === playerId) || null;
  if (state?.hk_free_base_relocation) {
    const hongKongPlayer = (state.players || []).find(p => p.faction === 'hong_kong') || null;
    if (me && hongKongPlayer && me.id === hongKongPlayer.id) {
      return '請先決定香港根據地要遷移至何處，或選擇留在目前根據地。';
    }
    return `等待 ${hongKongPlayer?.name || '香港玩家'} 決定是否遷移根據地。`;
  }
  const choice = state?.pending_choice || null;
  if (!choice) return '';
  if (isSatisfiedStaleEventBuildChoice(state)) return '';
  const targetName = choice.player_name || (state.players || []).find(p => p.id === choice.player_id)?.name || '指定玩家';
  const localizedPrompt = playerMessageZhTw(choice.prompt, '');
  if (choice.type === 'reaction_choice') {
    const cardName = choice.played_card_name || '這張牌';
    if (me && choice.player_id === me.id) return `${localizedPrompt || `是否要取消 ${cardName}？`}（請選擇「不取消」或使用取消牌）`;
    return `等待 ${targetName} 回應是否取消 ${cardName}；若 10 秒內未回應，系統會自動視同不取消。`;
  }
  if (me && choice.player_id === me.id) return localizedPrompt || '請先處理目前待選擇效果。';
  return `等待 ${targetName} 處理待選擇效果。`;
}

function bindHandCardActionButtons(container) {
  if (!container) return;
  container.querySelectorAll('.hand-card-action-btn').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const mode = btn.dataset.cardMode || '';
      const index = Number.parseInt(btn.dataset.cardIndex || '', 10);
      const cardName = btn.dataset.cardName || '';
      if (Number.isNaN(index) || !cardName || !mode) return;
      playHandCard(index, cardName, mode);
    });
  });
}

function recordSupportCardPlayAttempt(cardName, mode, state = window.lastGameState || {}) {
  if (mode !== 'action' || !/奧援/.test(cardName || '')) return;
  supportCardPlayAttemptSequence += 1;
  latestSupportCardPlayAttempt = {
    sequence: supportCardPlayAttemptSequence,
    cardName,
    gameId,
    playerId,
    turn: state.turn_number ?? state.turn ?? null,
    currentPlayer: turnPlayerId(state),
  };
}

function playHandCard(index, card, mode) {
  if (!isMyTurnState()) return;
  const state = window.lastGameState || {};
  const phase = String(state.turn_phase || '').toLowerCase();
  const me = (state.players || []).find(p => p.id === playerId) || null;
  const cardName = typeof card === 'string' ? card : (card?.name || card?.title || '');
  const isRedSupportPrepAction = phase === 'event' && mode === 'action' && cardName === '紅軍奧援' && me?.faction === 'red_army';
  if (phase !== 'action' && !isRedSupportPrepAction) {
    const message = phase === 'end'
      ? '行動階段已結束，不能再打出手牌。'
      : cardName === '紅軍奧援' && mode === 'resource'
        ? '事件結算中可先發動紅軍奧援的「行動」，資源需等行動階段。'
        : '目前不能打出一般手牌；請先處理事件結算或等待行動階段。';
    showActionMessageModal('無法打出手牌', message);
    return;
  }
  const canQueueMapCard = !!(
    state.pending_choice
    && me
    && state.pending_choice.player_id === me.id
    && ['build_organization', 'dissolve_organization'].includes(state.pending_choice.interaction_kind)
    && (state.pending_choice.queueable_card_names || []).includes(cardName)
    && mode === 'action'
  );
  if (state.pending_choice && me && state.pending_choice.player_id === me.id && !canQueueMapCard) {
    showPendingChoiceReminderModal(state);
    return;
  }
  const payload = {index, mode};
  // 模仿戰術 selects its target on the server (which filters out players with an empty deck
  // and always opens a choice, even against a single opponent), so it is intentionally not
  // in this frontend auto-target set.
  const playerTargetCards = new Set(['離間', '合作談判', '走漏風聲', '武裝者', '武裝小隊', '武裝集團', '派遣間諜', '內應間諜']);
  if (mode === 'action' && playerTargetCards.has(cardName)) {
    const labelMap = {
      '合作談判': '抽牌對象',
      '離間': '內鬥放置對象',
      '走漏風聲': '棄牌庫頂牌對象',
      '武裝者': '攻擊對象',
      '武裝小隊': '攻擊對象',
      '武裝集團': '攻擊對象',
      '派遣間諜': '滲透對象',
      '內應間諜': '滲透對象',
    };
    if (openCardTargetModal(index, cardName, labelMap[cardName] || '目標玩家')) return;
  }
  recordSupportCardPlayAttempt(cardName, mode, state);
  sendAction('play_card', payload);
}

window.addEventListener('DOMContentLoaded', resizeStage);
resizeStage();

function closeFactionActionModal() {
  activeFactionActionModal = null;
  const overlay = document.getElementById('factionActionModal');
  const choices = document.getElementById('factionActionModalChoices');
  if (choices) choices.classList.remove('divide-target-choices', 'red-army-action-choices');
  if (overlay) overlay.style.display = 'none';
}

function openRedArmyAbilityModal(state = window.lastGameState || {}) {
  const overlay = document.getElementById('factionActionModal');
  const title = document.getElementById('factionActionModalTitle');
  const desc = document.getElementById('factionActionModalDesc');
  const choices = document.getElementById('factionActionModalChoices');
  const hint = document.getElementById('factionActionModalRewardHint');
  const closeBtn = document.getElementById('closeFactionActionModal');
  const oddBtn = document.getElementById('guessOddBtn');
  const evenBtn = document.getElementById('guessEvenBtn');
  if (!overlay || !title || !desc || !choices || !hint || !closeBtn) return false;

  const usedCount = Number(state.red_army_action_count || 0);
  const limitCount = Number(state.red_army_action_limit || 0);
  const usedUp = limitCount > 0 && usedCount >= limitCount;
  const pendingChoice = state.pending_choice || null;
  const me = (state.players || []).find(p => p.id === playerId) || null;
  const hasMyPendingChoice = !!(pendingChoice && me && pendingChoice.player_id === me.id);
  const phase = String(state.turn_phase || '').toLowerCase();
  const beforeOrDuringPurchase = phase === 'event' || phase === 'action';

  activeFactionActionModal = 'red_army';
  overlay.style.display = 'flex';
  title.textContent = '紅軍能力';
  desc.textContent = usedUp
    ? '本回合紅軍能力已達發動上限。'
    : `紅軍可在開始行動階段之前自行選擇何時發動；本回合已用 ${usedCount}/${limitCount} 次。`;
  choices.innerHTML = '';
  choices.classList.remove('divide-target-choices');
  choices.classList.add('red-army-action-choices');
  if (oddBtn) oddBtn.style.display = 'none';
  if (evenBtn) evenBtn.style.display = 'none';
  closeBtn.onclick = closeFactionActionModal;

  const helpHtml = `
    <div>政工部／國安部如需目標，會重用既有選擇彈窗與地圖高亮。</div>
    <ul class="red-army-action-help-list">
      <li><strong>統戰部：</strong>抽 1 張牌。</li>
      <li><strong>政工部：</strong>選擇 1 名非紅軍玩家，將 1 張內鬥放到其牌庫頂；同一目標每回合限 1 次。</li>
      <li><strong>國安部：</strong>選擇其他玩家在紅軍組織 1 格內的 1 個牆內組織瓦解；同一目標每回合限 1 次。</li>
      <li><strong>中紀委：</strong>可棄掉任意張手牌，然後抽等量的牌。</li>
    </ul>`;
  if (hasMyPendingChoice) {
    hint.textContent = '請先處理目前的待選擇效果。';
    return true;
  }
  if (!beforeOrDuringPurchase) {
    hint.textContent = '紅軍能力需在事件／購買前流程中發動。';
    return true;
  }
  hint.innerHTML = helpHtml;
  if (usedUp) return true;

  [
    ['統戰部', '抽 1 張牌。'],
    ['政工部', '選擇 1 名非紅軍玩家，將 1 張內鬥放到其牌庫頂；同一目標每回合限 1 次。'],
    ['國安部', '選擇其他玩家在紅軍組織 1 格內的 1 個牆內組織瓦解；同一目標每回合限 1 次。'],
    ['中紀委', '可棄掉任意張手牌，然後抽等量的牌。'],
  ].forEach(([name, helper]) => {
    const btn = document.createElement('button');
    btn.className = 'modal-choice-btn';
    btn.type = 'button';
    btn.textContent = `發動 ${name}`;
    btn.title = helper;
    btn.onclick = () => {
      sendAction('faction_action', { name });
      closeFactionActionModal();
    };
    choices.appendChild(btn);
  });
  return true;
}

function closeEraAchievementModal() {
  const overlay = document.getElementById('eraAchievementModal');
  if (overlay) overlay.style.display = 'none';
}

function closeChoiceModal(preserveMapHighlight = false) {
  activeChoiceModal = null;
  if (!preserveMapHighlight) {
    syncChoiceModalMapHighlight(null);
  }
  const overlay = document.getElementById('choiceModal');
  if (overlay) {
    overlay.classList.remove('choice-modal-map-context');
    overlay.style.display = 'none';
  }
}

function syncChoiceModalMapHighlight(payload) {
  lastSupportChoiceMapHighlightPayload = payload || null;
  const frame = document.getElementById('strategicMapFrame');
  if (!frame || !frame.contentWindow) return;
  try {
    frame.contentWindow.postMessage({
      type: 'redline-choice-highlight',
      payload: lastSupportChoiceMapHighlightPayload,
    }, window.location.origin);
  } catch (err) {
    console.warn('Failed to sync choice highlight to map', err);
  }
}

function syncPlayerErrorToStrategicMap(message) {
  const frame = document.getElementById('strategicMapFrame');
  if (!frame || !frame.contentWindow || !message) return;
  try {
    frame.contentWindow.postMessage({
      type: 'redline-player-error',
      message: playerMessageZhTw(message),
    }, window.location.origin);
  } catch (err) {
    console.warn('Failed to sync player error to map', err);
  }
}

window.addEventListener('message', (event) => {
  if (event.origin !== window.location.origin) return;
  const data = event.data || {};
  if (data.type !== 'redline-map-state' || !data.state) return;
  window.lastGameState = data.state;
  render(data.state).catch(err => console.warn('Failed to render synced map state', err));
});

function eventBuildChoiceMapPayload(choice, sourceName = '', resolvedTitle = '') {
  const isStandardBuildChoice = choice?.interaction_kind === 'build_organization'
    || ['event_build_organization', 'era_red_build_near_target', 'card_build_organization'].includes(choice?.choice_key);
  const isOrientSupportBuildChoice = choice?.choice_key === 'support_interaction'
    && choice?.step === 'town'
    && (choice?.source_name || sourceName) === '東洋奧援';
  if (!choice || (!isStandardBuildChoice && !isOrientSupportBuildChoice)) return null;
  const towns = (choice.towns || []).filter(entry => entry?.town);
  if (!towns.length) return null;
  return {
    mode: 'support-targets',
    actionKind: 'build',
    choiceId: choice.choice_id,
    remainingBuilds: Math.max(1, Number(choice.remaining_builds || 1)),
    choiceKey: choice.choice_key,
    region: choice.region || '',
    sourceName: sourceName || choice.source_name || resolvedTitle || '建立組織',
    prompt: playerMessageZhTw(choice.prompt, '') || '事件卡效果：請在戰略地圖選擇可建立組織的城鎮。',
    towns: towns.map((entry, index) => ({
      town: entry.town,
      label: entry.label || entry.town,
      index,
    })),
  };
}

function renderBusinessNetworkResult(state) {
  const choice = state?.pending_choice || null;
  const result = state?.last_action_result || null;

  if (choice?.choice_key === 'use_purchase_area_card') {
    const sourceName = choice?.source_name || '企業人脈';
    const cards = choice.cards || [];
    const countText = `${cards.length} 張可選`;
    return {
      type: 'pending',
      message: `${sourceName}：請從購買區選 1 張牌借用`,
      html: `
        <div class="business-network-result business-network-result-pending">
          <div class="business-network-result-title">企業人脈待選中</div>
          <div class="business-network-result-body">目前正在選擇購買區牌，${countText}。</div>
        </div>
      `,
    };
  }

  if (typeof result?.chosen_card === 'string' && result.chosen_card && Number.isInteger(result.purchase_index)) {
    const chosenCard = result?.chosen_card || '未知卡牌';
    const purchaseIndex = result.purchase_index;
    const slotText = result.zone_label || '購買區';
    const message = `企業人脈：已借用 ${chosenCard}（${slotText}）`;
    const resultKey = JSON.stringify({ chosenCard, purchaseIndex, slotText });
    if (lastBusinessNetworkResultKey !== resultKey) {
      lastBusinessNetworkResultKey = resultKey;
      showActionMessageModal('企業人脈結果', message);
    }
    return {
      type: 'resolved',
      message,
      html: `
        <div class="business-network-result business-network-result-resolved">
          <div class="business-network-result-title">企業人脈已完成</div>
          <div class="business-network-result-body">已從 <strong>${escapeHtml(slotText)}</strong> 借用 <strong>${escapeHtml(chosenCard)}</strong>，並視同打出。</div>
        </div>
      `,
    };
  }

  lastBusinessNetworkResultKey = null;
  return { type: 'idle', message: '', html: '' };
}

function renderBusinessNetworkModalHeader(state) {
  const choice = state?.pending_choice || null;
  if (choice?.choice_key !== 'use_purchase_area_card') return null;
  const cards = choice.cards || [];
  return {
    title: '企業人脈｜借用購買區卡牌',
    desc: `請從購買區正面朝上的牌中選 1 張借用。本次共有 ${cards.length} 張可借用。`,
    helperHtml: `
      <div class="business-network-modal-helper">
        <div class="business-network-modal-helper-title">操作提示</div>
        <div class="business-network-modal-helper-body">你選到的牌會直接視同打出；下方每張候選牌都會標示其購買區槽位與「可借用」。</div>
      </div>
    `,
  };
}

function renderChoiceModal(state) {
  const overlay = document.getElementById('choiceModal');
  const title = document.getElementById('choiceModalTitle');
  const desc = document.getElementById('choiceModalDesc');
  const mapHint = document.getElementById('choiceModalMapHint');
  const cards = document.getElementById('choiceModalCards');
  const closeBtn = document.getElementById('closeChoiceModal');
  if (!overlay || !title || !desc || !mapHint || !cards || !closeBtn) return;

  const choice = state.pending_choice || null;
  // A peer's reaction can immediately become our timed counter-reaction.
  if (choice && document.querySelector('#unavailableActionModal[data-receipt]')) {
    closeUnavailableActionModal();
  }
  const me = (state.players || []).find(p => p.id === playerId) || null;
  const isMine = !!(choice && me && choice.player_id === me.id);
  if (!choice || !isMine) {
    overlay.style.display = 'none';
    overlay.classList.remove('choice-modal-map-context');
    mapHint.style.display = 'none';
    mapHint.textContent = '';
    cards.innerHTML = '';
    activeChoiceModal = null;
    syncChoiceModalMapHighlight(null);
    return;
  }

  const choiceType = choice.type;
  const choiceKey = choice.choice_key || '';
  const rawSourceName = choice.source_name || choiceKey || '';
  const sourceName = playerMessageZhTw(rawSourceName, '卡牌效果');

  const isMapBuildChoice = choice.interaction_kind === 'build_organization'
    || ['event_build_organization', 'era_red_build_near_target', 'card_build_organization'].includes(choiceKey)
    || (choiceKey === 'support_interaction' && choice.step === 'town' && sourceName === '東洋奧援');
  if (isMapBuildChoice && (choiceType === 'town_choice' || choice.step === 'town')) {
    const payload = eventBuildChoiceMapPayload(choice, sourceName, sourceName);
    overlay.style.display = 'none';
    overlay.classList.remove('choice-modal-map-context');
    mapHint.style.display = 'none';
    mapHint.textContent = '';
    cards.innerHTML = '';
    activeChoiceModal = null;
    if (payload) {
      lastSupportChoiceMapHighlightPayload = payload;
      const shouldKeepCollectingBuildCards = (choice.queueable_card_names || []).length > 0;
      if (shouldKeepCollectingBuildCards) {
        syncChoiceModalMapHighlight(payload);
      } else {
        setActiveGameView('map')
          .then(() => syncChoiceModalMapHighlight(payload))
          .catch(err => console.warn('Failed to focus strategic map for event build choice', err));
      }
    } else {
      syncChoiceModalMapHighlight(null);
    }
    return;
  }

  // 瓦解選目標（北國/臺灣奧援、間諜卡瓦解互動、情報網、事件紅軍瓦解、時代加成瓦解、國安部）：
  // 建立 pending choice 後自動切到戰略地圖，只在合法瓦解目標的組織 marker 上以 💀 標示，玩家
  // 可直接點選完成瓦解，不必先在指揮中心或這個通用 choice modal 裡找目標
  // （2026-08-02 playtest 建議）。`interaction_kind` 由後端 state() 統一計算，涵蓋所有瓦解來源，
  // 前端不必為每個 choice_key 各自硬編判斷條件。
  const isMapDissolveChoice = choice.interaction_kind === 'dissolve_organization';
  if (isMapDissolveChoice) {
    const targets = (choice.targets || []).filter(entry => entry?.town);
    overlay.style.display = 'none';
    overlay.classList.remove('choice-modal-map-context');
    mapHint.style.display = 'none';
    mapHint.textContent = '';
    cards.innerHTML = '';
    activeChoiceModal = null;
    if (targets.length) {
      const payload = {
        mode: 'support-targets',
        actionKind: 'dissolve',
        choiceId: choice.choice_id,
        choiceKey,
        sourceName: sourceName || choiceKey || '瓦解組織',
        prompt: playerMessageZhTw(choice.prompt, '請在戰略地圖點選要瓦解的組織。'),
        towns: targets.map((entry, index) => ({
          town: entry.town,
          label: entry.label || entry.town,
          index,
        })),
        // Cancellable-dissolve-target-selection feature: the backend is the sole source of
        // truth for whether THIS specific pending choice may be cancelled -- `choice.cancellable`
        // (server/game.py's state() projection) is already `bool(pending_choice.cancellable) or
        // choice_key in CANCELLABLE_CHOICE_KEYS`, so it's simply forwarded as-is here, with no
        // frontend-side choice_key logic needed. This is True for player-initiated dissolve
        // target selections (派遣間諜/內應間諜/情報網/北國奧援/臺灣奧援) AND for 國安部 (a
        // pre-existing, unrelated Red Army activated ability already in CANCELLABLE_CHOICE_KEYS)
        // -- both correctly get a working Cancel button this way. It is False for genuinely
        // forced/mandatory choices (event_red_dissolve/era_red_bonus_dissolve_target), which
        // never set the per-instance flag and are never members of CANCELLABLE_CHOICE_KEYS, so
        // the map never shows a cancel affordance for those. selected/total count drive the
        // "已選 N/M" display for multi-target cards (e.g. 北國奧援 III).
        cancellable: !!choice.cancellable,
        selectedCount: choice.selected_count ?? null,
        totalCount: choice.total_count ?? null,
      };
      lastSupportChoiceMapHighlightPayload = payload;
      if ((choice.queueable_card_names || []).length > 0) {
        syncChoiceModalMapHighlight(payload);
      } else {
        setActiveGameView('map')
          .then(() => syncChoiceModalMapHighlight(payload))
          .catch(err => console.warn('Failed to focus strategic map for dissolve choice', err));
      }
    } else {
      syncChoiceModalMapHighlight(null);
    }
    return;
  }

  // 瓦解類 pending choice 已在上方 isMapDissolveChoice 分支處理完畢，不會落到這裡；
  // 此變數只保留給尚未升級的其它 target choice（如玩家目標選擇）沿用既有無地圖情境的樣式。
  const shouldUseMapContextModal = false;
  overlay.classList.toggle('choice-modal-map-context', shouldUseMapContextModal);
  const maxChoiceCount = Math.max(0, Number(choice.count || 1));
  const minChoiceCount = choice.min_count === 0 ? 0 : Math.max(1, Number(choice.min_count ?? maxChoiceCount));
  const exactChoiceCount = maxChoiceCount;
  const resolveCurrentChoice = (index, extra = {}) => sendAction('resolve_choice', {
    index,
    choice_id: choice.choice_id,
    ...extra,
  });
  const businessNetworkState = renderBusinessNetworkResult(state);
  const businessNetworkModalHeader = renderBusinessNetworkModalHeader(state);
  const mimicLikeTargetChoice = choiceType === 'target_choice';
  const targetChoiceTitleMap = {
    bait_exhaustion_target: '誘導虛耗',
  };
  const resolvedTitle = businessNetworkModalHeader?.title
    || (mimicLikeTargetChoice
      ? (targetChoiceTitleMap[choiceKey] || sourceName || '選擇目標玩家')
      : (choiceType === 'underground_party' ? '地下黨' : (sourceName || '卡牌選擇')));
  activeChoiceModal = choiceType;
  // 取消反應只需要一張小卡面預覽＋是否二選一，套用其它 choice 類型共用的 860px
  // 寬版面（給多張卡片並排選擇用）明顯太大（2026-09-05 使用者回報：視窗為何這麼大）。
  const glass = overlay.querySelector('.modal-glass');
  if (glass) glass.classList.toggle('choice-glass-compact', choiceType === 'reaction_choice');
  // #choiceModalCards 平常是給多張卡片並排選擇用的 3 欄 220px CSS grid；取消反應只有
  // 單一卡面預覽，硬套那個固定欄寬會讓卡面被夾在比它窄的容器裡橫向被裁掉一截。
  cards.classList.toggle('choice-card-grid-compact', choiceType === 'reaction_choice');
  title.textContent = resolvedTitle;
  const localizedChoicePrompt = playerMessageZhTw(choice.prompt, '請進行選擇。');
  desc.innerHTML = `${escapeHtml(businessNetworkModalHeader?.desc || localizedChoicePrompt)}${businessNetworkModalHeader?.helperHtml || ''}`;
  cards.innerHTML = businessNetworkState.html || '';

  mapHint.style.display = 'none';
  mapHint.textContent = '';
  syncChoiceModalMapHighlight(null);

  if (choiceType === 'card_choice' || choiceType === 'underground_party') {
    (choice.cards || []).forEach((cardEntry, index) => {
      const cardName = typeof cardEntry === 'string' ? cardEntry : (cardEntry?.name || '未知卡牌');
      const wrapper = document.createElement('button');
      wrapper.className = 'choice-card-btn';
      wrapper.type = 'button';
      wrapper.onclick = () => {
        if (choiceKey === 'use_purchase_area_card' && cardName === '離間') {
          const otherPlayers = (state.players || []).filter(p => p.id !== playerId);
          closeChoiceModal();
          openDivideTargetSelection(
            otherPlayers,
            targetPlayerIds => resolveCurrentChoice(index, {target_player_ids: targetPlayerIds}),
          );
          return;
        }
        resolveCurrentChoice(index);
        closeChoiceModal();
      };
      const rawZoneLabel = cardEntry && typeof cardEntry === 'object' ? cardEntry.zone_label : '';
      const zoneLabel = playerMessageZhTw(rawZoneLabel, '卡牌區域');
      const canBorrowLabel = sourceName === '企業人脈' ? '<div class="choice-card-action-tag">可借用</div>' : '';
      if (zoneLabel) {
        const zoneBadge = `<div class="choice-card-zone-label">${escapeHtml(zoneLabel)}</div>`;
        wrapper.innerHTML = `${zoneBadge}${canBorrowLabel}${renderCardFace(cardName, 'choice', false, true)}`;
      } else {
        wrapper.innerHTML = `${canBorrowLabel}${renderCardFace(cardName, 'choice', false, true)}`;
      }
      cards.appendChild(wrapper);
    });
  } else if (choiceType === 'multi_card_choice') {
    const selected = new Set();
    const header = document.createElement('div');
    header.className = 'choice-multi-selection-summary';
    const submit = document.createElement('button');
    submit.className = 'modal-choice-btn';
    submit.type = 'button';
    submit.disabled = true;

    const isVariableCountChoice = choiceKey === 'red_army_ccdi_discard_draw' || choiceKey === 'era_red_discard_to_build_near_target';
    const isEraDeckReorderChoice = choiceKey === 'era_inspect_deck_top_and_reorder';
    const isEraVariableBuildChoice = choiceKey === 'era_red_discard_to_build_near_target';
    const updateSummary = () => {
      header.textContent = isVariableCountChoice
        ? `已選 ${selected.size}/${maxChoiceCount} 張（可選 ${minChoiceCount}～${maxChoiceCount} 張）`
        : isEraDeckReorderChoice
          ? `已選 ${selected.size}/${exactChoiceCount} 張置頂（依點選順序放回牌庫頂）`
          : `已選 ${selected.size}/${exactChoiceCount} 張`;
      submit.textContent = isEraVariableBuildChoice
        ? `確認棄掉 ${selected.size} 張並建立 ${selected.size} 個組織`
        : isVariableCountChoice
          ? `確認棄掉 ${selected.size} 張並抽 ${selected.size} 張`
          : isEraDeckReorderChoice
            ? `確認置頂 ${exactChoiceCount} 張`
            : (exactChoiceCount === 1 ? '確認選擇' : `確認棄掉 ${exactChoiceCount} 張`);
      submit.disabled = isVariableCountChoice
        ? selected.size < minChoiceCount || selected.size > maxChoiceCount
        : selected.size !== exactChoiceCount;
    };

    submit.onclick = () => {
      if (isVariableCountChoice) {
        if (selected.size < minChoiceCount || selected.size > maxChoiceCount) return;
      } else if (selected.size !== exactChoiceCount) return;
      resolveCurrentChoice(Array.from(selected));
      closeChoiceModal();
    };

    updateSummary();
    cards.appendChild(header);

    (choice.cards || []).forEach((cardEntry, index) => {
      const cardName = typeof cardEntry === 'string' ? cardEntry : (cardEntry?.name || '未知卡牌');
      const wrapper = document.createElement('button');
      wrapper.className = 'choice-card-btn choice-card-btn-multi';
      wrapper.type = 'button';
      wrapper.setAttribute('aria-pressed', 'false');
      wrapper.onclick = () => {
        if (selected.has(index)) {
          selected.delete(index);
        } else {
          if (selected.size >= maxChoiceCount) return;
          selected.add(index);
        }
        const active = selected.has(index);
        wrapper.classList.toggle('selected', active);
        wrapper.setAttribute('aria-pressed', active ? 'true' : 'false');
        updateSummary();
      };
      if (cardEntry && typeof cardEntry === 'object' && cardEntry.zone_label) {
        const zoneLabel = playerMessageZhTw(cardEntry.zone_label, '卡牌區域');
        const zoneBadge = `<div class="choice-card-zone-label">${escapeHtml(zoneLabel)}</div>`;
        wrapper.innerHTML = `${zoneBadge}${renderCardFace(cardName, 'choice', false, true)}`;
      } else {
        wrapper.innerHTML = renderCardFace(cardName, 'choice', false, true);
      }
      cards.appendChild(wrapper);
    });

    cards.appendChild(submit);
  } else if (choiceType === 'option_choice') {
    (choice.options || []).forEach((option, index) => {
      const btn = document.createElement('button');
      btn.className = 'modal-choice-btn';
      btn.type = 'button';
      const optionLabel = option?.label || '';
      btn.textContent = playerMessageZhTw(optionLabel, `選項 ${index + 1}`) || `選項 ${index + 1}`;
      btn.onclick = () => {
        resolveCurrentChoice(index);
      };
      cards.appendChild(btn);
    });
  } else if (choiceType === 'reaction_choice') {
    // 問句直接收進標題（「是否用『X』取消？」），desc 跟卡面預覽下面就不用再重複寫一次
    // 說明文字了（2026-09-05 使用者回報：標題應該直接問是否用該卡取消，下面不用多寫）。
    desc.innerHTML = '';
    const reactionCards = choice.cards || [];
    const cardNameOf = (entry, index) => (typeof entry === 'string' ? entry : (entry?.name || `取消牌 ${index + 1}`));
    const distinctNames = [...new Set(reactionCards.map(cardNameOf))];
    title.textContent = distinctNames.length === 1
      ? `是否用『${distinctNames[0]}』取消？`
      : '是否要取消對方的行動？';

    const wrapper = document.createElement('div');
    wrapper.className = 'reaction-choice-body';

    const targetLine = choice.target_player_name
      ? `<div class="reaction-choice-target">目標玩家：${escapeHtml(choice.target_player_name)}</div>`
      : '';
    // 這裡的「行動」可能是真的卡牌（查得到 cardPresentation），也可能是紅軍統戰部等
    // 特殊能力（played_card_name 只是能力名稱，卡牌目錄裡沒有）——後者改用發動者的
    // 陣營能力資料渲染同樣結構的卡面（標題／觸發時機／效果文字），而不是顯示空白卡面。
    const actionPreviewHtml = cardPresentation(choice.played_card_name)
      ? renderCardFace(choice.played_card_name, 'choice', false, true)
      : (() => {
        const actingPlayer = (state.players || []).find(p => p.id === choice.acting_player_id) || null;
        const ability = actingPlayer
          ? factionAbilityDetailByName(actingPlayer.faction, actingPlayer.base, choice.played_card_name)
          : null;
        return `
          <div class="card-face compact">
            <div class="card-face-top">
              <div class="purchase-card-title">${escapeHtml(choice.played_card_name || '特殊能力')}</div>
            </div>
            <div class="card-face-meta-row">${escapeHtml(ability?.trigger || '特殊能力')}</div>
            <div class="purchase-card-body card-effect-block">
              <div>${escapeHtml(ability?.effect || '（暫無資料）')}</div>
            </div>
          </div>`;
      })();
    const preview = document.createElement('div');
    preview.className = 'reaction-choice-preview';
    preview.innerHTML = `
      <div class="reaction-choice-preview-label">即將取消的行動</div>
      ${actionPreviewHtml}
      ${targetLine}
    `;
    wrapper.appendChild(preview);

    const row = document.createElement('div');
    row.className = 'reaction-choice-actions';

    if (distinctNames.length <= 1) {
      // 手上只有一種取消牌（絕大多數情況）：標題已經問完了，這裡只給「是」／「否」兩個按鈕。
      const yesBtn = document.createElement('button');
      yesBtn.className = 'modal-choice-btn reaction-choice-yes';
      yesBtn.type = 'button';
      yesBtn.textContent = '是';
      yesBtn.onclick = () => resolveCurrentChoice(1);
      row.appendChild(yesBtn);

      const noBtn = document.createElement('button');
      noBtn.className = 'modal-choice-btn reaction-choice-no';
      noBtn.type = 'button';
      noBtn.textContent = '否';
      noBtn.onclick = () => resolveCurrentChoice(0);
      row.appendChild(noBtn);
    } else {
      // 手上有 2 種以上不同名稱的取消牌時，用哪一張是玩家要做的實質選擇（不同牌之後的
      // 加成條件不同），無法收成單純是否二選一，保留逐張選擇。
      const skipBtn = document.createElement('button');
      skipBtn.className = 'modal-choice-btn reaction-choice-no';
      skipBtn.type = 'button';
      skipBtn.textContent = '不取消';
      skipBtn.onclick = () => resolveCurrentChoice(0);
      row.appendChild(skipBtn);

      reactionCards.forEach((cardEntry, cardIndex) => {
        const btn = document.createElement('button');
        btn.className = 'modal-choice-btn';
        btn.type = 'button';
        btn.textContent = `使用 ${cardNameOf(cardEntry, cardIndex)} 取消`;
        btn.onclick = () => resolveCurrentChoice(cardIndex + 1);
        row.appendChild(btn);
      });
    }
    wrapper.appendChild(row);
    cards.appendChild(wrapper);
    closeBtn.onclick = () => {
      resolveCurrentChoice(0);
    };
  } else if (choiceType === 'town_choice' || (choiceType === 'support_flow_choice' && (choice.step === 'town' || choice.step === 'sacrifice_town'))) {
    (choice.towns || []).forEach((entry, index) => {
      const btn = document.createElement('button');
      btn.className = 'modal-choice-btn';
      btn.type = 'button';
      const town = entry?.town || `城鎮 ${index + 1}`;
      const localizedTownLabel = entry?.label ? playerMessageZhTw(entry.label, '') : '';
      const meta = localizedTownLabel ? `｜${localizedTownLabel}` : '';
      btn.textContent = `${town}${meta}`;
      btn.onclick = () => {
        resolveCurrentChoice(index);
      };
      cards.appendChild(btn);
    });
  } else if (choiceType === 'target_choice' && choice.multi_select) {
    renderMultiTargetChoice(choice, cards, resolveCurrentChoice);
  } else if (choiceType === 'target_choice' || (choiceType === 'support_flow_choice' && choice.step === 'target')) {
    const row = document.createElement('div');
    row.className = 'modal-choice-row';
    (choice.targets || []).forEach((entry, index) => {
      const btn = document.createElement('button');
      btn.className = 'modal-choice-btn';
      btn.type = 'button';
      const rawTargetLabel = entry?.label || entry?.town || '';
      const isPlayerName = (state.players || []).some(player => player.name === rawTargetLabel);
      btn.textContent = isPlayerName
        ? rawTargetLabel
        : (playerMessageZhTw(rawTargetLabel, '') || `目標 ${index + 1}`);
      btn.onclick = () => {
        resolveCurrentChoice(index);
      };
      row.appendChild(btn);
    });
    cards.appendChild(row);
  }

  // Close-button policy: a cancellable choice (voluntary Red Army ability, nothing spent yet)
  // can be cancelled; a map-context choice closes to finish via the map; every other blocking
  // choice must be resolved, so it gets no close button (closing used to only hide it
  // client-side and strand the player behind a dangling server-side pending choice).
  if (choiceType === 'reaction_choice') {
    closeBtn.style.display = 'none';
  } else if (choice.cancellable) {
    closeBtn.style.display = '';
    closeBtn.textContent = '取消';
    closeBtn.onclick = () => { sendAction('cancel_choice', {choice_id: choice.choice_id}); closeChoiceModal(); };
  } else if (shouldUseMapContextModal) {
    closeBtn.style.display = '';
    closeBtn.textContent = '關閉';
    closeBtn.onclick = () => closeChoiceModal(shouldUseMapContextModal);
  } else {
    closeBtn.style.display = 'none';
  }
  overlay.style.display = 'flex';
}

// 多選玩家目標（情報網 A：在 1 至 count 位其他玩家棄牌堆各放入 1 張內鬥）。點選切換、上限內才可加選，
// 確認鈕在已選人數合法時才啟用；送出 target_player_ids，伺服器再完整驗證。按鈕文字固定為玩家名稱
// （已選以 aria-pressed／樣式表示），Joy-Con 焦點靠文字 sig 重綁時才不會因勾選而跳走。
function renderMultiTargetChoice(choice, container, resolveCurrentChoice) {
  const targets = (choice.targets || []).filter(entry => entry && typeof entry.id === 'string');
  const maxCount = Math.max(1, Math.min(Number(choice.count || 1), targets.length));
  const minCount = Math.max(1, Number(choice.min_count ?? 1));
  if (multiTargetChoiceSelection.choiceId !== choice.choice_id) {
    multiTargetChoiceSelection = { choiceId: choice.choice_id, ids: [] };
  }
  const offeredIds = new Set(targets.map(entry => entry.id));
  const selected = multiTargetChoiceSelection.ids.filter(id => offeredIds.has(id)).slice(0, maxCount);
  multiTargetChoiceSelection.ids = selected;

  const row = document.createElement('div');
  row.className = 'modal-choice-row divide-target-choices multi-target-choices';
  const summary = document.createElement('div');
  summary.className = 'choice-multi-selection-summary';
  const confirmBtn = document.createElement('button');
  confirmBtn.id = 'choiceMultiTargetConfirm';
  confirmBtn.className = 'modal-choice-btn divide-target-confirm';
  confirmBtn.type = 'button';
  const selectionValid = () => selected.length >= minCount && selected.length <= maxCount;
  const refresh = () => {
    summary.textContent = `已選 ${selected.length}／${maxCount} 位（可選 ${minCount}～${maxCount} 位）`;
    confirmBtn.textContent = `確認選擇（${selected.length}／${maxCount}）`;
    confirmBtn.disabled = !selectionValid();
  };
  row.appendChild(summary);
  targets.forEach((entry) => {
    const btn = document.createElement('button');
    btn.className = 'modal-choice-btn divide-target-choice multi-target-choice';
    btn.type = 'button';
    btn.dataset.targetPlayerId = entry.id;
    btn.textContent = entry.label || entry.id;
    const sync = () => {
      const on = selected.includes(entry.id);
      btn.classList.toggle('divide-target-selected', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    };
    btn.onclick = () => {
      const at = selected.indexOf(entry.id);
      if (at >= 0) selected.splice(at, 1);
      else if (selected.length < maxCount) selected.push(entry.id);
      sync();
      refresh();
    };
    sync();
    row.appendChild(btn);
  });
  confirmBtn.onclick = () => {
    if (!selectionValid()) return;
    resolveCurrentChoice(null, { target_player_ids: [...selected] });
    closeChoiceModal();
  };
  row.appendChild(confirmBtn);
  refresh();
  container.appendChild(row);
}

const EVENT_CARD_ART_NAMES = new Set([
  '歲月靜好',
  '全國人大召開',
  '香港抗暴之戰',
  '重大災難',
  '藏印邊境軍事對峙',
  '貿易戰加劇',
  '東突厥集中營',
  '北京政爭',
  '紅軍權貴出逃',
  '烏魯木齊七五事件',
  '上海合作組織',
  '一帶一路 南洋',
  '一帶一路 天方',
]);

function eventCardArtUrl(event) {
  const name = String(event?.name || '').trim();
  return EVENT_CARD_ART_NAMES.has(name)
    ? `/static/card-art/events/${encodeURIComponent(name)}.png`
    : '';
}

const ERA_CARD_ART_NAMES = new Set([
  '[香港]香港人被自殺',
  '[蒙古]莫日根事件爆發',
  '[藏國]藏國騷亂',
  '[哈薩克]伊塔事件',
  '[維吾爾]莎車大屠殺',
  '[滿洲]滿洲地方派系凝聚',
  '[反賊]公知世代的終結',
  '[臺灣]綏靖派反對介入對岸',
]);

function eraCardArtUrl(stage) {
  const name = String(stage?.name || '').trim();
  return ERA_CARD_ART_NAMES.has(name)
    ? `/static/card-art/era/${encodeURIComponent(name)}.png`
    : '';
}

function eraCardArtMarkup(stage, fallbackMarkup = '') {
  const artUrl = eraCardArtUrl(stage);
  if (!artUrl) return fallbackMarkup;
  return `
    <div class="era-card-art-shell">
      <img class="era-card-art-image" src="${artUrl}" alt="${escapeHtml(stage.name || '時代關卡')}完整卡面" decoding="async" onerror="this.parentElement.classList.add('era-card-art-load-failed');this.closest('.era-achievement-glass')?.classList.remove('era-card-art-active');this.closest('.my-era-stage-pane')?.classList.remove('era-card-art-active');this.closest('.my-era-stage-body')?.classList.remove('era-card-art-active')">
      <div class="era-card-art-fallback">${fallbackMarkup}</div>
    </div>`;
}

const EVENT_STATUS_TEXT = {
  active: '進行中',
  success_pending: '條件已達成，等待整輪結束結算',
  settling: '整輪結束，逐一結算各玩家結果',
  success: '成功已結算',
  mixed: '各玩家個別結算完成',
  failure: '失敗已結算',
  idle: '無效果',
  auto: '自動效果已套用',
  auto_pending: '等待指定玩家回合發動',
};

function eventStatusText(event) {
  return EVENT_STATUS_TEXT[event?.status] || event?.status || '進行中';
}

function eventCardMarkup(event, expanded = false) {
  const progress = event.progress || {};
  const current = Number(progress.count || 0);
  const required = Number(progress.required || event.trigger?.count || 0);
  const typeMap = {idle: '歲月靜好', mission: '任務', auto: '自動'};
  const statusText = eventStatusText(event);
  const progressText = event.type === 'mission' ? `達成次數 ${current} / ${required || 0}` : '';
  const resultText = event.result_text || statusText;
  const artUrl = eventCardArtUrl(event);
  const autoEffectLine = event.type === 'auto'
    ? `<div class="event-card-line event-card-effect-row"><strong>自動效果：</strong><span>${escapeHtml(event.effect_text || '無')}</span></div>`
    : '';
  const playerResults = event.type === 'mission' && Array.isArray(event.player_results) ? event.player_results : [];
  const playerResultMarkup = playerResults.length
    ? `<div class="event-card-line event-card-player-results"><strong>各玩家：</strong><span>${playerResults.map((entry) => {
      const label = entry.result === 'success' ? '成功' : entry.result === 'failure' ? '失敗' : (entry.met ? '已達成' : '進行中');
      return `${escapeHtml(entry.player_name || '')} ${escapeHtml(label)}（${Number(entry.count || 0)}/${Number(entry.required || 1)}）`;
    }).join('、')}</span></div>`
    : '';
  const missionLines = event.type === 'mission'
    ? `
      <div class="event-card-line event-card-effect-row"><strong>任務條件：</strong><span>${escapeHtml(event.trigger_text || '無')}</span></div>
      <div class="event-card-progress">進度：${current}/${required || 0}</div>
      ${playerResultMarkup}
      <div class="event-card-line event-card-effect-row event-card-success"><strong>成功獎勵：</strong><span>${escapeHtml(event.success_text || '無')}</span></div>
      <div class="event-card-line event-card-effect-row event-card-failure"><strong>失敗／紅軍效果：</strong><span>${escapeHtml(event.failure_text || '無')}</span></div>`
    : '';
  const dismissHint = expanded
    ? '<div class="event-reveal-dismiss-hint">點擊任意地方關閉</div>'
    : '';
  const textMarkup = `
    <div class="event-card-inner${expanded ? ' expanded' : ''}">
      ${expanded ? '<div class="event-reveal-kicker">本回合事件</div>' : ''}
      <div class="event-card-name">${escapeHtml(event.name || '未知事件')}</div>
      <div class="event-card-meta">${escapeHtml(typeMap[event.type] || event.type || '未知')}事件｜${escapeHtml(statusText)}</div>
      <div class="event-card-result"><strong>事件結果：</strong><span>${escapeHtml(resultText)}</span></div>
      ${autoEffectLine}
      ${missionLines}
      ${dismissHint}
    </div>`;
  if (!artUrl) return textMarkup;

  const runtimeStatus = `<div class="event-art-runtime-status"><strong>${escapeHtml(statusText)}</strong>${progressText ? `<span>${escapeHtml(progressText)}</span>` : ''}<span>${escapeHtml(resultText)}</span></div>`;
  if (!expanded) {
    const compactPrimary = progressText || statusText;
    return `
      <div class="event-card-compact-layout">
        <div class="event-card-art-shell">
          <img class="event-card-art-image" src="${artUrl}" alt="${escapeHtml(event.name || '事件卡')}完整卡面" loading="lazy" decoding="async" onerror="this.parentElement.classList.add('event-card-art-load-failed')">
          <div class="event-card-art-fallback">${textMarkup}</div>
        </div>
        <div class="event-card-compact-status"><strong>${escapeHtml(compactPrimary)}</strong><span>${escapeHtml(statusText)}</span></div>
      </div>`;
  }
  return `
    <div class="event-card-art-shell expanded">
      <img class="event-card-art-image" src="${artUrl}" alt="${escapeHtml(event.name || '事件卡')}完整卡面" decoding="async" onerror="this.parentElement.classList.add('event-card-art-load-failed')">
      ${runtimeStatus}
      ${dismissHint}
      <div class="event-card-art-fallback">${textMarkup}</div>
    </div>`;
}

function closeEventReveal() {
  const overlay = document.getElementById('eventRevealModal');
  if (overlay) overlay.style.display = 'none';
}

function openCurrentEventReveal() {
  const event = window.lastGameState?.current_event || null;
  const overlay = document.getElementById('eventRevealModal');
  const card = document.getElementById('eventRevealCard');
  if (!event || !overlay || !card) return;
  card.innerHTML = eventCardMarkup(event, true);
  overlay.setAttribute('aria-label', `${event.name || '目前事件'} 放大檢視`);
  overlay.style.display = 'flex';
  // Restart the zoom animation when reopening from the pinned event card.
  card.classList.remove('event-reveal-animate');
  void card.offsetWidth;
  card.classList.add('event-reveal-animate');
}

function renderCurrentEvent(state) {
  const tab = document.getElementById('eventCardTab');
  if (!tab) return;
  const event = state.current_event || null;
  if (!event) {
    tab.style.display = 'none';
    tab.textContent = '事件卡';
    tab.removeAttribute('title');
    closeEventReveal();
    return;
  }
  const statusText = eventStatusText(event);
  tab.style.display = 'inline-flex';
  tab.textContent = '事件卡';
  tab.setAttribute('aria-label', `事件卡，${statusText}，點擊查看完整事件卡`);
  tab.setAttribute('title', `事件卡｜${statusText}｜點擊查看完整事件卡`);

  const revealCard = document.getElementById('eventRevealCard');
  const revealOverlay = document.getElementById('eventRevealModal');
  if (revealOverlay?.style.display === 'flex' && revealCard) {
    revealCard.innerHTML = eventCardMarkup(event, true);
  }
  // 取消反應（爆料黑幕／產業滲透／情報網）視窗開著時不自動揭示，且同一次觸發在反應結束後（含客廳輪流整頁重新載入）也不補開；
  // 判定見 event_reveal_core.js。手動點「事件卡」分頁照常可看。
  const decision = window.RedlineEventRevealCore.decideAutoReveal({
    state,
    viewerId: playerId,
    lastKey: lastEventRevealKey,
    suppressed: loadEventRevealSuppressed(),
    lastReactionChoiceId: lastReactionRevealChoiceId,
  });
  lastReactionRevealChoiceId = decision.reactionChoiceId;
  if (decision.record) saveEventRevealSuppressed(decision.record);
  if (decision.closeForReaction) closeEventReveal();
  lastEventRevealKey = decision.key;
  if (decision.open) openCurrentEventReveal();
}

function loadEventRevealSuppressed() {
  const Core = window.RedlineEventRevealCore;
  try { return Core.normalizeSuppressed(JSON.parse(sessionStorage.getItem(Core.STORAGE_KEY) || 'null'), gameId); } catch { return []; }
}

function saveEventRevealSuppressed(token) {
  const Core = window.RedlineEventRevealCore;
  try {
    sessionStorage.setItem(Core.STORAGE_KEY, JSON.stringify(Core.rememberSuppressed(loadEventRevealSuppressed(), gameId, token)));
  } catch { /* storage may be blocked */ }
}

function minimizeEraAchievement() {
  closeEraAchievementModal();
}

function fillEraAchievementModal(info) {
  const overlay = document.getElementById('eraAchievementModal');
  const glass = overlay?.querySelector('.era-achievement-glass');
  const art = document.getElementById('eraAchievementArt');
  const title = document.getElementById('eraAchievementTitle');
  const cond = document.getElementById('eraAchievementCondition');
  const success = document.getElementById('eraAchievementSuccess');
  const fail = document.getElementById('eraAchievementFail');
  const duration = document.getElementById('eraAchievementDuration');
  if (!overlay || !glass || !art || !title || !cond || !success || !fail || !duration || !info) return false;
  const artUrl = eraCardArtUrl(info);
  glass.classList.toggle('era-card-art-active', Boolean(artUrl));
  art.innerHTML = artUrl ? eraCardArtMarkup(info) : '';
  title.textContent = `${info.name}｜條件已達成`;
  cond.textContent = `達成條件：${info.trigger_text || '（暫缺）'}`;
  success.textContent = info.success_text || '（暫缺）';
  fail.textContent = info.fail_text || '（暫缺）';
  duration.textContent = `效果期限：${info.duration_text || '（暫缺）'}${info.remaining == null ? '' : `｜剩餘 ${info.remaining} 回合`}`;
  eraAchievementViewId = info.id ?? null;
  return true;
}

// 縮小後任何玩家（不只觸發者）都能點分頁列中的時代關卡，重新看到完整說明。
function openEraAchievementById(eraId) {
  const info = eraAchievementDetailsById[eraId];
  if (!info) return false;
  if (!fillEraAchievementModal(info)) return false;
  const overlay = document.getElementById('eraAchievementModal');
  if (overlay) overlay.style.display = 'flex';
  return true;
}

function renderEraAchievement(state) {
  const overlay = document.getElementById('eraAchievementModal');
  const glass = overlay?.querySelector('.era-achievement-glass');
  const art = document.getElementById('eraAchievementArt');
  const tabs = document.getElementById('activeEraTabs');
  const minimizeBtn = document.getElementById('eraAchievementMinimizeBtn');
  if (!overlay || !glass || !art || !tabs || !minimizeBtn) return;

  const info = state.era_notification || null;
  const activeDetails = state.active_era_details || [];

  eraAchievementDetailsById = {};
  activeDetails.forEach(item => {
    if (item && item.id != null) eraAchievementDetailsById[item.id] = item;
  });
  if (info && info.id != null && !eraAchievementDetailsById[info.id]) {
    eraAchievementDetailsById[info.id] = info;
  }

  if (!info && !activeDetails.length) {
    overlay.style.display = 'none';
    glass.classList.remove('era-card-art-active');
    art.innerHTML = '';
    tabs.innerHTML = '';
    lastEraNotificationKey = null;
    eraAchievementViewId = null;
    return;
  }

  minimizeBtn.onclick = minimizeEraAchievement;

  const eraTabsHtml = activeDetails.map(item => {
    const remainText = item.remaining == null ? '持續中' : `剩餘 ${item.remaining} 回合`;
    const notifiedClass = info && item.id === info.id ? ' is-notified' : '';
    const eraId = escapeHtml(String(item.id));
    return `<button type="button" class="game-tab era-stage-tab${notifiedClass}" data-era-id="${eraId}" title="${escapeHtml(item.name)}｜條件已達成｜${escapeHtml(remainText)}" aria-label="查看 ${escapeHtml(item.name)} 完整說明" onclick="openEraAchievementById('${eraId}')"><span class="era-stage-tab-name">${escapeHtml(item.name)}</span><span class="era-stage-tab-remaining">${escapeHtml(remainText)}</span></button>`;
  }).join('');
  tabs.innerHTML = eraTabsHtml;

  if (!info) {
    // 通知已結束（時代到期）但仍有其他生效中的時代：浮窗不自動彈出，分頁仍可點開。
    lastEraNotificationKey = null;
    if (overlay.style.display !== 'flex') eraAchievementViewId = null;
    return;
  }

  const key = `era:${info.id}:${info.remaining ?? 'perm'}`;
  const isOpen = overlay.style.display === 'flex';
  // 浮窗開著，而且玩家正透過分頁查看其他時代時，不要被最新通知蓋掉內容。
  const viewing = isOpen && eraAchievementViewId && eraAchievementViewId !== info.id
    ? eraAchievementDetailsById[eraAchievementViewId]
    : info;
  fillEraAchievementModal(viewing || info);

  // 時代關卡與事件卡採相同規則：只要這次動作觸發取消機會，就不自動顯示；取消或放棄後也不補顯示。
  // 分頁列的按鈕仍直接呼叫 openEraAchievementById()，所以手動查看不受影響。
  const decision = window.RedlineEventRevealCore.decideAutoReveal({
    state,
    viewerId: playerId,
    lastKey: lastEraNotificationKey,
    suppressed: loadEventRevealSuppressed(),
    lastReactionChoiceId: lastEraReactionChoiceId,
    keyOverride: key,
  });
  lastEraReactionChoiceId = decision.reactionChoiceId;
  if (decision.record) saveEventRevealSuppressed(decision.record);
  if (decision.closeForReaction) closeEraAchievementModal();
  lastEraNotificationKey = decision.key;
  if (decision.open) {
    overlay.style.display = 'flex';
    fillEraAchievementModal(info);
  }
}

function openFactionGuessModal(actionName, hintText) {
  activeFactionActionModal = actionName;
  const overlay = document.getElementById('factionActionModal');
  const title = document.getElementById('factionActionModalTitle');
  const desc = document.getElementById('factionActionModalDesc');
  const choices = document.getElementById('factionActionModalChoices');
  const hint = document.getElementById('factionActionModalRewardHint');
  const closeBtn = document.getElementById('closeFactionActionModal');
  if (!overlay || !title || !desc || !choices || !hint || !closeBtn) return;

  overlay.style.display = 'flex';
  title.textContent = actionName;
  desc.textContent = '請猜牌庫頂牌購買費用的奇偶。';
  hint.textContent = hintText;
  choices.innerHTML = '';
  ['odd', 'even'].forEach((guess) => {
    const btn = document.createElement('button');
    btn.className = 'modal-choice-btn';
    btn.type = 'button';
    btn.textContent = guess === 'odd' ? '猜奇數' : '猜偶數';
    btn.onclick = () => {
      sendAction('faction_action', { name: actionName, guess });
      closeFactionActionModal();
    };
    choices.appendChild(btn);
  });
  closeBtn.onclick = closeFactionActionModal;
}

function openGamblerGuessModal() {
  openFactionGuessModal('賭徒耳語', '猜中可獲得 3 點資金與 3 點宣傳。');
}

function openEthnicRitualGuessModal() {
  openFactionGuessModal('民族祭儀', '猜中可獲得 2 點宣傳與 2 點資金；沒猜中則獲得 2 點宣傳或 2 點資金（二選一）。');
}

function strategicMapUrl() {
  const url = new URL('/static/leaflet_game_map.html', window.location.origin);
  url.searchParams.set('v', 'command-center-1');
  if (gameId) url.searchParams.set('gameId', gameId);
  if (playerId) url.searchParams.set('playerId', playerId);
  return url.toString();
}

function connectStrategicMapFrame() {
  const frame = document.getElementById('strategicMapFrame');
  if (!frame || !frame.contentWindow || !gameId || !playerId) return;
  try {
    if (typeof frame.contentWindow.connectGameMap === 'function') {
      frame.contentWindow.connectGameMap({ gameId, playerId, resumeToken });
    }
  } catch (err) {
    console.error('Failed to connect strategic map frame', err);
  }
}

function strategicMapConnected() {
  const frame = document.getElementById('strategicMapFrame');
  if (!frame || !frame.contentWindow) return false;
  try {
    return !!frame.contentWindow.lastGameState;
  } catch {
    return false;
  }
}

async function ensureStrategicMapMounted() {
  const frame = document.getElementById('strategicMapFrame');
  if (!frame) return;
  const url = strategicMapUrl();
  if (frame.dataset.loadedUrl === url) {
    if (!strategicMapConnected()) {
      connectStrategicMapFrame();
    }
    if (lastSupportChoiceMapHighlightPayload) {
      setTimeout(() => syncChoiceModalMapHighlight(lastSupportChoiceMapHighlightPayload), 0);
    }
    return;
  }

  frame.onload = () => {
    setTimeout(() => {
      connectStrategicMapFrame();
      if (lastSupportChoiceMapHighlightPayload) {
        syncChoiceModalMapHighlight(lastSupportChoiceMapHighlightPayload);
      }
      setTimeout(() => {
        if (!strategicMapConnected()) {
          connectStrategicMapFrame();
        }
        if (lastSupportChoiceMapHighlightPayload) {
          syncChoiceModalMapHighlight(lastSupportChoiceMapHighlightPayload);
        }
      }, 250);
    }, 120);
  };

  frame.src = url;
  frame.dataset.loadedUrl = url;
}

function syncStrategicMap(_state) {
  // iframe version uses its own websocket connection via query params.
}

async function getFullMapData() {
  if (cachedFullMapData) return cachedFullMapData;
  const res = await fetch('/map-data');
  cachedFullMapData = await res.json();
  return cachedFullMapData;
}

let pendingBaseSelectionLabel = null;
let lastBusinessNetworkResultKey = null;

function renderFactionActionPanel(state) {
  const panel = document.getElementById('factionActionPanel');
  const info = document.getElementById('factionActionInfo');
  const buttons = document.getElementById('factionActionButtons');
  const modalOverlay = document.getElementById('factionActionModal');
  const modalTitle = document.getElementById('factionActionModalTitle');
  const modalDesc = document.getElementById('factionActionModalDesc');
  const modalChoices = document.getElementById('factionActionModalChoices');
  const modalHint = document.getElementById('factionActionModalRewardHint');
  const closeBtn = document.getElementById('closeFactionActionModal');
  const oddBtn = document.getElementById('guessOddBtn');
  const evenBtn = document.getElementById('guessEvenBtn');
  if (!panel || !info || !buttons || !modalOverlay || !modalTitle || !modalDesc || !modalChoices || !modalHint || !closeBtn) return;

  const me = state.players?.find(p => p.id === playerId) || null;
  const phase = String(state.turn_phase || '').toLowerCase();
  const inAction = phase === 'action';
  const isMine = isMyTurnState(state);
  const faction = me?.faction || '';
  const factionActionUsed = !!state.faction_action_used;
  const hasActivePendingChoice = !!(state.pending_choice && me && state.pending_choice.player_id === me.id);

  buttons.innerHTML = '';
  panel.style.display = 'none';
  panel.classList.remove('overlay-active');
  info.textContent = '';
  modalOverlay.style.display = 'none';
  modalChoices.innerHTML = '';
  modalChoices.classList.remove('red-army-action-choices');
  modalHint.textContent = '';
  modalDesc.textContent = '';
  modalTitle.textContent = '';
  if (oddBtn) oddBtn.style.display = 'none';
  if (evenBtn) evenBtn.style.display = 'none';

  const factionResult = renderFactionActionResult(state, faction);
  const hasResult = factionResult.hasResult;

  if (faction === 'red_army' && isMine && (phase === 'event' || phase === 'action')) {
    // 紅軍能力只使用分頁列「結束行動」左側的入口。共用 factionActionPanel
    // 仍保留給其他陣營能力，但不再為紅軍渲染重複的說明、次數與按鈕。
    return;
  }

  if (!inAction || !isMine || hasActivePendingChoice) return;

  // 2026-08-09 使用者 playtest 回報：這幾個陣營（澳門／改革開放派／自由派／民族祭儀
  // 各族）先前用「置中彈窗」呈現能力狀態，但彈窗是在*每一次* render 都被無條件強制
  // 打開（`modalOverlay.style.display = 'flex'` 不看任何前置條件），只要本回合已發動
  // 過能力，之後不管做什麼不相關操作（例如打出手牌拿資源）觸發任何一次 render，都會
  // 把「本回合已發動陣營能力」的彈窗重新蓋回畫面上。改比照紅軍既有的作法（下方
  // `red_army` 分支）：平常用不會擋畫面的小面板顯示「可發動」，本回合已用掉後面板
  // 直接收起，不再強制彈窗；彈窗（`factionActionModal`）只保留給真正需要玩家輸入的
  // 猜奇偶子流程（`openGamblerGuessModal`／`openEthnicRitualGuessModal`），由玩家主動
  // 點擊「發動」才打開，不會被其他操作意外重新叫出來。
  const showActionPanel = (message, buttonLabel, onActivate) => {
    if (factionActionUsed || hasResult) {
      panel.style.display = 'none';
      panel.classList.remove('overlay-active');
      info.textContent = '';
      buttons.innerHTML = '';
      return;
    }
    panel.style.display = 'flex';
    info.innerHTML = `<div class="faction-action-placeholder">${escapeHtml(message)}</div>`;
    const btn = document.createElement('button');
    btn.className = 'base-choice-btn';
    btn.type = 'button';
    btn.textContent = buttonLabel;
    btn.onclick = onActivate;
    buttons.appendChild(btn);
  };

  if (faction === 'aomen') {
    showActionPanel(
      '將 1 張手牌放入牌庫底，再猜牌庫頂牌購買費用的奇偶；猜中獲得 3 點宣傳與 3 點資金。',
      '發動 賭徒耳語',
      openGamblerGuessModal
    );
    return;
  }

  if (faction === 'reform_opening') {
    showActionPanel(
      '檢視牌庫頂 3 張牌，以任意順序放回牌庫頂，然後抽 1 張牌。',
      '發動 紅軍派系',
      () => sendAction('faction_action', { name: '紅軍派系' })
    );
    return;
  }

  if (faction === 'liberals') {
    showActionPanel(
      '展示牌庫頂牌；購買費用為奇數時加入手牌，為偶數時放入棄牌堆。',
      '發動 立場試探',
      () => sendAction('faction_action', { name: '立場試探' })
    );
    return;
  }

  const ethnicRitualFactions = new Set(['zhuang','yi','bai','hani','dai','miao','tujia','dong','buyei','yao','li']);
  if (ethnicRitualFactions.has(faction)) {
    showActionPanel(
      '猜牌庫頂牌購買費用的奇偶。猜中獲得 2 點宣傳與 2 點資金；猜錯則選擇獲得 2 點宣傳或 2 點資金。',
      '發動 民族祭儀',
      openEthnicRitualGuessModal
    );
  }
}

function syncPhaseActionMetaOverflow() {
  const meta = document.getElementById('phaseActionMeta');
  const wrap = document.getElementById('phaseActionMetaWrap');
  const tooltip = document.getElementById('phaseActionMetaTooltip');
  if (!meta || !wrap || !tooltip) return;
  const fullText = meta.textContent || '';
  const isOverflowing = Boolean(fullText) && (meta.scrollWidth > meta.clientWidth + 1 || meta.scrollHeight > meta.clientHeight + 1);
  wrap.classList.toggle('is-overflowing', isOverflowing);
  meta.tabIndex = isOverflowing ? 0 : -1;
  if (isOverflowing) {
    meta.setAttribute('aria-describedby', 'phaseActionMetaTooltip');
  } else {
    meta.removeAttribute('aria-describedby');
  }
  tooltip.setAttribute('aria-hidden', isOverflowing ? 'false' : 'true');
}

function setPhaseActionMeta(message = '') {
  const meta = document.getElementById('phaseActionMeta');
  const tooltip = document.getElementById('phaseActionMetaTooltip');
  if (!meta) return;
  const fullText = message || '';
  meta.textContent = fullText;
  meta.title = tooltip ? '' : fullText;
  if (tooltip) tooltip.textContent = fullText;
  requestAnimationFrame(syncPhaseActionMetaOverflow);
}

window.addEventListener('resize', () => requestAnimationFrame(syncPhaseActionMetaOverflow));

function showActionMessageModal(titleText, message, options = {}) {
  const modal = document.getElementById('unavailableActionModal');
  const title = document.getElementById('unavailableActionTitle');
  const body = document.getElementById('unavailableActionMessage');
  if (!modal || !title || !body) return;
  if (modal.style.display !== 'flex') {
    unavailableActionModalReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  title.textContent = titleText || '操作提示';
  body.textContent = message || '請先完成目前的待選效果。';
  modal.toggleAttribute('data-receipt', !!options.receipt);
  modal.classList.toggle('reaction-close-only', !!options.iconCloseOnly);
  modal.style.display = 'flex';
  modal.setAttribute('aria-hidden', 'false');
  const focusTargetId = options.iconCloseOnly ? 'closeUnavailableActionModalIcon' : 'closeUnavailableActionModalBtn';
  requestAnimationFrame(() => document.getElementById(focusTargetId)?.focus());
}

function trustedSupportCardPlayAttempt(state) {
  const attempt = latestSupportCardPlayAttempt;
  if (!attempt || attempt.gameId !== gameId || attempt.playerId !== playerId) return null;
  if (attempt.turn !== (state.turn_number ?? state.turn ?? null)) return null;
  if (attempt.currentPlayer !== turnPlayerId(state)) return null;
  const me = (state.players || []).find(player => player.id === playerId) || null;
  if (!me || !(me.hand || []).includes(attempt.cardName)) return null;
  return attempt;
}

function showSupportNoTargetModal(state) {
  if (state.error !== 'No legal target for interactive support card') return false;
  const attempt = trustedSupportCardPlayAttempt(state);
  if (attempt) {
    if (lastShownSupportNoTargetAttemptSequence === supportCardPlayAttemptSequence) return true;
    lastShownSupportNoTargetAttemptSequence = supportCardPlayAttemptSequence;
  } else {
    const fallbackKey = [gameId, playerId, state.turn_number ?? state.turn ?? '', turnPlayerId(state), state.error].join('|');
    if (lastShownSupportNoTargetFallbackKey === fallbackKey) return true;
    lastShownSupportNoTargetFallbackKey = fallbackKey;
  }
  const title = attempt?.cardName === '東洋奧援' ? '東洋奧援無法使用' : '奧援卡無法使用';
  showActionMessageModal(title, playerMessageZhTw(state.error));
  return true;
}

const RED_ARMY_REACTION_ACTION_NAMES = new Set(['統戰部', '政工部', '國安部', '中紀委']);

function redArmyReactionActorName(state, reactionCard, canceledAction) {
  const marker = ` reacted with ${reactionCard} to cancel ${canceledAction}`;
  const entries = Array.isArray(state.action_log) ? state.action_log : [];
  for (let index = entries.length - 1; index >= 0; index--) {
    const text = String(entries[index] || '').replace(/^\[Turn \d+\]\s*/, '');
    if (!text.includes(marker)) continue;
    const actorName = text.slice(0, text.indexOf(marker)).trim();
    if (actorName) return actorName;
  }
  return redArmyReactionWaitContext?.reactorName || '對方玩家';
}

function renderRedArmyReactionMessages(state, me) {
  const choice = state.pending_choice || null;
  const waitingAction = choice?.played_card_name || '';
  const isWaitingForOpponent = !!(
    me
    && me.faction === 'red_army'
    && choice?.type === 'reaction_choice'
    && choice.acting_player_id === me.id
    && choice.player_id !== me.id
    && RED_ARMY_REACTION_ACTION_NAMES.has(waitingAction)
  );

  if (isWaitingForOpponent) {
    const reactor = (state.players || []).find(player => player.id === choice.player_id);
    const reactorName = reactor?.name || choice.player_name || '對方玩家';
    const waitKey = [state.turn_number, state.red_army_action_count, choice.player_id, waitingAction].join('|');
    redArmyReactionWaitContext = {waitKey, reactorName, actionName: waitingAction};
    if (lastRedArmyReactionWaitKey !== waitKey) {
      lastRedArmyReactionWaitKey = waitKey;
      showActionMessageModal(
        '等待取消反應',
        `等待 ${reactorName} 回應是否取消${waitingAction}；若 10 秒內未回應，系統會自動視同不取消。`,
        {iconCloseOnly: true},
      );
    }
    return;
  }

  const result = state.last_action_result || null;
  const canceledAction = result?.canceled_card || '';
  const reactionCard = result?.reaction_card || '';
  const isCanceledRedArmyAction = !!(
    me
    && me.faction === 'red_army'
    && result?.canceled
    && reactionCard
    && RED_ARMY_REACTION_ACTION_NAMES.has(canceledAction)
  );

  if (isCanceledRedArmyAction) {
    const cancelKey = [state.turn_number, state.red_army_action_count, reactionCard, canceledAction].join('|');
    if (lastRedArmyReactionCancelKey !== cancelKey) {
      lastRedArmyReactionCancelKey = cancelKey;
      const reactorName = redArmyReactionActorName(state, reactionCard, canceledAction);
      showActionMessageModal(
        '紅軍能力已被取消',
        `${reactorName}打出${reactionCard}，${canceledAction}已被取消。`,
        {iconCloseOnly: true},
      );
    }
    redArmyReactionWaitContext = null;
    return;
  }

  if (redArmyReactionWaitContext) {
    const title = document.getElementById('unavailableActionTitle')?.textContent || '';
    if (title === '等待取消反應') closeUnavailableActionModal();
    redArmyReactionWaitContext = null;
  }
}

function showUnavailableActionModal(actionName, message) {
  showActionMessageModal(
    actionName ? `${actionName}無法發動` : '無法發動能力',
    message || '目前沒有合法目標，未發動能力。',
  );
}

function showPendingChoiceReminderModal(state = window.lastGameState || {}) {
  const choice = state.pending_choice || null;
  if (!choice) return false;
  const me = (state.players || []).find(player => player.id === playerId) || null;
  const owner = (state.players || []).find(player => player.id === choice.player_id) || null;
  const isMine = !!(me && choice.player_id === me.id);

  if (isMine) {
    renderChoiceModal(state);
    const choiceModal = document.getElementById('choiceModal');
    if (choiceModal?.style.display === 'flex') return true;
  }

  const prompt = pendingChoiceWaitText(state)
    || (isMine
      ? playerMessageZhTw(choice.prompt, '請先完成目前的待選效果。')
      : `等待 ${owner?.name || '指定玩家'} 處理待選效果。`);
  const mapSuffix = isMine && ['build_organization', 'dissolve_organization'].includes(choice.interaction_kind)
    ? ' 請前往戰略地圖完成選擇。'
    : '';
  showActionMessageModal(
    isMine ? '請完成待選效果' : '等待其他玩家處理效果',
    `${prompt}${mapSuffix}`,
  );
  return true;
}

function closeUnavailableActionModal() {
  const modal = document.getElementById('unavailableActionModal');
  if (!modal || modal.style.display === 'none') return;
  modal.style.display = 'none';
  modal.setAttribute('aria-hidden', 'true');
  if (unavailableActionModalReturnFocus?.isConnected) unavailableActionModalReturnFocus.focus();
  unavailableActionModalReturnFocus = null;
}

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const modal = document.getElementById('unavailableActionModal');
  if (modal?.style.display !== 'flex') return;
  event.preventDefault();
  closeUnavailableActionModal();
});

function showPlayerErrorModal(state, message) {
  const errorKey = JSON.stringify([
    state.turn_number ?? state.turn ?? null,
    turnPlayerId(state),
    state.error || message || '',
    state.pending_choice?.choice_key || '',
    outboundActionSequence,
  ]);
  if (lastPlayerErrorModalKey === errorKey) return;
  lastPlayerErrorModalKey = errorKey;
  showActionMessageModal('操作提示', message);
}

const SHARED_REVEAL_RESULT_ACTION_NAMES = new Set(['立場試探', '賭徒耳語', '民族祭儀']);
const RED_ARMY_RESULT_ACTION_NAMES = new Set(['統戰部', '政工部', '國安部', '中紀委']);
const SHARED_RESULT_MODAL_ACTION_NAMES = new Set([
  ...SHARED_REVEAL_RESULT_ACTION_NAMES,
  ...RED_ARMY_RESULT_ACTION_NAMES,
]);

function closeSharedFactionActionResultOnTurnHandoff(state) {
  const active = activeSharedFactionActionResult;
  if (!active) return;
  const gameChanged = active.gameId !== gameId;
  const currentPlayerChanged = active.currentPlayer !== turnPlayerId(state);
  if (!gameChanged && !currentPlayerChanged) return;

  const modal = document.getElementById('unavailableActionModal');
  const title = document.getElementById('unavailableActionTitle');
  if (modal?.style.display === 'flex' && title?.textContent === active.title) {
    closeUnavailableActionModal();
  }
  activeSharedFactionActionResult = null;
}

function formatFactionActionResult(result) {
  if (!result || !result.name) return '';
  if (result.unavailable) {
    return result.message || `${result.name}：目前沒有可執行的目標或卡牌，未發動能力。`;
  }
  const cardName = result.revealed_card || '未知卡牌';
  const costText = Number.isFinite(result.cost_total) ? `（費用 ${result.cost_total}）` : '';
  if (result.name === '立場試探') {
    const destinationText = result.destination === 'hand' ? '加入手牌' : result.destination === 'discard' ? '放入棄牌堆' : '已處理';
    return `立場試探結果：翻到 ${cardName}${costText}，${destinationText}`;
  }
  if (result.name === '統戰部') {
    return `統戰部結果：抽 ${Number(result.drawn || 0)} 張牌`;
  }
  if (result.name === '政工部') {
    if (result.static_supply_empty) {
      return `政工部結果：內鬥供應已空，未放入 ${result.target_player_name || '目標玩家'} 的牌庫頂`;
    }
    return `政工部結果：已將 ${result.topdecked_card || '內鬥'} 放到 ${result.target_player_name || '目標玩家'} 的牌庫頂`;
  }
  if (result.name === '國安部') {
    return `國安部結果：已瓦解 ${result.target_player_name || '目標玩家'} 在 ${result.town || '目標城鎮'} 的組織`;
  }
  if (result.name === '中紀委') {
    return `中紀委結果：棄 ${Number(result.discarded ?? result.chosen_cards?.length ?? 0)} 張，抽 ${Number(result.drawn || 0)} 張`;
  }
  if (result.name === '賭徒耳語' || result.name === '民族祭儀') {
    const guessText = result.guess === 'odd' ? '奇數' : result.guess === 'even' ? '偶數' : '未知';
    const parityText = Number.isFinite(result.cost_total) ? (result.cost_total % 2 === 1 ? '奇數' : '偶數') : '未知';
    const outcomeText = result.hit ? '猜中' : '沒猜中';
    const reward = result.reward || {};
    const rewardParts = [];
    if (Number(reward.money || 0) > 0) rewardParts.push(`資金 +${Number(reward.money || 0)}`);
    if (Number(reward.propaganda || 0) > 0) rewardParts.push(`宣傳 +${Number(reward.propaganda || 0)}`);
    const rewardText = rewardParts.length ? `，獲得 ${rewardParts.join('、')}` : '，未獲得額外資源';
    return `${result.name}結果：猜${guessText}，翻到 ${cardName}${costText} 是${parityText}，${outcomeText}${rewardText}`;
  }
  return '';
}

function renderFactionActionResult(state, faction) {
  const info = document.getElementById('factionActionInfo');
  if (!info) return {hasResult: false, message: '', html: ''};

  closeSharedFactionActionResultOnTurnHandoff(state);

  const result = state.last_action_result || null;
  const message = formatFactionActionResult(result);
  if (faction === 'red_army' && RED_ARMY_RESULT_ACTION_NAMES.has(result?.name) && !result.unavailable) {
    // Successful Red Army abilities already update the hand, deck, organizations, and
    // remaining-use counter. Do not create a redundant HUD result row or panel message.
    lastFactionActionResultKey = JSON.stringify(result);
    info.textContent = '';
    return {hasResult: false, message: '', html: ''};
  }
  if (SHARED_RESULT_MODAL_ACTION_NAMES.has(result?.name) && message) {
    const resultKey = JSON.stringify([
      state.turn_number ?? state.turn ?? null,
      turnPlayerId(state),
      result,
    ]);
    const usesSharedResultModal = SHARED_RESULT_MODAL_ACTION_NAMES.has(result.name) && !result.unavailable;
    if (lastFactionActionResultKey !== resultKey) {
      lastFactionActionResultKey = resultKey;
      if (result.unavailable) {
        showUnavailableActionModal(result.name, message);
      } else if (usesSharedResultModal) {
        const title = `${result.name}結果`;
        showActionMessageModal(title, message);
        activeSharedFactionActionResult = {
          gameId,
          currentPlayer: turnPlayerId(state),
          title,
        };
      } else {
        showActionMessageModal(`${result.name}結果`, message);
      }
    }
    const html = result.unavailable || usesSharedResultModal
      ? ''
      : `<div class="faction-action-result">${escapeHtml(message)}</div>`;
    info.innerHTML = html;
    return {hasResult: true, message, html};
  }

  lastFactionActionResultKey = null;

  if (faction === 'liberals') {
    const html = '<div class="faction-action-placeholder">發動後會以提示視窗向所有玩家公開翻到的卡牌與去向。</div>';
    info.innerHTML = html;
    return {hasResult: false, message: '', html};
  }

  if (faction === 'aomen') {
    const html = '<div class="faction-action-placeholder">發動後會以提示視窗向所有玩家公開猜測、翻牌與資源結果。</div>';
    info.innerHTML = html;
    return {hasResult: false, message: '', html};
  }

  if (faction === 'red_army') {
    info.textContent = '';
    return {hasResult: false, message: '', html: ''};
  }

  const ethnicRitualFactions = new Set(['zhuang','yi','bai','hani','dai','miao','tujia','dong','buyei','yao','li']);
  if (ethnicRitualFactions.has(faction)) {
    const html = '<div class="faction-action-placeholder">發動後會以提示視窗向所有玩家公開猜測、翻牌與資源結果。</div>';
    info.innerHTML = html;
    return {hasResult: false, message: '', html};
  }

  info.textContent = '';
  return {hasResult: false, message: '', html: ''};
}

function renderBaseSelection(state) {
  const panel = document.getElementById('baseSelectionPanel');
  const info = document.getElementById('baseSelectionInfo');
  const choicesEl = document.getElementById('baseSelectionChoices');
  if (!panel || !info || !choicesEl) return;

  const choiceData = state.pending_base_choices?.[playerId] || null;
  const labels = choiceData?.labels || [];
  const resolved = choiceData?.resolved || {};
  const inBaseSelection = state.game_phase === 'base_selection';

  if (!inBaseSelection) {
    panel.style.display = 'none';
    pendingBaseSelectionLabel = null;
    choicesEl.innerHTML = '';
    info.textContent = '';
    return;
  }

  if (!choiceData) {
    panel.style.display = 'none';
    pendingBaseSelectionLabel = null;
    choicesEl.innerHTML = '';
    info.textContent = '';
    return;
  }

  panel.style.display = 'block';

  const hasGeneric = labels.some(label => label.startsWith('任意'));
  choicesEl.innerHTML = '';

  if (!hasGeneric) {
    info.textContent = '請選擇你的根據地';
    labels.forEach(label => {
      const btn = document.createElement('button');
      btn.className = 'base-choice-btn';
      btn.textContent = label;
      btn.onclick = () => sendAction('set_base', { label, town: label });
      choicesEl.appendChild(btn);
    });
    return;
  }

  if (!pendingBaseSelectionLabel) {
    info.textContent = '請先選擇你的根據地類別';
    labels.forEach(label => {
      const btn = document.createElement('button');
      btn.className = 'base-choice-btn';
      btn.textContent = label;
      btn.onclick = () => {
        const resolvedTowns = resolved[label] || [];
        if (!label.startsWith('任意') || resolvedTowns.length <= 1) {
          const town = resolvedTowns[0] || label;
          sendAction('set_base', { label, town });
          return;
        }
        pendingBaseSelectionLabel = label;
        renderBaseSelection(state);
      };
      choicesEl.appendChild(btn);
    });
    return;
  }

  const towns = resolved[pendingBaseSelectionLabel] || [];
  info.textContent = `根據地類別：${pendingBaseSelectionLabel}，請選擇具體城鎮`;

  const back = document.createElement('button');
  back.className = 'base-choice-btn';
  back.textContent = '← 返回類別';
  back.onclick = () => {
    pendingBaseSelectionLabel = null;
    renderBaseSelection(state);
  };
  choicesEl.appendChild(back);

  towns.forEach(choice => {
    const btn = document.createElement('button');
    btn.className = 'base-choice-btn';
    btn.textContent = choice;
    btn.onclick = () => sendAction('set_base', { label: pendingBaseSelectionLabel, town: choice });
    choicesEl.appendChild(btn);
  });
}

function hexToRgbTuple(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!match) return [96, 165, 250];
  const n = parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// 依陣營代表色（factionNameColor，涵蓋全部 9 個陣營分類）算出戰況卡邊框/頭像/徽章共用的
// CSS variable，取代舊版逐一列舉 tone-xxx class 的作法（曾遺漏蒙古/滿洲/反賊等陣營，
// 只有陣營名稱字色正確、卡片其餘部位仍落到預設藍色）。
function factionToneStyle(factionId) {
  const [r, g, b] = hexToRgbTuple(factionNameColor(factionId) || '#60a5fa');
  const light = [r, g, b].map(c => Math.round(c + (255 - c) * 0.72));
  return `--tone-rgb:${r},${g},${b};--tone-light-rgb:${light[0]},${light[1]},${light[2]};`;
}

function playerBaseName(player) {
  const orgTowns = Object.keys(player?.orgs || {});
  if (player?.base) return player.base;
  if (player?.base_name) return player.base_name;
  if (orgTowns.length === 1) return orgTowns[0];
  if (orgTowns.length > 1) return orgTowns.join('、');
  return '未部署';
}

function renderPlayerStatusCards(state) {
  const target = document.getElementById('playerStatusOverview');
  if (!target) return;

  const players = state.players || [];
  if (!players.length) {
    target.innerHTML = '<div class="player-status-empty">尚未取得玩家戰況。</div>';
    return;
  }

  target.innerHTML = players.map(player => {
    const derivedTotalOrgs = Object.values(player.orgs || {}).reduce((a, b) => a + b, 0);
    const organizationCounts = player.organization_counts || {};
    const totalOrgs = organizationCounts.total ?? derivedTotalOrgs;
    const insideWallOrgs = organizationCounts.inside_wall ?? 0;
    const outsideWallOrgs = organizationCounts.outside_wall ?? (totalOrgs - insideWallOrgs);
    const money = player.resources?.money ?? 0;
    const propaganda = player.resources?.propaganda ?? 0;
    const handCount = player.hand?.length ?? 0;
    const deckCount = player.deck_count ?? 0;
    const discardPile = player.discard_pile || [];
    const discardVariants = player.discard_variants || [];
    const discardCount = player.discard_count ?? discardPile.length;
    const discardPreview = discardPile.length
      ? discardPile.map((card, index) => {
          const variantIndex = Number.parseInt(discardVariants[index]?.variant_index, 10);
          const variantAttr = Number.isInteger(variantIndex) ? ` data-card-variant-index="${variantIndex}"` : '';
          return `<button type="button" class="player-status-discard-card" data-card-name="${escapeHtml(card)}" data-card-zone="discard"${variantAttr} aria-label="查看 ${escapeHtml(card)} 完整卡面">${escapeHtml(card)}</button>`;
        }).join('')
      : '<span class="player-status-discard-empty">無</span>';
    const moves = player.moves_left ?? 0;
    const isCurrent = turnPlayerId(state) === player.id;
    const factionName = factionDisplayName(player.faction);
    const baseName = playerBaseName(player);
    const initial = escapeHtml(String(player.name || '?').slice(0, 1).toUpperCase());
    return `
      <article class="player-status-card${isCurrent ? ' current' : ''}" style="${factionToneStyle(player.faction)}">
        <div class="player-status-top">
          <div class="player-status-avatar">${initial}</div>
          <div class="player-status-id">
            <div class="player-status-name"${factionNameColor(player.faction) ? ` style="color:${factionNameColor(player.faction)}"` : ''}>${escapeHtml(player.name || '未命名玩家')}</div>
            <div class="player-status-subtitle">${isCurrent ? '當前行動玩家' : '玩家戰況'}</div>
          </div>
          ${isCurrent ? '<span class="player-status-current">當前玩家</span>' : ''}
        </div>
        <div class="player-status-badges">
          <span class="player-status-badge faction">陣營：${escapeHtml(factionName)}</span>
          <span class="player-status-badge">根據地：${escapeHtml(baseName)}</span>
        </div>
        <div class="player-status-stats">
          <div class="player-status-stat player-status-stat-organizations">
            <span>組織</span>
            <strong>${totalOrgs}</strong>
            <small>牆內 ${insideWallOrgs}／牆外 ${outsideWallOrgs}</small>
          </div>
          <div class="player-status-stat"><span>資金</span><strong>${money}</strong></div>
          <div class="player-status-stat"><span>宣傳</span><strong>${propaganda}</strong></div>
          <div class="player-status-stat"><span>手牌</span><strong>${handCount}</strong></div>
          <div class="player-status-stat"><span>牌庫</span><strong>${deckCount}</strong></div>
          <div class="player-status-stat"><span>棄牌</span><strong>${discardCount}</strong></div>
          <div class="player-status-stat"><span>移動</span><strong>${moves}</strong></div>
        </div>
        <div class="player-status-discard-preview">
          <span class="player-status-discard-label">棄牌堆</span>
          <div class="player-status-discard-list">${discardPreview}</div>
        </div>
      </article>`;
  }).join('');

  target.querySelectorAll('.player-status-discard-card[data-card-name]').forEach(cardButton => {
    cardButton.addEventListener('click', () => selectCardDetail(cardButton));
  });
}

// 個人資訊頁內 Tab：遊戲中隨時查看自己陣營的能力/規則限制/獲勝條件。
// 資料萃取邏輯與 lobby 的 renderFactionDetails 相同（能力=abilities 排除 setup/restriction 型；
// 規則與限制=setup_effects+special_rules+restrictions+setup/restriction 型能力；根據地能力併入能力）。
function victoryProgressText(goal, compact = false) {
  const requirements = goal.requirements || [];
  const missing = requirements.filter(req => !req.met);
  const gates = compact
    ? (missing.length ? `，尚缺 ${missing.length} 項` : '')
    : requirements.map(req => `｜${req.met ? '已達成' : '還需'}：${req.label}`).join('');
  const label = compact && goal.type === 'default_survival' ? '守住回合' : goal.label;
  return `${label} ${goal.current}/${goal.target}${gates}`;
}

function victoryProgressHud(state) {
  const goals = state.victory_progress || [];
  if (!goals.length) return '';
  const details = goals.map(goal => victoryProgressText(goal)).join(' 或 ');
  const scope = goals.length === 1 && ['牆內組織', '牆外組織'].includes(goals[0].label) ? '只計' : '';
  const summary = goals.map(goal => `<span>${escapeHtml(victoryProgressText(goal, true))}</span>`).join(' 或 ');
  const progress = goals.length === 1 && goals[0].target > 0
    ? Math.min(100, 100 * goals[0].current / goals[0].target) : 0;
  return `<button id="victoryProgress" type="button" onclick="setActiveGameView('myFaction')"
    style="--goal-progress:${progress}%" title="${escapeHtml(details)}｜點擊查看獲勝條件">勝利目標 · ${scope}${summary} ›</button>`;
}

function renderMyFactionView(state = window.lastGameState || {}) {
  const titleEl = document.getElementById('myFactionTitle');
  const bodyEl = document.getElementById('myFactionBody');
  if (!titleEl || !bodyEl) return;
  const me = (state.players || []).find(p => p.id === playerId);
  const myFactionTab = document.getElementById('myFactionBtn');
  if (myFactionTab) {
    const canRelocate = me?.faction === 'hong_kong' && !!state.hk_free_base_relocation;
    myFactionTab.textContent = canRelocate ? '我的陣營（可遷移）' : '我的陣營';
    myFactionTab.classList.toggle('attention', canRelocate);
  }
  if (!me || !me.faction) {
    titleEl.textContent = '尚未選擇陣營';
    bodyEl.innerHTML = '<div class="personal-info-empty">進入遊戲並選定陣營後，即可在這裡查看完整陣營資訊。</div>';
    return;
  }
  const factionId = me.faction;
  let opt = factionOptionById(factionId);
  if (!opt) {
    // family variant 只存在 variant_details 內的情況
    for (const category of availableFactionCategories) {
      for (const parent of (category.options || [])) {
        for (const v of Object.values(parent.variant_details || {})) {
          if (v && v.id === factionId) { opt = v; break; }
        }
      }
    }
  }
  if (!opt) {
    titleEl.textContent = factionDisplayName(factionId);
    bodyEl.innerHTML = '<div class="personal-info-empty">目前找不到這個陣營的詳細資料。</div>';
    return;
  }

  const baseName = me.base || null;
  const detailSource = (baseName && opt.variant_details) ? (opt.variant_details[baseName] || null) : null;
  const detail = detailSource || opt;
  const selectedBaseData = (detail.bases || []).find(base => base?.name === baseName) || null;
  const rawAbilities = [
    ...((detail.abilities_text || detail.abilities || [])),
    ...((selectedBaseData?.abilities) || []),
  ];
  const renderItem = item => typeof item === 'string'
    ? item
    : [item.name_override || item.name, item.trigger, item.effect].filter(Boolean).join('：');
  const abilities = rawAbilities.filter(item => !(typeof item === 'object' && item && ['setup', 'restriction'].includes(item.type)));
  const rules = [
    ...(detail.setup_effects || []),
    ...(detail.special_rules || []),
    ...(detail.restrictions || []),
    ...rawAbilities
      .filter(item => typeof item === 'object' && item && ['setup', 'restriction'].includes(item.type))
      .map(renderItem),
  ];
  const wins = detail.win_condition_text
    ? [detail.win_condition_text]
    : (detail.win_conditions || []).map(humanizeWinCondition);

  const color = factionNameColor(factionId) || '#e5ecf5';
  titleEl.innerHTML = `<span style="color:${color};font-weight:800">${escapeHtml(factionDisplayName(factionId))}</span>`;
  const section = (label, items) => `
    <div class="faction-detail-section-title">${label}</div>
    <ul>${(items.length ? items : ['（暫無資料）']).map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul>`;
  const hkBaseOverview = hongKongBaseOverviewItems(detail, baseName);
  const occupiedTowns = new Set((state.players || []).flatMap(player =>
    Object.entries(player.orgs || {}).filter(([, count]) => Number(count) > 0).map(([town]) => town)
  ));
  const ownOrganizationTowns = new Set(
    Object.entries(me.orgs || {}).filter(([, count]) => Number(count) > 0).map(([town]) => town)
  );
  const hkRelocationTargets = factionId === 'hong_kong'
    ? (detail.bases || []).filter(base => base?.type === 'relocatable')
    : [];
  const hkRelocationPanel = factionId === 'hong_kong' && state.hk_free_base_relocation
    ? `<section class="hk-base-relocation-panel">
        <div class="faction-detail-section-title">香港抗暴之戰：免費遷移根據地</div>
        <p>請選擇一個新根據地；亦可留在目前的 ${escapeHtml(baseDisplayName(baseName))}。</p>
        <div class="hk-base-relocation-actions">
          ${hkRelocationTargets.map(base => {
            const occupied = occupiedTowns.has(base.name);
            const occupiedByOwnOrganization = ownOrganizationTowns.has(base.name);
            const blockedByOtherOrganization = occupied && !occupiedByOwnOrganization;
            const occupancyLabel = blockedByOtherOrganization ? '（已有其他陣營組織）' : '';
            return `<button type="button" class="base-choice-btn" data-hk-relocate-town="${escapeHtml(base.name)}" ${blockedByOtherOrganization ? 'disabled' : ''}>遷移至${escapeHtml(baseDisplayName(base.name))}${occupancyLabel}</button>`;
          }).join('')}
          <button type="button" class="base-choice-btn" data-hk-keep-base="1">留在${escapeHtml(baseDisplayName(baseName))}</button>
        </div>
      </section>`
    : '';
  bodyEl.innerHTML = [
    hkRelocationPanel,
    hkBaseOverview.length ? section('根據地遷移與能力', hkBaseOverview) : section('根據地', baseName ? [baseDisplayName(baseName)] : []),
    section('目前生效能力', abilities.map(renderItem)),
    section('規則與限制', rules),
    section('獲勝條件', wins),
    state.victory_progress?.length
      ? section('有效進度（回合結束時判定）', state.victory_progress.map(goal => victoryProgressText(goal)))
      : '',
  ].join('');
  bodyEl.querySelectorAll('[data-hk-relocate-town]').forEach(button => {
    button.addEventListener('click', () => {
      button.disabled = true;
      sendAction('relocate_base', {town: button.dataset.hkRelocateTown});
    });
  });
  bodyEl.querySelector('[data-hk-keep-base]')?.addEventListener('click', event => {
    event.currentTarget.disabled = true;
    sendAction('keep_hong_kong_base');
  });
}

// 陣營公開資料（factions catalog）查某陣營+根據地變體的獲勝條件文字，邏輯與
// renderMyFactionView 的 wins 萃取一致，供「其他玩家獲勝條件」欄重用。
function factionWinConditionItemsFor(factionId, baseName) {
  let opt = factionOptionById(factionId);
  if (!opt) {
    outer:
    for (const category of availableFactionCategories) {
      for (const parent of (category.options || [])) {
        for (const v of Object.values(parent.variant_details || {})) {
          if (v && v.id === factionId) { opt = v; break outer; }
        }
      }
    }
  }
  if (!opt) return [];
  const detailSource = (baseName && opt.variant_details) ? (opt.variant_details[baseName] || null) : null;
  const detail = detailSource || opt;
  return detail.win_condition_text
    ? [detail.win_condition_text]
    : (detail.win_conditions || []).map(humanizeWinCondition);
}

// 紅軍沒有個人時代關卡，「我的陣營」右欄改列出桌上每位其他玩家的陣營與獲勝條件，
// 方便紅軍規劃壓制策略（2026-09-06 使用者需求）。只用陣營公開資料與
// state.players 的 name/faction/base，不觸碰手牌等私人欄位。
function renderOtherPlayersWinConditionsPane(state, els) {
  const { paneEl, panelLabelEl, titleEl, statusEl, summaryEl, bodyEl } = els;
  if (panelLabelEl) panelLabelEl.textContent = '其他玩家獲勝條件';
  titleEl.textContent = '非紅軍的獲勝條件';
  const others = (state.players || []).filter(p => p.id !== playerId);
  statusEl.textContent = `共 ${others.length} 位其他玩家`;
  statusEl.className = 'my-era-stage-status unavailable';
  summaryEl.textContent = '僅列出玩家名稱、陣營與獲勝條件，不包含手牌等私人資訊。';
  bodyEl.classList.remove('era-card-art-active');
  paneEl.classList.remove('era-card-art-active');

  if (!others.length) {
    bodyEl.innerHTML = '<div class="personal-info-empty">目前沒有其他玩家。</div>';
    return;
  }

  bodyEl.innerHTML = others.map(p => {
    if (!p.faction) {
      return `
        <section class="my-era-stage-section">
          <div class="era-achievement-section-title">${escapeHtml(p.name)}</div>
          <div class="modal-body-text">尚未選擇陣營</div>
        </section>`;
    }
    const color = factionNameColor(p.faction) || '#e5ecf5';
    const wins = factionWinConditionItemsFor(p.faction, p.base);
    const winsMarkup = wins.length
      ? `<ul class="my-era-stage-other-wins">${wins.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
      : '<div class="modal-body-text">（暫無資料）</div>';
    return `
      <section class="my-era-stage-section">
        <div class="era-achievement-section-title"><span style="color:${color};font-weight:800">${escapeHtml(p.name)}</span>｜${escapeHtml(factionDisplayName(p.faction))}</div>
        ${winsMarkup}
      </section>`;
  }).join('');
}

// 「我的陣營」右欄時代關卡：未達成前也可隨時查看自己的完整卡面與雙方效果。
// 後端只投影觀看者所屬陣營大類的關卡，避免把其他玩家的個人資訊混進來。
function renderMyEraStageView(state = window.lastGameState || {}) {
  const paneEl = document.getElementById('myEraStagePane');
  const panelLabelEl = document.getElementById('myEraStagePanelLabel');
  const titleEl = document.getElementById('myEraStageTitle');
  const statusEl = document.getElementById('myEraStageStatus');
  const summaryEl = document.getElementById('myEraStageSummary');
  const bodyEl = document.getElementById('myEraStageBody');
  if (!paneEl || !titleEl || !statusEl || !summaryEl || !bodyEl) return;

  const me = (state.players || []).find(p => p.id === playerId);

  if (me?.faction === 'red_army') {
    renderOtherPlayersWinConditionsPane(state, { paneEl, panelLabelEl, titleEl, statusEl, summaryEl, bodyEl });
    return;
  }
  if (panelLabelEl) panelLabelEl.textContent = '時代關卡';

  const stage = state.my_era_stage || null;
  const factionColor = factionNameColor(me?.faction) || '#e5ecf5';

  if (!stage) {
    titleEl.textContent = '無個人時代關卡';
    statusEl.textContent = '此陣營沒有專屬時代關卡';
    statusEl.className = 'my-era-stage-status unavailable';
    summaryEl.textContent = '目前找不到這個陣營對應的時代關卡資料。';
    bodyEl.innerHTML = '';
    bodyEl.classList.remove('era-card-art-active');
    paneEl.classList.remove('era-card-art-active');
    return;
  }

  titleEl.innerHTML = `<span style="color:${factionColor};font-weight:800">${escapeHtml(stage.name || '時代關卡')}</span>`;
  const remainText = stage.remaining == null ? '持續至遊戲結束' : `剩餘 ${stage.remaining} 回合`;
  statusEl.textContent = stage.active
    ? `條件已達成｜${remainText}`
    : (stage.achieved ? '條件已達成｜效果已結束' : '尚未達成');
  statusEl.className = `my-era-stage-status ${stage.achieved ? 'active' : 'pending'}`;
  summaryEl.textContent = stage.summary_text || '';
  const section = (label, text) => `
    <section class="my-era-stage-section">
      <div class="era-achievement-section-title">${label}</div>
      <div class="modal-body-text">${escapeHtml(text || '（暫無資料）')}</div>
    </section>`;
  const fallbackMarkup = [
    section('觸發條件', stage.trigger_text),
    section('紅軍壓制', stage.success_text),
    section('革命反撲', stage.fail_text),
    section('效果期限', stage.duration_text),
  ].join('');
  const hasArt = Boolean(eraCardArtUrl(stage));
  bodyEl.innerHTML = eraCardArtMarkup(stage, fallbackMarkup);
  bodyEl.classList.toggle('era-card-art-active', hasArt);
  paneEl.classList.toggle('era-card-art-active', hasArt);
}

// 勝利畫面（2026-07-19）：state.winner 之前從未被前端顯示，遊戲結束毫無提示
//（20 回合自動桌測發現）。winner 的值是「red_army」或獲勝玩家的名字（見 victory.py）。
let victoryModalDismissedFor = null;
const VICTORY_ENDING_ART_VERSION = '20260806-ai-v3';

function victoryEndingArtUrl(sceneKey) {
  return sceneKey
    ? `/static/victory-art/${encodeURIComponent(sceneKey)}.png?v=${VICTORY_ENDING_ART_VERSION}`
    : '';
}

let victoryArtViewerReturnFocus = null;

function victoryArtViewerIsOpen() {
  return document.getElementById('victoryArtViewer')?.getAttribute('aria-hidden') === 'false';
}

function openVictoryArtViewer() {
  const viewer = document.getElementById('victoryArtViewer');
  const viewerImage = document.getElementById('victoryArtViewerImage');
  const sourceImage = document.getElementById('victoryEndingArt');
  const closeButton = document.getElementById('victoryArtViewerClose');
  if (victoryArtViewerIsOpen()) return true;
  if (!viewer || !viewerImage || !sourceImage?.complete || !sourceImage.naturalWidth) return false;

  victoryArtViewerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  viewerImage.src = sourceImage.currentSrc || sourceImage.src;
  viewerImage.alt = `${document.getElementById('victoryEndingTitle')?.textContent || '勝利結局'}完整插畫`;
  viewer.style.display = 'flex';
  viewer.setAttribute('aria-hidden', 'false');
  document.body.classList.add('victory-art-viewer-open');
  requestAnimationFrame(() => closeButton?.focus());
  return true;
}

// 遊戲結束後保留最後一張勝利插畫。勝利視窗縮小後，Joy-Con／鍵盤 Y 仍可重新開啟；
// 這只重開既有圖片 viewer，不重新執行勝利結算、音效或任何遊戲狀態變更。
window.RedlineVictoryArt = Object.freeze({
  available() {
    const state = window.lastGameState || {};
    const sourceImage = document.getElementById('victoryEndingArt');
    return Boolean(state.winner && sourceImage?.complete && sourceImage.naturalWidth);
  },
  open() {
    return this.available() ? openVictoryArtViewer() : false;
  },
  isOpen: victoryArtViewerIsOpen,
});

// Joy-Con 說明圖（遊戲選單內的「Joy-Con 功能表」開啟；不是遊戲頁面）。關閉後焦點回到導覽列的「遊戲選單」按鈕。
function joyconHelpIsOpen() {
  return document.getElementById('joyconHelpModal')?.getAttribute('aria-hidden') === 'false';
}

function openJoyconHelp() {
  const modal = document.getElementById('joyconHelpModal');
  if (!modal || joyconHelpIsOpen()) return;
  modal.style.display = 'flex';
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('joycon-help-open');
  const scroll = document.getElementById('joyconHelpScroll');
  if (scroll) { scroll.scrollTop = 0; scroll.scrollLeft = 0; }
  requestAnimationFrame(() => document.getElementById('joyconHelpCloseBtn')?.focus());
}

function closeJoyconHelp() {
  const modal = document.getElementById('joyconHelpModal');
  if (!modal || !joyconHelpIsOpen()) return;
  modal.style.display = 'none';
  modal.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('joycon-help-open');
  const btn = document.getElementById('gameMenuBtn');
  if (btn?.isConnected) btn.focus({ preventScroll: true });
}

const JOYCON_FIRST_COMMAND_HELP_KEY = 'redline.joycon-first-command-help.v1';
const joyconControlModeByGame = new Map();
const joyconControlModeRequests = new Map();
const joyconFirstCommandHelpShown = new Set();
let joyconFirstCommandHelpTimer = null;
let joyconFirstCommandHelpObserver = null;

function joyconFirstCommandHelpStorageKey() {
  if (!gameId || !playerId) return null;
  return `${JOYCON_FIRST_COMMAND_HELP_KEY}:${gameId}:${playerId}`;
}

function joyconFirstCommandHelpWasShown() {
  const key = joyconFirstCommandHelpStorageKey();
  if (!key) return true;
  if (joyconFirstCommandHelpShown.has(key)) return true;
  try { return localStorage.getItem(key) === 'shown'; } catch { return false; }
}

function rememberJoyconFirstCommandHelp() {
  const key = joyconFirstCommandHelpStorageKey();
  if (!key) return;
  joyconFirstCommandHelpShown.add(key);
  try { localStorage.setItem(key, 'shown'); } catch { /* private browsing/storage blocked: current page still guards via the open modal */ }
}

function knownJoyconControlMode() {
  if (latestLobbyState?.control_mode) return latestLobbyState.control_mode;
  if (gameId && joyconControlModeByGame.has(gameId)) return joyconControlModeByGame.get(gameId);
  if (gameId && playerId && window.RedlineHotSeat?.isLocalSeat?.(gameId, playerId)) return 'joycon';
  return null;
}

function requestJoyconControlMode() {
  if (!gameId || joyconControlModeRequests.has(gameId) || joyconControlModeByGame.has(gameId)) return;
  const requestedGameId = gameId;
  const request = fetch(`/lobby/${encodeURIComponent(requestedGameId)}`)
    .then(response => response.ok ? response.json() : null)
    .then(lobby => {
      const mode = lobby?.control_mode === 'joycon' ? 'joycon' : 'computer';
      joyconControlModeByGame.set(requestedGameId, mode);
      if (gameId === requestedGameId) scheduleJoyconFirstCommandHelp(window.lastGameState);
    })
    .catch(() => {})
    .finally(() => joyconControlModeRequests.delete(requestedGameId));
  joyconControlModeRequests.set(requestedGameId, request);
}

function anotherModalIsVisible() {
  const scopes = window.RedlineControllerCore?.MODAL_SCOPES || [];
  return scopes.some(({ id }) => {
    if (!id || id === 'joyconHelpModal') return false;
    const modal = document.getElementById(id);
    if (!modal) return false;
    const style = getComputedStyle(modal);
    const shown = style.display !== 'none' && style.visibility !== 'hidden' && modal.getClientRects().length > 0;
    return shown;
  });
}

function maybeOpenJoyconFirstCommandHelp(state = window.lastGameState) {
  joyconFirstCommandHelpTimer = null;
  if (!state || !gameId || !playerId || joyconFirstCommandHelpWasShown()) return;
  // A timer queued on the last turn can fire after the victory dialog is minimized.
  if (state.game_phase === 'finished' || window.lastGameState?.game_phase === 'finished') return;
  const mode = knownJoyconControlMode();
  if (!mode) {
    requestJoyconControlMode();
    return;
  }
  if (mode !== 'joycon') return;

  const me = (state.players || []).find(player => player.id === playerId);
  const activeView = document.querySelector('#gameTabs .game-tab.active')?.dataset.view;
  const gameShell = document.getElementById('gameShell');
  const privacyMasked = document.documentElement.dataset.hotseat === 'masked';
  const ready = !!me?.faction && !!me?.base && activeView === 'command'
    && gameShell && getComputedStyle(gameShell).display !== 'none'
    && !privacyMasked && !state.game_over;
  // render()、分頁切換及 hot-seat 狀態更新會再次檢查。不要輪詢已結束或永久不符合資格的牌局。
  if (!ready || anotherModalIsVisible()) return;

  rememberJoyconFirstCommandHelp();
  openJoyconHelp();
}

function scheduleJoyconFirstCommandHelp(state = window.lastGameState) {
  if (joyconFirstCommandHelpTimer || joyconFirstCommandHelpWasShown()) return;
  joyconFirstCommandHelpTimer = setTimeout(() => maybeOpenJoyconFirstCommandHelp(state), 250);
}

function observeJoyconFirstCommandHelpEligibility() {
  if (joyconFirstCommandHelpObserver || typeof MutationObserver !== 'function') return;
  joyconFirstCommandHelpObserver = new MutationObserver(() => scheduleJoyconFirstCommandHelp(window.lastGameState));
  const targets = [
    document.documentElement,
    document.getElementById('gameShell'),
    ...document.querySelectorAll('#gameTabs .game-tab'),
    ...(window.RedlineControllerCore?.MODAL_SCOPES || [])
      .map(({ id }) => document.getElementById(id))
      .filter(Boolean),
  ];
  for (const target of new Set(targets.filter(Boolean))) {
    joyconFirstCommandHelpObserver.observe(target, {
      attributes: true,
      attributeFilter: ['class', 'style', 'aria-hidden', 'data-hotseat'],
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const modal = document.getElementById('joyconHelpModal');
  if (!modal) return;
  observeJoyconFirstCommandHelpEligibility();
  document.getElementById('joyconHelpCloseBtn')?.addEventListener('click', () => closeJoyconHelp());
  modal.addEventListener('click', (event) => { if (event.target === modal) closeJoyconHelp(); });
  document.addEventListener('keydown', (event) => {
    if (!joyconHelpIsOpen()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeJoyconHelp();
    } else if (event.key === 'Tab') {
      const close = document.getElementById('joyconHelpCloseBtn');
      const scroll = document.getElementById('joyconHelpScroll');
      event.preventDefault();
      (document.activeElement === close ? scroll : close)?.focus();
    }
  });
});

function closeVictoryArtViewer(restoreFocus = true) {
  const viewer = document.getElementById('victoryArtViewer');
  if (!viewer || !victoryArtViewerIsOpen()) return;
  viewer.style.display = 'none';
  viewer.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('victory-art-viewer-open');
  if (restoreFocus && victoryArtViewerReturnFocus?.isConnected) victoryArtViewerReturnFocus.focus();
  victoryArtViewerReturnFocus = null;
}

// 結局敘事（2026-08-06 使用者需求）：依勝利陣營呈現客製化的「大局勢」文字，把牆內/牆外
// 組織總數直接寫進敘事本身。優先用完整 faction_id（例如 taiwan_green/taiwan_blue 各自
// 獨立一段），沒有專屬敘事的陣營則退回 factionCategoryOf() 分類（tibet/uyghur 的多個
// 流亡據點共用同一段、rebel 分類的十幾個地方勢力共用同一套樣板並帶入陣營名稱）。
const VICTORY_ENDING_NARRATIVES = {
  red_army: (ctx) => ({
    title: '紅色鐵幕，籠罩天下',
    body: `紅軍以絕對優勢碾碎了最後的反抗。牆內組織僅剩 ${ctx.insideWallTotal} 個苟延殘喘，${ctx.outsideWallTotal} 個殘部倉皇退守牆外——但那裡也不再安全。廣播裡只剩一種聲音，街頭只剩一種顏色。這是一個沒有異議、沒有光的年代，其他陣營生靈塗炭，只能在陰影裡等待下一次機會。`,
  }),
  red_army_triumph: (ctx) => ({
    title: '赤旗遍寰宇，天下歸一統',
    body: `最後的抵抗已被掃進歷史。牆內 ${ctx.insideWallTotal} 個組織與牆外 ${ctx.outsideWallTotal} 個據點盡數納入紅色秩序，艦隊橫跨七海，赤旗插遍世界每一座首都。從此只有一種道路、一個意志、一個永不落幕的新時代——在紅軍眼中，這不是征服，而是全人類終於完成了統一。`,
  }),
  taiwan_green: (ctx) => ({
    title: '自由之島，燈火通明',
    body: `本土社團遍地開花，牆內 ${ctx.insideWallTotal} 個組織已經紮根、牆外 ${ctx.outsideWallTotal} 個持續在海外串聯。臺灣人民用選票與街頭守住了得來不易的民主——言論自由、公民社會、經濟活力，一樣不缺。這座島嶼證明了：自由與繁榮，從來不是紅色政權能夠恩賜的東西。`,
  }),
  taiwan_blue: (ctx) => ({
    title: '光復大陸，指日可待',
    body: `自由中國的旗幟重新升起。牆內已滲透 ${ctx.insideWallTotal} 個組織、牆外還有 ${ctx.outsideWallTotal} 個作為後援，反攻大陸的作戰計畫正式啟動——這一次，不再是紙上談兵。街頭巷尾開始流傳同一句話：山河終將光復，只是時間問題。`,
  }),
  hong_kong: (ctx) => ({
    title: '獅子山下，重見天日',
    body: `牆外 ${ctx.outsideWallTotal} 個組織撐住了最艱難的歲月，牆內 ${ctx.insideWallTotal} 個火種也終於燒了起來。石屎森林裡重新響起熟悉的廣東話與自由的歌聲，這座曾經被高牆包圍的城市，終於等到了屬於自己的黎明。`,
  }),
  uyghur: (ctx) => ({
    title: '東突厥斯坦，重獲自由',
    body: `牆內 ${ctx.insideWallTotal} 個組織裡的同胞終於走出鐵絲網，牆外 ${ctx.outsideWallTotal} 個離散的聲音也終於被世界聽見。天山南北重新飄揚起屬於自己的旗幟，那些被抹去的語言、信仰與名字，一件一件被找回來。`,
  }),
  tibet: (ctx) => ({
    title: '雪域高原，經幡再揚',
    body: `牆內 ${ctx.insideWallTotal} 個組織守住了寺院與村莊，牆外 ${ctx.outsideWallTotal} 個流亡多年的聲音終於等到歸鄉的消息。雪山之巔重新掛起五色經幡，誦經聲隨風傳遍整片高原——雪域重光，不再只是一句口號。`,
  }),
  manchuria: (ctx) => ({
    title: '白山黑水，滿洲復國',
    body: `牆內 ${ctx.insideWallTotal} 個組織、牆外 ${ctx.outsideWallTotal} 個海外力量終於等到這一天。白山黑水之間重新立起屬於滿洲的旗幟，那段被刻意遺忘的歷史，終於有人願意重新提起、重新書寫。`,
  }),
  mongol: (ctx) => ({
    title: '長生天下，重歸一統',
    body: `牆內 ${ctx.insideWallTotal} 個組織一路串聯到了內蒙古的每一座敖包，牆外 ${ctx.outsideWallTotal} 個力量也隨之呼應——大蒙古的版圖不再只存在於史書裡。草原重新連成一片，連內蒙古都一併囊括其中，長生天下，終於再次一統。`,
  }),
  kazakh: (ctx) => ({
    title: '伊犁河畔，重見天日',
    body: `牆內 ${ctx.insideWallTotal} 個組織撐過了最漫長的寒冬，牆外 ${ctx.outsideWallTotal} 個力量隨即呼應而來。伊犁河谷重新響起哈薩克的牧歌，那些消失在集中營裡的名字，終於一個一個被找回、被記得。`,
  }),
  // 使用者要求（2026-08-06）：反賊分類底下十幾個地方勢力（滇/苗/傣/晉/齊/吳越/粵…等）
  // 不需要各自獨立一段敘事，統一用「反賊大團結」的角度呈現——以實際獲勝的那個陣營為
  // 號召者，但強調是全體反抗勢力聯合的成果，不是單一地方勢力獨吞天下。
  rebel: (ctx) => ({
    title: '烽火燎原，反賊大團結',
    body: `牆內 ${ctx.insideWallTotal} 個地下組織、牆外 ${ctx.outsideWallTotal} 個海外力量紛紛響應——以${ctx.winnerFactionName}為首，各地反抗勢力放下彼此的歧異，結成統一戰線。從西南到東北，烽火在紅色版圖上連成一片，紅軍再也無法各個擊破。這是屬於全體反賊的勝利，不是任何一方的獨吞。`,
  }),
};

function victoryEndingNarrative(factionId, ctx) {
  if (!factionId) return null;
  const perspectiveKey = factionId === 'red_army' && ctx.viewerFaction === 'red_army'
    ? 'red_army_triumph'
    : factionId;
  const sceneKey = VICTORY_ENDING_NARRATIVES[perspectiveKey] ? perspectiveKey : factionCategoryOf(factionId);
  const template = VICTORY_ENDING_NARRATIVES[sceneKey];
  return template ? { ...template(ctx), sceneKey } : null;
}

function victoryNarrativeOrganizationTotals(players, winnerPlayer, winnerFaction) {
  // 紅軍結局中的「苟延殘喘／殘部」只描述落敗的非紅軍陣營。紅軍自己的組織仍
  // 保留在下方逐玩家摘要表，但不能混進這兩個敘事數字。紅軍觀看者會使用另一套
  // triumph 文案，仍然是在描述被納入紅色秩序的抵抗組織，因此沿用同一組非紅軍
  // 數字。非紅軍結局只描述主獲勝方自己的成果；共同勝利者另列於 UI，不會默認
  // 加進主獲勝方的敘事數字。
  const narrativePlayers = winnerFaction === 'red_army'
    ? (players || []).filter(player => player?.faction !== 'red_army')
    : (winnerPlayer ? [winnerPlayer] : []);
  return narrativePlayers.reduce((totals, player) => {
    totals.insideWallTotal += Number(player?.organization_counts?.inside_wall ?? 0) || 0;
    totals.outsideWallTotal += Number(player?.organization_counts?.outside_wall ?? 0) || 0;
    return totals;
  }, { insideWallTotal: 0, outsideWallTotal: 0 });
}

function renderVictoryModal(state) {
  const overlay = document.getElementById('victoryModal');
  const badge = document.getElementById('victoryBadge');
  if (!overlay || !badge) return;
  const winner = state.winner;
  if (!winner) {
    closeVictoryArtViewer(false);
    overlay.style.display = 'none';
    badge.style.display = 'none';
    victoryModalDismissedFor = null;
    return;
  }
  const players = state.players || [];
  const winnerPlayer = players.find(p => state.winner_player_id && p.id === state.winner_player_id)
    || players.find(p => p.name === winner)
    || (winner === 'red_army' ? players.find(p => p.faction === 'red_army') : null);
  const winnerFaction = winnerPlayer?.faction || (winner === 'red_army' ? 'red_army' : null);
  const winnerColor = factionNameColor(winnerFaction) || '#e5ecf5';
  const winnerLabel = escapeHtml(winnerPlayer?.name || winner);
  const factionText = winnerFaction ? factionDisplayName(winnerFaction) : '';

  if (victoryModalDismissedFor === winner) {
    closeVictoryArtViewer(false);
    overlay.style.display = 'none';
    badge.style.display = 'block';
    badge.innerHTML = `遊戲結束：<span style="color:${winnerColor}">${winnerLabel}</span> 獲勝｜點擊查看結果`;
    return;
  }

  document.getElementById('victoryTitle').innerHTML =
    `<span style="color:${winnerColor};font-weight:800">${winnerLabel}</span> 獲勝`;
  document.getElementById('victorySubtitle').textContent =
    factionText ? `${factionText}｜第 ${state.turn ?? '?'} 回合結算` : `第 ${state.turn ?? '?'} 回合結算`;

  const coEl = document.getElementById('victoryCoWinners');
  const coWinners = state.co_winners || [];
  if (coWinners.length) {
    coEl.style.display = 'block';
    coEl.textContent = `共同勝利者：${coWinners.join('、')}`;
  } else {
    coEl.style.display = 'none';
  }

  // 紅軍勝利只統計非紅軍陣營的牆內／牆外組織；其他勝利者只統計主獲勝玩家。
  // 共同勝利者另列，不會默認加總到主獲勝方敘述。
  // 逐玩家摘要表仍顯示每位玩家的真實數字，不受敘事篩選影響。
  const { insideWallTotal, outsideWallTotal } = victoryNarrativeOrganizationTotals(players, winnerPlayer, winnerFaction);

  const endingEl = document.getElementById('victoryEnding');
  const endingSceneEl = document.getElementById('victoryEndingScene');
  const endingArtEl = document.getElementById('victoryEndingArt');
  const endingTitleEl = document.getElementById('victoryEndingTitle');
  const endingBodyEl = document.getElementById('victoryEndingBody');
  if (endingEl && endingTitleEl && endingBodyEl) {
    const ending = victoryEndingNarrative(winnerFaction, {
      insideWallTotal,
      outsideWallTotal,
      winnerFactionName: factionText,
      viewerFaction: players.find(p => p.id === playerId)?.faction || null,
    });
    if (ending) {
      endingEl.style.display = 'block';
      endingEl.style.setProperty('--victory-ending-accent', winnerColor);
      endingTitleEl.textContent = ending.title;
      endingBodyEl.textContent = ending.body;
      if (endingSceneEl) {
        endingSceneEl.className = 'victory-ending-scene' + (ending.sceneKey ? ` victory-ending-scene--${ending.sceneKey}` : '');
        endingSceneEl.setAttribute('aria-label', `查看「${ending.title}」完整插畫`);
      }
      if (endingArtEl) {
        const artUrl = victoryEndingArtUrl(ending.sceneKey);
        endingArtEl.onload = () => endingSceneEl?.classList.add('victory-ending-scene-loaded');
        endingArtEl.onerror = () => endingSceneEl?.classList.add('victory-ending-scene-error');
        if (endingArtEl.getAttribute('src') !== artUrl) endingArtEl.setAttribute('src', artUrl);
        if (endingArtEl.complete && endingArtEl.naturalWidth > 0) {
          endingSceneEl?.classList.add('victory-ending-scene-loaded');
        }
      }
    } else {
      endingEl.style.display = 'none';
    }
  }

  const summary = document.getElementById('victorySummary');
  const rows = players.map(p => {
    const orgCounts = p.organization_counts || {};
    const totalOrgs = orgCounts.total ?? Object.values(p.orgs || {}).reduce((a, b) => a + b, 0);
    const insideWall = orgCounts.inside_wall ?? 0;
    const outsideWall = orgCounts.outside_wall ?? Math.max(0, totalOrgs - insideWall);
    const color = factionNameColor(p.faction) || '#e5ecf5';
    const isWinner = p === winnerPlayer;
    return `
      <div class="victory-summary-row${isWinner ? ' winner-row' : ''}">
        <span class="victory-player-name" style="color:${color}">${escapeHtml(p.name)}${isWinner ? '&nbsp;🏆' : ''}</span>
        <span>${escapeHtml(factionDisplayName(p.faction))}</span>
        <span>組織 ${totalOrgs}</span>
        <span>牆內 ${insideWall}</span>
        <span>牆外 ${outsideWall}</span>
        <span>資金 ${p.resources?.money ?? 0}</span>
        <span>宣傳 ${p.resources?.propaganda ?? 0}</span>
      </div>`;
  }).join('');
  summary.innerHTML = `
    <div class="victory-summary-row header">
      <span>玩家</span><span>陣營</span><span>組織</span><span>牆內</span><span>牆外</span><span>資金</span><span>宣傳</span>
    </div>${rows}`;

  const victoryGlass = overlay.querySelector('.victory-glass');
  if (victoryGlass) {
    victoryGlass.classList.toggle('victory-summary-many-players', players.length >= 5);
    const endingCopyLength = endingEl?.style.display !== 'none' ? (endingBodyEl?.textContent || '').length : 0;
    victoryGlass.classList.toggle('victory-ending-copy-long', endingCopyLength >= 90);
    victoryGlass.scrollTop = 0;
  }

  badge.style.display = 'none';
  overlay.style.display = 'flex';
}

document.addEventListener('DOMContentLoaded', () => {
  const endingScene = document.getElementById('victoryEndingScene');
  if (endingScene) {
    endingScene.addEventListener('click', openVictoryArtViewer);
    endingScene.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openVictoryArtViewer();
    });
  }

  const artViewer = document.getElementById('victoryArtViewer');
  if (artViewer) artViewer.addEventListener('click', (event) => {
    if (event.target === artViewer) closeVictoryArtViewer();
  });
  document.getElementById('victoryArtViewerImage')?.addEventListener('click', event => event.stopPropagation());
  document.getElementById('victoryArtViewerClose')?.addEventListener('click', () => closeVictoryArtViewer());
  document.addEventListener('keydown', (event) => {
    if (victoryArtViewerIsOpen()) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeVictoryArtViewer();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        document.getElementById('victoryArtViewerClose')?.focus();
      }
      return;
    }
    const target = event.target;
    const typing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if (!typing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
      && event.key.toLowerCase() === 'y' && window.RedlineVictoryArt?.open()) {
      event.preventDefault();
    }
  });

  const minimizeBtn = document.getElementById('victoryMinimizeBtn');
  if (minimizeBtn) minimizeBtn.addEventListener('click', () => {
    closeVictoryArtViewer(false);
    victoryModalDismissedFor = (window.lastGameState || {}).winner || null;
    if (window.lastGameState) renderVictoryModal(window.lastGameState);
  });
  const badge = document.getElementById('victoryBadge');
  if (badge) badge.addEventListener('click', () => {
    victoryModalDismissedFor = null;
    if (window.lastGameState) renderVictoryModal(window.lastGameState);
  });

});

// The log rolls at 100 entries. Consume every new public action, not only the last one.
let roomActivityLog = null;

function sendRoomChat(text) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !text.trim()) return false;
  ws.send(JSON.stringify({action: 'chat', text}));
  return true;
}

function newActivityStart(entries) {
  if (!roomActivityLog) return entries.length;
  for (let overlap = Math.min(roomActivityLog.length, entries.length); overlap > 0; overlap--) {
    const start = roomActivityLog.length - overlap;
    if (entries.slice(0, overlap).every((entry, i) => entry === roomActivityLog[start + i])) return overlap;
  }
  return 0;
}

function renderRoomActivity(state) {
  const entries = state.action_log || [];
  const start = newActivityStart(entries);
  roomActivityLog = entries.slice();
  if (window.RedlineHotSeat?.aiPublicActive?.()) return;
  const players = state.players || [];
  const playerNames = players.map(p => p.name);
  for (const raw of entries.slice(start)) {
    const text = raw.replace(/^\[Turn \d+\]\s*/, '');
    // Legacy entries have names, not IDs. Never attribute an ambiguous line to a peer.
    const endTurnName = text.match(/^End of turn for (.+)$/)?.[1];
    const matches = players.filter(p => p.name && (endTurnName ? p.name === endTurnName : text.startsWith(p.name)));
    if (matches.length !== 1 || matches[0].id === playerId) continue;
    const actor = matches[0];
    const detail = endTurnName ? '結束回合'
      : localizePeerActionNoticeText({ actor, text, playerNames }).slice(actor.name.length).trim();
    window.RedlineTimeline.append('activity', actor.name, detail);
  }
}

function localizePeerActionNoticeText({ actor, text, playerNames = [] }) {
  const actorName = actor?.name || '';
  const detail = text.startsWith(actorName) ? text.slice(actorName.length).trim() : text.trim();
  if (!/[A-Za-z]{3,}/.test(detail)) return text;

  const finish = (localizedDetail) => {
    const residual = [actorName, ...playerNames]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .reduce((value, name) => value.split(name).join(''), localizedDetail);
    return `${actorName} ${/[A-Za-z]{3,}/.test(residual) ? '完成了一項行動' : localizedDetail}`;
  };

  const patterns = [
    [/^played (.+?) as resource(?: \(no resources from support card\))?$/i, m => `將${m[1]}作為資源使用`],
    [/^played (.+?); waiting up to \d+ seconds for (.+?) to choose cancel reaction$/i, m => `使用了${m[1]}，等待${m[2]}決定是否取消`],
    [/^played (.+?); card returned to (.+?)'s discard pile$/i, m => `使用了${m[1]}，卡牌回到${m[2]}的棄牌堆`],
    [/^played (.+)$/i, m => `使用了${m[1]}`],
    [/^triggered (.+?) and drew (\d+) card\(s\)$/i, m => `發動${m[1]}並抽了${m[2]}張牌`],
    [/^triggered (.+?) and gained (\d+) money$/i, m => `發動${m[1]}並獲得${m[2]}資金`],
    [/^triggered (.+?) and gained (\d+) propaganda$/i, m => `發動${m[1]}並獲得${m[2]}宣傳`],
    [/^triggered (.+)$/i, m => `發動了${m[1]}`],
    [/^built organization in (.+?) from (.+)$/i, m => `從${m[2]}在${m[1]}建立了組織`],
    [/^built organization in (.+?)(?: via .+)?$/i, m => `在${m[1]}建立了組織`],
    [/^moved 1 organization from (.+?) to (.+?) via (road|rail)$/i, m => `經由${m[3].toLowerCase() === 'rail' ? '鐵路' : '道路'}將1個組織從${m[1]}移到${m[2]}`],
    [/^moved 1 shared organization from (.+?) to (.+?) via (road|rail)$/i, m => `經由${m[3].toLowerCase() === 'rail' ? '鐵路' : '道路'}將1個共同組織從${m[1]}移到${m[2]}`],
    [/^dissolved 1 organization from (.+?) at (.+)$/i, m => `在${m[2]}瓦解了${m[1]}的1個組織`],
    [/^dissolved 1 shared organization via (.+?) from (.+?) at (.+)$/i, m => `在${m[3]}經由${m[1]}瓦解了${m[2]}的1個共同組織`],
    [/^bought (.+)$/i, m => `購買了${m[1]}`],
    [/^discarded (.+?) via (.+)$/i, m => `因${m[2]}棄掉${m[1]}`],
    [/^used (.+?) to force (.+?) to discard (.+)$/i, m => `使用${m[1]}迫使${m[2]}棄掉${m[3]}`],
    [/^used (.+?) before drawing new hand$/i, m => `在補充新手牌前使用了${m[1]}`],
    [/^reacted with (.+?) to cancel (.+)$/i, m => `打出${m[1]}取消${m[2]}`],
    [/^'s (.+?) was canceled by reaction(?:; card returned to (.+?)'s discard pile)?$/i, m => `的${m[1]}被反應卡取消${m[2] ? `，卡牌回到${m[2]}的棄牌堆` : ''}`],
    [/^resolved (.+?) and built in (.+)$/i, m => `結算${m[1]}並在${m[2]}建立組織`],
    [/^resolved (.+?) targeting (.+?) and discarded (\d+) random card\(s\)$/i, m => `結算${m[1]}，使${m[2]}隨機棄掉${m[3]}張牌`],
    [/^started interactive support resolution for (.+?) at tier (\d+)$/i, m => `開始結算${m[1]}第${m[2]}級效果`],
    [/^may use (.+?) before drawing new hand$/i, m => `可在補充新手牌前使用${m[1]}`],
    [/^could not play (.+?): no legal target$/i, m => `無法使用${m[1]}：沒有合法目標`],
    [/^End of turn$/i, () => '結束回合'],
  ];
  for (const [pattern, render] of patterns) {
    const match = detail.match(pattern);
    if (match) return finish(render(match));
  }

  const localized = playerMessageZhTw(detail, '');
  return finish(localized || '完成了一項行動');
}

// Short action summaries complement the full, variant-specific card face.
const HAND_ACTION_LABELS = {
  宣傳家: '移除建組織', 思想家: '移除建組織', 資助者: '移除換資源', 資本家: '移除換資源',
  分神: '可移除此牌', 交通經驗丙: '遷移 2 次', 交通經驗乙: '遷移 4 次', 交通經驗甲: '遷移 6 次',
  領導: '抽 1 張', 謀劃: '抽 2 張', 戰略: '抽 3 張', 合作談判: '雙方抽牌', 高效行動: '抽 3 棄 2',
  模仿戰術: '借用頂牌', 乘勝追擊: '回收棄牌', 擴大戰果: '回收棄牌', 誘導虛耗: '抽牌、干擾',
  點燃熱情: '抽 1–2 張', 樹立信心: '抽 1–2 張', 網羅人才: '搜尋牌庫', 凝聚共識: '抽 3 棄 2',
  思想建設: '抽牌、增距', 派遣間諜: '犧牲瓦解', 內應間諜: '瓦解組織', 情報網: '選擇效果',
  離間: '放入內鬥', 走漏風聲: '棄對方頂牌', 地下黨: '三選一', 組織經驗丙: '建立組織',
  組織經驗乙: '建立組織', 組織經驗甲: '建立組織', 批判: '移除 1 張', 批鬥: '移除 2 張',
  武裝者: '對手棄牌', 武裝小隊: '對手棄牌', 武裝集團: '對手棄牌', 輿論丕變: '刷新市場',
  行動預告: '置頂＋宣傳', 企業人脈: '借用市集牌', 企畫遊說: '獲得資金', 行動募資: '置頂＋資金',
  紅軍奧援: '抽牌',
};

function handActionLabel(card, info) {
  if (REACTION_ONLY_ACTION_CARDS.has(card)) return '僅供反應';
  if (info?.effect_text === '無效果。') return '行動：無效果';
  return HAND_ACTION_LABELS[card] || (/奧援/.test(card) ? '發動奧援' : '行動');
}

function handResourceLabel(info) {
  if (info?.resource_text === '無') return '無資源';
  return info?.resource_text?.replaceAll('+', ' ').replace(/(資金|宣傳)(\d+)/g, '$1+$2') || '資源';
}

async function render(state) {
  const playerError = state.error ? playerMessageZhTw(state.error) : '';
  await Promise.all([loadCardPresentationCatalog(), loadFactions()]);

  const me = state.players?.find(p => p.id === playerId) || null;
  const inBaseSelection = state.game_phase === 'base_selection';
  const waitingForOtherBaseSelections = inBaseSelection && !state.pending_base_choices?.[playerId];
  const businessNetworkState = renderBusinessNetworkResult(state);
  if (businessNetworkState.type === 'idle') {
    lastBusinessNetworkResultKey = null;
  }
  const showLobbyFactionPicker = !inBaseSelection && !ws && factionPickerModalOpen;
  const factionPicker = document.getElementById('factionPicker');
  if (factionPicker) {
    factionPicker.style.display = showLobbyFactionPicker ? 'flex' : 'none';
    factionPicker.setAttribute('aria-hidden', showLobbyFactionPicker ? 'false' : 'true');
  }

  const detailFactionId = me?.faction || pendingFactionChoice || null;
  const detailBaseName = me?.base || pendingFactionBaseChoice || null;
  renderFactionDetails(inBaseSelection ? null : detailFactionId, detailBaseName);
  renderMyFactionView(state);
  renderMyEraStageView(state);
  renderFactionActionPanel(state);
  renderBaseSelection(state);
  renderEraAchievement(state);
  renderCurrentEvent(state);
  renderChoiceModal(state);
  renderRedArmyReactionMessages(state, me);
  renderVictoryModal(state);

  // HUD
  const hud = document.getElementById('hud');
  const hudMainRow = document.getElementById('hudMainRow');
  if (hud && hudMainRow) {
    const players = state.players || [];
    const orgCount = player => Object.values(player?.orgs || {}).reduce((a, b) => a + b, 0);
    const orgInfo = players.filter(p => p.id !== playerId).map(p =>
      `<span class="opponent-total"><span title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span> ${orgCount(p)}</span>`
    ).join('');
    const isMyTurn = isMyTurnState(state);
    const current = window.RedlineHotSeatCore.currentPlayer(state);
    const color = factionNameColor(current?.faction);
    const turnLabel = state.game_phase === 'finished' ? '已結算'
      : inBaseSelection ? '選擇根據地' : isMyTurn ? '輪到你' : state.current_player;
    const showActor = !isMyTurn && state.game_phase === 'main';
    const myMoney = me?.resources?.money ?? 0;
    const myPropaganda = me?.resources?.propaganda ?? 0;
    const myMoves = me?.moves_left ?? 0;
    const phaseLabel = String(state.turn_phase || '').toLowerCase() === 'action' ? '行動' : String(state.turn_phase || '').toLowerCase() === 'event' ? '事件結算' : String(state.turn_phase || '').toLowerCase() === 'end' ? '購買' : state.turn_phase;
    hudMainRow.innerHTML = `
      <div class="hud-line">
        <span class="hud-chip hud-chip-primary">回合 ${state.turn}</span>
        <span class="hud-chip hud-turn">${showActor ? '當前玩家 ' : ''}<span title="${escapeHtml(turnLabel)}"${color && state.game_phase === 'main' ? ` style="color:${color}"` : ''}>${escapeHtml(turnLabel)}</span></span>
        <span>我的組織共 ${orgCount(me)}</span>
        ${victoryProgressHud(state)}
      </div>
      <div class="hud-line">
        <span class="hud-chip hud-chip-resource"><b title="${escapeHtml(me?.name)}">我 · ${escapeHtml(me?.name)}</b> 資金 ${myMoney}　宣傳 ${myPropaganda}　移動 ${myMoves}</span>
        <span class="hud-organizations">其他玩家組織 ${orgInfo}</span>
      </div>
    `;

    const gameShell = document.getElementById('gameShell');
    const advanceBtn = document.getElementById('advanceStepBtn');
    const redArmyBtn = document.getElementById('redArmyAbilityBtn');
    const waitText = pendingChoiceWaitText(state);
    const stepLabel = phaseLabel === '事件結算' ? '開始行動階段' : phaseLabel === '行動' ? '結束行動' : phaseLabel === '購買' ? '結束回合' : '結束目前步驟';
    if (inBaseSelection) {
      setPhaseActionMeta(waitingForOtherBaseSelections ? '等待其他玩家選擇根據地' : '請選擇根據地');
    } else if (state.winner) {
      setPhaseActionMeta('遊戲結束');
    } else if (waitText || !isMyTurn || phaseLabel !== '行動') {
      setPhaseActionMeta(waitText || (isMyTurn ? `目前：${phaseLabel}｜下一步：${stepLabel}` : `目前：${phaseLabel}｜等待 ${state.current_player} 操作`));
    }
    if (advanceBtn) {
      advanceBtn.style.display = state.game_phase === 'main' ? 'inline-flex' : 'none';
      advanceBtn.textContent = stepLabel;
      advanceBtn.disabled = !isMyTurn || !!waitText;
      advanceBtn.title = waitText || '';
    }
    if (redArmyBtn) {
      const myFaction = me?.faction || '';
      const rawPhase = String(state.turn_phase || '').toLowerCase();
      const usedCount = Number(state.red_army_action_count || 0);
      const limitCount = Number(state.red_army_action_limit || 0);
      const usedUp = limitCount > 0 && usedCount >= limitCount;
      const hasMyPendingChoice = !!(state.pending_choice && me && state.pending_choice.player_id === me.id);
      const canShowRedArmyButton = isMyTurn && myFaction === 'red_army' && (rawPhase === 'event' || rawPhase === 'action');
      redArmyBtn.style.display = canShowRedArmyButton ? 'inline-flex' : 'none';
      redArmyBtn.textContent = `紅軍能力 ${usedCount}/${limitCount}`;
      redArmyBtn.disabled = !canShowRedArmyButton || usedUp || hasMyPendingChoice;
    }
    const topdeckBtn = document.getElementById('topdeckRightBtn');
    if (topdeckBtn) {
      const pendingUses = Number(state.pending_topdeck_uses || 0);
      const candidateCount = Number(state.topdeck_candidates_count || 0);
      const hasMyPendingChoice = !!(state.pending_choice && me && state.pending_choice.player_id === me.id);
      const canShowTopdeckButton = isMyTurn && pendingUses > 0;
      topdeckBtn.style.display = canShowTopdeckButton ? 'inline-flex' : 'none';
      topdeckBtn.textContent = `卡牌置頂 (${pendingUses})`;
      topdeckBtn.disabled = !canShowTopdeckButton || candidateCount === 0 || hasMyPendingChoice;
      topdeckBtn.title = candidateCount === 0 ? '本回合尚未購買可頂的牌' : '';
    }

    if (gameShell && hud) layoutGameShell();
  }

  // ✅ 地圖節點不在 render 中重建


  // Hand
  const handDiv = document.getElementById('hand');
  if (handDiv) {
    // 手牌每次 render 都整列重建：清空會把 #hand 的水平捲動歸零。記下來、重建後還原（超過可視張數時，
    // Joy-Con 焦點已捲入的後段手牌不會因為一次狀態推送就被捲回第一張）。
    const handScrollLeft = handDiv.scrollLeft;
    handDiv.innerHTML = '';
    const me = (state.players || []).find(p => p.id === playerId);
    const isMyTurn = isMyTurnState(state);
    if (businessNetworkState.type === 'resolved') {
      handDiv.innerHTML += businessNetworkState.html;
    }
    if (me && me.hand) {
      const rawPhase = String(state.turn_phase || '').toLowerCase();
      const hasMyPendingChoice = !!(state.pending_choice && state.pending_choice.player_id === me.id);
      const canQueueMapCard = (cardName, mode) => hasMyPendingChoice
        && ['build_organization', 'dissolve_organization'].includes(state.pending_choice?.interaction_kind)
        && (state.pending_choice?.queueable_card_names || []).includes(cardName)
        && mode === 'action';
      const handActionLegality = me.hand_action_legality || [];
      const cardActionLegality = (cardIndex) => handActionLegality[cardIndex] || {playable: true};
      const canPlayHandCardMode = (cardName, mode, cardIndex = null) => {
        if (mode === 'action' && REACTION_ONLY_ACTION_CARDS.has(cardName)) return false;
        if (mode === 'action' && cardIndex !== null && cardActionLegality(cardIndex).playable === false) return false;
        if (!isMyTurn || (hasMyPendingChoice && !canQueueMapCard(cardName, mode))) return false;
        if (rawPhase === 'action') return true;
        return rawPhase === 'event' && mode === 'action' && cardName === '紅軍奧援' && me.faction === 'red_army';
      };
      const handButtonTitle = (cardName, mode, canPlay, cardIndex = null) => {
        if (mode === 'action' && cardIndex !== null && cardActionLegality(cardIndex).playable === false) {
          return cardActionLegality(cardIndex).reason || '目前無法使用這張卡牌。';
        }
        if (canPlay) {
          const info = cardPresentation(cardName) || {};
          if (mode === 'resource') return `資源：${handResourceLabel(info)}（牌面值，不含時代加成）`;
          const effect = supportVariantEffectText(info, me.hand_variants?.[cardIndex]) || info.effect_text;
          return `行動：${effect || '查看卡面效果'}`;
        }
        if (mode === 'action' && REACTION_ONLY_ACTION_CARDS.has(cardName)) {
          return `${cardName}的取消能力只能被動觸發：當其他玩家打出可取消的卡牌時會自動跳出反應視窗。`;
        }
        if (hasMyPendingChoice) return '請先處理目前待選擇效果。';
        if (rawPhase === 'end') return '行動階段已結束，不能再打出手牌。';
        if (rawPhase === 'event') {
          return (cardName === '紅軍奧援' && mode === 'resource')
            ? '事件結算中可先發動紅軍奧援的「行動」，資源需等行動階段。'
            : '目前不能打出一般手牌；請先處理事件結算或等待行動階段。';
        }
        return '只有當前玩家的行動階段可以打出手牌。';
      };
      me.hand.forEach((card, i) => {
        const cardAttr = escapeHtml(card);
        const isSupportCard = /奧援/.test(card);
        const variantInfo = (me.hand_variants || [])[i] || null;
        const colorName = (cardPresentation(card)?.color) || (isSupportCard ? '奧援' : '灰');
        const colorClass = cardColorClass(colorName);
        const canPlayAction = canPlayHandCardMode(card, 'action', i);
        const actionDisabledAttr = canPlayAction ? '' : 'disabled aria-disabled="true"';
        const actionTitle = handButtonTitle(card, 'action', canPlayAction, i);
        const info = cardPresentation(card);
        const actionLabel = cardActionLegality(i).no_legal_build_town ? '無城鎮可建立' : handActionLabel(card, info);
        // 普通奧援只能當「行動」使用，第一顆按鈕維持「棄置」。紅軍奧援是唯一例外：
        // canonical 明載可作為資源取得 1資金＋1宣傳，因此必須顯示真正的「資源」按鈕。
        const firstButtonHtml = isSupportCard
          ? (() => {
              const canUseResourceMode = canPlayHandCardMode(card, 'resource');
              const resourceDisabledAttr = canUseResourceMode ? '' : 'disabled aria-disabled="true"';
              const isRedSupport = card === '紅軍奧援';
              const resourceTitle = canUseResourceMode
                ? (isRedSupport
                    ? '使用紅軍奧援作為資源：取得1資金與1宣傳，不執行抽牌效果。'
                    : '棄置這張奧援卡：直接送進棄牌堆，不使用、不獲得任何效果。')
                : handButtonTitle(card, 'resource', canUseResourceMode);
              const resourceLabel = isRedSupport ? '資金+1 宣傳+1' : '棄置';
              return `<button class="hand-card-action-btn" type="button" ${resourceDisabledAttr} title="${escapeHtml(resourceTitle)}" data-card-index="${i}" data-card-name="${cardAttr}" data-card-mode="resource" data-resource-use="${isRedSupport ? 'gain' : 'discard'}">${resourceLabel}</button>`;
            })()
          : (() => {
              const canPlayResource = canPlayHandCardMode(card, 'resource');
              const resourceDisabledAttr = canPlayResource ? '' : 'disabled aria-disabled="true"';
              const resourceTitle = handButtonTitle(card, 'resource', canPlayResource);
              return `<button class="hand-card-action-btn" type="button" ${resourceDisabledAttr} title="${escapeHtml(resourceTitle)}" data-card-index="${i}" data-card-name="${cardAttr}" data-card-mode="resource" data-resource-use="gain">${escapeHtml(handResourceLabel(info))}</button>`;
            })();
        handDiv.innerHTML += `
          <div class='card hand-card ${colorClass}' data-card-name="${cardAttr}" data-card-zone="hand" data-card-index="${i}" data-card-static="false" data-card-variant-index="${variantInfo?.variant_index ?? ''}" onclick="selectCardDetail(event.currentTarget)">
            ${renderCardFace(card, 'hand', false, true, null, variantInfo)}
            <div class="hand-card-actions">
              ${firstButtonHtml}
              <button class="hand-card-action-btn" type="button" ${actionDisabledAttr} title="${escapeHtml(actionTitle)}" data-card-index="${i}" data-card-name="${cardAttr}" data-card-mode="action">${actionLabel}</button>
            </div>
          </div>`;
      });
      bindHandCardActionButtons(handDiv);
    }
    if (me && !me.hand?.length && state.game_phase === 'main' && businessNetworkState.type === 'idle') {
      handDiv.innerHTML = '<div class="empty-hand">手牌已用完。回合結束時會補牌。</div>';
    }
    handDiv.scrollLeft = handScrollLeft;
  }

  // Purchase
  const purchaseStaticDiv = document.getElementById('purchaseStatic');
  const purchaseRandomDiv = document.getElementById('purchaseRandom');
  if (purchaseStaticDiv && purchaseRandomDiv) {
    purchaseStaticDiv.innerHTML = '';
    purchaseRandomDiv.innerHTML = '';
    const purchaseOpen = inPurchasePhase(state);
    const isMyPurchaseTurn = isMyTurnState(state);
    const hasMyPendingChoice = !!state.pending_choice && state.pending_choice.player_id === me?.id;
    (state.purchase_area || []).forEach((card, i) => {
      const isStatic = i < 6;
      const isSupport = /奧援/.test(card);
      const container = isStatic ? purchaseStaticDiv : purchaseRandomDiv;
      const typeClass = isStatic ? 'purchase-card-static' : 'purchase-card-random';
      const supportClass = isSupport ? ' purchase-card-support' : '';
      const info = cardPresentation(card);
      const color = info?.color || (isSupport ? '奧援' : '灰');
      const colorClass = cardColorClass(color);
      const {staticSupply, restriction, effectOnly, blocked, payment, shortfall} = marketOffer(state, i, me);
      const canSelect = !blocked && purchaseOpen && isMyPurchaseTurn && !hasMyPendingChoice;
      const price = isMyPurchaseTurn ? payment : state.purchase_area_costs?.[i];
      const costText = effectOnly ? '效果限定' : price ? purchaseCostText(price, true) : '查看卡面';
      const effect = isSupport ? '依主導地區發動奧援' : handActionLabel(card, info);
      const resource = !isSupport && info?.resource_text && info.resource_text !== '無' ? handResourceLabel(info) : '';
      const effectLabel = resource ? `${resource} / ${effect}` : effect;
      const variantInfo = (state.purchase_area_variants || [])[i] || null;
      let isSelected = selectedPurchaseIndices.has(i);
      if (isSelected && !canSelect) {
        selectedPurchaseIndices.delete(i);
        isSelected = false;
      }
      const offer = shortfall ? `預選 · 差 ${shortfall}` : '可購買 · 選入';
      const reason = blocked || (state.game_phase === 'finished' ? '對局已結束'
        : waitingForOtherBaseSelections ? '等待其他玩家' : inBaseSelection ? '先選根據地'
        : !isMyPurchaseTurn ? '等輪到你再選' : hasMyPendingChoice ? '先完成選擇' : '尚未開放購買');
      const selectTitle = canSelect ? `選擇或取消「${card}」（${costText}）` : restriction || reason;
      const buttonLabel = canSelect ? (isSelected ? '✓ 已選' : offer) : reason;
      const remainingHtml = isStatic
        ? `<span class="purchase-card-remaining">剩 ${escapeHtml(staticSupply ?? 0)}</span>`
        : '';
      container.innerHTML += `
        <div class="purchase-card-item">
          <div class='card ${typeClass}${supportClass} ${colorClass}${isSelected ? ' purchase-card-selected' : ''}' data-card-name="${escapeHtml(card)}" data-card-zone="purchase" role="button" tabindex="0" aria-label="查看${escapeHtml(card)}：${escapeHtml(costText)}，${escapeHtml(effectLabel)}" data-card-static="${isStatic}" data-card-count="${isStatic && staticSupply != null ? staticSupply : ''}" data-card-variant-index="${variantInfo?.variant_index ?? ''}" onclick="selectCardDetail(event.currentTarget)">
            ${renderCardFace(card, 'purchase', isStatic, true, isStatic ? staticSupply : null, variantInfo)}
            <div class="market-caption" style="--card-accent:${cardColorStyle(color).accent}"><strong>${escapeHtml(card)}</strong><span>${escapeHtml(costText)}</span></div>
            <div class="market-effect">${escapeHtml(effectLabel)}</div>
            <span class="purchase-card-selected-overlay" aria-hidden="true"></span>
          </div>
          <button class="purchase-card-select-button${isSelected ? ' is-selected' : ''}${blocked ? ' purchase-blocked' : shortfall ? ' needs-resources' : ''}" type="button" data-purchase-index="${i}" data-offer="${escapeHtml(offer)}" aria-label="${isSelected ? '已選，再按取消' : escapeHtml(buttonLabel)}：${escapeHtml(card)}" aria-pressed="${isSelected}" title="${escapeHtml(selectTitle)}" ${canSelect ? '' : 'disabled aria-disabled="true"'} onclick="togglePurchaseSelection(event, ${i})">
            <span class="purchase-card-select-label">${escapeHtml(buttonLabel)}</span>
            ${remainingHtml}
          </button>
        </div>`;
    });
    updatePurchaseSelectionControls(state);
  }

  // Log
  renderPlayerStatusCards(state);
  const logTargets = [document.getElementById('log'), document.getElementById('logViewContent')].filter(Boolean);
  if (logTargets.length) {
    const entries = state.action_log || state.log || [];
    const html = entries.slice().reverse().map(entry => `<div>${escapeHtml(entry)}</div>`).join('');
    const businessNetworkLog = businessNetworkState.type === 'resolved'
      ? `<div class="business-network-log-highlight">${escapeHtml(businessNetworkState.message)}</div>`
      : '';
    logTargets.forEach(target => {
      target.innerHTML = `${businessNetworkLog}${html}`;
    });
  }

  if (playerError) {
    if (showSupportNoTargetModal(state)) {
      syncPlayerErrorToStrategicMap(playerError);
    } else {
      const isPendingChoiceError = !!state.pending_choice && /待選擇效果|待選效果|pending choice/i.test(playerError);
      if (isPendingChoiceError) {
        showPendingChoiceReminderModal(state);
        syncPlayerErrorToStrategicMap(pendingChoiceWaitText(state) || playerError);
      } else {
        showPlayerErrorModal(state, playerError);
        syncPlayerErrorToStrategicMap(playerError);
      }
    }
  }

  scheduleJoyconFirstCommandHelp(state);

}

document.addEventListener('DOMContentLoaded', initLobbyControls);
