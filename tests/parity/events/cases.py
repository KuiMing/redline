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
