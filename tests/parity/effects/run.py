"""uv run --frozen python tests/parity/effects/run.py /path/to/python-baseline [--port]"""

import json
import subprocess
import sys
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch


# Both sides construct the same neutral game, then install explicit physical zones.
# Setup hooks run on demand, not during the constructor for unrelated cases.
def fixture(catalog, group, name, opts):
    op = opts.get('op', 'play')
    card = opts.get('card', name) if op == 'play' else None
    faction = opts.get('faction', NEUTRAL)
    enemy = opts.get('enemy', NEUTRAL if faction == RED else RED)
    own = list(opts.get('towns', ['北京']))
    other = opts.get('enemy_towns', NEAR)
    if opts.get('full'):
        eligible = [t for t in catalog._towns_for_region_alias('china') if t not in own + other]
        own += eligible[:catalog._org_supply_limit(catalog.players[0]) - len(own)]
    seats = [
        dict(faction=faction, base=opts.get('base'), towns=own,
             hand=([card] if card else []) + opts.get('hand', ['戰略', '合作談判']),
             draw=opts.get('draw', ['追隨者', '謀劃', '戰略']), discard=opts.get('discard', ['領導', '思想家'])),
        dict(faction=enemy, base=opts.get('enemy_base'), towns=other, hand=opts.get('enemy_hand', ['樂捐者', '謀劃', '戰略']),
             draw=opts.get('enemy_draw', ['追隨者', '領導']), discard=opts.get('enemy_discard', [])),
    ]
    for i in range(opts.get('extra', 0)):
        seats.append(dict(faction=['taiwan_green', 'aomen'][i], base=opts.get('ally_base'), towns=opts.get('ally', []),
                          hand=['樂捐者'], draw=['領導'], discard=[]))
    for i, seat in enumerate(seats):
        seat['id'] = 'abcd'[i]
        assert seat['faction'] in catalog.faction_by_id
    log = opts.get('log', {}).copy()
    if 'played_nonstarter_names' in log:
        log['_nonstarter_name_refs'] = dict.fromkeys(log['played_nonstarter_names'], 1)
    return dict(seats=seats, variant=opts.get('variant', 0), phase=opts.get('phase', 'action'),
                moves=opts.get('moves', 0),
                resources=dict(money=opts.get('money', 1), propaganda=opts.get('propaganda', 1)),
                supply=opts.get('supply', {}), log=log, purchased=opts.get('purchased', 0),
                market=opts.get('market', ['領導', '謀劃', '戰略', '思想家', '資助者', '分神', '合作談判', '交通經驗乙']),
                stock=opts.get('stock', ['企畫遊說', '領導', '組織經驗丙', '戰略']),
                support=group == 'support', steps=[dict(op=op, name=name, mode=opts.get('mode', 'action'),
                    target=opts.get('target'), targets=opts.get('targets'), guess=opts.get('guess', 'odd'),
                    town=opts.get('town', '拉薩'))])


def new_game(ids):
    return engine.Game([(i, i.upper()) for i in ids], factions=dict(zip(ids, [NEUTRAL, RED, 'qiong', 'aomen'])))


def prepare(spec):
    g = new_game([s['id'] for s in spec['seats']])

    def card(name, variant=0):
        if g._support_taxonomy_entry(name):
            return g._make_support_card(name, variant)
        if name in ('追隨者', '樂捐者'):
            return g._starter_card(name)
        c = g.action_engine.cards[name]
        return Card(name, c['type'], c['resources'])

    for player, seat in zip(g.players, spec['seats'], strict=True):
        player.faction_id = seat['faction']
        player.base = seat['base']
        player.organizations = dict.fromkeys(seat['towns'], 1)
        player.hand = [card(n, spec['variant'] if i == 0 and player.id == 'a' else 0) for i, n in enumerate(seat['hand'])]
        player.deck.draw_pile = list(map(card, seat['draw']))
        player.deck.discard_pile = list(map(card, seat['discard']))
    p = g.players[0]
    p.resources = spec['resources'].copy()
    p.moves_left = spec['moves']
    g.game_phase = engine.GamePhase.MAIN
    g.turn_phase = engine.TurnPhase(spec['phase'])
    g.current_player_index = 0
    g.pending_base_choices = {}
    g.pending_choice = None
    g.action_log = []
    g._action_log_visibility = []
    g.current_event = next(e for e in g.structured_events if e['id'] == 'national_people_congress')
    g.event_progress = g._new_event_progress(g.current_event)
    g.turn_log = g._new_turn_log()
    g.turn_log.update(json.loads(json.dumps(spec['log'])))
    g.turn_log['purchased_cards_this_turn'] = p.deck.discard_pile[:spec['purchased']]
    g.static_purchase_supply.update(spec['supply'])
    g.purchase_area = list(map(card, spec['market']))
    g.purchase_deck.draw_pile = list(map(card, spec['stock']))
    g.purchase_deck.discard_pile = []
    return g


def execute(g, step):
    p, enemy = g.players[:2]
    match step['op']:
        case 'play':
            return g.play_card(0, step['mode'], step['target'], step['targets'])
        case 'resolve':
            return g.resolve_pending_choice(step['player'], step['index'])
        case 'loan' | 'second':
            return g.play_card(step['index'], 'action')
        case 'topdeck':
            return g.use_pending_topdeck_right()
        case 'activate':
            return g._activated_faction_action(p, step['name'], guess=step['guess'], target_player_id=step['target'])
        case 'setup':
            return g._apply_setup_abilities(p)
        case 'end':
            return g._apply_turn_end_faction_abilities(p)
        case 'build':
            return g._record_action_build(p, step['town'])
        case 'dissolve':
            return g.dissolve_organization(p, enemy, next(iter(enemy.organizations)))
        case 'pay':
            return g.buy_cards([0])
        case 'move':
            return g.move_organization('赤臘角', step['town'])
        case _:
            raise ValueError(step)


def card_id(card):
    if not isinstance(card, Card):
        raise TypeError(type(card))
    return [card.name, getattr(card, 'variant_index', None), getattr(card, '_return_to_owner_topdeck', None),
            getattr(card, '_return_to_purchase_area_index', None)]


def observe(g, result=None, support=False):
    p = g.players[0]
    state = dict(result=result, phase=g.turn_phase, current=g.current_player().id, turn=g.turn_log,
                 supply=g.static_purchase_supply, market=g.purchase_area, stock=g.purchase_deck.draw_pile,
                 returned=g.purchase_deck.discard_pile, progress=g.event_progress,
                 seats={s.id: dict(hand=s.hand, draw=s.deck.draw_pile, discard=s.deck.discard_pile,
                                   resources=s.resources, moves=s.moves_left, bonus=s.build_range_bonus,
                                   towns=s.organizations, choice=g._project_pending_choice(s.id, s),
                                   logs=g._project_action_log(s.id)) for s in g.players})
    if support:
        card = p.hand[0]
        tier, index, matched = g._support_card_tier(p, card)
        state['support'] = [tier, index, matched, g._resolve_support_card_effect(card.name, tier, index)]
    return json.loads(json.dumps(state, default=card_id), object_hook=lambda d: {k: v for k, v in d.items() if k != 'choice_id'})


def record(spec, opts):
    g = prepare(spec)
    trace = [observe(g, support=spec['support'])]
    if 'tier' in opts:
        assert trace[0]['support'][0] == opts['tier'], trace[0]['support']
    picks = iter(opts.get('picks', []))
    follow = opts.get('follow')
    while True:
        step = spec['steps'][-1]
        result = execute(g, step)
        trace.append(observe(g, result))
        if isinstance(result, dict) and result.get('error'):
            if step['op'] == 'resolve' and not opts.get('reject'):
                raise ValueError((step, result))
            break
        if choice := g.pending_choice:
            default = 0
            if choice['type'] == 'multi_card_choice':
                default = list(range(choice['count']))
                if choice['choice_key'] == 'era_inspect_deck_top_and_reorder':
                    default.reverse()
            elif choice.get('multi_select'):
                default = [0]
            spec['steps'].append(dict(op='resolve', player=choice['player_id'], index=next(picks, default)))
        elif follow:
            index = len(g.players[0].hand) - 1 if follow == 'loan' else 0
            spec['steps'].append(dict(op=follow, index=index))
            follow = None
        else:
            break
        assert len(trace) < 12, 'unresolved choice loop'
    if opts.get('reject'):
        assert result.get('error'), 'fixture was not rejected'
    assert not list(picks) and not follow, 'fixture did not reach intended choice'
    return trace


def normalize(trace):
    # Preserve equality of per-action UUIDs, not their random bytes.
    ids = {}
    for step in trace:
        progress = step['progress']
        for item in progress.get('_actor_contributions', []):
            item['token'] = ids.setdefault(item['token'], len(ids))
        if 'last_actor_token' in progress:
            progress['last_actor_token'] = ids.setdefault(progress['last_actor_token'], len(ids))


def diff(left, right, path=''):
    if type(left) is type(right):
        if isinstance(left, dict):
            for key in sorted(left.keys() | right.keys()):
                field = path + '.' + key
                if key not in left or key not in right:
                    return field, left.get(key, '<absent>'), right.get(key, '<absent>')
                if mismatch := diff(left[key], right[key], field):
                    return mismatch
            return None
        if isinstance(left, list):
            for i, (a, b) in enumerate(zip(left, right)):
                if mismatch := diff(a, b, f'{path}[{i}]'):
                    return mismatch
            left, right, path = len(left), len(right), path + '.length'
        if left == right:
            return None
    return path, left, right


def summary(trace):
    before, after = trace[0], trace[-1]
    result = after['result'] or {}
    parts = []
    if 'support' in before:
        tier, _, _, (effect, _) = before['support']
        parts.append(f'T{tier} {effect}')
    if 'error' in result:
        parts.append('error: ' + result['error'])
    elif result.get('success') is False:
        parts.append(result.get('result', {}).get('reason', 'rejected'))
    else:
        parts.append('resolved')
    for seat, end in after['seats'].items():
        start = before['seats'][seat]
        changes = []
        for zone in ('hand', 'draw', 'discard', 'towns'):
            if start[zone] != end[zone]:
                delta = len(end[zone]) - len(start[zone])
                changes.append(f'{zone}{delta:+d}' if delta else f'{zone} changed')
        for key, value in end['resources'].items():
            if value != start['resources'][key]:
                changes.append(f"{key}{value-start['resources'][key]:+d}")
        for key in ['moves', 'bonus']:
            if end[key] != start[key]:
                changes.append(f'{key}={end[key]}')
        if changes:
            parts.append(seat + ':' + ' '.join(changes))
    for name, count in after['supply'].items():
        if count != before['supply'][name]:
            parts.append(f'{name}供應={count}')
    if before['progress'] != after['progress']:
        parts.append('mission progressed')
    return '; '.join(parts)


METHODS = {'activate': '_activated_faction_action', 'setup': '_apply_setup_abilities',
           'end': '_apply_turn_end_faction_abilities', 'build': '_record_action_build',
           'dissolve': 'dissolve_organization', 'pay': 'buy_cards', 'move': 'move_organization'}


def documented_change(trace, runs, name):
    # Classify only when this precise change explains the entire trace on both paths.
    if runs.keys() != {'live', 'restore'}:
        return False
    trace = deepcopy(trace)
    initial, played = trace[:2]
    if diff(initial['supply'].get(name), 0) is None and (played['result'] or {}).get('success') is True:
        for step in trace[1:]:
            if diff(step['supply'].get(name), 2):
                return False
            step['supply'][name] = 1
    elif len(trace) == 2 and 'support' in initial:
        # A rejected play leaves the initial state intact. Only the original adds this one log per seat.
        rejected = dict(initial, result={'error': 'No legal target for interactive support card',
                                         'no_legal_target': True, 'card_name': name})
        del rejected['support']  # Only observed before play.
        for seat in played['seats'].values():
            if seat['logs'] != [f'[Turn 1] A could not play {name}: no legal target']:
                return False
            seat['logs'] = []
        if diff(rejected, played):
            return False
    else:
        return False
    return all(diff(trace, run) is None for run in runs.values())


def row(case_id, group, name, condition, spec, trace, runs):
    first = spec['steps'][0]
    op = first['op']
    method = METHODS.get(op, 'play_card')
    py, ts = ('game_card_play', 'card-play') if op == 'play' else ('game', 'game')
    action = method + ' ' + (spec['seats'][0]['hand'][0] + '/' + first['mode'] if op == 'play' else name)
    if op == 'pay':
        action = 'buy_cards 宣傳家'
    if group == 'support':
        action += f" print={spec['variant']}"
    if group == 'faction':
        condition = name + ' ' + condition
    picks = [f"{s['player']}:{s['index']}" for s in spec['steps'] if s['op'] == 'resolve']
    evidence = f"{case_id} live+restore n={len(spec['steps'])}"
    if picks:
        evidence += ' ' + ' → '.join(picks)
    expected = actual = summary(trace)
    status = 'match'
    normalize(trace)
    for run in runs.values():
        normalize(run)
    for mode in ('live', 'restore'):
        mismatch = diff(trace, runs[mode], 'step')
        if mismatch:
            path, left, right = mismatch
            status = 'different'
            expected, actual = [json.dumps(x, ensure_ascii=False)[:100] for x in (left, right)]
            label = 'live+restore' if diff(runs['live'], runs['restore']) is None else mode
            evidence = f'{case_id} {label} {path}'
            if path.startswith('step[1].result.') and (trace[1]['result'] or {}).get('error'):
                choice = runs[mode][1]['seats']['a']['choice']
                if choice and not (runs[mode][1]['result'] or {}).get('error'):
                    expected = summary(trace)
                    actual = 'accepted; pending ' + choice['choice_key']
            if documented_change(trace, runs, name):
                if path.endswith('.logs.length'):
                    expected, actual = 'reject + log no legal target', 'reject without log'
                status = 'intentional'
                evidence += ' docs/records/typescript-local/LOCAL_VALIDATION.md:40'
            break
    source, entry = f'server/{py}.py:{method}', f'packages/engine/{ts}.ts:{method}'
    if name in ('派遣間諜', '北國奧援') and len(spec['seats']) == 3:
        source += ' → server/game_support_target_rules.py:interactive_support_dissolve_targets_near_town'
        entry += ' → packages/engine/support-target-rules.ts:203'
    return dict(id=case_id, condition=condition, action=action, source=source, entry=entry,
                expected=expected, actual=actual,
                status=status, evidence=evidence)


def main():
    catalog = new_game('ab')
    cases = []

    def add(case_id, group, name, condition, opts):
        spec = fixture(catalog, group, name, opts)
        try:
            trace = record(spec, opts)
        except Exception as e:
            raise RuntimeError((case_id, name, condition)) from e
        cases.append((case_id, group, name, condition, spec, trace))
        return trace

    for group, generate in [('action', actions), ('support', supports), ('faction', factions)]:
        for i, (name, condition, opts) in enumerate(generate(catalog), 1):
            add(f'effects.{group}.{i:03}', group, name, condition, opts)
    if '--port' in sys.argv[2:]:
        def play(key, name, condition, **opts):
            group = 'support' if catalog._support_taxonomy_entry(name) else 'action'
            trace = add(f'effects.cross.{key}', group, name, condition, opts)
            assert trace[-1]['result']['success'] and not trace[-1]['seats']['a']['choice'], key
            return trace

        port_effects(catalog, play)
        assert len({case[0] for case in cases}) == len(cases)
    result = subprocess.run(['node', '--import', 'tsx', str(Path(__file__).with_name('replay.ts'))],
                            input=json.dumps([case[4] for case in cases]), text=True, stdout=subprocess.PIPE, check=True)
    rows = [row(*case, runs) for case, runs in zip(cases, json.loads(result.stdout), strict=True)]
    print(json.dumps(rows, ensure_ascii=False))


if __name__ == '__main__':
    sys.dont_write_bytecode = True
    from cases import NEAR, NEUTRAL, RED, actions, factions, port_effects, supports

    baseline = Path(sys.argv[1]).resolve()
    sys.path.insert(0, str(baseline))
    from server import game as engine
    from server.cards import Card

    if Path(engine.__file__).resolve() != baseline / 'server/game.py':
        raise RuntimeError('Wrong Python engine')

    # Use explicit permutations and draw indices, never a shared PRNG seed.
    with (patch('random.shuffle', lambda xs: xs.reverse()), patch('random.sample', lambda xs, n: xs[:n]),
          patch('random.choice', lambda xs: xs[0]), patch('random.randrange', lambda n: 0)):
        main()
