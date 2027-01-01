#!/usr/bin/env python3
import json
import os
import urllib.request
from datetime import datetime
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = Path(__file__).resolve().parent.parent.parent
BASE_URL = os.environ.get('REDLINE_BASE_URL', 'http://127.0.0.1:8768')
RECORD_DIR = BASE / 'docs' / 'records' / 'purchase'


def post_json(path, payload=None):
    data = json.dumps(payload or {}, ensure_ascii=False).encode('utf-8')
    req = urllib.request.Request(BASE_URL + path, data=data, headers={'Content-Type': 'application/json'}, method='POST')
    with urllib.request.urlopen(req, timeout=15) as res:
        return json.loads(res.read().decode('utf-8'))


def make_formal_game():
    create = post_json('/create')
    game_id = create['game_id']
    host_id = create['host_id']
    joined = post_json('/join', {'game_id': game_id, 'name': 'hk'})
    tokens = {'host': create.get('resume_token'), 'hk': joined.get('resume_token')}
    players = [
        ('host', host_id, 'red_army', '北京'),
        ('hk', joined['player_id'], 'hong_kong', '香港城'),
    ]
    for name, pid, faction_id, base_name in players:
        token = tokens[name]
        chosen = post_json('/choose-faction', {'game_id': game_id, 'player_id': pid, 'resume_token': token, 'faction_id': faction_id, 'base_name': base_name})
        if chosen.get('error'):
            raise AssertionError(f'choose {name}: {chosen}')
        ready = post_json('/ready', {'game_id': game_id, 'player_id': pid, 'resume_token': token, 'ready': True})
        if ready.get('error'):
            raise AssertionError(f'ready {name}: {ready}')
    started = post_json('/start', {'game_id': game_id, 'player_id': host_id, 'resume_token': tokens['host'], 'market_mode': 'sample_53'})
    if started.get('error'):
        raise AssertionError(started)
    return game_id, {name: pid for name, pid, *_ in players}, tokens


def dismiss_event_reveal(page):
    # 開局會自動跳出事件卡放大檢視，先關掉才不會攔截後續點擊。
    overlay = page.locator('#eventRevealModal')
    if overlay.count() and overlay.is_visible():
        page.evaluate('closeEventReveal()')
        page.wait_for_timeout(250)


def wait_state(page):
    page.wait_for_function('window.lastGameState && window.lastGameState.players && document.querySelectorAll("#purchaseStatic .card").length === 6', timeout=15000)
    page.wait_for_timeout(350)
    dismiss_event_reveal(page)
    return page.evaluate('window.lastGameState')


def static_card_select_button(page, card_name='宣傳家'):
    item = page.locator('#purchaseStatic .purchase-card-item').filter(has=page.locator(f'[data-card-name="{card_name}"]')).first
    return item.locator('.purchase-card-select-button').first


def play_follower_resources(page, count=3):
    for _ in range(count):
        page.locator('.hand-card').filter(has_text='追隨者').locator("button[data-card-mode='resource']").first.click(timeout=5000)
        page.wait_for_timeout(250)


def main():
    RECORD_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    screenshot_dir = RECORD_DIR / f'purchase-affordance-browser-{stamp}'
    screenshot_dir.mkdir(parents=True, exist_ok=True)
    checks = []
    game_id, ids, tokens = make_formal_game()

    prepared = post_json('/test/set-hand', {
        'game_id': game_id,
        'player_id': ids['hk'],
        'cards': ['追隨者', '追隨者', '追隨者'],
        'turn_phase': 'action',
        'set_current_player': True,
    })
    if prepared.get('error'):
        raise AssertionError(prepared)

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={'width': 1280, 'height': 720})
        page.on('dialog', lambda dialog: dialog.accept())
        url = f'{BASE_URL}/?game_id={game_id}&player_id={ids["hk"]}&resume_token={tokens["hk"]}&v=purchase-affordance-{stamp}'
        page.goto(url, wait_until='domcontentloaded')
        state = wait_state(page)
        initial_propagandist_supply = int((state.get('static_purchase_supply') or {}).get('宣傳家', 0) or 0)
        meta = page.locator('#phaseActionMeta').inner_text(timeout=5000)
        advance_text = page.locator('#advanceStepBtn').inner_text(timeout=5000)
        advance_display = page.locator('#advanceStepBtn').evaluate('el => getComputedStyle(el).display')
        ui_geometry = page.evaluate("""() => {
          const rect = (selector) => {
            const el = document.querySelector(selector);
            if (!el) return null;
            const box = el.getBoundingClientRect();
            return {left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height};
          };
          const images = [...document.querySelectorAll('#commandGrid .playable-card-art-image')];
          const staticItem = document.querySelector('#purchaseStatic .purchase-card-item');
          const cardBox = staticItem?.querySelector('.card')?.getBoundingClientRect();
          const buttonBox = staticItem?.querySelector('.purchase-card-select-button')?.getBoundingClientRect();
          const labelBox = staticItem?.querySelector('.purchase-card-select-label')?.getBoundingClientRect();
          const countBox = staticItem?.querySelector('.purchase-card-remaining')?.getBoundingClientRect();
          return {
            randomPanel: rect('#randomMarketPanel'),
            staticPanel: rect('#controlPanel'),
            handPanel: rect('#handPanel'),
            handCard: rect('#hand .hand-card'),
            cardWidth: cardBox?.width ?? null,
            buttonWidth: buttonBox?.width ?? null,
            contentCenterDelta: labelBox && countBox && buttonBox ? Math.abs((labelBox.left + countBox.right - buttonBox.left - buttonBox.right) / 2) : null,
            labelGap: countBox && labelBox ? countBox.left - labelBox.right : null,
            countRightInset: countBox && buttonBox ? buttonBox.right - countBox.right : null,
            halfHeightImages: images.length,
            wrongRuntimeImages: images.filter((img) => !img.src.includes('/static/card-art-half-height/')).map((img) => img.src),
            legacyCheckboxes: document.querySelectorAll('.purchase-card-checkbox').length,
          };
        }""")
        ui_contract_ok = (
            ui_geometry['randomPanel']['top'] < ui_geometry['staticPanel']['top'] < ui_geometry['handPanel']['top']
            and abs(ui_geometry['cardWidth'] - ui_geometry['buttonWidth']) <= 1
            and ui_geometry['contentCenterDelta'] <= 1
            and ui_geometry['labelGap'] >= 0
            and ui_geometry['countRightInset'] >= 0
            and ui_geometry['handCard']['bottom'] <= ui_geometry['handPanel']['bottom']
            and ui_geometry['halfHeightImages'] >= 14
            and not ui_geometry['wrongRuntimeImages']
            and ui_geometry['legacyCheckboxes'] == 0
        )
        shot1 = screenshot_dir / '01_initial_action_phase_no_continue_button.png'
        page.screenshot(path=str(shot1), full_page=True)
        checks.append({
            'name': 'initial_action_phase_offers_single_end_action_button',
            'passed': state.get('turn_phase') == 'action' and '繼續行動階段' not in meta and advance_text == '結束行動' and advance_display != 'none' and ui_contract_ok,
            'details': {'turn_phase': state.get('turn_phase'), 'meta': meta, 'advance_text': advance_text, 'advance_display': advance_display, 'ui_geometry': ui_geometry, 'screenshot': str(shot1.relative_to(BASE))},
        })

        # 出牌與購買同屬一個行動階段：不必先按 advance，購買選擇按鈕在 action 就已可用；
        # 資源不足時仍可選入，選入前後都顯示差額，購買鈕停用。
        no_resource_state = page.evaluate('window.lastGameState')
        select_button = static_card_select_button(page)
        no_resource_selectable = not select_button.is_disabled()
        label = select_button.locator('.purchase-card-select-label')
        no_resource_offer = label.inner_text()
        select_button.click(timeout=5000)
        page.wait_for_timeout(250)
        selected_visual = page.evaluate("""() => {
          const item = document.querySelector('#purchaseStatic .purchase-card-item');
          const button = item?.querySelector('.purchase-card-select-button');
          const overlay = item?.querySelector('.purchase-card-selected-overlay');
          const modal = document.querySelector('#cardPreviewModal');
          return {
            buttonText: button?.querySelector('.purchase-card-select-label')?.textContent?.trim(),
            summary: document.getElementById('purchaseSelectionSummary').textContent,
            blocked: document.getElementById('openPurchaseConfirmBtn').classList.contains('purchase-blocked'),
            buttonBackground: button ? getComputedStyle(button).backgroundColor : null,
            overlayDisplay: overlay ? getComputedStyle(overlay).display : null,
            overlayBackground: overlay ? getComputedStyle(overlay).backgroundColor : null,
            previewDisplayAfterButtonClick: modal ? getComputedStyle(modal).display : null,
          };
        }""")
        page.locator('#purchaseStatic .purchase-card-item .card').first.click(timeout=5000)
        page.wait_for_timeout(100)
        full_preview = page.evaluate("""() => ({
          display: getComputedStyle(document.querySelector('#cardPreviewModal')).display,
          src: document.querySelector('#cardPreviewContent .playable-card-art-image')?.src || '',
        })""")
        page.evaluate('closeCardPreview()')
        no_resource_buy_disabled = page.locator('#openPurchaseConfirmBtn').is_disabled()
        no_resource_buy_title = page.locator('#openPurchaseConfirmBtn').get_attribute('title')
        shot2 = screenshot_dir / '02_action_phase_no_resources_buy_disabled.png'
        page.screenshot(path=str(shot2), full_page=True)
        page.evaluate('clearPurchaseSelection()')
        page.wait_for_timeout(200)
        checks.append({
            'name': 'purchase_selectable_in_action_phase_but_buy_blocked_without_resources',
            'passed': (
                no_resource_state.get('turn_phase') == 'action'
                and no_resource_selectable
                and no_resource_buy_disabled
                and no_resource_offer == '選入 · 差 3宣傳'
                and selected_visual['summary'] == '已選 1 張｜合計 3 宣傳｜還差 3宣傳'
                and selected_visual['blocked'] and no_resource_buy_title == '還差 3宣傳'
                and label.inner_text() == no_resource_offer
                and page.locator('#purchaseSelectionSummary').text_content() == ''
                and selected_visual['buttonText'] == '取消選擇'
                and selected_visual['buttonBackground'] == 'rgb(22, 101, 52)'
                and selected_visual['overlayDisplay'] == 'block'
                and selected_visual['overlayBackground'] == 'rgba(255, 255, 255, 0.28)'
                and selected_visual['previewDisplayAfterButtonClick'] == 'none'
                and full_preview['display'] == 'flex'
                and '/static/card-art/' in full_preview['src']
                and '/static/card-art-half-height/' not in full_preview['src']
            ),
            'details': {'turn_phase': no_resource_state.get('turn_phase'), 'offer': no_resource_offer, 'buy_title': no_resource_buy_title, 'selected_visual': selected_visual, 'full_preview': full_preview, 'hk_resources': next(pl for pl in no_resource_state['players'] if pl['id'] == ids['hk']).get('resources'), 'screenshot': str(shot2.relative_to(BASE))},
        })

        prepared = post_json('/test/set-hand', {
            'game_id': game_id,
            'player_id': ids['hk'],
            'cards': ['追隨者', '追隨者', '追隨者'],
            'turn_phase': 'action',
            'set_current_player': True,
        })
        if prepared.get('error'):
            raise AssertionError(prepared)
        page.reload(wait_until='domcontentloaded')
        wait_state(page)
        play_follower_resources(page, 3)
        resourced_state = page.evaluate('window.lastGameState')
        # 不按 advance，直接在行動階段購買。
        select_button = static_card_select_button(page)
        before_buy_disabled = select_button.is_disabled()
        before_buy_title = select_button.get_attribute('title')
        before_buy_offer = select_button.locator('.purchase-card-select-label').inner_text()
        select_button.click(timeout=5000)
        page.wait_for_timeout(200)
        page.locator('#openPurchaseConfirmBtn').click(timeout=5000)
        page.wait_for_timeout(250)
        page.locator('#confirmPurchaseBtn').click(timeout=5000)
        expected_supply_after_buy = initial_propagandist_supply - 1
        page.wait_for_function('(expected) => window.lastGameState && window.lastGameState.static_purchase_supply && window.lastGameState.static_purchase_supply["宣傳家"] === expected', arg=expected_supply_after_buy, timeout=10000)
        page.wait_for_timeout(350)
        bought_state = page.evaluate('window.lastGameState')
        hk = next(pl for pl in bought_state['players'] if pl['id'] == ids['hk'])
        shot3 = screenshot_dir / '03_after_real_click_buy_static_card.png'
        page.screenshot(path=str(shot3), full_page=True)
        checks.append({
            'name': 'after_resources_purchase_enabled_and_real_click_buys_card_in_action_phase',
            'passed': not before_buy_disabled and before_buy_offer == '可負擔 · 選入' and bought_state.get('turn_phase') == 'action' and bought_state.get('static_purchase_supply', {}).get('宣傳家') == expected_supply_after_buy and '宣傳家' in hk.get('discard_pile', []),
            'details': {
                'resources_before_purchase_step': next(pl for pl in resourced_state['players'] if pl['id'] == ids['hk']).get('resources'),
                'turn_phase_after_buy': bought_state.get('turn_phase'),
                'select_button_title_before_buy': before_buy_title,
                'select_button_offer_before_buy': before_buy_offer,
                'static_supply_after_buy': bought_state.get('static_purchase_supply'),
                'hk_resources_after_buy': hk.get('resources'),
                'hk_discard_pile': hk.get('discard_pile'),
                'action_log_tail': bought_state.get('action_log', [])[-6:],
                'screenshot': str(shot3.relative_to(BASE)),
            },
        })
        browser.close()

    summary = {'total': len(checks), 'passed': sum(1 for c in checks if c['passed']), 'failed': sum(1 for c in checks if not c['passed'])}
    report = {'summary': summary, 'checks': checks}
    json_path = RECORD_DIR / f'PURCHASE_AFFORDANCE_BROWSER_{stamp}.json'
    md_path = RECORD_DIR / f'PURCHASE_AFFORDANCE_BROWSER_{stamp}.md'
    json_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    md_path.write_text('# Purchase affordance browser validation\n\n```json\n' + json.dumps(report, ensure_ascii=False, indent=2) + '\n```\n', encoding='utf-8')
    print(json.dumps({'summary': summary, 'reports': [str(json_path), str(md_path)], 'screenshots': [str(p) for p in sorted(screenshot_dir.glob('*.png'))]}, ensure_ascii=False))
    if summary['failed']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
