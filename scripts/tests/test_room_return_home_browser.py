"""作戰室（大廳，尚未開局）「返回主畫面」的 Browser（Playwright／Chromium）回歸測試。

伺服器是真的 uvicorn（server.main:app，隨機埠）；Joy-Con 是 test_start_flow_browser 的 fixture 手把（不是實體硬體）。
語意：只離開畫面。伺服器的房間、席位與準備狀態不變；本機重連憑證保留，主畫面預填房間代碼，「返回房間」回到原席位；
離開後晚到的回應不可把房間或遊戲重新打開。

--redline-evidence-dir（或 REDLINE_EVIDENCE_DIR）有設定時，另存正式 Browser UI 截圖。
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

import pytest
import requests

from test_start_flow_browser import (  # noqa: F401  (fixtures)
    app_url, browser, create_via_flow, joycons, local_seats, nav_to, pair_in_order, pair_one_left, wait_turn,
)

HOME_BTN = "#sfBackBtn"
DESKTOP = {"width": 1280, "height": 722}
HOST_PICK = ("red_army", "北京")
GUEST_PICK = ("hong_kong", None)


@pytest.fixture
def shot(request):
    root = request.config.getoption("--redline-evidence-dir") or os.environ.get("REDLINE_EVIDENCE_DIR")

    def save(page, name):
        if root:
            Path(root).mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(Path(root) / name))
    return save


def open_home(browser, app_url, viewport=DESKTOP, **context):
    page = browser.new_context(viewport=viewport, **context).new_page()
    page.goto(app_url)
    page.wait_for_selector("#startFlow:not([hidden])")
    return page


def session(page):
    return page.evaluate("(() => { const s = window.RedlineSession.current(); return { game_id: s.gameId, player_id: s.playerId, resume_token: s.resumeToken }; })()")


def lobby(app_url, gid):
    return requests.get(f"{app_url}/lobby/{gid}", timeout=5).json()


def enter_as_host(browser, app_url, **kw):
    host = open_home(browser, app_url, **kw)
    create_via_flow(host)
    host.click("#sfContinueBtn")
    host.fill("#playerName", "房主")
    host.click("#createRoomBtn")
    host.wait_for_selector("#factionPicker", state="visible")
    host.click("#closeFactionPickerBtn")
    return host, session(host)["game_id"]


def enter_as_guest(browser, app_url, gid, **kw):
    guest = open_home(browser, app_url, **kw)
    guest.fill("#sfRoomCode", gid)
    guest.click("#sfJoinBtn")
    guest.wait_for_selector("#startFlow", state="hidden")
    guest.fill("#playerName", "訪客")
    guest.click("#joinRoomBtn")
    guest.wait_for_selector("#factionPicker", state="visible")
    guest.click("#closeFactionPickerBtn")
    return guest


def pick_faction(app_url, seat):
    """用該席自己的 token 選陣營：房主＝紅軍，訪客＝香港。"""
    is_host = lobby(app_url, seat["game_id"])["host_id"] == seat["player_id"]
    faction, base = HOST_PICK if is_host else GUEST_PICK
    body = {**seat, "faction_id": faction, **({"base_name": base} if base else {})}
    assert requests.post(f"{app_url}/choose-faction", json=body, timeout=5).json().get("success")


def set_ready(page, ready):
    """按正式 UI 的「我已準備／取消準備」。"""
    page.wait_for_selector("#toggleReadyBtn:not([disabled])", timeout=8000)
    page.click("#toggleReadyBtn")
    page.wait_for_function("(t) => document.getElementById('toggleReadyBtn').textContent === t", arg="取消準備" if ready else "我已準備")


def assert_home_button_usable(page):
    """看得見、文案正確、整顆在畫面內、沒有被蓋住，也沒有壓到其他控制。"""
    page.wait_for_selector(HOME_BTN, state="visible", timeout=6000)
    assert "返回主畫面" in page.inner_text(HOME_BTN)
    info = page.evaluate("""(sel) => {
      const el = document.querySelector(sel), r = el.getBoundingClientRect();
      const at = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
      const overlaps = [...document.querySelectorAll('#lobby button, #lobby input, #lobby .lobby-player-card, #lobby .lobby-section-title')]
        .filter(o => o !== el && o.getClientRects().length).filter(o => {
          const text = document.createRange(); // 標題是整列寬的 block：只量文字本身
          text.selectNodeContents(o);
          const q = (o.matches('.lobby-section-title') ? text : o).getBoundingClientRect();
          return q.left < r.right && r.left < q.right && q.top < r.bottom && r.top < q.bottom;
        }).map(o => o.id || o.className);
      return { inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, hit: el === at || el.contains(at), overlaps };
    }""", HOME_BTN)
    assert info == {"inside": True, "hit": True, "overlaps": []}, info


def assert_at_home(page):
    # 不等 #sfEntry：入口的子元素都是絕對定位，它自己高度為 0，Playwright 視為不可見。
    page.wait_for_selector("#sfCreateHuman", state="visible", timeout=10000)
    assert page.is_visible("#sfCreateAi") and page.is_visible("#sfRoomCode")
    for sel in ("#lobby .lobby-card", "#factionPicker", "#gameShell"):
        assert not page.is_visible(sel), sel
    seat = session(page)
    assert not seat["game_id"] and not seat["player_id"], seat


# 送出後把指定 API 的回應扣住，直到 window.__release()：模擬離開當下還在路上的請求。
HOLD_JS = """(needle) => {
  const original = window.fetch.bind(window);
  const waiting = [];
  window.__held = () => waiting.length;
  window.__release = () => waiting.splice(0).forEach(go => go());
  window.fetch = (input, init) => {
    const response = original(input, init);
    const url = typeof input === 'string' ? input : input.url;
    return url.includes(needle) ? response.then(value => new Promise(resolve => waiting.push(() => resolve(value)))) : response;
  };
}"""


# 舊頁面自己在 100ms 後放行扣住的回應、再 400ms 後記下畫面（寫進 sessionStorage，導向後仍讀得到）。
PROBE_JS = """() => setTimeout(() => {
  const late = window.__held();
  window.__release();
  setTimeout(() => {
    const shown = id => { const e = document.getElementById(id); return !!e && e.getClientRects().length > 0; };
    sessionStorage.setItem('test.probe', JSON.stringify({ late, started: window.RedlineSession.current().started, game: shown('gameShell'), picker: shown('factionPicker') }));
  }, 400);
}, 100)"""


def go_home_while_response_is_late(page):
    """按返回時 /new-game 被拖慢 1 秒，扣住的回應在舊頁面還活著的這段時間才到。回傳舊頁面當時的畫面。"""
    def slow(route):
        time.sleep(1)
        route.continue_()
    page.route("**/new-game", slow)
    page.evaluate(PROBE_JS)
    page.click(HOME_BTN)
    assert_at_home(page)
    return json.loads(page.evaluate("sessionStorage.getItem('test.probe')"))


@pytest.mark.parametrize("ready", [False, True], ids=["unready", "ready"])
@pytest.mark.parametrize("who", ["host", "guest"])
def test_room_returns_home_without_touching_the_room_and_can_rejoin(browser, app_url, shot, who, ready):
    host, gid = enter_as_host(browser, app_url)
    guest = enter_as_guest(browser, app_url, gid)
    host_seat, guest_seat = session(host), session(guest)
    for seat in (host_seat, guest_seat):
        pick_faction(app_url, seat)
    page, seat = (host, host_seat) if who == "host" else (guest, guest_seat)
    set_ready(page, True)
    if not ready:
        set_ready(page, False)  # 回報的情境：訪客在場、已取消準備
    for viewer in (host, guest):
        viewer.wait_for_function("document.querySelectorAll('#lobbyRoster .lobby-player-card:not(.empty)').length === 2")
        assert_home_button_usable(viewer)
    shot(page, f"01_{who}_{'ready' if ready else 'unready'}_room.png")
    before = lobby(app_url, gid)
    assert before["ready"][seat["player_id"]] is ready

    mutations = []
    page.on("request", lambda r: mutations.append(r.url) if r.method != "GET" else None)
    page.click(HOME_BTN)
    assert_at_home(page)
    page.wait_for_timeout(2200)  # 超過大廳輪詢週期（1.5s）：不會自己回到房間
    assert_at_home(page)
    assert mutations == [], "返回主畫面不送任何 server mutation"
    assert lobby(app_url, gid) == before, "房間、房主、席位、陣營、準備狀態都不變"
    shot(page, f"02_{who}_{'ready' if ready else 'unready'}_home.png")
    other = guest if who == "host" else host
    assert session(other)["game_id"] == gid and other.is_visible("#lobby .lobby-card"), "另一位仍在作戰室"

    page.reload()  # 明確離開之後重新整理仍是主畫面
    assert_at_home(page)
    assert page.input_value("#sfRoomCode") == gid and page.inner_text("#sfJoinBtn") == "返回房間"

    page.click("#sfJoinBtn")
    page.wait_for_selector("#lobby .lobby-card", state="visible")
    page.wait_for_function("(id) => window.RedlineSession.current().playerId === id", arg=seat["player_id"])
    page.wait_for_function("document.querySelectorAll('#lobbyRoster .lobby-player-card:not(.empty)').length === 2")
    assert lobby(app_url, gid) == before, "回到原席位，不新增席位"
    assert_home_button_usable(page)
    page.reload()  # 回到房間後，重新整理恢復既有的自動重連
    page.wait_for_function("(id) => window.RedlineSession.current().playerId === id", arg=seat["player_id"])
    host.context.close()
    guest.context.close()


def test_late_lobby_response_cannot_reopen_room_or_game(browser, app_url):
    host, gid = enter_as_host(browser, app_url)
    guest = enter_as_guest(browser, app_url, gid)
    host_seat, guest_seat = session(host), session(guest)
    for seat in (host_seat, guest_seat):
        pick_faction(app_url, seat)
    set_ready(guest, True)
    set_ready(host, True)
    # 房主先開局，訪客這邊的 /lobby（started: true）扣住；訪客同時按返回，且導向 /new-game 也被拖慢。
    guest.evaluate(HOLD_JS, "/lobby/")
    host.wait_for_selector("#startGameBtn:not([disabled])", timeout=8000)
    host.click("#startGameBtn")
    host.wait_for_function("window.RedlineSession.current().started")
    guest.wait_for_function("window.__held() > 0", timeout=8000)
    seen = go_home_while_response_is_late(guest)
    assert seen["late"] > 0 and not (seen["started"] or seen["game"] or seen["picker"]), seen
    guest.wait_for_timeout(1800)
    assert_at_home(guest)

    # 房間已開局：仍以原席位回到遊戲，不會被當成新玩家擋下。
    guest.click("#sfJoinBtn")
    guest.wait_for_selector("#gameShell", state="visible", timeout=10000)
    assert session(guest)["player_id"] == guest_seat["player_id"]
    host.context.close()
    guest.context.close()


@pytest.mark.parametrize("role,api", [("host", "/create"), ("guest", "/join")])
def test_leaving_while_entering_a_room_stays_home(browser, app_url, role, api):
    if role == "host":
        page = open_home(browser, app_url)
        create_via_flow(page)
        page.click("#sfContinueBtn")
        submit = "#createRoomBtn"
    else:
        host, gid = enter_as_host(browser, app_url)
        host.context.close()
        page = open_home(browser, app_url)
        page.fill("#sfRoomCode", gid)
        page.click("#sfJoinBtn")
        page.wait_for_selector("#startFlow", state="hidden")
        submit = "#joinRoomBtn"
    page.fill("#playerName", "測試")
    page.evaluate(HOLD_JS, api)
    page.click(submit)
    page.wait_for_function("window.__held() > 0")
    assert_home_button_usable(page)
    seen = go_home_while_response_is_late(page)
    assert seen["late"] == 1 and not (seen["started"] or seen["game"] or seen["picker"]), seen
    page.wait_for_timeout(1800)
    assert_at_home(page)
    page.context.close()


def test_cold_load_home_and_new_tab_still_resumes_room(browser, app_url):
    host, gid = enter_as_host(browser, app_url)
    seat = session(host)
    host.click(HOME_BTN)
    assert_at_home(host)
    # 「留在主畫面」只屬於按下返回的分頁：重新開啟瀏覽器分頁仍是既有的自動恢復席位，畫面上也有返回主畫面。
    tab = host.context.new_page()
    tab.goto(app_url)
    tab.wait_for_function("(id) => window.RedlineSession.current().playerId === id", arg=seat["player_id"])
    tab.wait_for_selector("#factionPicker", state="visible")
    tab.click("#closeFactionPickerBtn")
    assert_home_button_usable(tab)
    host.context.close()
    # 全新瀏覽器（沒有任何本機紀錄）：主畫面，房間代碼空白、按鈕是「加入」。
    fresh = open_home(browser, app_url)
    assert_at_home(fresh)
    assert fresh.input_value("#sfRoomCode") == "" and fresh.inner_text("#sfJoinBtn") == "加入"
    fresh.context.close()


def test_rejoin_label_follows_code_and_missing_room_reports_error(browser, app_url):
    page, gid = enter_as_host(browser, app_url)
    page.click(HOME_BTN)
    assert_at_home(page)
    page.fill("#sfRoomCode", "another-room")
    assert page.inner_text("#sfJoinBtn") == "加入"
    page.fill("#sfRoomCode", gid)
    assert page.inner_text("#sfJoinBtn") == "返回房間"
    # 房間在伺服器端已不存在（例如伺服器重開）：留在主畫面並顯示既有錯誤。
    page.route("**/resume", lambda r: r.fulfill(json={"error": "Game not found"}))
    page.route("**/lobby/*", lambda r: r.fulfill(json={"error": "Game not found"}))
    page.click("#sfJoinBtn")
    page.wait_for_function("document.getElementById('sfJoinError').textContent.includes('找不到')")
    assert_at_home(page)
    page.context.close()


@pytest.mark.parametrize("viewport", [{"width": 844, "height": 390}, {"width": 390, "height": 844}], ids=["landscape", "portrait"])
def test_mobile_touch_returns_home(browser, app_url, shot, viewport):
    page, gid = enter_as_host(browser, app_url, viewport=viewport, has_touch=True, is_mobile=True)
    before = lobby(app_url, gid)
    assert_home_button_usable(page)
    shot(page, f"03_mobile_{viewport['width']}x{viewport['height']}_room.png")
    page.tap(HOME_BTN)
    assert_at_home(page)
    shot(page, f"04_mobile_{viewport['width']}x{viewport['height']}_home.png")
    assert lobby(app_url, gid) == before
    page.context.close()


def joycon_page(browser, app_url, joycons):
    ctx = browser.new_context(viewport=DESKTOP)
    ctx.add_init_script(
        "if (!localStorage.getItem('redline.controller.v1')) localStorage.setItem('redline.controller.v1', "
        f"JSON.stringify({{enabled: false, url: '{joycons.url}'}}));")
    page = ctx.new_page()
    page.goto(app_url)
    page.wait_for_selector("#startFlow:not([hidden])")
    create_via_flow(page, ai=True, control="joycon")
    return page


def test_joycon_room_gamepad_reaches_home_but_never_by_default(browser, app_url, joycons, shot):
    page = joycon_page(browser, app_url, joycons)
    pair_one_left(page, joycons)
    page.click("#sfContinueBtn")
    page.wait_for_selector("#factionPicker", state="visible", timeout=30000)
    gid = session(page)["game_id"]
    page.wait_for_function("window.RedlineController.getState().controller.owned === '%s'" % joycons.controller_id(24801), timeout=15000)
    page.click("#closeFactionPickerBtn")
    page.wait_for_selector("#factionPicker", state="hidden")
    assert_home_button_usable(page)
    # 預設焦點不是「返回主畫面」：連按 A 不會誤離開。
    page.evaluate("document.activeElement && document.activeElement.blur()")
    joycons.nav(24801, "down")
    assert page.evaluate("document.activeElement.id") not in ("sfBackBtn", "")
    assert nav_to(page, joycons, 24801, HOME_BTN), "方向鍵可以到返回主畫面"
    shot(page, "05_joycon_room_focus_home.png")
    before = lobby(app_url, gid)
    joycons.press(24801, "A")
    assert_at_home(page)
    page.wait_for_timeout(1800)
    assert_at_home(page)
    assert lobby(app_url, gid) == before
    page.context.close()


def test_joycon_local_seats_return_home_and_rejoin_same_seats(browser, app_url, joycons, shot):
    page = joycon_page(browser, app_url, joycons)
    pair_in_order(page, joycons, [24801, 24800])
    page.click("#sfContinueBtn")
    page.wait_for_selector("#factionPicker", state="visible", timeout=30000)
    page.wait_for_function("window.RedlineHotSeat.getState().seats.filter(s => s.controller).length === 2", timeout=20000)
    gid, seats = local_seats(page)
    wait_turn(page, joycons, seats[0]["player_id"], 24801)
    page.click("#closeFactionPickerBtn")
    page.wait_for_selector("#factionPicker", state="hidden")
    assert_home_button_usable(page)
    shot(page, "06_joycon_two_seats_room.png")
    before = lobby(app_url, gid)
    page.click(HOME_BTN)
    assert_at_home(page)
    page.wait_for_timeout(1800)
    assert_at_home(page)
    # 多支手把在主畫面仍由 P1 導覽（與既有「重新開始」相同），可直接用它返回房間。
    page.wait_for_function("window.RedlineController.getState().controller.owned === '%s'" % joycons.controller_id(24801), timeout=20000)
    assert nav_to(page, joycons, 24801, "#sfJoinBtn")
    joycons.press(24801, "A")
    page.wait_for_function("(id) => window.RedlineSession.current().playerId === id", arg=seats[0]["player_id"], timeout=15000)
    page.wait_for_selector("#factionPicker", state="visible", timeout=15000)
    assert lobby(app_url, gid) == before
    assert local_seats(page) == (gid, seats), "本機席位與 Joy-Con 綁定不變"
    page.context.close()
