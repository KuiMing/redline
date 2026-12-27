// node --test scripts/tests/js/event_reveal_core.test.js
// 事件卡自動揭示：取消反應（爆料黑幕／產業滲透／情報網）視窗不可自動揭示事件卡，且同一次觸發結束後（含整頁重新載入）也不補開。
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../../static/event_reveal_core.js');

const G = 'game-1';
const EVENT = { id: 'ev-7', name: '歲月靜好', type: 'noop' };

function state(extra = {}) {
  return { turn: 3, current_player: 'P1', current_event: EVENT, pending_choice: null, ...extra };
}

function reaction(playerId, extra = {}) {
  return {
    type: 'reaction_choice', choice_key: 'cancel_other_player_action', choice_id: 'c-1', player_id: playerId,
    acting_player_id: 'p1', acting_player_name: 'P1', played_card_name: '領導', ...extra,
  };
}

/** 模擬一個分頁：lastKey／lastReactionChoiceId 在記憶體（重新載入歸零），suppressed 在 sessionStorage（重新載入保留）。 */
function tab(storage = { raw: null }) {
  const mem = { lastKey: null, lastReactionChoiceId: null, opened: 0, closed: 0 };
  return {
    storage,
    mem,
    reload() { mem.lastKey = null; mem.lastReactionChoiceId = null; },
    render(s, viewerId) {
      const d = E.decideAutoReveal({
        state: s, viewerId, lastKey: mem.lastKey, suppressed: E.normalizeSuppressed(storage.raw, G),
        lastReactionChoiceId: mem.lastReactionChoiceId,
      });
      mem.lastReactionChoiceId = d.reactionChoiceId;
      if (d.record) storage.raw = E.rememberSuppressed(E.normalizeSuppressed(storage.raw, G), G, d.record);
      if (d.closeForReaction) mem.closed += 1;
      mem.lastKey = d.key;
      if (d.open) mem.opened += 1;
      return d;
    },
  };
}

test('一般流程：新事件第一次 render 自動揭示一次，之後同一事件不再揭示；沒有事件 → 不揭示', () => {
  const t = tab();
  assert.equal(t.render(state(), 'p1').open, true);
  assert.equal(t.render(state(), 'p1').open, false);
  assert.equal(t.render(state({ current_event: null }), 'p1').open, false);
  assert.equal(E.revealKey(state()), '3:ev-7');
  assert.equal(E.revealKey(state({ current_event: { name: '只有名稱' } })), '3:只有名稱');
  assert.equal(E.revealKey(null), null);
});

for (const card of ['爆料黑幕', '產業滲透', '情報網']) {
  for (const [path, played] of [['card', '領導'], ['ability', '統戰部']]) {
    for (const outcome of ['decline', 'cancel']) {
      test(`取消反應（${card}／${path}：${played}／${outcome}）：反應者重新載入不揭示，結束後交回行動者重新載入也不揭示`, () => {
        const storage = { raw: null };
        const t = tab(storage);
        // 行動者自己的回合：事件已正常揭示過。
        assert.equal(t.render(state(), 'p1').open, true);
        // 行動者打出可被取消的卡／能力：反應視窗出現（行動者這一頁正在被交接遮罩蓋住）。
        const pending = state({ pending_choice: reaction('p2', { played_card_name: played, cards: [{ name: card }] }) });
        assert.equal(t.render(pending, 'p1').open, false);
        // 客廳輪流：整頁重新載入成反應者（記憶體歸零）。反應視窗必須是唯一的自動 modal。
        t.reload();
        const asReactor = t.render(pending, 'p2');
        assert.equal(asReactor.open, false);
        assert.equal(asReactor.closeForReaction, true, '反應者：關閉任何仍開著的事件揭示');
        assert.equal(t.render(pending, 'p2').closeForReaction, false, '同一個反應視窗只關一次（之後手動開啟不會被關掉）');
        // 反應者決定（不取消或取消）後反應視窗結束：同一頁不補開。
        const after = state({ action_log: [outcome] });
        assert.equal(t.render(after, 'p2').open, false);
        // 交回行動者：整頁重新載入（記憶體歸零），同一張事件、同一位行動玩家 → 不補開。
        t.reload();
        assert.equal(t.render(after, 'p1').open, false);
        assert.equal(t.mem.opened, 1);
      });
    }
  }
}

test('非反應者（旁觀）看到反應視窗：不自動揭示、不強制關閉，也不洩漏反應卡（只看公開的 type）', () => {
  const t = tab();
  const pending = state({ pending_choice: { type: 'reaction_choice', player_id: 'p2', choice_id: 'c-1', cards: [] } });
  const d = t.render(pending, 'p3');
  assert.equal(d.open, false);
  assert.equal(d.closeForReaction, false);
  assert.ok(d.record);
});

test('觸發範圍：換到下一位玩家（同一張事件）或下一張事件 → 恢復既有自動揭示', () => {
  const storage = { raw: null };
  const t = tab(storage);
  t.render(state({ pending_choice: reaction('p2') }), 'p2');
  t.reload();
  assert.equal(t.render(state(), 'p1').open, false);
  // P1 結束回合 → P2 的回合（同一回合同一事件）：客廳輪流整頁重新載入成 P2，照既有行為揭示。
  t.reload();
  assert.equal(t.render(state({ current_player: 'P2' }), 'p2').open, true);
  // 下一回合新事件：照常揭示。
  t.reload();
  assert.equal(t.render(state({ turn: 4, current_event: { id: 'ev-8', name: '新事件' } }), 'p1').open, true);
});

// 對手的卡牌強制這一席棄牌（擁有者不是目前行動玩家）：控制權暫時交出去再交回來，不是新回合也不是新事件。
const PEER_CARD_CHOICES = [
  ['武裝者', 'armed_target_discard', 'card_choice'],
  ['武裝小隊', 'armed_target_discard', 'multi_card_choice'],
  ['誘導虛耗', 'bait_exhaustion_target_discard', 'card_choice'],
  ['天方奧援', 'tianfang_support_target_discard', 'card_choice'],
  ['時代加成（紅軍出牌）', 'era_bonus_discard_on_red_card', 'card_choice'],
];

for (const [card, choiceKey, type] of PEER_CARD_CHOICES) {
  const owned = { type, choice_key: choiceKey, choice_id: 'c-9', player_id: 'p2', source_name: card, cards: ['領導', '領導'] };
  // 非擁有者看到的投影：TS project() 清掉卡牌與 choice_id，但保留 type／choice_key／player_id。
  const masked = { ...owned, choice_id: null, cards: [] };

  test(`對手卡牌強制選擇（${card}）：交出與交回控制權都不再自動揭示同一張事件，含重新載入與重複 render`, () => {
    const t = tab();
    const ids = { current_player_id: 'p1' };
    assert.equal(t.render(state(ids), 'p1').open, true, '行動者自己的回合照常揭示一次');
    assert.equal(t.render(state({ ...ids, pending_choice: masked }), 'p1').open, false);
    // 交給被指定的玩家：整頁重新載入後重複 render，再重新載入一次。
    for (let i = 0; i < 2; i += 1) {
      t.reload();
      for (let n = 0; n < 2; n += 1) {
        const d = t.render(state({ ...ids, pending_choice: owned }), 'p2');
        assert.equal(d.open, false);
        assert.equal(d.closeForReaction, false, '不是取消反應：不強制關閉手動開啟的事件卡');
      }
    }
    // 棄牌完成：被指定的玩家（尚未交回）與行動者，重新載入或重複 render 都不補開。
    const after = state({ ...ids, action_log: ['discarded'] });
    assert.equal(t.render(after, 'p2').open, false);
    for (const viewer of ['p2', 'p1', 'p1']) {
      t.reload();
      assert.equal(t.render(after, viewer).open, false, viewer);
      assert.equal(t.render(after, viewer).open, false, viewer);
    }
    assert.equal(t.mem.opened, 1);
    // 真正換到對手的回合、以及下一張事件：維持既有自動揭示。
    t.reload();
    assert.equal(t.render(state({ current_player: 'P2', current_player_id: 'p2' }), 'p2').open, true);
    t.reload();
    assert.equal(t.render(state({ ...ids, turn: 4, current_event: { id: 'ev-8', name: '新事件' } }), 'p1').open, true);
  });

  test(`對手卡牌強制選擇（${card}）：時代關卡通知採相同規則，新的通知仍照常顯示`, () => {
    const eraKey = 'era:era-1:3';
    const during = E.decideAutoReveal({ state: state({ pending_choice: owned }), viewerId: 'p2', suppressed: [], keyOverride: eraKey });
    assert.equal(during.open, false);
    const back = { state: state(), viewerId: 'p1', suppressed: E.rememberSuppressed([], G, during.record).tokens };
    assert.equal(E.decideAutoReveal({ ...back, keyOverride: eraKey }).open, false);
    assert.equal(E.decideAutoReveal({ ...back, keyOverride: 'era:era-2:perm' }).open, true);
  });
}

test('取消反應放行後接著強制棄牌（武裝者）：整段只揭示過一次', () => {
  const t = tab();
  t.render(state(), 'p1');
  t.reload();
  assert.equal(t.render(state({ pending_choice: reaction('p2', { played_card_name: '武裝者' }) }), 'p2').closeForReaction, true);
  const forced = { type: 'card_choice', choice_key: 'armed_target_discard', choice_id: 'c-2', player_id: 'p2' };
  t.reload();
  assert.equal(t.render(state({ pending_choice: forced }), 'p2').open, false);
  t.reload();
  assert.equal(t.render(state(), 'p1').open, false);
  assert.equal(t.mem.opened, 1);
});

for (const choiceKey of [
  'draw_then_discard_choice', 'trash_from_hand_or_discard', 'bait_exhaustion_target', 'red_army_ccdi_discard_draw', // 自己的選擇
  'event_discard_self', 'event_red_dissolve', 'event_build_organization', // 事件結算
  'era_red_discard_to_build_near_target', 'era_inspect_deck_top_and_reorder', 'guerrilla_reward', // 時代啟動／陣營能力
]) {
  test(`不是對手卡牌強制的選擇（${choiceKey}）：不抑制、不留下 token`, () => {
    const choice = { type: 'card_choice', choice_key: choiceKey, player_id: 'p2', choice_id: 'x' };
    const d = tab().render(state({ pending_choice: choice }), 'p2');
    assert.equal(d.open, true);
    assert.equal(d.record, null);
  });
}

test('同名玩家：抑制範圍以玩家 id 區分，換到同名對手的回合仍照常揭示', () => {
  const t = tab();
  const forced = { type: 'card_choice', choice_key: 'armed_target_discard', choice_id: 'c-3', player_id: 'p2' };
  const turnOf = id => ({ current_player: '同名', current_player_id: id });
  t.render(state({ ...turnOf('p1'), pending_choice: forced }), 'p2');
  t.reload();
  assert.equal(t.render(state(turnOf('p1')), 'p1').open, false);
  t.reload();
  assert.equal(t.render(state(turnOf('p2')), 'p2').open, true);
});

test('其他 pending choice（不是取消反應）不影響既有自動揭示', () => {
  const t = tab();
  assert.equal(t.render(state({ pending_choice: { type: 'card_choice', player_id: 'p1', choice_id: 'x' } }), 'p1').open, true);
});

for (const outcome of ['decline', 'cancel']) {
  test(`時代關卡：取消反應 ${outcome} 後不延後自動顯示，新的通知仍照常顯示`, () => {
    const storage = { raw: null };
    const eraKey = 'era:era-1:3';
    const pending = state({ pending_choice: reaction('p2') });
    const during = E.decideAutoReveal({
      state: pending, viewerId: 'p2', lastKey: null, suppressed: [], lastReactionChoiceId: null, keyOverride: eraKey,
    });
    assert.equal(during.open, false);
    assert.equal(during.closeForReaction, true);
    storage.raw = E.rememberSuppressed([], G, during.record);

    const after = E.decideAutoReveal({
      state: state({ action_log: [outcome] }), viewerId: 'p1', lastKey: null,
      suppressed: E.normalizeSuppressed(storage.raw, G), lastReactionChoiceId: null, keyOverride: eraKey,
    });
    assert.equal(after.open, false, '取消或放棄後不得補顯示同一個時代關卡通知');
    const next = E.decideAutoReveal({
      state: state({ current_player: 'P2' }), viewerId: 'p2', lastKey: null,
      suppressed: E.normalizeSuppressed(storage.raw, G), lastReactionChoiceId: null, keyOverride: 'era:era-2:perm',
    });
    assert.equal(next.open, true, '沒有觸發取消機會的新通知維持既有自動顯示');
  });
}

test('sessionStorage 內容不可信：其他遊戲、格式不合、超長 token 一律忽略；最多保留最近 16 個', () => {
  assert.deepEqual(E.normalizeSuppressed(null, G), []);
  assert.deepEqual(E.normalizeSuppressed({ gameId: 'other', tokens: ['a'] }, G), []);
  assert.deepEqual(E.normalizeSuppressed({ gameId: G, tokens: 'a' }, G), []);
  assert.deepEqual(E.normalizeSuppressed({ gameId: G, tokens: ['ok', 3, '', 'x'.repeat(600)] }, G), ['ok']);
  assert.deepEqual(E.normalizeSuppressed({ gameId: G, tokens: ['a'] }, ''), []);
  let saved = { gameId: G, tokens: [] };
  for (let i = 0; i < 20; i += 1) saved = E.rememberSuppressed(saved.tokens, G, `t${i}`);
  assert.equal(saved.tokens.length, E.MAX_TOKENS);
  assert.equal(saved.tokens[0], 't4');
  assert.deepEqual(E.rememberSuppressed(['a'], G, 'a').tokens, ['a']);
  assert.equal(E.suppressionToken(state(), '3:ev-7'), '3:ev-7|P1');
  assert.equal(E.reactionWindowOpen(state({ pending_choice: { type: 'reaction_choice' } })), true);
  assert.equal(E.reactionWindowOpen(state()), false);
});

test('遊戲已結束（winner／finished）：不再自動揭示事件卡（勝利畫面是唯一結果畫面），手動開啟不受影響', () => {
  const t = tab();
  assert.equal(t.render(state({ winner: 'P2' }), 'p1').open, false);
  t.reload();
  assert.equal(t.render(state({ game_phase: 'finished' }), 'p1').open, false);
  t.reload();
  assert.equal(t.render(state({ game_phase: 'GamePhase.FINISHED' }), 'p1').open, false);
});
