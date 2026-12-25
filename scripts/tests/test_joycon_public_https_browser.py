"""公開 https 頁面連本機 Joy-Con bridge：Chromium 本機網路存取檢查（LNA）的 Browser regression。

以 page.route 在 https://redline.test 提供真實的 static/ 檔案（不連外、不需憑證），bridge 是真的 WebSocket app、隨機 loopback 埠、
fixture 手把（沒有實體硬體）。檢查由 Chromium 自己執行，沒有關閉任何安全檢查：
headless shell 沒有詢問 UI，未允許的連線一律失敗且權限維持 prompt（＝玩家關掉詢問）；「允許」「封鎖」以 CDP 在該次測試的
context 設定，等同玩家在詢問或網站設定的選擇。
"""
from __future__ import annotations

import mimetypes
from pathlib import Path

import pytest

from scripts.tests.test_start_flow_browser import FakeJoyCons, playwright_sync, shot

ROOT = Path(__file__).resolve().parents[2]
ORIGIN = "https://redline.test"
STATE = "window.RedlineController.getState()"


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        yield b
        b.close()


@pytest.fixture
def bridge():
    fake = FakeJoyCons(ORIGIN, present=(24800,))
    yield fake
    fake.close()


def serve_static(route):
    path = route.request.url.removeprefix(ORIGIN).split("?")[0]
    file = ROOT / ("static/index.html" if path == "/" else path.lstrip("/"))
    if (path == "/" or path.startswith("/static/")) and file.is_file():
        route.fulfill(body=file.read_bytes(), content_type=mimetypes.guess_type(file.name)[0] or "application/octet-stream")
    else:
        route.fulfill(status=404, json={"error": "not found"})


class Site:
    def __init__(self, browser, bridge, permission=None, enabled=False):
        self.context = browser.new_context(viewport={"width": 1280, "height": 720})
        self.context.route("**/*", lambda r: serve_static(r) if r.request.url.startswith(ORIGIN + "/") else r.abort())
        self.page = self.context.new_page()
        self.cdp = self.context.new_cdp_session(self.page)
        self.attempts = 0
        self.page.on("websocket", lambda ws: setattr(self, "attempts", self.attempts + (ws.url == bridge.url)))
        if permission:
            self.permit(permission)
        self.page.add_init_script(
            "if (!localStorage['redline.controller.v1']) localStorage['redline.controller.v1'] = JSON.stringify({enabled: %s, url: '%s'})"
            % (str(enabled).lower(), bridge.url))
        self.page.goto(ORIGIN + "/")
        self.page.wait_for_selector("#startFlow", state="visible")

    def permit(self, setting):
        context_id = self.cdp.send("Target.getTargetInfo")["targetInfo"]["browserContextId"]  # 沒帶 id 會設到預設 context
        self.cdp.send("Browser.setPermission", {
            "permission": {"name": "loopback-network"}, "setting": setting, "origin": ORIGIN, "browserContextId": context_id})

    def wait_status(self, *names):
        self.page.wait_for_function(f"{list(names)}.includes({STATE}.status)", timeout=10000)

    def choose_joycon(self):
        self.page.click("#sfCreateHuman")
        self.page.click('[data-sf-control="joycon"]')


@pytest.fixture
def site(browser, bridge):
    opened = []

    def make(**kwargs):
        opened.append(Site(browser, bridge, **kwargs))
        return opened[-1]
    yield make
    for s in opened:
        s.context.close()


@pytest.mark.parametrize("enabled", [False, True])
def test_page_load_never_triggers_the_browser_prompt(site, enabled):
    s = site(enabled=enabled)
    s.wait_status("permission")
    s.page.wait_for_timeout(1500)  # 超過第一次自動重連（1 秒）
    assert s.attempts == 0
    assert s.page.is_visible("#padHint") is enabled  # 沒用搖桿的玩家不看到任何連線訊息


def test_dismissed_prompt_waits_for_a_click_then_allow_connects_without_reload(site, bridge):
    s = site()
    s.choose_joycon()
    s.wait_status("permission")
    retry = s.page.locator("#sfBridgeRetryBtn")
    retry.wait_for(state="visible")
    assert "允許" in s.page.inner_text("#sfPairingStatus")
    first = s.attempts
    assert first == 1
    s.page.wait_for_timeout(3500)  # 原本會在 1 秒、再 2 秒後自動重試並重複跳詢問
    assert s.attempts == first
    shot(s.page, "public_https_permission.png")
    retry.click()
    s.wait_status("permission")
    assert s.attempts == first + 1
    s.permit("granted")
    s.wait_status("unbound", "connected")
    retry.wait_for(state="hidden")
    # 允許後配對照常：真的 bridge、SL＋SR。
    s.page.wait_for_function("window.RedlineStartFlow.getState().listeners.some(l => l.owned)", timeout=10000)
    bridge.press_chord(24800)
    s.page.wait_for_function("window.RedlineStartFlow.getState().paired.length === 1", timeout=10000)
    s.page.reload()  # 已允許：重新整理後自動連線，不需再按
    s.wait_status("unbound", "connected")


def test_blocked_permission_shows_how_to_unblock_and_does_not_retry(site):
    s = site(permission="denied", enabled=True)
    s.wait_status("blocked")
    s.page.wait_for_timeout(1500)
    assert s.attempts == 0
    s.page.click("#padToggleBtn")
    assert "裝置上的應用程式" in s.page.inner_text("#padBridgeNote")
    s.page.click("#padReconnectBtn")
    s.page.wait_for_timeout(1500)
    assert s.attempts == 1 and s.page.evaluate(f"{STATE}.status") == "blocked"
    s.permit("granted")
    s.wait_status("unbound", "connected")
    assert not s.page.is_visible("#padBridgeNote")


def test_allowed_but_bridge_rejects_origin_shows_the_exact_opt_in_command(browser):
    fake = FakeJoyCons("https://other.test", present=())
    s = Site(browser, fake, permission="granted", enabled=True)
    try:
        s.wait_status("error")
        s.page.click("#padToggleBtn")
        command = f"tools/joycon_bridge/run_mac.sh --port {fake.port} --allow-origin {ORIGIN}，"
        # 自動重連的「連線中」瞬間提示會暫時清空：等文字出現，不在任意時刻讀一次。
        s.page.wait_for_function("text => document.getElementById('padBridgeNote').textContent.includes(text)", arg=command, timeout=10000)
        s.page.wait_for_timeout(1500)
        assert s.attempts >= 2  # 權限已允許：bridge 沒開／重啟時照舊自動重連
    finally:
        s.context.close()
        fake.close()
