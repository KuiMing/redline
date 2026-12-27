"""對手卡牌強制互動（武裝者／武裝小隊）不可重播事件卡揭示 — Browser（Playwright／Chromium）regression。

客廳輪流：行動者打出武裝系列後，操作權暫時交給被指定的玩家選牌棄掉，再交回行動者。兩次交接都是整頁重新載入，
同一張事件卡不可因此在任何一方的分頁再自動揭示（含重新整理與同狀態重繪），也不可蓋住必答的選牌視窗。
真正換人／新一輪事件的自動揭示、手動點「事件卡」分頁、自己的選擇（沒有交接）維持原行為。

牌桌與 fixture 和取消反應的 regression（test_reaction_event_reveal_browser）共用：同一 process 的真 uvicorn、
真的 bridge app＋fixture 封包（synthetic，**不是實體 Joy-Con**）。棄牌結果一律看伺服器權威 Game。
"""
from __future__ import annotations

import time

import pytest

pytest.importorskip("playwright.sync_api")

from hotseat_table_harness import HotSeatTable, nav, press, server_url, shot, stays, wait_until  # noqa: E402,F401
from test_reaction_event_reveal_browser import (  # noqa: E402,F401  (browser／joycons 是 pytest fixture)
    P1_PORT, P2_PORT, acknowledge_normal_reveal, browser, joycons, reveal_displayed,
)

TARGET_HAND = ["領導", "資助者", "宣傳家"]
# (卡名, pending type, 要棄掉的手牌 index)：刻意不只選第一張，確認棄掉的就是玩家選的那幾張。
CASES = [
    pytest.param("武裝者", "card_choice", [1], id="armed-one"),
    pytest.param("武裝小隊", "multi_card_choice", [0, 2], id="armed-squad"),
]

# 記錄 #eventRevealModal 每一次「關 → 開」（跨整頁重新載入）。輪詢只看得到當下；同一個 task 內開了又關也會留下 oldValue。
REVEAL_RECORDER = """(() => {
  if (window.__revealRecorder) return;
  window.__revealRecorder = true;
  const open = style => /display:\\s*flex/.test(style || '');
  new MutationObserver(records => {
    const own = records.filter(r => r.target.id === 'eventRevealModal');
    own.forEach((r, i) => {
      const after = i + 1 < own.length ? own[i + 1].oldValue : r.target.getAttribute('style');
      if (open(r.oldValue) || !open(after)) return;
      const log = JSON.parse(sessionStorage.getItem('__revealOpens') || '[]');
      log.push(typeof playerId === 'undefined' ? null : playerId);
      sessionStorage.setItem('__revealOpens', JSON.stringify(log));
    });
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'], attributeOldValue: true });
})()"""


def reveal_opens(table):
    """上次 reset 之後每一次揭示開啟時的 viewer（player_id）。"""
    return table.page.evaluate("() => JSON.parse(sessionStorage.getItem('__revealOpens') || '[]')")


def reset_reveal_opens(table):
    table.page.evaluate("() => sessionStorage.removeItem('__revealOpens')")


def never_revealed(table, seconds):
    return stays(lambda: not reveal_displayed(table), seconds) and reveal_opens(table) == []


def choice_buttons(table):
    """選牌視窗的所有按鈕（卡片，最後是多選的確認鈕）。onTop：滑鼠點得到，沒有被其他 overlay 蓋住。"""
    return table.page.evaluate("""() => [...document.querySelectorAll('#choiceModalCards button')].map(b => {
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { card: b.classList.contains('choice-card-btn'), focus: b.classList.contains('rl-pad-focus'),
        selected: b.classList.contains('selected'), disabled: !!b.disabled, text: b.textContent.trim(),
        onTop: !!hit && (hit === b || b.contains(hit)) };
    })""")


def focused_index(table):
    return next((i for i, b in enumerate(choice_buttons(table)) if b["focus"]), None)


def choice_open(table):
    return table.shown("choiceModal") and bool(choice_buttons(table))


def names(cards):
    return [c.name for c in cards]


def reload_as(table, name):
    """玩家自己重新整理：已確認的席位直接恢復，不需要再交接。"""
    table.page.reload()
    assert wait_until(lambda: table._safe_hs_open(table.by_name[name]["player_id"]), 20.0), table.hs()
    assert wait_until(lambda: table.owned() == table.by_name[name]["controller"], 15.0), table.ctl()


def rerender(table):
    table.page.evaluate("() => render(window.lastGameState)")


def open_table(server_url, browser, joycons, device, actor_hand):
    """P1（臺灣）行動、P2（真人紅軍）在武裝系列的攻擊範圍內；雙方都沒有取消牌，不會出現取消反應視窗。"""
    table = HotSeatTable(server_url, browser, joycons, factions=("taiwan_green", "red_army"), ports=(P1_PORT, P2_PORT), device=device)
    try:
        table.pin_noop_event()
        table.set_turn("P1")
        actor, target = table.player("P1"), table.player("P2")
        actor.organizations, target.organizations = {"北京": 1}, {"天津": 1}
        actor.hand = [table.card(n) for n in actor_hand]
        target.hand = [table.card(n) for n in TARGET_HAND]
        target.deck.discard_pile = []
    except BaseException:
        table.close()
        raise
    return table


def start_actor_turn(table):
    """P1 接手並關閉自己回合的正常揭示；之後才開始記錄。"""
    table.open("P1")
    table.ctx.add_init_script(REVEAL_RECORDER)
    table.page.evaluate(REVEAL_RECORDER)
    table.hand_to("P1")
    acknowledge_normal_reveal(table, P1_PORT)
    reset_reveal_opens(table)


def play_armed(table, choice_type, count):
    target_id = table.by_name["P2"]["player_id"]
    table.socks["P1"].send({"action": "play_card", "index": 0, "mode": "action", "target_player_id": target_id})
    choice = table.game.pending_choice or {}
    assert (choice.get("choice_key"), choice.get("type"), choice.get("player_id")) == ("armed_target_discard", choice_type, target_id), choice
    assert (choice.get("count") or 1) == count, choice
    assert table.game.current_player().id == table.by_name["P1"]["player_id"], "只借用操作權，仍是行動者的回合"


def end_turn(table, name):
    pid = table.by_name[name]["player_id"]
    for _ in range(12):
        if table.game.current_player().id != pid:
            return
        pending = table.game.pending_choice or {}
        if pending.get("player_id") == pid:
            table.socks[name].send({"action": "resolve_choice", "choice_id": pending.get("choice_id"), "index": 0})
        else:
            table.socks[name].send({"action": "advance"})
        time.sleep(0.2)
    assert table.game.current_player().id != pid, table.game.pending_choice


@pytest.mark.parametrize("card,choice_type,picks", CASES)
def test_forced_discard_never_replays_the_event_reveal_to_either_player(server_url, browser, joycons, request, card, choice_type, picks):
    table = open_table(server_url, browser, joycons, f"forced-{len(picks)}", [card])
    try:
        start_actor_turn(table)
        play_armed(table, choice_type, len(picks))

        # 第一次交接（行動者 → 被指定的玩家）：遮罩下與接手後都不揭示，選牌視窗是唯一的 modal。
        table.wait_handoff("P2")
        assert never_revealed(table, 1.0), reveal_opens(table)
        table.hand_to("P2")
        assert wait_until(lambda: choice_open(table), 10.0), "forced discard prompt did not open"
        shot(request, table.page, f"forced-{len(picks)}-recipient")
        assert never_revealed(table, 2.0), reveal_opens(table)
        rerender(table)
        assert never_revealed(table, 0.6), reveal_opens(table)
        reload_as(table, "P2")
        assert wait_until(lambda: choice_open(table), 10.0), "forced discard prompt did not survive a reload"
        assert never_revealed(table, 1.5), reveal_opens(table)

        # 焦點：選牌視窗拿到被指定玩家的 Joy-Con；每張牌都點得到；行動者的 Joy-Con 不能代選；B 不能關掉必答的選擇。
        cards = [b for b in choice_buttons(table) if b["card"]]
        assert len(cards) == len(TARGET_HAND) and all(b["onTop"] for b in cards), cards
        assert table.ctl()["scope"] == "choiceModal"
        press(joycons, P1_PORT, "A")
        assert focused_index(table) is None and names(table.player("P2").hand) == TARGET_HAND
        press(joycons, P2_PORT, "B")  # 第一下只放焦點
        assert focused_index(table) == 0, choice_buttons(table)
        press(joycons, P2_PORT, "B")
        assert choice_open(table) and (table.game.pending_choice or {}).get("choice_key") == "armed_target_discard"

        # 用 Joy-Con 選牌並送出。
        at = 0
        for pick in picks:
            for at in range(at + 1, pick + 1):
                nav(joycons, P2_PORT, "right")
                assert focused_index(table) == at, choice_buttons(table)
            press(joycons, P2_PORT, "A")
        if choice_type == "multi_card_choice":
            buttons = choice_buttons(table)
            assert [i for i, b in enumerate(buttons) if b["selected"]] == picks, buttons
            assert table.game.pending_choice, "確認前不可棄牌"
            nav(joycons, P2_PORT, "down")
            submit = choice_buttons(table)[-1]
            assert submit["focus"] and submit["onTop"] and not submit["disabled"], submit
            press(joycons, P2_PORT, "A")
        assert wait_until(lambda: not table.game.pending_choice, 5.0), table.game.pending_choice
        target = table.player("P2")
        assert names(target.hand) == [n for i, n in enumerate(TARGET_HAND) if i not in picks]
        assert sorted(names(target.deck.discard_pile)) == sorted(TARGET_HAND[i] for i in picks)
        assert f"used {card} to force P2 to discard" in "\n".join(table.game.action_log[-6:])

        # 第二次交接（交回行動者）：仍是同一回合、同一張事件卡，不揭示。
        table.wait_handoff("P1")
        assert never_revealed(table, 1.0), reveal_opens(table)
        table.hand_to("P1")
        assert never_revealed(table, 2.5), reveal_opens(table)
        shot(request, table.page, f"forced-{len(picks)}-return")
        rerender(table)
        assert never_revealed(table, 0.6), reveal_opens(table)
        reload_as(table, "P1")
        assert never_revealed(table, 1.5), reveal_opens(table)
        assert table.ctl()["scope"] != "eventRevealModal"

        # 手動查看不受影響（同時證明記錄器真的會記到開啟）；關閉後重繪、重新整理都不會變成自動揭示。
        table.page.click("#eventCardTab")
        assert wait_until(lambda: table.shown("eventRevealModal"), 3.0)
        assert reveal_opens(table) == [table.by_name["P1"]["player_id"]]
        shot(request, table.page, f"forced-{len(picks)}-manual")
        table.page.click("#eventRevealModal")
        assert wait_until(lambda: not table.shown("eventRevealModal"), 3.0)
        reset_reveal_opens(table)
        rerender(table)
        assert never_revealed(table, 0.6), reveal_opens(table)
        reload_as(table, "P1")
        assert never_revealed(table, 1.5), reveal_opens(table)
        assert table.errors == [], table.errors
    finally:
        table.close()


def test_real_turn_change_and_new_event_still_auto_reveal_after_a_forced_discard(server_url, browser, joycons):
    """抑制只限那一次借用操作權：換到下一位（同一張事件卡）與新一輪的事件都照常自動揭示。"""
    table = open_table(server_url, browser, joycons, "forced-next", ["武裝者"])
    try:
        start_actor_turn(table)
        play_armed(table, "card_choice", 1)
        table.hand_to("P2")
        assert wait_until(lambda: choice_open(table), 10.0)
        table.socks["P2"].send({"action": "resolve_choice", "choice_id": table.game.pending_choice["choice_id"], "index": 0})
        assert not table.game.pending_choice
        table.hand_to("P1")

        end_turn(table, "P1")  # 同一輪、同一張事件卡，真的輪到剛才被指定的玩家
        table.hand_to("P2")
        acknowledge_normal_reveal(table, P2_PORT)

        turn = table.game.turn
        table.game.event_deck.draw_pile = [dict(table.game._event_by_name("歲月靜好"))]
        end_turn(table, "P2")  # 紅軍結束＝整輪結束，翻出新的事件卡
        assert table.game.turn == turn + 1
        table.hand_to("P1")
        acknowledge_normal_reveal(table, P1_PORT)
        assert table.errors == [], table.errors
    finally:
        table.close()


def test_own_choice_without_a_handoff_keeps_the_normal_reveal(server_url, browser, joycons):
    """自己打出的牌要自己選（高效行動：抽 3 棄 2）不是對手強制互動：第一次看到事件卡時照常揭示，關閉後才操作選擇。"""
    table = open_table(server_url, browser, joycons, "forced-self", ["高效行動"])
    try:
        table.socks["P1"].send({"action": "play_card", "index": 0, "mode": "action"})
        choice = table.game.pending_choice or {}
        assert (choice.get("choice_key"), choice.get("player_id")) == ("discard_self", table.by_name["P1"]["player_id"]), choice
        start_actor_turn(table)  # 內含：揭示自動出現，P1 用 Joy-Con 關閉
        assert wait_until(lambda: choice_open(table), 5.0)
        assert table.ctl()["scope"] == "choiceModal"
        assert table.errors == [], table.errors
    finally:
        table.close()
