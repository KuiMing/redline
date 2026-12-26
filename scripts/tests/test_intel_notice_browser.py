"""情報網 B（瓦解己方組織 1 格內的 1 個對手組織）沒有合法目標時的提示視窗 Browser（Playwright／Chromium）regression。

伺服器是真的 uvicorn（server.main:app，隨機 loopback 埠）；牌局由 /test/setup-intel-network-proof 準備，錯誤由後端真實回覆，
不在前端注入。規則：後端拒絕 B 並回「目前沒有可瓦解的對手組織。」，同一個 choose_one（同一 choice_id）保留、牌局狀態不變；
前端把錯誤顯示在畫面正中、可關閉、真的蓋在仍開著的選擇視窗上（不是頂部狀態列），關閉後可以改選 A。

根因：#unavailableActionModal 與 #choiceModal 同為 z-index 50，而 #choiceModal 在 DOM 較後面，提示雖然 display:flex 卻整個被
選擇視窗蓋住。因此可見性一律以 elementFromPoint（實際疊放結果）判斷，不只看 display。

Joy-Con 是 mock bridge v2 WebSocket（synthetic frame，不是實體 Joy-Con）。
"""
from __future__ import annotations

import time

from test_intel_network_recipient_browser import (
    KEYS, MOCK_BRIDGE_V2, OPTION_A, PICKER_KEY, _evidence_dir, focused_text, focus_is_visible, my_hand, pending, picker_open,
    press, send, setup_game, state, stick,
)
from test_propagandist_joycon_browser import (  # noqa: F401  (app_url／browser 是 pytest fixture)
    app_url, browser, pad, settle, wait_until,
)

OPTION_B = "瓦解己方組織1格內的1個對手組織"
ERROR = "目前沒有可瓦解的對手組織。"
CLOSE_CONTROLS = {"×", "知道了"}  # 兩個都是提示視窗既有的關閉控制；控制器預設焦點是右上角 ×
# viewer 只有香港城；對手組織都在 1 格外 → B 沒有合法目標。
NO_TARGET = dict(viewer_base="香港城", viewer_organizations={"香港城": 1},
                 enemy_a_faction="red_army", enemy_a_base="北京", enemy_a_organizations={"北京": 1})
# 預設情境：viewer＝北京，enemyA 在相鄰的天津有組織 → B 有合法目標。
LEGAL_TARGET = dict(viewer_faction="red_army", viewer_base="北京", viewer_organizations={"北京": 1})


def open_game(browser, app_url, setup, bridge=None):
    ctx = browser.new_context(viewport={"width": 1280, "height": 720})
    ctx.add_init_script(bridge or "window.__trustedPointer = 0;")
    page = ctx.new_page()
    page.goto(app_url + "/?display=desktop")
    setup_game(page, app_url, "controller" if bridge else "mouse", **setup)
    return page


def notice(page):
    """提示視窗的實際呈現；onTop＝卡片中心與關閉鈕中心在畫面最上層的元素都屬於提示視窗。"""
    return page.evaluate("""(() => {
      const modal = document.getElementById('unavailableActionModal');
      if (getComputedStyle(modal).display === 'none') return null;
      const hit = (el) => { const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!top && modal.contains(top); };
      const glass = modal.querySelector('.unavailable-action-glass'); const r = glass.getBoundingClientRect();
      return { text: document.getElementById('unavailableActionMessage').textContent,
        onTop: hit(glass) && hit(document.getElementById('closeUnavailableActionModalBtn')),
        offCenter: [Math.abs(r.left + r.width / 2 - innerWidth / 2), Math.abs(r.top + r.height / 2 - innerHeight / 2)] }; })()""")


def choice_visible(page):
    return page.evaluate("getComputedStyle(document.getElementById('choiceModal')).display") != "none"


def snapshot(page):
    """被拒絕的 B 不得改動的權威狀態（含 choice_id、手牌／棄牌／資源／組織、log、事件進度、回合階段）。"""
    s = state(page)
    return {key: s.get(key) for key in ("pending_choice", "players", "action_log", "event_progress", "last_action_result",
                                        "turn", "turn_phase", "current_player")}


def assert_notice_over_choice(page, before):
    assert wait_until(lambda: notice(page) is not None), "backend error did not open a notice"
    assert state(page).get("error") == ERROR
    shown = notice(page)
    assert shown["text"] == ERROR
    assert shown["onTop"], "notice is covered by another layer"
    assert max(shown["offCenter"]) <= 2, shown
    assert choice_visible(page), "the choice must stay open under the notice"
    assert ERROR not in page.evaluate("document.getElementById('hud').textContent + document.getElementById('gameTabs').textContent")
    assert snapshot(page) == before


def assert_back_to_choice(page, before):
    assert wait_until(lambda: notice(page) is None)
    page.evaluate("render(window.lastGameState)")  # 重繪同一份錯誤狀態不能再把提示打開
    page.wait_for_timeout(100)
    assert notice(page) is None and choice_visible(page)
    assert snapshot(page) == before


def assert_a_reached_picker(page):
    assert wait_until(lambda: (pending(page) or {}).get("choice_key") == PICKER_KEY and picker_open(page)), pending(page)
    assert not state(page).get("error") and notice(page) is None


def play_with_mouse(page):
    page.click('#hand .card[data-card-name="情報網"] .hand-card-action-btn[data-card-mode="action"]')
    assert wait_until(lambda: (pending(page) or {}).get("choice_key") == "choose_one" and choice_visible(page)), pending(page)


def test_mouse_notice_covers_choice_then_a_still_works(browser, app_url, request):
    page = open_game(browser, app_url, NO_TARGET)
    try:
        play_with_mouse(page)
        before = snapshot(page)
        option_b = f'#choiceModalCards button:has-text("{OPTION_B}")'

        page.click(option_b)
        assert_notice_over_choice(page, before)
        if _evidence_dir(request):
            _evidence_dir(request).mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(_evidence_dir(request) / "notice.png"))
        page.click("#closeUnavailableActionModalBtn")
        assert_back_to_choice(page, before)

        # 再選一次 B：同樣的錯誤要再提示一次（不能被去重吃掉）；這次用 Esc 關閉。
        page.click(option_b)
        assert_notice_over_choice(page, before)
        page.keyboard.press("Escape")
        assert_back_to_choice(page, before)

        page.click(f'#choiceModalCards button:has-text("{OPTION_A}")')
        assert_a_reached_picker(page)
        page.click('#choiceModal .multi-target-choice:has-text("enemyB")')
        page.click("#choiceMultiTargetConfirm")
        assert wait_until(lambda: pending(page) is None)
        assert {p["name"]: p["discard_pile"] for p in state(page)["players"]} == {
            "viewer": ["情報網"], "enemyA": [], "enemyB": ["內鬥"], "enemyC": []}
    finally:
        page.context.close()


def test_joycon_closes_notice_and_picks_a(browser, app_url):
    page = open_game(browser, app_url, NO_TARGET, MOCK_BRIDGE_V2)
    try:
        settle(page, "desktop")
        press(page, "Y")  # 情報網：行動
        assert wait_until(lambda: (pending(page) or {}).get("choice_key") == "choose_one"), pad(page)
        assert wait_until(lambda: pad(page)["scope"] == "choiceModal")
        settle(page, "desktop")
        before = snapshot(page)

        def focus_option(label):
            for direction in ("right", "down", "left", "up"):
                if focused_text(page) == label:
                    break
                stick(page, direction)
            assert focused_text(page) == label and focus_is_visible(page), focused_text(page)

        # 1) 按住 A 選 B：提示打開後，同一個按住的 A 不得穿透把提示關掉；放開後新的 A 才關閉。
        focus_option(OPTION_B)
        send(page, 0, 0, KEYS["A"][1], 0)
        assert_notice_over_choice(page, before)
        time.sleep(1.0)
        assert notice(page) is not None, "held A must not dismiss the notice it opened"
        send(page)
        assert wait_until(lambda: pad(page)["scope"] == "unavailableActionModal"), pad(page)
        settle(page, "desktop")
        assert focused_text(page) in CLOSE_CONTROLS and focus_is_visible(page), focused_text(page)
        press(page, "A")
        assert_back_to_choice(page, before)

        # 2) 再選 B，用 Joy-Con B 關閉提示：只關提示，不取消、不改動選擇。
        assert wait_until(lambda: pad(page)["scope"] == "choiceModal")
        settle(page, "desktop")
        focus_option(OPTION_B)
        press(page, "A")
        assert_notice_over_choice(page, before)
        settle(page, "desktop")
        press(page, "B")
        assert_back_to_choice(page, before)

        # 3) 改選 A。
        assert wait_until(lambda: pad(page)["scope"] == "choiceModal")
        settle(page, "desktop")
        focus_option(OPTION_A)
        press(page, "A")
        assert_a_reached_picker(page)
        assert page.evaluate("window.__trustedPointer") == 0
    finally:
        page.context.close()


def test_legal_target_opens_map_choice_without_notice_and_can_cancel(browser, app_url):
    page = open_game(browser, app_url, LEGAL_TARGET)
    try:
        play_with_mouse(page)
        page.click(f'#choiceModalCards button:has-text("{OPTION_B}")')
        assert wait_until(lambda: (pending(page) or {}).get("choice_key") == "intel_network_dissolve_target"), pending(page)
        assert notice(page) is None and not state(page).get("error")
        assert wait_until(lambda: page.evaluate("document.querySelector('.game-tab.active')?.dataset.view") == "map")
        page.evaluate("sendAction('cancel_choice', {choice_id: window.lastGameState.pending_choice.choice_id})")
        assert wait_until(lambda: pending(page) is None)
        assert my_hand(page) == ["情報網"] and notice(page) is None
    finally:
        page.context.close()
