"""Synthetic victory boards, generated once from the Python runtime catalog."""

from collections import Counter

from server.victory import WAN_EXPANSION_TOWNS

RED = 'red_army'


def cases(game, *, port=False):
    towns = list(game.map['towns'])
    inside = [t for t in towns if game._is_inside_wall_town(t) and t != '北京']
    outside = [t for t in towns if not game._is_inside_wall_town(t)]
    wan = ['南陽', *sorted(WAN_EXPANSION_TOWNS - {'南陽'})]
    taiwan = sorted(game.towns_by_ruler['臺灣'])
    assert len(wan) == 21 and set(wan) <= set(inside)
    types = Counter(c['type'] for f in game.factions for c in f['win_conditions'])
    assert len(game.factions) == 60 and types == {
        'count_only': 22, 'count_and_required': 37, 'default_survival': 1, 'taiwan_override': 1,
    }

    def flow(key, label, seats, winner=None, *, turn=1, dissolve=None, co=None):
        # Seat order, not action order: Red always acts last even when seated first.
        players = []
        for faction, orgs in seats:
            orgs = orgs if isinstance(orgs, dict) else dict.fromkeys(orgs, 1)
            assert orgs.keys() <= game.map['towns'].keys(), (key, orgs.keys() - game.map['towns'].keys())
            players.append({'faction': faction, 'orgs': orgs, 'id': f'P{len(players) + 1}'})
        return dict(id=f'victory.{key}', label=label, players=players, turn=turn, dissolve=dissolve,
                    winner=winner, co=co)

    red = (RED, [])
    winners = {}
    for faction in game.factions:
        fid = faction['id']
        if fid == RED:
            continue
        condition, = faction['win_conditions']
        scope, n = condition['scope'], condition['count']
        required = condition.get('required_locations', [])
        groups = condition.get('required_any_of', [])
        mandatory = required + [g[0] for g in groups]
        # Global fixtures deliberately need towns outside the wall to reach n.
        pool = {'牆內': inside, '牆內與牆外': outside, '宛地': wan}[scope]
        forbidden = set(required).union(*groups)
        fill = [t for t in pool if t not in forbidden]
        in_scope = sum(scope != '牆內' or t in inside or t == '北京' for t in mandatory)
        win = mandatory + fill[:n - in_scope]
        assert n > in_scope and len(set(win)) == len(win)
        winners[fid] = win
        rule = f"{fid} {condition['type']} {scope}≥{n}"
        if mandatory:
            rule += ' 必含' + '、'.join(required + ['/'.join(g) for g in groups])

        def single(variant, detail, orgs, met=False):
            return flow(f'{fid}.{variant}', f'{rule}；{detail}', [(fid, orgs), red], 'P1' if met else None)

        yield single('exact', '剛好達標', win, True)
        yield single('short', '有效數差一', win[:-1])
        yield single('stack', '差一，同城疊放不補足', {**dict.fromkeys(win[:-1], 1), win[-2]: 2})
        if scope != '牆內與牆外':
            wrong = outside if scope == '牆內' else [t for t in inside if t not in wan]
            yield single('wrong-scope', '保留必含點，其餘全在範圍外', mandatory + wrong[:n])
            yield single('off-by-one', '最後一處改在範圍外', win[:-1] + wrong[:1])
        if scope == '宛地':
            yield single('expansion', '只計擴充城鎮', wan[-n:], True)
        for i, town in enumerate(required):
            replacement = next(t for t in inside if t not in win and t not in forbidden)
            yield single(f'missing-{i + 1}', f'總數足，缺{town}', [t for t in win if t != town] + [replacement])
        for i, group in enumerate(groups):
            others = [t for t in win if t not in group]
            yield single(f'group-{i + 1}-missing', f"缺{'/'.join(group)}", others)
            for j, alternate in enumerate(group[1:], 2):
                yield single(f'group-{i + 1}-{j}', f'改用{alternate}', others + [alternate], True)

    # Exercise every directed sharing relation, including any asymmetric link.
    for fid, win in winners.items():
        donors = game._factions_sharing_with(fid)
        if not donors:
            continue
        town = win[0]  # required location where applicable
        for partner in [*sorted(donors), 'liberals']:
            assert partner in winners
            yield flow(f'shared.{fid}.{partner}', f'{fid} 差{town}；由{partner}持有',
                       [(fid, win[1:]), (partner, [town]), red], 'P1' if partner in donors else None)

    tw = ('taiwan_green', [])
    liberal = ('liberals', [])
    yield flow('red_army.default_survival.short', '第19輪無人達標', [liberal, red], turn=19, co=[])
    yield flow('red_army.default_survival.exact', '第20輪無人達標', [liberal, red], RED, turn=20, co=[])
    yield flow('red_army.default_survival.absent', '異常盤面：無紅軍席位', [liberal, tw], turn=20, co=[])
    suppressed = (RED, taiwan[:14])
    for variant, detail, orgs, opponent, winner in [
        ('exact', '14城', taiwan[:14], tw, RED),
        ('short', '13城', taiwan[:13], tw, None),
        ('blue', '藍線在場、14城', taiwan[:14], ('taiwan_blue', []), RED),
        ('absent', '無臺灣陣營、14城', taiwan[:14], liberal, None),
        ('wrong-scope', '13城＋北京', taiwan[:13] + ['北京'], tw, None),
        ('stack', '同城14個', {taiwan[0]: 14}, tw, None),
        ('over', '15城', taiwan[-15:], tw, RED),
    ]:
        yield flow(f'red_army.taiwan_override.{variant}', f'紅軍臺灣壓制：{detail}',
                   [opponent, (RED, orgs)], winner, co=[])

    legal = [t for t in inside if game.can_faction_develop_in_town('taiwan_green', t)][:14]
    assert len(legal) == 14
    green = ('taiwan_green', legal)
    beijing = (RED, ['北京'])
    yield flow('wrap.holds', '綠線達標，紅軍未瓦解', [green, beijing], 'P1')
    yield flow('wrap.invalidated', '綠線達標，紅軍末手瓦解', [green, beijing], dissolve=legal[-1])
    yield flow('wrap.invalidated-20', '末手瓦解後改判紅軍存活', [green, beijing], RED,
               turn=20, dissolve=legal[-1], co=[])
    yield flow('wrap.kazakh', 'kazakh 19含阿勒泰、塔城、伊寧優先於存活',
               [('kazakh', winners['kazakh']), red], 'P1', turn=20)
    yield flow('wrap.red-first', '紅軍首席，仍由達標者優先於存活',
               [red, ('kazakh', winners['kazakh'])], 'P2', turn=20)
    yield flow('tie.override-first', '臺灣壓制與綠線同達標，紅軍首席', [suppressed, green], RED, co=[])
    yield flow('tie.override-last', '臺灣壓制與綠線同達標，紅軍末席', [green, suppressed], 'P1', co=[])

    a = ('liberals', inside[:14])
    b = ('minyun', inside[14:28])
    c = ('hui', inside[28:42])
    yield flow('tie.two', '兩人達標，P3先行但P1優先', [a, red, b], 'P1', co=['P3'])
    yield flow('tie.three', '第20輪三人達標，共同勝者按座次', [red, c, b, a], 'P2',
               turn=20, co=['P3', 'P4'])
    # Missing required sites do not discount co-winner progress (miao needs 9).
    for n in (5, 6, 7, 9):
        yield flow(f'co.required-{n}', f'miao 缺必含地點，進度{n}/9',
                   [a, ('miao', outside[:n]), red], 'P1', co=['P2'] if n >= 6 else [])
    yield flow('co.rounded', '兩席進度9/14、10/14',
               [a, ('hui', inside[14:23]), ('minyun', inside[23:33]), red], 'P1', co=['P3'])
    yield flow('co.red', '第20輪存活不分享勝利，對手13/14',
               [('liberals', inside[:13]), red], RED, co=[], turn=20)
    yield flow('co.over', '超額達標，第二席15/14', [a, ('hui', inside[14:29]), red], 'P1', co=['P2'])
    yield flow('co.shared', '香港透過粵、澳門各一處達標；共用不得遞移',
               [('hong_kong', inside[:12]), ('yue', inside[12:13]), ('aomen', inside[13:14]), red],
               'P1', co=['P2', 'P3'])
    yield flow('shared.asymmetric', '滇未與綠線共用，綠線持有昆明',
               [('dian', winners['dian'][1:]), ('taiwan_green', ['昆明']), red])
    yield flow('shared.duplicate', '綠線13處，客家同城疊放不補足',
               [('taiwan_green', inside[:13]), ('hakka', inside[:1]), red])
    yield flow('shared.dissolve', '綠線共用客家第14處，紅軍末手瓦解共用點',
               [('taiwan_green', inside[:13]), ('hakka', inside[13:14]), red], dissolve=inside[13])

    if not port:
        return

    # Red sits second but acts last. P1 and P3 count the same physical town;
    # dissolve it through P1, not through its owner P3.
    church = ('underground_church', ['天津'])
    pool = [t for t in legal if t != '天津'][:13]
    solo = ('liberals', [t for t in inside if t != '天津' and t not in pool
                         and game.can_faction_develop_in_town('liberals', t)][:14])
    for count in (14, 10):
        shared = ('taiwan_green', pool[:count - 1])
        seats = [shared, beijing, church, solo]
        yield flow(f'co.shared-{count}-hold', f'第20輪綠線與地下教會共計{count}/14，自由派14/14',
                   seats, 'P1' if count == 14 else 'P4', turn=20,
                   co=['P3', 'P4'] if count == 14 else ['P1', 'P3'])
        yield flow(f'co.shared-{count}-hit', f'第20輪透過綠線瓦解地下教會天津，兩席同降至{count - 1}/14',
                   seats, 'P4', turn=20, dissolve='天津', co=['P1', 'P3'] if count == 14 else [])
    for hit in (False, True):
        yield flow('co.exact-20-' + ('hit' if hit else 'hold'), '第20輪苗族缺必含點，6/9 正好共同勝利門檻',
                   [('miao', ['天津', *outside[:5]]), solo, beijing], 'P2', turn=20,
                   dissolve='天津' if hit else None, co=[] if hit else ['P1'])
