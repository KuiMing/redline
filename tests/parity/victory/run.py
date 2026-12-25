"""uv run --frozen python tests/parity/victory/run.py /path/to/python-baseline [--port]"""

import json
import random
import subprocess
import sys
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
baseline = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(baseline))

from server import game as engine
from cases import cases

assert Path(engine.__file__).resolve() == baseline / 'server/game.py'
HERE = Path(__file__).resolve().parent


def setup(players, tape):
    # Reverse each pile and take the first sample indices: the first two events
    # are idle. Replay the actual permutations, not a common seed, on Node.
    def shuffle(values):
        order = list(reversed(range(len(values))))
        tape.append(['shuffle', len(values), order])
        values[:] = [values[i] for i in order]

    def sample(values, count):
        order = list(range(count))
        tape.append(['sample', len(values), order])
        return [values[i] for i in order]

    seats = [(p['id'], p['id']) for p in players]
    factions = {p['id']: p['faction'] for p in players}
    with patch.multiple(random, shuffle=shuffle, sample=sample):
        game = engine.Game(seats, market_mode='all_cards', factions=factions)
    # The synthetic board starts after base selection and past any interactive
    # era awards. No event, choice or new era should delay the victory boundary.
    game.pending_base_choices = {}
    game.game_phase = engine.GamePhase.MAIN
    game.era_engine.activated.update(game.era_engine.era_defs)
    if not game.current_event:
        game._start_event_phase()
    assert game.current_event['type'] == 'idle' and not game.pending_choice
    for player, seat in zip(game.players, players, strict=True):
        player.organizations = seat['orgs'].copy()
    game.open_round_after_red()
    return game


def checkpoint(game, result, checks):
    ve = game.victory_engine
    seats = {}
    for p in game.players:
        cond = game.faction_by_id[p.faction_id]['win_conditions'][0]
        seats[p.id] = {
            'condition': list(ve._check_player_conditions(p, game)),
            'count': ve._count_scope(p, cond['scope'], game) if 'scope' in cond else None,
            'progress': ve.condition_progress(p, game),
            'taiwan': ve._count_taiwan_orgs(p, game),
            'orgs': p.organizations,
        }
    return deepcopy({
        'result': result, 'turn': game.turn, 'phase': game.game_phase.value,
        'step': game.turn_phase.value, 'current': game.current_player().id,
        'checks': checks, 'winner': game.winner, 'co': game.co_winners,
        'eventCards': len(game.event_deck.draw_pile), 'logs': game.action_log,
        'seats': seats, 'views': {p.id: game.state(p.id) for p in game.players},
    })


def reference(case):
    case['tape'] = []
    game = setup(case['players'], case['tape'])
    game.turn = case['turn']
    steps = ['initial'] + ['end'] * (len(game.players) - 1)
    if case['dissolve']:
        steps.append('dissolve')
    steps.append('wrap')
    if case['winner']:
        steps.append('retry')
    case['steps'] = steps
    trace = []
    with patch.object(game.victory_engine, 'evaluate', wraps=game.victory_engine.evaluate) as evaluate:
        for step in steps:
            if step == 'initial':
                result = None
            elif step == 'dissolve':
                result = game.dissolve_organization(game.current_player(), game.players[0], case['dissolve'])
            else:
                result = game.advance_turn_phase()
            snap = checkpoint(game, result, evaluate.call_count)
            trace.append(snap)
            wrapped = step in ('wrap', 'retry')
            winner = case['winner'] if wrapped else None
            assert result is None or result.get('success'), (case['id'], step, result)
            assert snap['checks'] == int(wrapped) and snap['turn'] == case['turn'] + int(wrapped), case['id']
            assert snap['winner'] == winner, (case['id'], step, snap['winner'], winner)
            assert (snap['phase'], snap['step']) == (('finished', 'end') if winner else ('main', 'action')), case['id']
            if wrapped and case['co'] is not None:
                assert snap['co'] == case['co'], (case['id'], snap['co'])
            if step == 'retry':
                assert trace[-2] == snap, case['id']
    return trace


def first_diff(a, b, path):
    if isinstance(a, dict) and isinstance(b, dict):
        for key in dict.fromkeys([*a, *b]):
            diff = first_diff(a.get(key, '<absent>'), b.get(key, '<absent>'), f'{path}.{key}')
            if diff:
                return diff
    elif isinstance(a, list) and isinstance(b, list):
        for i, (left, right) in enumerate(zip(a, b)):
            diff = first_diff(left, right, f'{path}[{i}]')
            if diff:
                return diff
        if len(a) != len(b):
            return f'{path}.length', len(a), len(b)
    elif a != b or isinstance(a, bool) != isinstance(b, bool):
        return path, a, b
    return None


def summary(trace):
    last = trace[-1]
    co = ','.join(last['co']) or '-'
    return (f"T{last['turn']} {last['phase']}/{last['step']} winner={last['winner'] or '-'} "
            f"co={co} checks={last['checks']}")


def brief(value):
    text = json.dumps(value, ensure_ascii=False, separators=(',', ':'))
    return text if len(text) <= 66 else text[:65] + '…'


def row(case, expected, runs):
    seats = ','.join(p['faction'] for p in case['players'])
    action = f"T{case['turn']} [{seats}] 逐席結束"
    if case['dissolve']:
        action += f"；紅軍先瓦解{case['dissolve']}"
    if 'retry' in case['steps']:
        action += '；終局重試'
    result = dict(id=case['id'], condition=case['label'], action=action,
                  source='server/game.py:Game.advance_turn_phase → server/victory.py:VictoryEngine.evaluate',
                  entry='packages/engine/game.ts:Game.advance_turn_phase → packages/engine/victory.ts:VictoryEngine.evaluate',
                  expected=summary(expected), actual=summary(runs['live']), status='match',
                  evidence=f"{case['id']} live+restore; checks=" + '→'.join(str(s['checks']) for s in expected))
    for i, step in enumerate(case['steps']):
        for mode in ('live', 'restore'):
            actual = runs[mode]
            diff = first_diff(expected[i], actual[i], f'{mode}[{i}].{step}')
            if diff:
                field, left, right = diff
                result.update(status='different', expected=summary(expected) + '; ' + brief(left),
                              actual=summary(actual) + '; ' + brief(right), evidence=f"{case['id']} {field}")
                return result
    return result


def main():
    catalog = setup([{'id': 'P1', 'faction': 'liberals', 'orgs': {}},
                     {'id': 'P2', 'faction': 'red_army', 'orgs': {}}], [])
    fixtures = list(cases(catalog, port='--port' in sys.argv[2:]))
    assert len({c['id'] for c in fixtures}) == len(fixtures)
    expected = [reference(case) for case in fixtures]
    proc = subprocess.run(['node', '--import', 'tsx', str(HERE / 'probe.ts')], check=True,
                          input=json.dumps(fixtures, ensure_ascii=False), text=True, stdout=subprocess.PIPE)
    runs = json.loads(proc.stdout)
    assert set(runs) == {c['id'] for c in fixtures}
    rows = [row(c, exp, runs[c['id']]) for c, exp in zip(fixtures, expected, strict=True)]
    print(json.dumps(rows, ensure_ascii=False, separators=(',', ':')))


if __name__ == '__main__':
    main()
