"""uv run --frozen python tests/parity/events/run.py /path/to/python-baseline [--port]"""

from copy import deepcopy
import json
import random
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
baseline = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(baseline))
from server import game
from cases import port_scenarios, scenarios

if not Path(game.__file__).resolve().is_relative_to(baseline):
    raise RuntimeError('Wrong Python baseline')

# Both engines use the identity permutation, prefix sample (unless specified) and first index.
random.shuffle = lambda xs: None
random.sample = lambda xs, k: list(xs)[:k]
random.choice = lambda xs: xs[0]
random.randrange = lambda n: 0


def encode(value):
    if isinstance(value, game.Card):
        return value.name
    raise TypeError(type(value))


def frame(g, result):
    players = {}
    for p in g.players:
        choice = g._project_pending_choice(p.id, p)
        if choice:
            choice.pop('choice_id', None)
        players[p.id] = dict(hand=p.hand, draw=p.deck.draw_pile, discard=p.deck.discard_pile,
                             resources=p.resources, moves=p.moves_left, base=p.base, org=p.organizations,
                             choice=choice, stage=g._project_era_state(p)[1])
    data = dict(result=result, turn=g.turn, seat=g.current_player().id, phase=g.turn_phase,
                game=g.game_phase, winner=g.winner, boundary=g._is_event_settlement_boundary(),
                event=g.event_notification, progress=g._event_display_payload(),
                queue=(g.event_progress or {}).get('settlement_queue', []),
                events=[c['id'] for c in g.event_deck.draw_pile],
                discarded=[c['id'] for c in g.event_deck.discard_pile], modifiers=g.event_modifiers,
                deferred=g._deferred_auto_event, hk=g.hk_free_base_relocation,
                blocked=[g.hk_relocation_blocks_turn_handoff, g.era_blocks_turn_handoff],
                eras={k: v['remaining'] for k, v in g.era_engine.active.items()},
                activated=sorted(g.era_engine.get_activated_eras()), waiting=g._pending_era_activations,
                notice=g._project_era_state(g.current_player())[2],
                applied=g.turn_log.get('era_effects_applied', []), supply=g.static_purchase_supply,
                market=g.purchase_area, players=players, log=g.action_log)
    return json.loads(json.dumps(data, default=encode, ensure_ascii=False))


class Trial:
    def __init__(self, case, condition, action, method, players, events, start=0, current=None, supply=None):
        self.id = f'events/{case}'
        self.condition, self.action, self.method = condition, action, method
        self.steps, self.frames, self.choices = [], [], []
        current = start if current is None else current
        self.input = dict(players=players, events=events, start=start, current=current,
                          supply=supply or {}, steps=self.steps)
        seats = [(p['id'], p['id']) for p in players]
        factions = {p['id']: p['faction'] for p in players}
        if events is None:
            # Cover every drawable definition, without replacing the real event deck.
            indices = self.input['sample'] = [0, 1, 2, *range(5, 20), 21, 23]

            def sample(pool, n):
                assert len(pool) == 25 and n == len(indices)
                return [pool[i] for i in indices]

            with patch('random.sample', sample):
                g = game.Game(seats, 'all_cards', factions)
            assert g.current_event is None and len(g.event_deck.draw_pile) == 20
        else:
            g = game.Game(seats, 'all_cards', factions)
        self.g = g
        self.seats = {p.id: p for p in g.players}
        for p, spec in zip(g.players, players, strict=True):
            p.base, p.organizations = spec['base'], spec['org'].copy()
            p.resources, p.moves_left = spec['resources'].copy(), spec['moves']
            p.hand = list(map(self.card, spec['hand']))
            p.deck.draw_pile = list(map(self.card, spec['draw']))
            p.deck.discard_pile = list(map(self.card, spec['discard']))
        g.static_purchase_supply.update(supply or {})
        g.game_phase, g.turn_phase = game.GamePhase.MAIN, game.TurnPhase.ACTION
        g.round_start_player_index, g.current_player_index = start, current
        g.pending_base_choices, g.pending_choice = {}, None
        g.turn_log, g.action_log, g.event_modifiers = g._new_turn_log(), [], []
        if events is not None:
            g.event_deck.draw_pile = [g._event_by_name(e) for e in reversed(events)]
            g.event_deck.discard_pile = []
        self.call('_start_event_phase')

    def card(self, name):
        c = next((c for c in self.g.structured_cards if c['name'] == name), None)
        if c:
            return game.Card(name, c['type'], c.get('resources', {}).copy())
        if name in ('英美奧援', '北國奧援'):
            return self.g._make_support_card(name, variant_index=1 if name == '北國奧援' else 0)
        raise ValueError(name)

    def arg(self, x):
        if isinstance(x, str) and x.startswith('@'):
            return self.seats[x[1:]]
        if isinstance(x, str) and x.startswith('#'):
            return self.card(x[1:])
        return x

    def call(self, name, *args, reject=False):
        self.steps.append([name, *args])
        fn = getattr(self.g, name)
        values = list(map(self.arg, args))
        if name == '_activated_faction_action':
            options = values.pop()
            result = fn(*values, **options)
        else:
            result = fn(*values)
        error = isinstance(result, dict) and bool(result.get('error'))
        if error != reject:
            raise AssertionError((self.id, name, args, str(result)[:180]))
        self.frames.append(frame(self.g, result))
        return result

    def check(self, expected, name, *args):
        result = self.call(name, *args)
        assert result == expected, (self.id, name, expected, result)

    def drain(self, *, discard=False, guards=False):
        for _ in range(12):
            c = self.g.pending_choice
            if not c:
                return
            owner, key = c['player_id'], c['choice_key']
            self.choices.append(f'{owner}:{key}')
            index = 0
            if key == 'era_inspect_deck_top_and_reorder':
                index = [1, 0]
            elif key == 'era_red_discard_to_build_near_target':
                index = list(range(min(2, c['count'])))
            elif c['type'] == 'multi_card_choice':
                index = list(range(c['count']))
            elif discard and key == 'trash_from_hand_or_discard':
                index = len(c['cards']) - 1
            if guards:
                other = next(p for p in self.seats if p != owner)
                self.call('resolve_pending_choice', other, index, reject=True)
                self.call('cancel_pending_choice', owner, reject=True)
                self.call('advance_turn_phase', reject=True)
            self.call('resolve_pending_choice', owner, index)
        raise AssertionError(f'{self.id}: choice loop')

    def end(self):
        self.call('advance_turn_phase')
        self.drain()


def first_diff(a, b, path=''):
    if type(a) is not type(b):
        return path, a, b
    if isinstance(a, dict):
        for key in dict.fromkeys([*a, *b]):
            if key not in a or key not in b:
                return f'{path}.{key}', a.get(key, '<missing>'), b.get(key, '<missing>')
            if diff := first_diff(a[key], b[key], f'{path}.{key}'):
                return diff
    elif isinstance(a, list):
        for i, (left, right) in enumerate(zip(a, b)):
            if diff := first_diff(left, right, f'{path}[{i}]'):
                return diff
        if len(a) != len(b):
            return path + '.length', len(a), len(b)
    elif a != b:
        return path, a, b


def brief(value):
    text = json.dumps(value, ensure_ascii=False, separators=(',', ':'))
    return text if len(text) <= 110 else text[:109] + '…'


def check_port_frames(t, runs):
    # Retain the raw first difference below. Independently require the complete
    # post-fix trace, including every field after that first difference.
    if t.id == 'events/era/kazakh/lifecycle':
        frames = deepcopy(t.frames)
        for frame in frames:
            effects = (frame['notice'] or {}).get('runtime_effects', {})
            for effect in effects.values():
                for pid, cards in effect.get('drawn', {}).items():
                    if pid != frame['seat']:
                        cards[:] = ['未知手牌'] * len(cards)
    elif t.id in ('events/shared/spy-options', 'events/shared/north-options'):
        frames = deepcopy(t.frames)
        for player in frames[1]['players'].values():
            town, = player['choice']['towns']
            assert town['town'] == '上海' and town['target_count'] == 2
            town['target_count'] = 1
    elif t.id == 'events/shared/empty':
        initial = t.frames[0]
        frames = [initial, dict(initial, result={'error': 'No target organization within range'})]
    else:
        return False
    for mode in ('live', 'restore'):
        diff = first_diff(frames, runs[mode])
        assert not diff, (t.id, mode, diff)
    return True


def row(t, runs):
    reviewed = '--port' in sys.argv[2:] and check_port_frames(t, runs)
    status = 'match'
    evidence = f'{t.id} live+restore ({len(t.steps)} steps)'
    expected = observed = t.summary
    for mode in ('live', 'restore'):
        diff = first_diff(t.frames, runs[mode])
        if not diff:
            continue
        path, old, new = diff
        status = 'intentional' if reviewed else 'different'
        expected, observed = brief(old), brief(new)
        index = int(path[1:path.index(']')])
        evidence = f'{t.id} {mode} step {index + 1} {brief(t.steps[index])}: {path.split("]", 1)[1].lstrip(".")}'
        break
    mixin = t.method in ('play_card', 'resolve_pending_choice', 'cancel_pending_choice',
                         '_era_followup_target_choice_for_play_card', '_era_followup_discard_choice_for_play_card',
                         '_apply_era_play_card_effects')
    py, ts = ('game_card_play', 'card-play') if mixin else ('game', 'game')
    return dict(id=t.id, condition=t.condition, action=t.action, source=f'server/{py}.py:{t.method}',
                entry=f'packages/engine/{ts}.ts:{t.method}', expected=expected, actual=observed,
                status=status, evidence=evidence)


def main():
    if not __debug__:
        raise RuntimeError('Run without -O to verify the baseline scenarios')
    reference = game.Game([('a', 'a'), ('r', 'r')], 'all_cards', {'a': 'aomen', 'r': 'red_army'})
    trials = list(scenarios(Trial, reference))
    if '--port' in sys.argv[2:]:
        trials.extend(port_scenarios(Trial, reference))
    assert len({t.id for t in trials}) == len(trials)
    result = subprocess.run(['node', '--import', 'tsx', str(Path(__file__).with_name('replay.ts'))],
                            input=json.dumps([t.input for t in trials], ensure_ascii=False),
                            text=True, stdout=subprocess.PIPE, check=True)
    rows = [row(t, frames) for t, frames in zip(trials, json.loads(result.stdout), strict=True)]
    print(json.dumps(rows, ensure_ascii=False))


if __name__ == '__main__':
    main()
