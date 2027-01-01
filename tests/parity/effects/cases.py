"""Catalog-driven fixtures. Piles are bottom first; choices use zero-based indices."""

RED = 'red_army'
NEUTRAL = 'liberals'  # Only an activated ability; no card-play trigger.
NEAR = ['天津', '承德']
EMPTY = {'hand': [], 'draw': [], 'discard': [], 'enemy_hand': [], 'enemy_draw': [],
         'enemy_towns': [], 'market': [], 'stock': []}
NO_CONFLICT = {'內鬥': 0, '分神': 0}
SHARED = dict(faction='hakka', base='梅州', towns=['梅州'], extra=1, ally=['臺北', '廣州'],
              ally_base='臺北', enemy_base='北京', enemy_towns=['北京'])


def actions(game):
    for card in game.structured_cards:
        name = card['name']
        effects = ','.join(e['type'] for e in card['effect']) or 'no printed action'
        target = 'b' if name in {'合作談判', '走漏風聲', '武裝者', '武裝小隊', '武裝集團'} else None
        yield name, effects, dict(target=target)
        yield name, 'resource only', dict(mode='resource')
        if name not in {'爆料黑幕', '產業滲透'}:
            yield name, 'outside ACTION', dict(phase='event', target=target)
        if name in {'領導', '謀劃', '戰略', '高效行動', '凝聚共識', '誘導虛耗', '走漏風聲', '模仿戰術',
                    '網羅人才', '乘勝追擊', '擴大戰果', '批判', '批鬥', '地下黨', '企業人脈', '企畫遊說',
                    '輿論丕變', '合作談判', '派遣間諜', '內應間諜', '武裝者', '武裝小隊', '武裝集團'}:
            yield name, 'empty zones and no opponent org', dict(EMPTY, target=target)
        if card['type'] == 'armed':
            yield name, 'out of range', dict(target='b', enemy_towns=['倫敦'])
            yield name, 'no hand', dict(target='b', enemy_hand=[])
            yield name, 'one card', dict(target='b', enemy_hand=['追隨者'])
        if target or name in {'派遣間諜', '內應間諜'}:
            yield name, 'self target', dict(target='a')
        if any(e['type'] == 'build' for e in card['effect']):
            yield name, 'org supply exhausted', dict(full=True)
        if name in {'宣傳家', '思想家', '資助者', '資本家', '分神'}:
            yield name, 'return to zero supply', dict(supply={name: 0})
        if name in {'行動預告', '行動募資'}:
            for n in range(3):
                yield name, f'topdeck with {n} purchased', dict(purchased=n, follow='topdeck')

    for reaction, hit, miss in [('爆料黑幕', '領導', '交通經驗丙'), ('產業滲透', '交通經驗丙', '領導'),
                                ('情報網', '領導', '紅軍奧援')]:
        for played, pick in [(hit, 1), (miss, 1), (hit, 0)]:
            yield played, f'{reaction} reaction={pick}', dict(enemy_hand=[reaction], picks=[pick])
    for name, flag in [('點燃熱情', 'played_propaganda_card'), ('樹立信心', 'played_money_card')]:
        yield name, f'prior {flag}', dict(log={flag: True})
    for name in ('乘勝追擊', '擴大戰果'):
        yield name, 'non-India flag excluded', dict(faction='tibet_dehradun', discard=['英美奧援'])
    yield '乘勝追擊', 'cost above 3', dict(discard=['合作談判'])
    yield '乘勝追擊', 'cost exactly 3', dict(discard=['戰略'])
    yield '領導', 'reshuffle discard', dict(draw=[])
    yield '凝聚共識', 'discard includes starter', dict(hand=['追隨者', '戰略'])
    yield '模仿戰術', 'explicit target and play loan', dict(target='b', follow='loan')
    yield '模仿戰術', 'discard only', dict(enemy_draw=[], enemy_discard=['領導'])
    yield '誘導虛耗', 'decline removal', dict(picks=[1])
    yield '網羅人才', 'red recruits discard', dict(faction=RED, draw=['領導'], picks=[1])
    yield '網羅人才', 'non-red discard only', dict(draw=[])
    yield '組織經驗甲', 'repeat by discarding cost 4', dict(hand=['合作談判'], picks=[0, 1, 0, 0])
    yield '組織經驗甲', 'nothing qualifies', dict(hand=['戰略'])
    yield '批判', 'trash static from discard', dict(hand=[], discard=['宣傳家'])
    yield '批鬥', 'trash hand and discard', dict(hand=['追隨者'], discard=['資助者'])
    yield '批鬥', 'only one candidate', dict(hand=['追隨者'], discard=[], picks=[[0]], reject=True)
    yield '企業人脈', 'borrow static card', dict(market=['資助者'])
    yield '企業人脈', 'borrow target-dependent card', dict(market=['武裝者'], reject=True)
    yield '地下黨', 'short purchase deck', dict(stock=['戰略'])
    yield '企畫遊說', 'below threshold', dict(draw=['謀劃'])
    yield '企畫遊說', 'reshuffle for reveal', dict(draw=[], discard=['領導'])
    yield '走漏風聲', 'free top card', dict(enemy_draw=['追隨者'])
    yield '走漏風聲', 'supply fallback', dict(supply={'內鬥': 0})
    yield '走漏風聲', 'no supply', dict(supply=NO_CONFLICT)
    yield '情報網', 'dissolve', dict(picks=[1, 0])
    yield '情報網', 'dissolve with no target', dict(picks=[1], enemy_towns=[], reject=True)
    yield '情報網', 'three recipients', dict(extra=2, picks=[0, [2, 1, 0]])
    yield '情報網', 'duplicate recipients', dict(extra=1, picks=[0, [0, 0]], reject=True)
    for ids in (None, [], ['b', 'b'], ['a'], ['b', 'c', 'd']):
        yield '離間', f'targets={ids}', dict(extra=2, targets=ids)
    yield '離間', 'no supply', dict(supply=NO_CONFLICT)
    yield '情報網', 'defer combo until recipient chosen', dict(faction='manchuria',
        log={'played_nonstarter_names': ['戰略', '謀劃']}, picks=[0, [0], 1])
    yield '領導', 'resource play bypasses cancel', dict(mode='resource', enemy_hand=['情報網'])
    yield '領導', 'counter-cancel', dict(hand=['情報網'], enemy_hand=['爆料黑幕'], picks=[1, 1])
    yield '派遣間諜', 'base only', dict(base='北京')
    yield '派遣間諜', '客家共用廣州，紅軍僅北京', SHARED
    for choice in (0, 1):
        yield '派遣間諜', f'客家共用廣州，鄰敵深圳、長沙，consent={choice}', dict(
            SHARED, enemy_towns=['北京', '深圳', '長沙'], picks=[0, choice])


def supports(game):
    def town(region, index=0):
        return sorted(game.towns_by_ruler[region])[index]

    for entry in game.support_taxonomy:
        name = entry['name']
        for index, region in enumerate(entry['regions']):
            variant = dict(variant=index)
            yield name, 'resource only', dict(variant, mode='resource')
            if name == '紅軍奧援':
                yield name, 'return to red', variant
                yield name, 'red picks recipient', dict(faction=RED, extra=1, picks=[1])
                yield name, 'red EVENT phase', dict(faction=RED, phase='event')
                yield name, 'non-red EVENT phase', dict(phase='event')
                yield name, 'no recipient or draw', dict(enemy='hakka', draw=[], discard=[])
                continue
            first, second = region['preferred_rulers']
            other = entry['regions'][1 - index]['preferred_rulers'][0]
            home = entry['support_region']
            for condition, tier, own, enemy in [
                ('other print only', 1, [town(other)], []),
                ('outnumbered', 1, [town(first)], [town(first, 1), town(first, 2)]),
                ('first ruler tied', 2, [town(first)], [town(first, 1)]),
                ('second ruler only', 2, [town(second)], []),
                ('home beats preferred', 3, [town(first), town(home)], []),
            ]:
                yield name, condition, dict(variant, tier=tier, towns=['北京', *own], enemy_towns=NEAR + enemy)
            for tier, own in [(1, []), (2, [town(first)]), (3, [town(home)])]:
                effect, _ = game._resolve_support_card_effect(name, tier, index)
                if effect.startswith('interactive_') or effect == 'force_discard_near':
                    yield name, f'T{tier} no legal target', dict(variant, tier=tier, towns=['北京', *own],
                        enemy_towns=[], full=name == '東洋奧援', reject=True)
                elif name in {'南洋奧援', '印度奧援'}:
                    yield name, f'T{tier} empty draw or supply', dict(variant, tier=tier, towns=['北京', *own],
                        draw=[], discard=[], hand=[], supply={'分神': 0})
    yield '北國奧援', '客家共用廣州，紅軍僅北京', SHARED
    for n in range(3):
        yield '北國奧援', f'two shield targets, {n} spare cards', dict(
            enemy='mongol', hand=['追隨者'] * n, towns=['北京', town('北國')], tier=3)
    for hits in (0, 1):
        yield '臺灣奧援', f'北京 red base prior hits={hits}', dict(
            towns=['天津', town('臺灣')], enemy_base='北京', enemy_towns=['北京'],
            log={'red_army_base_dissolves': {'a:北京': hits}}, tier=3)
    for pick in (0, 1):
        for card in ('英美奧援', '東洋奧援', '紅軍奧援'):
            yield card, f'reaction={pick}', dict(towns=['北京', town('東洋')], enemy_hand=['情報網'], picks=[pick])
    yield '東洋奧援', 'build triggers guerrilla', dict(faction='tibet_chogu', towns=['哲古宗', town('東洋')], tier=3, picks=[0, 1])
    yield '東洋奧援', 'restricted anywhere falls back to near', dict(faction='uyghur_munich', towns=['喀什', town('東洋')], tier=3)
    yield '印度奧援', 'partial supply', dict(towns=['北京', town('印度')], supply={'分神': 1}, tier=3)
    yield '印度奧援', 'no red target', dict(enemy='hakka')
    yield '天方奧援', 'empty enemy hand', dict(enemy_hand=[])
    yield '北國奧援', 'one target for two picks', dict(towns=['北京', town('北國')], enemy_towns=['天津'], tier=3)
    yield '臺灣奧援', 'cannot replace at supply cap', dict(towns=['北京', town('臺灣')], full=True, tier=3)
    yield '英美奧援', 'invalid print falls back to first', dict(variant=99, towns=['北京', town('歐洲')], tier=2)


def factions(game):
    # One representative per distinct runtime ability, including base-only grants.
    owners = {}
    for f in game.factions:
        for a in game._resolve_faction_abilities(f['id']):
            owners.setdefault(a['name'], f['id'])
    for name in ['攬炒策略', '達賴救援', '東突厥斯坦政府', '活動家', '各界資助']:
        for count in (0, 1, 3):
            yield name, f'static supply={count}', dict(op='setup', faction=owners[name],
                supply={'資助者': count, '宣傳家': count})
    yield '攬炒策略', 'empty opening hand', dict(op='setup', faction='hong_kong', hand=[])
    for name in ['商貿組織', '基金會', '民族調和', '星星之火', '人同此心', '印度研究分析室']:
        money = name in {'商貿組織', '基金會'}
        card = '印度奧援' if name == '印度研究分析室' else '交通經驗丙' if money else '領導'
        wrong = '領導' if money else '交通經驗丙'
        yield name, 'first then repeat', dict(faction=owners[name], card=card, hand=[card], follow='second')
        yield name, 'wrong cost or flag', dict(faction=owners[name], card=wrong)
    for faction, name, origin in [('federalists', '商貿組織', '成都'), ('kazakh', '民族調和', '阿拉木圖'),
                                  ('new_left', '星星之火', '北京'), ('gender_revolution', '人同此心', '成都'),
                                  ('uyghur_munich', '基金會', '烏魯木齊')]:
        yield name, 'two builds, one trigger', dict(faction=faction, card='組織經驗乙', towns=[origin])
    yield '商貿組織', 'defer until support build', dict(faction='federalists', card='東洋奧援', towns=['成都', '大阪'])
    yield '民族調和', 'pending spy', dict(faction='kazakh', card='內應間諜')
    yield '民族調和', 'decline reaction then build', dict(faction='kazakh', card='組織經驗丙',
        towns=['阿拉木圖'], enemy_hand=['情報網'], picks=[0])
    for base in ['香港城', '臺北', '倫敦', '卡加利', '多倫多']:
        ability = game.faction_by_id['hong_kong']['bases']
        grant = next(b['abilities'][0]['name'] for b in ability if b['name'] == base)
        for card in ['組織經驗丙', '企畫遊說', '領導']:
            yield grant, f'香港 {base} {card}', dict(faction='hong_kong', base=base, card=card, towns=['香港城'])
    for faction, base in [('falun_gong', '紐約'), ('hong_kong', '倫敦'), ('hong_kong', '香港城')]:
        for amount in [2, 3]:
            yield '華文傳媒' if faction == 'falun_gong' else '國際線', f'{base} money={amount}', dict(
                op='pay', faction=faction, base=base, money=amount, propaganda=0,
                phase='end', market=['宣傳家'], supply={'宣傳家': 1})
    for destination, moves in [('倫敦', 2), ('倫敦', 1), ('澳門', 1)]:
        yield '赤鱲角機場', f'赤臘角 → {destination}, moves={moves}', dict(
            op='move', faction='hong_kong', base='香港城', towns=['香港城', '赤臘角'], town=destination, moves=moves)
    for faction in ['uyghur_munich', NEUTRAL]:
        yield '新疆社會管控', faction, dict(faction=faction, card='思想家', towns=['喀什'])
    for card in ['武裝者', '領導']:
        yield '非暴力', card, dict(faction='minyun', card=card, target='b')
    for choice in [0, 1]:
        yield '展現實力', f'third unique reward={choice}', dict(faction='manchuria', card='領導',
            log={'played_nonstarter_names': ['戰略', '謀劃']}, picks=[choice])
    yield '展現實力', 'reward waits for build', dict(faction='manchuria', card='組織經驗丙',
        towns=['瀋陽'], log={'played_nonstarter_names': ['戰略', '謀劃']}, picks=[0, 1])
    yield '展現實力', 'duplicate name', dict(faction='manchuria', card='領導', log={'played_nonstarter_names': ['領導', '謀劃']})
    yield '展現實力', 'already triggered', dict(faction='manchuria', card='領導',
        log={'played_nonstarter_names': ['戰略', '謀劃'], 'combo_reward_triggered': True})
    yield '商貿組織', 'canceled before first draw', dict(faction='hakka', card='交通經驗丙',
        enemy_hand=['情報網'], picks=[1])
    yield '印度研究分析室', 'India flag allowed from discard', dict(faction='tibet_dehradun',
        card='擴大戰果', discard=['印度奧援'])
    for name in ['本土社團', '還我河山', '民國之心']:
        for town in ['北京', '曼谷', '倫敦']:
            yield name, f'built {town}', dict(op='end', faction=owners[name], log={'built_towns': [town]})
    for name in ['殉道者', '青山里']:
        for town in ['天津', '倫敦']:
            yield name, f'dissolve {town}', dict(op='dissolve', enemy=owners[name], enemy_towns=[town])
    for n in [0, 1]:
        yield '盟旗學校', f'attacker has {n} cards', dict(op='dissolve', enemy='mongol', hand=['領導'] * n)
    for cond, opts in [('draw', {}), ('discard', dict(picks=[1])), ('outside', dict(town='倫敦')),
                       ('no red hand', dict(enemy_hand=[])), ('repeat', dict(log={'guerrilla_triggered': True}))]:
        yield '游擊隊', cond, dict(op='build', faction='tibet_chogu', **opts)

    for name in ['民主陣線', '立場試探', '紅軍派系', '賭徒耳語', '民族祭儀', '統戰部', '政工部', '國安部', '中紀委']:
        faction = owners[name]
        opts = dict(op='activate', faction=faction)
        yield name, 'available', opts
        yield name, 'already used', dict(opts, log={'faction_action_used': True, 'red_army_action_count': 1})
        yield name, 'wrong faction', dict(opts, faction='hakka')
        if faction == RED:
            yield name, 'canceled', dict(opts, enemy_hand=['情報網'], picks=[1])
        if name in ['立場試探', '紅軍派系', '統戰部']:
            yield name, 'empty deck', dict(opts, draw=[], discard=[])
        if name in ['賭徒耳語', '民族祭儀']:
            yield name, 'no hand', dict(opts, hand=[])
            yield name, 'missing guess', dict(opts, guess=None)
            yield name, 'miss single card', dict(opts, hand=['追隨者'], guess='even')
            if name == '民族祭儀':
                yield name, 'miss choose money', dict(opts, guess='even', picks=[0, 1])
        if name in ['國安部', '政工部']:
            yield name, 'already targeted', dict(opts, extra=1, target='b', log={
                'red_army_action_count': 1, 'red_army_targeted_actions': {name + ':b': True}})
    for name, cond, opts in [
        ('民主陣線', 'insufficient', dict(money=0)), ('民主陣線', 'propaganda first', dict(propaganda=2)),
        ('立場試探', 'even cost', dict(draw=['謀劃'])), ('紅軍派系', 'short deck', dict(draw=['領導'])),
        ('國安部', 'no target', dict(enemy_towns=[])), ('政工部', 'fallback', dict(supply={'內鬥': 0})),
        ('政工部', 'no supply', dict(supply=NO_CONFLICT)), ('政工部', 'choose target', dict(extra=1)),
        ('政工部', 'self target', dict(target='a')), ('中紀委', 'zero picked', dict(picks=[[]])),
        ('中紀委', 'no hand', dict(hand=[])), ('中紀委', 'subset', dict(picks=[[1]])),
    ]:
        yield name, cond, dict(op='activate', faction=owners[name], **opts)


def port_effects(game, play):
    # Drive both hits, rather than seeding the per-turn base counter.
    for cancel in (False, True):
        trace = play('base-' + ('cancel' if cancel else 'twice'), '臺灣奧援',
                     '連打兩張三級臺灣奧援；' + ('首張被情報網取消' if cancel else '第二次才取代北京'),
                     towns=['天津', '臺北'], hand=['臺灣奧援'], tier=3, follow='second',
                     enemy_base='北京', enemy_towns=['北京'], enemy_hand=['情報網'] if cancel else [],
                     picks=[1] if cancel else [])
        assert trace[2]['seats']['b']['towns'] == {'北京': 1}
        assert trace[-1]['result']['built'] == trace[-1]['result']['red_base_destroyed'] == (not cancel)
        assert trace[-1]['turn']['red_army_base_dissolves']['a:北京'] == (1 if cancel else 2)

    for cancel in (False, True):
        trace = play('loan-' + ('cancel' if cancel else 'build'), '模仿戰術',
                     '借組織經驗乙，' + ('放過模仿後取消建設' if cancel else '連建兩處後歸還'),
                     enemy_draw=['組織經驗乙'], target='b', follow='loan',
                     enemy_hand=['情報網'] if cancel else [], picks=[0, 1] if cancel else [])
        assert trace[0]['seats']['b']['draw'] == trace[-1]['seats']['b']['draw']
        assert len(trace[-1]['seats']['a']['towns']) == (1 if cancel else 3)
        if cancel:
            assert trace[-1]['result']['canceled_card'] == '組織經驗乙'

    market = ['宣傳家', '思想家', '資助者', '資本家', '分神', '內鬥', '組織經驗乙']
    trace = play('market-build', '企業人脈', '借用隨機槽位建兩處，購買區不補牌', market=market, picks=[6])
    assert trace[2]['result']['purchase_index'] == 6 and len(trace[-1]['seats']['a']['towns']) == 3
    assert all(trace[0][zone] == trace[-1][zone] for zone in ('market', 'stock', 'supply'))

    trace = play('conflict-order', '情報網', '逆座次指定三人，內鬥、分神各剩一張',
                 extra=2, picks=[0, [2, 1, 0]], supply={'內鬥': 1, '分神': 1})
    assert [[c[0] for c in trace[-1]['seats'][pid]['discard']] for pid in 'dcb'] == [['內鬥'], ['分神'], []]

    trace = play('support-counter', '天方奧援', '反制情報網後，對手從剩餘手牌選棄',
                 tier=1, hand=['爆料黑幕'], enemy_hand=['情報網', '領導', '戰略'], picks=[1, 1, 0, 1])
    assert trace[-1]['result']['discarded_card'] == '戰略'
    assert [c[0] for c in trace[-1]['seats']['b']['hand']] == ['領導']

    trace = play('support-short', '天方奧援', '對手放棄反應，三級隨機棄二只剩一張',
                 tier=3, towns=['北京', game.towns_by_ruler['天方'][0]], enemy_hand=['情報網'], picks=[0, 0])
    assert trace[-1]['result']['discarded_cards'] == ['情報網']

    trace = play('armed-empty', '武裝集團', '對手打出最後一張牌後被反制，無牌可棄，不獎勵抽牌',
                 target='b', hand=['爆料黑幕'], enemy_hand=['情報網'], picks=[1, 1])
    assert not trace[-1]['seats']['b']['hand'] and not trace[-1]['turn'].get('successful_discard')
    assert len(trace[-1]['seats']['a']['hand']) == 1  # 爆料黑幕 only.

    trace = play('red-aid-cancel', '紅軍奧援', '紅軍主動出牌遭取消，不抽牌也不轉交',
                 faction=RED, extra=1, enemy_hand=['情報網'], picks=[1])
    assert trace[-1]['result']['canceled'] and trace[-1]['seats']['a']['discard'][-1][0] == '紅軍奧援'
    assert trace[-1]['seats']['a']['draw'] == trace[0]['seats']['a']['draw']
