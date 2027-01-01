#!/usr/bin/env python3
"""Browser proof for room activity localization, handoff, and capped-log longevity."""

from __future__ import annotations

import json
import urllib.request
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
BASE_URL = "http://127.0.0.1:8000"
RECORD_DIR = ROOT / "docs" / "records" / "playtest-flow" / "peer-action-notice-turn-handoff"
OUT_JSON = RECORD_DIR / "PEER_ACTION_NOTICE_TURN_HANDOFF_VALIDATION.json"


def post_json(path: str, payload: dict[str, object]) -> dict[str, Any]:
    request = urllib.request.Request(
        f"{BASE_URL}{path}",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.load(response)


def main() -> None:
    RECORD_DIR.mkdir(parents=True, exist_ok=True)
    setup = post_json("/test/setup-victory-proof", {})
    console_errors: list[str] = []
    results: list[dict[str, object]] = []

    def record(name: str, ok: bool, detail: dict[str, object]) -> None:
        results.append({"name": name, "ok": bool(ok), "detail": detail})

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1280, "height": 720})
        page.on("console", lambda message: console_errors.append(message.text) if message.type == "error" else None)
        page.on("pageerror", lambda error: console_errors.append(str(error)))
        page.goto(
            f"{BASE_URL}/?game_id={setup['game_id']}&player_id={setup['player_id']}",
            wait_until="networkidle",
        )
        page.wait_for_function("() => window.lastGameState && typeof renderRoomActivity === 'function'")
        page.evaluate(
            """() => {
                closeEventReveal();
                document.getElementById('victoryModal').style.display = 'none';
                document.getElementById('victoryBadge').style.display = 'none';
            }"""
        )
        page.locator("#timelineCollapse").wait_for(state="visible")
        rows = page.locator('#timelineLog > [data-kind="activity"]')

        players = setup["state"]["players"]
        green = next(player for player in players if player["id"] == setup["player_id"])
        red = next(player for player in players if player["id"] == setup["red_player_id"])

        def render_activity(current, logs, seats=players):
            page.evaluate("state => renderRoomActivity(state)", {
                "players": seats, "current_player": current["name"], "action_log": logs,
            })
            return rows.locator(":scope > div").all_text_contents()

        logs = [f"{red['name']} played 合作談判"]
        opened = render_activity(red, logs)
        record(
            "peer_action_is_localized_in_the_non_modal_timeline",
            opened == ["使用了合作談判"]
            and red["name"] in rows.first.locator("b").inner_text()
            and rows.first.is_visible() and page.locator("#peerActionNotice").count() == 0,
            {"activity": opened},
        )

        translation_matrix = page.evaluate(
            """() => {
                const actor = { name: 'RED' };
                const playerNames = ['RED', 'GREEN'];
                const cases = [
                    ['RED played 合作談判', 'RED 使用了合作談判'],
                    ['RED triggered 統戰部 and drew 2 card(s)', 'RED 發動統戰部並抽了2張牌'],
                    ['RED built organization in 北京', 'RED 在北京建立了組織'],
                    ['RED moved 1 organization from 北京 to 天津 via road', 'RED 經由道路將1個組織從北京移到天津'],
                    ['RED bought 思想家', 'RED 購買了思想家'],
                    ['RED used 分神 to force GREEN to discard 追隨者', 'RED 使用分神迫使GREEN棄掉追隨者'],
                    ['RED reacted with 產業滲透 to cancel 合作談判', 'RED 打出產業滲透取消合作談判'],
                    ["RED's 合作談判 was canceled by reaction", 'RED 的合作談判被反應卡取消'],
                    ['RED may use 行動預告 before drawing new hand', 'RED 可在補充新手牌前使用行動預告'],
                    ['RED triggered 民主陣線 and gained a removed card proxy', 'RED 完成了一項行動'],
                    ['RED performed obscure backend action', 'RED 完成了一項行動'],
                ];
                return cases.map(([raw, expected]) => {
                    const actual = localizePeerActionNoticeText({ actor, text: raw, playerNames });
                    const residual = actual.replaceAll('RED', '').replaceAll('GREEN', '');
                    return { raw, expected, actual, noEnglish: !/[A-Za-z]{3,}/.test(residual), ok: actual === expected };
                });
            }"""
        )
        record(
            "peer_action_english_patterns_are_localized_to_traditional_chinese",
            all(item["ok"] and item["noEnglish"] for item in translation_matrix),
            {"cases": translation_matrix},
        )
        page.wait_for_timeout(400)
        page.screenshot(path=str(RECORD_DIR / "peer_action_notice_before_turn_handoff.png"))

        page.locator("#timelineCollapse").click()
        logs += [f"[Turn 1] End of turn for {red['name']}", f"{green['name']} played 追隨者"]
        handoff = render_activity(green, logs)
        record(
            "handoff_retains_peer_actions_without_expanding_or_echoing_own_play",
            page.locator("#timelineExpand").is_visible() and not rows.first.is_visible()
            and handoff == [*opened, "結束回合"],
            {"activity": handoff},
        )
        page.locator("#timelineExpand").click()
        replay = render_activity(red, logs)
        record(
            "expansion_and_turn_change_do_not_replay_activity",
            rows.first.is_visible() and replay == handoff,
            {"activity": replay},
        )
        page.screenshot(path=str(RECORD_DIR / "peer_action_notice_after_turn_handoff.png"))

        logs.append(f"{red['name']} played 分神")
        ambiguous = render_activity(red, logs, [*players, {"id": "other", "name": red["name"]}])
        record(
            "ambiguous_actor_is_skipped_and_consumed",
            ambiguous == handoff and render_activity(red, logs) == handoff,
            {"activity": ambiguous},
        )

        # The server keeps the latest 100 entries. The length stays constant on every slide.
        logs = [f"[Turn {index}] 系統紀錄 {index}" for index in range(1, 101)]
        baseline = render_activity(green, logs)
        logs = [*logs[1:], f"[Turn 101] {red['name']} played 分神"]
        first_slide = render_activity(red, logs)
        record(
            "capped_100_entry_log_detects_same_length_sliding_window",
            first_slide == [*baseline, "使用了分神"],
            {"activity": first_slide},
        )
        record(
            "identical_capped_log_state_does_not_replay_activity",
            render_activity(red, logs) == first_slide,
            {"rows": rows.count()},
        )
        misses = []
        previous = first_slide
        for index in range(30):
            card = "合作談判" if index % 2 else "分神"
            logs = [*logs[1:], f"[Turn {102 + index}] {red['name']} played {card}"]
            current = render_activity(red, logs)
            if current != [*previous, f"使用了{card}"]:
                misses.append(index)
            previous = current
        record(
            "activity_survives_30_consecutive_capped_log_slides",
            not misses and page.evaluate("roomActivityLog.length") == 100,
            {"misses": misses, "rows": rows.count()},
        )

        page.set_viewport_size({"width": 390, "height": 844})
        logs = [*logs[1:], f"[Turn 132] {red['name']} played 合作談判"]
        mobile = render_activity(red, logs)
        page.wait_for_timeout(400)
        within_viewport = rows.last.evaluate(
            """row => {
                const rect = row.getBoundingClientRect();
                const log = row.parentElement.getBoundingClientRect();
                return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
                    && rect.top >= log.top - 1 && rect.bottom <= log.bottom + 1;
            }"""
        )
        record(
            "mobile_capped_log_latest_activity_is_visible",
            mobile == [*previous, "使用了合作談判"]
            and rows.last.is_visible() and within_viewport,
            {"latest": mobile[-1:], "within_viewport": within_viewport},
        )
        page.screenshot(path=str(RECORD_DIR / "peer_action_notice_capped_log_mobile.png"))

        browser.close()

    record("browser_console_has_no_errors", not console_errors, {"errors": console_errors})
    payload = {
        "summary": {
            "total": len(results),
            "passed": sum(1 for result in results if result["ok"]),
            "failed": sum(1 for result in results if not result["ok"]),
        },
        "results": results,
    }
    OUT_JSON.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(payload["summary"], ensure_ascii=False))
    if payload["summary"]["failed"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
