"""Shared boards and operations. @seat and #card arguments are resolved by each engine."""

HAND = ['宣傳家', '武裝者', '領導', '組織經驗丙', '資助者']
DRAW = ['謀劃', '資本家', '領導', '批判', '武裝小隊', '宣傳家', '思想家', '資助者']
BASES = {'red_army': '北京', 'hong_kong': '香港城', 'mongol': '烏蘭巴托', 'tibet_dharamsala': '達蘭薩拉',
         'uyghur_istanbul': '伊斯坦堡', 'manchuria': '東京', 'taiwan_green': '臺北', 'kazakh': '阿拉木圖'}


def seat(pid, faction, towns, *, hand=HAND, draw=DRAW, discard=('思想家', '資本家'), moves=0):
    return dict(id=pid, faction=faction, base=BASES.get(faction), org=dict.fromkeys(towns, 1),
                resources=dict(money=6, propaganda=6), moves=moves, hand=hand, draw=draw, discard=discard)


def red(**kwargs):
    return seat('r', 'red_army', ['北京'], **kwargs)


def other():
    return seat('b', 'taiwan_green', ['臺北'])


def mission_action(t, trigger, positive):
    if trigger == 'use_faction_ability':
        if positive:
            t.call('_activated_faction_action', '@a', '賭徒耳語', {'guess': 'odd'})
            t.drain()
        else:
            t.call('_activated_faction_action', '@a', '國安部', {}, reject=True)
    elif trigger == 'play_card_with_money':
        t.call('play_card', 1 if positive else 0, 'resource')
    elif trigger == 'play_card_with_propaganda':
        t.call('play_card', 0 if positive else 1, 'resource')
    elif trigger == 'build_organization':
        t.call('build_organization_with_support', *(['上海', '南京'] if positive else ['東京', '大阪']))
    elif trigger == 'buy_card':
        # Identity shuffle in all_cards: slot 6 is 行動募資 (4), slot 0 is 宣傳家 (3).
        t.call('buy_cards', [6 if positive else 0])
    elif trigger == 'draw':
        t.call('_draw_player_cards', '@a', 1, 'effect' if positive else 'refill')
        t.call('_draw_player_cards', '@a', 1, 'era')
    elif trigger == 'move_organization':
        t.call('move_organization', '天津', '承德')
        t.call('move_organization', '承德', '天津')
        if positive:
            t.call('move_organization', '天津', '承德')
    else:
        assert trigger == 'end_turn_state'


def outcome_text(event, entry, before, after):
    effect = event[entry['result']]['type']
    changes = []
    for zone in ('hand', 'draw', 'discard', 'org', 'moves'):
        if zone == 'moves':
            delta = after[zone] - before[zone]
        else:
            delta = len(after[zone]) - len(before[zone])
        if delta:
            changes.append(f'{zone}{delta:+}')
    assert bool(changes) == (effect != 'none'), (event['id'], effect, changes)
    details = ' ' + '/'.join(changes) if changes else ''
    return f"{entry['player_id']}={entry['count']}/{entry['required']}→{effect}{details}"


def missions(trial, ref):
    for event in ref.structured_events:
        if event['type'] != 'mission':
            continue
        eid, trigger = event['id'], event['trigger']['type']
        for outcome in ('success', 'failure', 'mixed'):
            positive = outcome != 'failure'
            towns = ['東京'] if not positive and eid == 'urumqi_incident' else ['上海', '東京', '天津']
            a = seat('a', 'aomen', towns, moves=3)
            players = [a, red()]
            if outcome == 'mixed':
                players.insert(1, seat('b', 'liberals', ['廣州'] if eid != 'urumqi_incident' else ['大阪']))
            label = ' (direct fixture; excluded from deck)' if eid.startswith('second_') else ''
            condition = {'success': 'a qualifies', 'failure': 'a misses', 'mixed': 'a qualifies, b misses'}[outcome]
            t = trial(f'{eid}/{outcome}', event['name'] + label + ': ' + condition,
                      f'{trigger}; ignore Red; settle, resolve choices and retry', '_settle_current_event',
                      players, [eid])
            t.call('_track_event_progress', trigger, 3, '北京', '@r')
            t.call('_track_event_progress', trigger, 3, '北京', None)
            mission_action(t, trigger, positive)
            before = t.frames[-1]['players']
            t.call('_settle_current_event')
            t.drain(discard=outcome == 'mixed')
            progress = t.g.event_progress
            assert progress['status'] == outcome and progress['settled'], (t.id, progress)
            results = progress['player_progress']
            assert set(results) == {p['id'] for p in players} - {'r'}
            assert results['a']['met'] == positive and ('b' not in results or not results['b']['met'])
            t.call('_track_event_progress', trigger, 3, '北京', '@a')
            t.call('_settle_current_event')
            assert t.frames[-1]['players'] == t.frames[-3]['players']
            t.summary = outcome + ': ' + ', '.join(
                outcome_text(event, e, before[pid], t.frames[-1]['players'][pid]) for pid, e in results.items())
            yield t


def event_edges(trial, ref):
    a = seat('a', 'aomen', ['上海'])
    t = trial('deck', 'All 18 definitions; identity shuffle', 'Expand copies, sample 20; exhaust idle deck',
              '_draw_event_deck_cards', [a, red()], ['quiet_times'])
    pool, selected = t.call('_initial_event_cards'), t.call('_draw_event_deck_cards')
    assert len(pool) == 25 and len(selected) == 20 and not any(e['id'].startswith('second_') for e in pool)
    t.call('_start_event_phase')
    t.call('_settle_current_event')
    assert t.g.event_progress['status'] == 'idle'
    t.summary = '25→20; five second_* excluded; quiet_times recycled, idle'
    yield t
    t = trial('empty-deck', 'No draw or discard', 'Reveal and settle', '_start_event_phase', [a, red()], [])
    t.call('_settle_current_event')
    assert t.g.event_progress is None
    t.summary = 'No active event, progress or notification'
    yield t
    for eid in ('trade_war', 'second_trade_war'):
        t = trial(f'{eid}/named', '英美奧援 costs 3; no discard pile', 'Track by name and settle',
                  '_track_event_purchase', [seat('a', 'aomen', [], discard=[]), red()], [eid])
        t.call('_track_event_purchase', '#英美奧援', None, '@a')
        t.call('_settle_current_event')
        assert t.g.event_progress['succeeded'] and not t.g.pending_choice
        t.summary = 'Name qualifies below 4; no topdeck prompt'
        yield t
    for eid, player, detail in [
        ('national_people_congress', seat('a', 'aomen', ['東京']), 'outside wall'),
        ('hong_kong_protest', seat('a', 'aomen', [], hand=[]), 'empty hand'),
        ('east_turkestan_camp', seat('a', 'aomen', [], hand=[]), 'empty hand'),
        ('elite_defection', seat('a', 'aomen', [], hand=[], discard=[]), 'nothing to trash'),
        ('urumqi_incident', seat('a', 'aomen', ['上海', '南京', '杭州'] + list(ref.map['towns'])[:25]), 'supply limit'),
    ]:
        t = trial(f'{eid}/empty', f'{eid}: {detail}', 'Settle without a legal target',
                  '_settle_current_event', [player, red()], [eid])
        if eid == 'elite_defection':
            t.call('_track_event_progress', 'move_organization', 3, None, '@a')
        t.call('_settle_current_event')
        assert t.g.event_progress['settled'] and not t.g.pending_choice, t.id
        t.summary = t.g.event_progress['status'] + '; no pending choice'
        yield t
    for hand in (HAND, []):
        t = trial('passive/' + ('paid' if hand else 'blocked'), 'Mongol 盟旗學校; Red hand ' + str(len(hand)),
                  'Red dissolves 天津; settle NPC by owner', 'dissolve_organization',
                  [seat('a', 'mongol', ['天津']), red(hand=hand)], ['national_people_congress'], current=1)
        t.call('dissolve_organization', '@r', '@a', '天津', reject=not hand)
        t.call('_settle_current_event')
        assert t.g.event_progress['succeeded'] == bool(hand) and not t.g.pending_choice
        t.summary = 'a credited, Red pays discard' if hand else 'Dissolve rejected; no credit or legal penalty'
        yield t
    for decision in ('keep', 'relocate'):
        t = trial('hong_kong_protest/' + decision, 'Hong Kong at 香港城; final seat Red',
                  f'Finish round, test handoff lock, {decision}, retry', 'advance_turn_phase',
                  [seat('a', 'hong_kong', ['香港城']), red()], ['hong_kong_protest', 'quiet_times'])
        if decision == 'keep':
            t.call('play_card', 1, 'resource')
        t.end()
        t.end()
        assert t.g.hk_relocation_blocks_turn_handoff
        t.call('advance_turn_phase', reject=True)
        if decision == 'keep':
            t.call('keep_hong_kong_base', 'a')
        else:
            t.call('relocate_hong_kong_base', 'a', '倫敦')
        t.call('keep_hong_kong_base', 'a', reject=True)
        assert t.g.turn == 2
        t.summary = f'One relocation window → {t.seats["a"].base}; round 2 idle'
        yield t
    for start in range(4):
        players = [a, red(), other(), seat('c', 'liberals', ['南京'])]
        t = trial(f'round/start-{start}', f'4 seats a,r,b,c; round opens at {players[start]["id"]}',
                  'Each seat ends once; reject wrong owner/cancel/advance; drain and play next round',
                  'advance_turn_phase', players, ['major_disaster', 'beijing_power_struggle', 'quiet_times'], start)
        for _ in players:
            if t.g.current_player().id == 'a':
                t.call('play_card', 0, 'resource')
            t.call('advance_turn_phase')
            if t.g.pending_choice:
                t.drain(guards=True)
        assert t.g.turn == 2 and len(t.choices) == 2 and t.g.event_progress['count'] == 0
        for _ in players:
            t.end()
        assert t.g.turn == 3 and t.g.current_event['id'] == 'quiet_times'
        t.summary = 'Discard ' + '→'.join(c[0] for c in t.choices) + '; round 2 fresh draw mission → round 3 idle'
        yield t


def interactions(trial):
    for cancel_both in (True, False):
        label = 'cancel-both' if cancel_both else 'confirm-second'
        t = trial('hong_kong_protest/' + label, '內應間諜 + 北國奧援 (variant 1) interleave',
                  'Start both plays, pick sacrifice, cancel spy, ' + label, 'cancel_pending_choice',
                  [seat('a', 'taiwan_green', ['北京', '上海'], hand=['內應間諜', '北國奧援']),
                   seat('r', 'red_army', ['天津', '杭州', '香港城'])], ['hong_kong_protest'])
        t.call('play_card', 0, 'action')
        t.call('play_card', 0, 'action')
        t.call('resolve_pending_choice', 'a', 0)
        assert t.g.event_progress['player_progress']['a']['count'] == 2
        t.call('cancel_pending_choice', 'a')
        assert t.g.event_progress['player_progress']['a']['count'] == 1
        if cancel_both:
            t.call('cancel_pending_choice', 'a')
        else:
            t.drain()
        assert t.g.event_progress.get('last_actor_id') == (None if cancel_both else 'a')
        t.call('_settle_current_event')
        t.drain()
        assert t.g.event_progress['succeeded'] != cancel_both
        t.summary = 'a 2→1→0, no contributor; failure' if cancel_both else 'a 2→1→1, contributor retained; success'
        yield t
    for event, trigger, details in [('major_disaster', 'play_card_with_propaganda', 'no 宣傳家 supply'),
                                    ('beijing_power_struggle', 'draw', 'empty deck and discard')]:
        t = trial(event + '/exhausted', details, 'Credit mission, settle with unavailable reward',
                  '_apply_event_effect', [seat('a', 'aomen', [], draw=[], discard=[]), red()], [event],
                  supply={'宣傳家': 0})
        t.call('_track_event_progress', trigger, 1, None, '@a')
        t.call('_settle_current_event')
        assert t.g.event_progress['succeeded'] and t.frames[-1]['players'] == t.frames[0]['players']
        t.summary = 'Success; no cards created or choice left pending'
        yield t
    for eid in ('urumqi_incident', 'national_people_congress'):
        t = trial(eid + '/three-owners', '3 non-Red owners; Red sits second',
                  'Settle in seat order; reject wrong owner, cancellation and handoff', 'resolve_pending_choice',
                  [seat('a', 'aomen', ['上海']), red(), seat('b', 'liberals', ['南京']),
                   seat('c', 'taiwan_green', ['廣州'])], [eid])
        t.call('_settle_current_event')
        t.drain(guards=True)
        assert len(t.choices) == 3 and t.g.event_progress['settled']
        t.summary = ' → '.join(t.choices)
        yield t
    t = trial('urumqi_incident/lost', 'a has 天津 until Red acts', 'Dissolve before round-end state check',
              '_begin_event_settlement', [seat('a', 'aomen', ['天津']), red()], ['urumqi_incident'])
    t.end()
    t.call('dissolve_organization', '@r', '@a', '天津')
    t.call('_settle_current_event')
    assert t.g.event_progress['status'] == 'failure' and len(t.seats['a'].hand) == 4
    t.summary = 'No remaining 牆內 org; a discards one, no build'
    yield t


def auto_events(trial, ref):
    for e in ref.structured_events:
        if e['type'] != 'auto':
            continue
        eid, effect = e['id'], e['effect']
        t = trial(eid + '/defer', e['name'] + ': non-Red leads', 'Defer until Red, apply once, end Red turn',
                  '_apply_auto_event_if_ready', [other(), red()], [eid, 'quiet_times'])
        assert t.g.event_progress['status'] == 'auto_pending'
        t.call('advance_turn_phase')
        if 'region' in effect:
            assert t.g.pending_choice['choice_key'] == 'event_build_organization'
            t.drain(guards=True)
            town, = set(t.seats['r'].organizations) - {'北京'}
            assert town in ref._towns_for_region_alias(effect['region'])
            t.summary = f'auto_pending → Red free build {town} → idle'
        else:
            for pid, kind, region, valid in [('r', 'armed', 'outer_manchuria', True), ('r', 'spy', None, True),
                                              ('r', 'command', None, False), ('r', 'spy', 'china', False),
                                              ('b', 'armed', None, False)]:
                t.check(5 if valid else None, '_event_scoped_card_range', '@' + pid, kind, region)
            t.call('_event_card_range_context', '@r', '#內應間諜')
            t.summary = 'Red armed/spy only; outer_manchuria range 5 → expires at Red end'
        t.call('_apply_auto_event_if_ready')
        t.end()
        assert not t.g.event_modifiers and t.g.turn == 2
        yield t
        if 'region' in effect:
            occupied = ref._towns_for_region_alias(effect['region'])
            t = trial(eid + '/full', e['name'] + ': Red occupies region', 'Reveal on Red; retry',
                      '_apply_event_effect_build_organization_in_region',
                      [seat('r', 'red_army', occupied), other()], [eid])
            t.call('_apply_auto_event_if_ready')
            assert t.g.event_progress['settled'] and not t.g.pending_choice
            t.summary = 'No valid town; auto settled without prompt'
        else:
            t = trial(eid + '/immediate', 'Red leads; Shanghai Cooperation', 'Reveal, retry and tick range',
                      '_event_card_range_context', [red(), other()], [eid])
            t.call('_apply_auto_event_if_ready')
            assert len(t.g.event_modifiers) == 1
            t.call('_event_card_range_context', '@r', '#武裝者')
            t.end()
            context = t.call('_event_card_range_context', '@r', '#武裝者')
            assert context['range_limit'] == 1
            t.summary = 'Single modifier; range 5 → 1 before next seat'
        yield t


INSIDE = ['天津', '上海', '拉薩', '南京', '廣州', '三亞', '九龍城', '伊寧', '成都', '杭州']
FACTIONS = {'hong_kong': 'hong_kong', 'mongolia': 'mongol', 'tibet': 'tibet_dharamsala', 'kazakh': 'kazakh',
            'uyghur': 'uyghur_istanbul', 'manchuria': 'manchuria', 'rebels': 'liberals', 'taiwan': 'taiwan_green'}


def era_scopes(trial, ref):
    north = ref.towns_by_ruler['北國'][:7]
    outside = [k for k in ref.map['towns'] if not ref._is_inside_wall_town(k) and k not in north][:10]
    assert set(FACTIONS) == {e['id'] for e in ref.structured_eras}
    for e in ref.structured_eras:
        eid, trigger = e['id'], e['trigger']
        faction = FACTIONS[eid]
        if eid == 'kazakh':
            full = north + INSIDE[:3]
            negatives = {'north-6': north[:6] + INSIDE[:3], 'inside-2': north + INSIDE[:2],
                         'outside': north + outside[:3]}
            target = '北國 7 + 牆內 3'
        else:
            n = trigger['count']
            full = INSIDE[:n]
            negatives = {'short': full[:-1], 'outside': outside[:n]}
            target = f'牆內 {n}'
        for label, towns in {**negatives, 'wrong-camp': full}.items():
            actor = faction if label != 'wrong-camp' else ('hong_kong' if eid != 'hong_kong' else 'manchuria')
            t = trial(f'era/{eid}/{label}', f'{eid}: needs {target}; {label}',
                      f'Check {actor} and scan activation queue', '_evaluate_era_trigger',
                      [seat('a', actor, towns), red()], ['quiet_times'])
            t.check(False, '_evaluate_era_trigger', trigger)
            t.call('_detect_era_triggers')
            assert eid not in t.g._pending_era_activations
            t.summary = f'{eid} not queued'
            yield t
        t = trial(f'era/{eid}/lifecycle', f'{faction}: exactly {target}; Red last',
                  'End non-Red, end Red, resolve, advance 3 rounds; check each viewer and retry',
                  '_complete_turn_end', [seat('a', faction, full), red()], ['quiet_times'])
        t.end()
        assert not t.g.era_engine.active and not t.g._pending_era_activations
        t.end()
        duration = e['duration'].get('value')
        assert t.g.turn == 2 and t.frames[-1]['eras'] == {eid: duration}, t.id
        for i in range(1, 4):
            t.end()
            assert t.frames[-1]['eras'] == t.frames[-2]['eras']
            t.end()
            active = duration is None or duration > i
            assert t.frames[-1]['eras'] == ({eid: None if duration is None else duration - i} if active else {})
            stage = t.frames[-1]['players']['a']['stage']
            assert stage['achieved'] and stage['active'] == active
        t.call('_check_era_trigger')
        assert t.g.turn == 5 and not t.g.pending_choice
        effects = e['effects']
        t.summary = (f"{eid}: {duration or 'permanent'} → {'active' if active else 'expired'}, achieved; "
                     + ', '.join(x['type'] for x in effects.values() if x.get('immediate') or 'static' in x['type']
                                 or x['type'] == 'red_discard_to_build_near_target')).rstrip('; ')
        yield t


def runtime(trial, ref):
    for e in ref.structured_eras:
        eid = e['id']
        faction = FACTIONS[eid]
        towns = INSIDE[:e['trigger'].get('count', 3)]
        if eid == 'kazakh':
            towns += ref.towns_by_ruler['北國'][:7]
        if eid == 'taiwan':
            towns += ['基隆']
        if eid == 'rebels':
            towns += ['東京']
        if eid == 'manchuria':
            continue
        actor = seat('a', faction, towns)
        methods = {'hong_kong': '_effective_purchase_cost', 'mongolia': 'play_card', 'tibet': 'play_card',
                   'uyghur': 'play_card', 'kazakh': '_era_restricts_ignore_distance_build',
                   'taiwan': '_apply_era_build_effects', 'rebels': '_apply_era_build_effects'}
        effect = e['effects']['revolution_counterattack']['type']
        t = trial(f'era/{eid}/effect', f'{eid} at threshold', f'{effect}: eligible and control inputs',
                  methods[eid], [actor, red()], ['beijing_power_struggle'])
        if eid == 'tibet':
            t.end()
            t.end()
        else:
            t.call('_check_era_trigger')
        assert eid in t.g.era_engine.active, t.id
        if eid in ('mongolia', 'tibet'):
            before = t.seats['a'].resources['propaganda']
            t.call('play_card', 1, 'resource')
            t.call('_apply_era_resource_card_bonus', '@r', '#宣傳家')
            assert t.seats['a'].resources['propaganda'] == before + 1
            t.call('play_card', 0, 'resource')
            assert t.seats['a'].resources['propaganda'] == before + 4
            t.summary = '宣傳家 +2 printed +1 era; no bonus for 武裝者 or Red'
        elif eid == 'hong_kong':
            for owner, card, cost in [('a', '武裝者', 0), ('a', '武裝小隊', 1), ('a', '資助者', 2), ('r', '武裝者', 2)]:
                price = t.call('_effective_purchase_cost', '@' + owner, '#' + card)
                assert price['money'] == cost
            t.summary = 'Armed money 2→0, 3→1; no discount for money card or Red'
        elif eid in ('rebels', 'kazakh'):
            t.check(True, '_era_restricts_ignore_distance_build', '@a', '廣州')
            t.check(False, '_era_restricts_ignore_distance_build', '@a', '東京')
            t.check(False, '_era_restricts_ignore_distance_build', '@r', '廣州')
            t.call('_card_build_town_choices', '@a', {'range': 'ignore_distance', 'inner_fallback_range': 1})
            if eid == 'rebels':
                for origin, dest in [('上海', '杭州'), ('南京', '合肥'), ('東京', '大阪'), ('南京', '徐州')]:
                    t.call('build_organization_with_support', origin, dest)
                assert len(t.seats['a'].hand) == 6
                t.summary = 'Inside restriction; only third build draws 1; no event credit'
            else:
                assert len(t.seats['a'].hand) == 7
                t.summary = 'Inside restriction; draw 2 on activation; no event credit'
            assert t.g.event_progress['count'] == 0
        elif eid == 'taiwan':
            t.call('build_organization_with_support', '南京', '合肥')
            t.call('_apply_era_build_effects', '@r', '金門')
            assert t.seats['a'].resources['propaganda'] == 6
            t.call('build_organization_with_support', '基隆', '金門')
            assert t.seats['a'].resources['propaganda'] == 7
            t.summary = '金門 +1 propaganda; no bonus in 合肥 or for Red'
        elif eid == 'uyghur':
            t.call('_apply_era_play_card_effects', '@r', '#武裝者')
            t.call('_apply_era_play_card_effects', '@a', '#領導')
            t.call('play_card', 1, 'action', 'r')
            t.drain()
            assert t.seats['a'].resources['propaganda'] == 8
            t.summary = '武裝者 +2 propaganda, Red discards; wrong camp/type no bonus'
        yield t
    for eid, name, follow, key in [
        ('hong_kong', '內應間諜', '_era_followup_discard_choice_for_play_card', 'era_bonus_discard_on_red_card'),
        ('uyghur', '武裝者', '_era_followup_target_choice_for_play_card', 'era_red_bonus_dissolve_target'),
    ]:
        for positive in (True, False):
            towns = INSIDE[:10 if eid == 'hong_kong' else 7]
            if not positive and eid == 'uyghur':
                towns = [town for town in ref._towns_for_region_alias('china')
                         if town not in ref._town_neighbors('北京') and town != '北京'][:7]
            actor = seat('a', FACTIONS[eid], towns, hand=[] if not positive and eid == 'hong_kong' else HAND)
            label = 'valid' if positive else ('empty-hand' if eid == 'hong_kong' else 'too-far')
            t = trial(f'era/{eid}/red-{label}', f'{eid}: {label}', f'Red {name}; test camp, type and follow-up',
                      follow, [actor, red(hand=[name] + HAND)], ['quiet_times'], current=1)
            t.call('_check_era_trigger')
            t.check(None, follow, '@a', '#' + name)
            t.check(None, follow, '@r', '#領導')
            payload = t.call(follow, '@r', '#' + name)
            assert bool(payload) == positive
            if positive:
                t.call('play_card', 0, 'action', 'a')
                t.drain()
                assert t.choices[-1].endswith(key)
            t.summary = ' → '.join(t.choices) if positive else 'No eligible follow-up'
            yield t


def order_and_limits(trial, ref):
    for eid, label, towns, hand, draw in [
        ('tibet', 'no-red-hand', INSIDE[:7], [], DRAW),
        ('tibet', 'no-region', [k for k in INSIDE if k != '拉薩'][:7], HAND, DRAW),
        ('manchuria', 'short-deck', INSIDE, HAND, DRAW[:1]),
        ('manchuria', 'no-supply', INSIDE, HAND, DRAW),
        ('mongolia', 'fallback', INSIDE[:4], HAND, DRAW),
        ('taiwan', 'no-supply', INSIDE[:7], HAND, DRAW),
    ]:
        supply = {'內鬥': 0, '分神': 2 if label == 'fallback' else 0}
        actor = seat('a', FACTIONS[eid], towns, draw=draw, discard=[])
        t = trial(f'era/{eid}/{label}', f'{eid}: {label}', 'Activate on non-Red; resolve and recheck',
                  '_apply_era_activation_effects', [actor, red(hand=hand)], ['quiet_times'], supply=supply)
        t.call('_check_era_trigger')
        t.drain()
        t.call('_check_era_trigger')
        assert eid in t.g.era_engine.active and not t.g.pending_choice, t.id
        if label != 'no-supply':
            assert not t.choices, t.id
        counts = len(t.seats['a'].deck.discard_pile)
        t.summary = f'Activated once; {counts} added; ' + (t.choices[0] if t.choices else 'no prompt')
        yield t
    t = trial('era/invalidate', 'Tibet meets 7 before Red', 'End non-Red, Red dissolves 天津, end Red',
              '_complete_turn_end', [seat('a', 'tibet_dharamsala', INSIDE[:7]), red()], ['quiet_times'])
    t.end()
    t.call('dissolve_organization', '@r', '@a', '天津')
    t.end()
    assert not t.g.era_engine.active and not t.g._pending_era_activations
    t.summary = '7→6; no premature Tibet activation'
    yield t
    t = trial('era/red-middle', 'Four seats; Red second, Hong Kong at 10',
              'Advance 10 turns; compare every seat, round wrap and Red boundary', '_complete_turn_end',
              [seat('a', 'hong_kong', INSIDE), red(), other(), seat('c', 'liberals', [])], ['quiet_times'])
    for remaining in [None, 2, 2, 2, 2, 1, 1, 1, 1, None]:
        t.end()
        assert t.frames[-1]['eras'].get('hong_kong') == remaining
    assert t.g.turn == 3 and t.g.current_player().id == 'b'
    t.summary = 'Red ends: activate 2 → 1 → expired; no tick on other seats or wrap'
    yield t
    t = trial('era/deferred-first', 'Red leads; Manchuria and Rebels both qualify',
              'Scan twice, drain eligible era first; hand off to reorder', '_continue_era_activation_queue',
              [red(), seat('a', 'manchuria', INSIDE), seat('b', 'liberals', ['哈爾濱', '南寧', '長沙', '深圳'])],
              ['quiet_times'])
    t.call('_detect_era_triggers')
    t.call('_detect_era_triggers')
    assert t.g._pending_era_activations == ['manchuria', 'rebels']
    t.call('_continue_era_activation_queue')
    assert t.g._pending_era_activations == ['manchuria'] and list(t.g.era_engine.active) == ['rebels']
    t.end()
    assert t.choices == ['a:era_inspect_deck_top_and_reorder'] and not t.g._pending_era_activations
    t.summary = 'No duplicate queue; Rebels activates first → a reorders once'
    yield t
    manchu = [k for k in ref._towns_for_region_alias('china') if k not in INSIDE and k != '北京'][:10]
    t = trial('era/order', 'Tibet + Manchuria qualify; Red last; mission fails; next event targets Red',
              'Drain both penalties, Tibet builds, deferred reorder and 南洋 build', '_continue_era_and_event_flows',
              [seat('a', 'tibet_dharamsala', INSIDE[:7]), seat('b', 'manchuria', manchu), red()],
              ['major_disaster', 'belt_road_southeast', 'quiet_times'], current=2)
    t.end()
    assert t.g.turn == 2 and t.g.event_progress['status'] == 'auto_deferred'
    assert t.g._pending_era_activations == ['manchuria'] and list(t.g.era_engine.active) == ['tibet']
    t.end()
    assert t.g.event_progress['status'] == 'auto_pending' and not t.g._pending_era_activations
    t.end()
    assert t.g.event_progress['settled']
    assert t.choices == ['a:event_discard_self', 'b:event_discard_self', 'r:era_red_discard_to_build_near_target',
                         'r:era_red_build_near_target', 'r:era_red_build_near_target',
                         'b:era_inspect_deck_top_and_reorder', 'r:event_build_organization'], t.choices
    t.end()
    assert t.g.turn == 3 and not t.g.era_engine.active
    t.summary = 'a,b discard → Tibet discard + 2 builds → Manchuria reorder → Red builds → both expire'
    yield t


def scenarios(trial, ref):
    assert len(ref.structured_events) == 18 and len(ref.structured_eras) == 8
    yield from missions(trial, ref)
    yield from event_edges(trial, ref)
    yield from interactions(trial)
    yield from auto_events(trial, ref)
    yield from era_scopes(trial, ref)
    yield from runtime(trial, ref)
    yield from order_and_limits(trial, ref)


def shared_defense(trial):
    for path in ('spy', 'north', 'cancel', 'refuse'):
        card = '北國奧援' if path == 'north' else '派遣間諜'
        towns = ['臺北', '南京'] if path == 'refuse' else ['臺北']
        a = seat('a', 'taiwan_green', towns, hand=[card, '領導'])
        t = trial('shared/' + path, '綠線借地下教會上海，蒙古防守杭州，人大任務',
                  f'{card}：{path}；核對犧牲、棄牌、瓦解與能力歸屬', 'resolve_pending_choice',
                  [a, seat('b', 'underground_church', ['上海']), seat('m', 'mongol', ['烏蘭巴托', '杭州']),
                   red()], ['national_people_congress'])
        t.call('play_card', 0, 'action')
        origin = next(i for i, town in enumerate(t.g.pending_choice['towns']) if town['town'] == '上海')
        result = t.call('resolve_pending_choice', 'a', origin)
        if card == '派遣間諜':
            assert result['awaiting_consent'] and t.g.pending_choice['player_id'] == 'b'
            t.call('resolve_pending_choice', 'b', 0 if path == 'refuse' else 1)
            if path == 'refuse':
                assert [x['town'] for x in t.g.pending_choice['towns']] == ['南京']
                t.call('resolve_pending_choice', 'a', 0)
        targets = [x['town'] for x in t.g.pending_choice['targets']]
        assert targets == (['上海', '杭州'] if path == 'refuse' else ['杭州'])
        assert t.seats['b'].organizations == {'上海': 1} and len(t.seats['a'].hand) == 1
        if path == 'cancel':
            t.call('cancel_pending_choice', 'a')
            assert t.frames[0]['players'] == t.frames[-1]['players'] and not t.g.event_progress['count']
            t.summary = '未支付盟旗學校；取消後手牌、棄牌、組織與任務皆未變'
        else:
            t.call('resolve_pending_choice', 'a', targets.index('杭州'))
            assert t.seats['a'].organizations == {'臺北': 1} and not t.seats['a'].hand
            assert t.seats['a'].deck.discard_pile[-1].name == '領導'
            assert t.seats['b'].organizations == ({'上海': 1} if path == 'refuse' else {})
            assert t.seats['m'].organizations == {'烏蘭巴托': 1}
            assert t.g.event_progress['completed_player_ids'] == ['m']
            t.summary = ('改犧牲南京' if path == 'refuse' else '犧牲上海') + '；綠線棄領導，僅蒙古達標'
        assert not t.g.pending_choice
        yield t

    for key, card, unprotected in (('empty', '派遣間諜', False), ('spy-options', '派遣間諜', True),
                                   ('north-options', '北國奧援', True)):
        t = trial('shared/' + key, '借上海，手中只剩要打出的牌，杭州有盟旗學校',
                  f'{card}：' + ('另有南京可選，核對目標數及實際結算' if unprotected else '沒有可付費目標'),
                  'play_card', [seat('a', 'taiwan_green', ['臺北'], hand=[card]),
                                seat('b', 'underground_church', ['上海']),
                                seat('m', 'mongol', ['烏蘭巴托', '杭州']),
                                seat('r', 'red_army', ['北京', '南京'] if unprotected else ['北京'])],
                  ['national_people_congress'])
        t.call('play_card', 0, 'action')
        assert t.g.pending_choice['towns'][0]['target_count'] == (2 if unprotected else 1)
        if unprotected:
            t.call('resolve_pending_choice', 'a', 0)
            if card == '派遣間諜':
                t.call('resolve_pending_choice', 'b', 1)
            assert [x['town'] for x in t.g.pending_choice['targets']] == ['南京']
            t.call('resolve_pending_choice', 'a', 0)
            assert t.seats['r'].organizations == {'北京': 1} and not t.seats['b'].organizations
        t.summary = 'Python 計入無法支付的杭州'
        yield t

    t = trial('shared/mixed', '內應間諜借上海的範圍，手上無牌支付盟旗學校',
              '杭州受保護；選南京，保留共享組織', 'play_card',
              [seat('a', 'taiwan_green', ['臺北'], hand=['內應間諜']), seat('b', 'underground_church', ['上海']),
               seat('m', 'mongol', ['杭州']), seat('r', 'red_army', ['北京', '南京'])], ['national_people_congress'])
    t.call('play_card', 0, 'action')
    assert [target['id'] for target in t.g.pending_choice['targets']] == ['b::上海', 'r::南京']
    t.call('resolve_pending_choice', 'a', 1)
    assert t.seats['r'].organizations == {'北京': 1} and not t.g.event_progress['count']
    assert t.seats['b'].organizations == {'上海': 1} and t.seats['m'].organizations == {'杭州': 1}
    t.summary = '無法支付，僅瓦解南京；蒙古不計任務'
    yield t

    t = trial('shared/martyr', '紅軍經綠線瓦解地下教會的上海', '觸發殉道者，結算人大任務',
              'dissolve_organization', [other(), seat('c', 'underground_church', ['上海']), red()],
              ['national_people_congress', 'quiet_times'])
    t.end()
    t.end()
    result = t.call('dissolve_organization', '@r', '@b', '上海')
    assert result['shared_target'] and result['actual_owner'] == 'c'
    assert t.g.event_progress['completed_player_ids'] == ['c'] and len(t.seats['c'].hand) == 6
    t.end()
    assert t.g.turn == 2 and len(t.seats['c'].hand) == 7 and len(t.seats['b'].hand) == 5
    t.summary = '地下教會失去上海，殉道者及人大各抽一；綠線不抽'
    yield t


def reaction_missions(trial):
    for path, chain, completed, discard in [
        ('pass', [('b', 0), ('r', 0)], [], True),
        ('cancel', [('b', 1), ('a', 0)], ['b'], False),
        ('counter', [('b', 1), ('a', 1), ('b', 0)], ['a', 'b'], True),
        ('recancel', [('b', 1), ('a', 1), ('b', 1)], ['a', 'b'], False),
    ]:
        t = trial('reaction/' + path, '重大災難：武裝集團，兩名反應候選人',
                  f'{path}；反應費用歸屬、強制棄兩張、延遲抽牌及輪末任務', 'resolve_pending_choice',
                  [seat('a', 'liberals', ['天津'], hand=['武裝集團', '爆料黑幕']),
                   seat('b', 'aomen', ['承德'], hand=['情報網', '產業滲透', '謀劃', '領導']),
                   red(hand=['爆料黑幕'])], ['major_disaster', 'quiet_times'])
        t.call('play_card', 0, 'action', 'b')
        for pid, index in chain:
            choice = t.g.pending_choice
            assert choice['type'] == 'reaction_choice' and choice['player_id'] == pid
            for viewer, state in t.frames[-1]['players'].items():
                assert bool(state['choice']['cards']) == (viewer == pid)
            result = t.call('resolve_pending_choice', pid, index)
        assert t.g.event_progress['completed_player_ids'] == completed
        if discard:
            before = t.frames[-1]['players']
            choice = before['b']['choice']
            assert choice['choice_key'] == 'armed_target_discard' and choice['count'] == 2
            t.call('resolve_pending_choice', 'a', [0, 2], reject=True)
            t.call('resolve_pending_choice', 'b', [1], reject=True)
            t.call('cancel_pending_choice', 'b', reject=True)
            t.call('advance_turn_phase', reject=True)
            t.call('build_organization', '瀋陽', reject=True)
            t.call('dissolve_organization', '@a', '@r', '北京', reject=True)
            assert t.frames[-1]['players'] == before
            result = t.call('resolve_pending_choice', 'b', [0, 2])
            assert result['chosen_cards'] == [before['b']['hand'][i] for i in (0, 2)]
            assert len(t.seats['a'].hand) == len(before['a']['hand']) + 1
            assert t.g.turn_log['successful_discard']
        else:
            assert result['canceled'] and not t.g.turn_log.get('successful_discard')
            assert len(t.seats['a'].deck.draw_pile) == len(DRAW)
        assert not t.g.pending_choice and t.seats['r'].hand[0].name == '爆料黑幕'
        for _ in t.seats:
            t.end()
        assert t.g.turn == 2 and t.choices == [p + ':event_discard_self' for p in 'ab' if p not in completed]
        t.summary = ('棄二後抽一' if discard else '取消，不棄不抽') + '；重大災難達標：' + (','.join(completed) or '無')
        yield t


def build_chains(trial, ref):
    t = trial('build/rail', '綠線連建期間鐵路移動，藏印任務只計牆內',
              '丙、乙疊三次建設，桃園→新竹，拒絕舊選項宜蘭，再建苗栗、桃園', 'build_organization',
              [seat('a', 'taiwan_green', ['臺北'], moves=5, hand=['組織經驗丙', '組織經驗乙']), red()],
              ['tibet_border_conflict'])
    for _ in range(2):
        t.call('play_card', 0, 'action')
    assert t.g._remaining_card_build_entitlements() == 3
    t.call('build_organization', '桃園')
    t.call('move_organization', '桃園', '新竹', 'rail')
    choice = t.frames[-1]['players']['a']['choice']
    assert {town['town'] for town in choice['towns']} == {'基隆', '新北', '桃園', '苗栗'}
    before = t.frames[-1]['players']
    t.call('build_organization', '宜蘭', reject=True)
    assert t.frames[-1]['players'] == before
    for town, left in [('苗栗', 1), ('桃園', 0)]:
        result = t.call('build_organization', town)
        assert result['town'] == town and result['remaining_builds'] == left
    assert not t.g.pending_choice and not t.g.event_progress['count']
    t.summary = '移動後可建苗栗與桃園、不可建宜蘭；三次牆外建設不計任務'
    yield t

    limit = ref._org_supply_limit(ref.players[0])
    towns = ['上海', *ref.towns_by_ruler['臺灣'][:limit - 2]]
    t = trial('build/last-piece', '實體供應僅餘最後一枚，排隊三次建設',
              '建杭州後清掉其他額度，不再要求選城鎮', 'build_organization',
              [seat('a', 'taiwan_green', towns, hand=['組織經驗丙', '組織經驗乙']), red()], ['tibet_border_conflict'])
    for _ in range(2):
        t.call('play_card', 0, 'action')
    assert t.g._remaining_card_build_entitlements() == 3
    result = t.call('build_organization', '杭州')
    assert result['no_more_valid_towns'] and result['remaining_builds_unresolved'] == 2
    assert len(t.seats['a'].organizations) == limit and not t.g.pending_choice
    assert t.g.event_progress['completed_player_ids'] == ['a']
    t.summary = f'組織達上限 {limit}；兩次未執行，無殘留待選，任務達標'
    yield t

    for repeat in (False, True):
        t = trial('build/' + ('repeat' if repeat else 'skip'), '先甲後丙，重複建設先於下一張牌',
                  ('棄資本家重建' if repeat else '放棄重建') + '，接著用丙建杭州', 'resolve_pending_choice',
                  [seat('a', 'taiwan_green', ['臺北'], hand=['組織經驗甲', '組織經驗丙', '資本家']), red()],
                  ['tibet_border_conflict'])
        for _ in range(2):
            t.call('play_card', 0, 'action')
        t.call('build_organization', '上海')
        assert t.g.pending_choice['choice_key'] == 'org_exp_repeat_prompt'
        t.call('resolve_pending_choice', 'a', int(repeat))
        if repeat:
            result = t.call('resolve_pending_choice', 'a', 0)
            assert result['discarded_card'] == '資本家'
            t.call('build_organization', '南京')
        assert t.g.pending_choice['source_name'] == '組織經驗丙' and t.g._remaining_card_build_entitlements() == 1
        t.call('build_organization', '杭州')
        assert len(t.seats['a'].organizations) == 3 + repeat and not t.g.pending_choice
        t.summary = ('上海→南京→杭州' if repeat else '上海→杭州') + '；額度耗盡'
        yield t

    for cancel in (False, True):
        t = trial('build/spy-' + ('cancel' if cancel else 'pass'), '建設中追加間諜，紅軍持有情報網',
                  '放過建設；' + ('取消間諜' if cancel else '放過間諜，建設完再瓦解'), 'resolve_pending_choice',
                  [seat('a', 'taiwan_green', ['臺北', '天津'], hand=['組織經驗丙', '內應間諜']),
                   seat('r', 'red_army', ['北京', '濟南'], hand=['情報網'])], ['quiet_times'])
        for decision in (0, int(cancel)):
            t.call('play_card', 0, 'action')
            result = t.call('resolve_pending_choice', 'r', decision)
        assert result['canceled' if cancel else 'queued_map_choice']
        assert t.g.pending_choice['source_name'] == '組織經驗丙'
        t.call('build_organization', '桃園')
        if not cancel:
            choice = t.g.pending_choice
            assert choice['source_name'] == '內應間諜'
            t.call('resolve_pending_choice', 'a', next(i for i, v in enumerate(choice['targets']) if v['town'] == '濟南'))
        assert not t.g.pending_choice and ('濟南' in t.seats['r'].organizations) == cancel
        t.summary = '桃園建設完成；' + ('取消後無瓦解待選' if cancel else '續接間諜瓦解濟南')
        yield t


def purchases_and_relocation(trial):
    t = trial('trade_war/batch', '兩張頂牌權，宣傳家剩一張，貿易戰',
              '常設與隨機一起買；售罄後再買整批拒絕；回合末連續頂牌並結算貿易戰', 'buy_cards',
              [seat('a', 'liberals', ['天津'], hand=['行動預告', '行動募資', '武裝者']), red()],
              ['trade_war', 'quiet_times'], supply={'宣傳家': 1})
    for _ in range(2):
        t.call('play_card', 0, 'action')
    assert t.g.turn_log['pending_topdeck_uses'] == 2
    bought = t.call('buy_cards', [6, 0])
    assert bought['purchased_cards'] == ['行動募資', '宣傳家'] and t.g.static_purchase_supply['宣傳家'] == 0
    before = t.frames[-1]
    rejected = t.call('buy_cards', [6, 0], reject=True)
    assert rejected['error'] == 'Static purchase card is out of supply'
    assert t.frames[-1] == {**before, 'result': rejected}
    t.call('advance_turn_phase')
    assert t.g.pending_choice['choice_key'] == 'topdeck_purchased_choice'
    t.call('resolve_pending_choice', 'a', 1)
    assert t.g.current_player().id == 'r' and t.frames[-1]['players']['a']['hand'][1:3] == bought['purchased_cards']
    t.end()
    assert t.choices == ['a:event_topdeck_from_discard'] and t.g.turn == 2
    t.summary = '售罄拒絕不扣款；兩張購入牌入手，任務再頂一張，第二輪交還 a'
    yield t

    for move in (False, True):
        t = trial('hong_kong_protest/' + ('promote' if move else 'stay'),
                  '紅軍第二席，香港達標，另兩席強制棄牌；已有倫敦組織',
                  ('升倫敦為基地' if move else '留在香港城') + '；下輪用 6 資金、2 宣傳批購並觀察人大任務',
                  'relocate_hong_kong_base' if move else 'keep_hong_kong_base',
                  [seat('a', 'hong_kong', ['香港城', '倫敦'], hand=['武裝者', '宣傳家', '資本家', '資本家', '宣傳家']),
                   red(), seat('c', 'liberals', ['多倫多']), seat('d', 'aomen', ['澳門'])],
                  ['hong_kong_protest', 'national_people_congress'], supply={'宣傳家': 3, '思想家': 1})
        t.call('play_card', 0, 'resource')
        for _ in range(3):
            t.end()
        t.call('advance_turn_phase')
        for pid in ('c', 'd'):
            assert t.g.pending_choice['choice_key'] == 'event_discard_self'
            t.check(None, '_hk_base_relocation_player_id')
            t.call('relocate_hong_kong_base', 'a', '倫敦', reject=True)
            t.call('resolve_pending_choice', pid, [1])
        assert t.g.event_progress['status'] == 'mixed' and t.g.current_player().id == 'd'
        t.call('keep_hong_kong_base', 'r', reject=True)
        t.call('relocate_hong_kong_base', 'a', '多倫多', reject=True)
        t.call('advance_turn_phase', reject=True)
        t.check('a', '_hk_base_relocation_player_id')
        if move:
            t.call('relocate_hong_kong_base', 'a', '倫敦')
        else:
            t.call('keep_hong_kong_base', 'a')
        t.check(None, '_hk_base_relocation_player_id')
        t.call('relocate_hong_kong_base', 'a', '卡加利', reject=True)
        assert t.g.turn == 2 and t.seats['a'].organizations == {'香港城': 1, '倫敦': 1}
        for _ in range(3):
            t.call('play_card', 0, 'resource')
        assert not t.g.event_progress['count']
        result = t.call('buy_cards', [0, 1], reject=not move)
        if move:
            assert result['payment'] == {'money': 6, 'propaganda': 2}
        assert t.seats['a'].resources == ({'money': 0, 'propaganda': 0} if move else {'money': 6, 'propaganda': 2})
        assert all(t.g.static_purchase_supply[name] == int(not move) for name in ('宣傳家', '思想家'))
        assert t.g.event_progress['completed_player_ids'] == (['a'] if move else [])
        t.summary = '香港最後決定，兩地組織保留；' + ('國際線補差額，兩種售罄，人大達標' if move else '無國際線，整批拒絕')
        yield t


def era_boundaries(trial):
    for build in (True, False):
        mission = 'urumqi_incident' if build else 'national_people_congress'
        count = 6 if build else 7
        t = trial('era/' + ('mission-build' if build else 'mission-hit'), '綠線達標前後，末席紅軍結算事件',
                  '事件' + ('增建第七處' if build else '瓦解第七處') + '，再判定年代並交棒至天方建設',
                  '_complete_turn_end', [seat('a', 'taiwan_green', ['臺北', *INSIDE[:count]]), red()],
                  [mission, 'belt_road_middle_east', 'quiet_times'])
        t.end()
        t.call('advance_turn_phase')
        assert t.g.turn == 1 and not t.g.era_engine.active
        assert t.g.pending_choice['choice_key'] == ('event_build_organization' if build else 'event_red_dissolve')
        t.drain(guards=True)
        assert t.frames[-1]['eras'] == ({'taiwan': 2} if build else {})
        assert t.g.turn == 2 and t.g.event_progress['status'] == 'auto_pending'
        t.end()
        assert t.choices[-1] == 'r:event_build_organization'
        t.end()
        assert t.g.turn == 3 and t.frames[-1]['eras'] == ({'taiwan': 1} if build else {})
        t.summary = ('6→7，臺灣年代2→1' if build else '7→6，未觸發臺灣年代') + '；下輪紅軍建設一次'
        yield t

    for cancel in (False, True):
        t = trial('era/armed-' + ('cancel' if cancel else 'pass'), '維吾爾年代生效後紅軍打出武裝者',
                  ('情報網取消整串效果' if cancel else '放棄反應，目標棄牌後紅軍再選瓦解') + '，推進下輪',
                  'resolve_pending_choice',
                  [seat('a', 'uyghur_istanbul', INSIDE[:7], hand=['情報網', *HAND[:4]]),
                   red(hand=['武裝者', *HAND[1:]])], ['quiet_times', 'tibet_border_conflict', 'quiet_times'])
        for _ in range(3):
            t.end()
        assert t.g.turn == 2 and t.frames[-1]['eras'] == {'uyghur': 2}
        t.call('play_card', 0, 'action', 'a')
        result = t.call('resolve_pending_choice', 'a', int(cancel))
        if cancel:
            assert result['canceled'] and not t.frames[-1]['applied']
        else:
            assert t.g.pending_choice['choice_key'] == 'armed_target_discard'
            t.call('resolve_pending_choice', 'a', 1)
            assert t.g.pending_choice['choice_key'] == 'era_red_bonus_dissolve_target'
            t.call('cancel_pending_choice', 'r', reject=True)
            t.call('resolve_pending_choice', 'r', 0)
        assert not t.g.pending_choice and ('天津' in t.seats['a'].organizations) == cancel
        t.end()
        assert t.g.turn == 3 and t.frames[-1]['eras'] == {'uyghur': 1}
        t.summary = ('無強制棄牌或瓦解' if cancel else '先棄宣傳家，再瓦解天津') + '；年代仍餘一輪'
        yield t


def sampled_deck(trial, ref):
    # Use the constructor's event deck, not an ordered list of named fixtures.
    inside = ref._towns_for_region_alias('china')
    hk = [v for v in inside if v != '香港城' and ref.can_faction_develop_in_town('hong_kong', v)][:9]
    manchu = [v for v in inside if ref.can_faction_develop_in_town('manchuria', v)][:10]
    t = trial('deck/full-rounds', '25 抽 20，覆蓋全部 13 種可入牌池事件，香港與滿洲同時達標',
              '每席逐輪結束，完成所有事件、年代與香港決定，直到紅軍存活勝利', '_draw_event_deck_cards',
              [seat('a', 'hong_kong', ['香港城', *hk]), seat('b', 'manchuria', ['東京', *manchu]), red()], None)
    drawn = []
    for turn in range(1, 21):
        assert t.g.turn == turn and not t.g.winner and len(t.g.event_deck.draw_pile) == 20 - turn
        drawn.append(t.g.current_event['id'])
        for pid in ('a', 'b', 'r'):
            assert t.g.current_player().id == pid
            t.end()
        if turn == 1:
            assert t.g.event_progress['status'] == 'auto_deferred'
            assert t.g._pending_era_activations == ['manchuria'] and t.frames[-1]['eras'] == {'hong_kong': 2}
        if drawn[-1] == 'hong_kong_protest':
            assert t.g.hk_relocation_blocks_turn_handoff
            t.call('keep_hong_kong_base', 'a')
    assert set(drawn) == {e['id'] for e in ref.structured_events if not e['id'].startswith('second_')}
    assert t.choices[:3] == ['r:event_build_organization', 'b:era_inspect_deck_top_and_reorder', 'r:event_build_organization']
    assert t.g.turn == 21 and t.g.winner == 'red_army' and not t.g.pending_choice
    assert not t.g.event_deck.draw_pile and not t.g.era_engine.active
    assert set(t.g.era_engine.get_activated_eras()) == {'hong_kong', 'manchuria'}
    t.summary = '20 輪、13 種事件、無 second_*；滿洲重排早於南洋建設，紅軍存活，未再抽事件'
    yield t


def port_scenarios(trial, ref):
    yield from shared_defense(trial)
    yield from reaction_missions(trial)
    yield from build_chains(trial, ref)
    yield from purchases_and_relocation(trial)
    yield from era_boundaries(trial)
    yield from sampled_deck(trial, ref)
