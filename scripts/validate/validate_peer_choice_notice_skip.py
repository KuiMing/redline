#!/usr/bin/env python3
"""武裝系列強制棄牌時，房間動態不應遮住或中斷必要選擇。"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List

import requests
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent.parent
BASE_URL = "http://127.0.0.1:8000"
RECORD_DIR = ROOT / "docs" / "records" / "playtest-flow" / "peer-choice-notice-skip"
JSON_PATH = RECORD_DIR / "PEER_CHOICE_NOTICE_SKIP_VALIDATION.json"
MD_PATH = RECORD_DIR / "PEER_CHOICE_NOTICE_SKIP_VALIDATION.md"


def run_case(source_name: str) -> Dict[str, Any]:
    setup = requests.post(
        f"{BASE_URL}/test/setup-peer-choice-notice-proof",
        json={"source_name": source_name},
        timeout=10,
    ).json()
    failures: List[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        console_errors: List[str] = []
        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        page.goto(
            f"{BASE_URL}/?game_id={setup['game_id']}&player_id={setup['viewer_player_id']}",
            wait_until="networkidle",
        )
        page.wait_for_function("() => Boolean(window.lastGameState)")
        page.wait_for_timeout(800)
        # 每次 test-setup 都會釘一個「歲月靜好」事件，前端會自動彈出事件放大檢視，跟這支
        # 驗證要測的通知/選擇視窗無關，先關掉才能看清楚底下的畫面（沿用既有 validator 手法）。
        page.evaluate("() => { if (typeof closeEventReveal === 'function') closeEventReveal(); }")
        page.wait_for_timeout(300)
        # The first state seeds the log. Deliver a fresh peer update while the choice is open.
        page.locator("#choiceModal").wait_for(state="visible")
        activity = page.locator('#timelineLog > [data-kind="activity"]')
        if activity.count():
            failures.append("historical activity replayed on connect")
        page.evaluate("""source => {
            const state = window.lastGameState;
            const actor = state.players.find(player => player.id !== playerId);
            renderRoomActivity({...state, action_log: [...state.action_log, `${actor.name} played ${source}`]});
        }""", source_name)
        activity.filter(has_text=f"使用了{source_name}").wait_for(state="visible")
        screenshot = RECORD_DIR / f"{source_name}-viewer-sees-choice-directly.png"
        page.screenshot(path=str(screenshot))

        prompt = page.locator("#choiceModal").inner_text()
        if source_name not in prompt or "棄掉任 1 張牌" not in prompt:
            failures.append(f"choice prompt for {source_name} not directly visible: {prompt[:300]!r}")
        page.locator("#choiceModalCards .choice-card-btn").first.click(timeout=5000)
        page.wait_for_function("() => !window.lastGameState.pending_choice", timeout=5000)

        if console_errors:
            failures.append(f"console errors: {console_errors}")

        browser.close()

    return {
        "name": f"{source_name}_viewer_goes_straight_to_choice",
        "status": "passed" if not failures else "failed",
        "failures": failures,
        "screenshot": str(screenshot.relative_to(ROOT)),
    }


def main() -> None:
    RECORD_DIR.mkdir(parents=True, exist_ok=True)
    results = [
        run_case("武裝小隊"),
        run_case("武裝者"),
        run_case("武裝集團"),
    ]
    summary = {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "total": len(results),
        "passed": sum(1 for r in results if r["status"] == "passed"),
        "failed": sum(1 for r in results if r["status"] != "passed"),
        "results": results,
    }
    JSON_PATH.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Peer Choice Notice Skip — Validation",
        "",
        f"Generated at: `{summary['generated_at']}`",
        "",
        f"Summary: {summary['passed']} passed / {summary['failed']} failed / {summary['total']} total.",
        "",
        "## Scope",
        "- 武裝系列三張卡牌：有新動態時仍可直接操作必要棄牌選擇，不需收合側欄。",
        "",
    ]
    for r in results:
        lines.append(f"## {r['name']} — {r['status']}")
        lines.append("")
        lines.append(f"- screenshot: `{r['screenshot']}`")
        if r["failures"]:
            lines.append(f"- failures: {r['failures']}")
        lines.append("")
    MD_PATH.write_text("\n".join(lines), encoding="utf-8")
    print(f"{summary['passed']} passed / {summary['failed']} failed")
    if summary["failed"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
