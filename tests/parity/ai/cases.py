"""Shared Red Army projections. These exercise policy, not engine legality."""


def opponent(pid, progress, total):
    return {"id": pid, "name": pid.upper(), "condition_progress": progress,
            "organization_counts": {"total": total}}


def view(hand=(), *, rivals=None, legality=None, **fields):
    red = {"id": "red", "name": "Red", "faction": "red_army", "base": "北京", "hand": list(hand)}
    if legality is not None:
        red["hand_action_legality"] = legality
    if rivals is None:
        rivals = [opponent("a", 0.49, 9), opponent("b", 0.5, 1), opponent("c", 0.5, 2)]
    return {
        "players": [red, *rivals], "game_phase": "main", "turn_phase": "action",
        "current_player": "Red", "red_army_action_count": 0, "red_army_action_limit": len(rivals),
        "red_army_state_security_targets": [], **fields,
    }


def pending(kind, **fields):
    return {"choice_id": "ch1", "player_id": "red", "type": kind, **fields}


def projections():
    yield "mixed", "混合手牌、合法瓦解、購買與陣營能力", view(
        ["組織經驗丙", "派遣間諜", "合作談判", "追隨者", "走漏風聲"],
        legality=[None] * 4 + [{"playable": False}],
        red_army_state_security_targets=[{"player_id": "a", "town": "天津"}],
        purchase_area=["分神", "內鬥", "印度奧援", "思想家", "宣傳家", "資助者"],
        purchase_area_affordable=[True, True, True, False, True],
    )
    yield "modes", "無效果、未知手牌、禁止行動、奧援與未列合法性", view(
        ["樂捐者", "未知手牌", "派遣間諜", "紅軍奧援", "合作談判"],
        legality=[None, None, {"playable": False}], red_army_action_count=3,
    )
    yield "required-targets", "指定對手：進度優先，再比組織數", view(
        ["合作談判", "武裝者", "武裝小隊", "武裝集團"], red_army_action_count=3)
    yield "optional-targets", "可選目標與政工部：同威脅按席次", view(
        ["走漏風聲", "派遣間諜", "內應間諜"], rivals=[opponent("b", 0.3, 4), opponent("a", 0.3, 4)])
    for total in (0, 1):
        yield f"dissolve-{total}", f"對手組織={total}：瓦解與建立排序", view(
            ["組織經驗丙", "派遣間諜"], rivals=[opponent("a", 0.1, total)], red_army_action_count=1)
    for progress in (0.49, 0.5):
        state = view(["組織經驗丙"], rivals=[opponent("a", progress, 2)], purchase_area=["思想家"])
        del state["red_army_state_security_targets"]
        yield f"security-{int(progress*100)}", f"國安部未投影目標，進度={progress}", state
    yield "security-empty", "進度達標但國安部無合法目標", view(["組織經驗丙"])
    yield "security-restricted", "進度最高者不在國安部目標內", view(
        red_army_state_security_targets=[{"player_id": "a"}, {"player_id": "b"}])
    yield "security-tie", "國安部同威脅按目標順序，不按席次", view(
        rivals=[opponent("a", 0.4, 2), opponent("b", 0.4, 2)],
        red_army_state_security_targets=[{"player_id": "b"}, {"player_id": "a"}])
    yield "remaining", "曾用陣營能力，紅軍尚有一次額度", view(faction_action_used=True, red_army_action_count=2)
    yield "limit", "額度耗盡且無其他行動", view(red_army_action_count=3)
    yield "moves", "同分按原順序，重複路徑去重，不同方式保留", view(
        ["追隨者", "樂捐者"], pending_topdeck_uses=1,
        map={"legal_organization_moves": {"北京": {
            "road": [{"town": "天津", "cost": 1}] * 2,
            "rail": [{"town": "天津", "cost": 2}, {"town": "武漢", "cost": 5}],
        }, "上海": {"road": [{"town": "南京", "cost": 1}]}}},
    )
    yield "market", "排除分神、內鬥、印度奧援及買不起的牌；保留槽位", view(
        purchase_area=["分神", "樂捐者", "內鬥", "印度奧援", "資助者", "資助者"],
        purchase_area_affordable=[True, False, True, True, True], red_army_action_count=3)
    for count in range(5):
        yield f"purchased-{count}", f"本回合已購 {count} 張，購買邊際效益與結束排序", view(
            ["追隨者"], purchased_cards_this_turn_count=count, purchase_area=["思想家"],
            pending_topdeck_uses=1, red_army_state_security_targets=[{"player_id": "a"}])
    yield "topdeck-no-right", "可置頂牌存在但無權利", view(topdeck_candidates_count=2, red_army_action_count=3)
    yield "topdeck-no-card", "有置頂權但暫無候選牌", view(
        topdeck_candidates_count=0, pending_topdeck_uses=1, red_army_action_count=3)

    targets = [{"id": "b"}, {"player_id": "a"}, {"player_id": "c"}]
    choices = {
        "target": pending("target_choice", targets=targets),
        "target-tie": pending("target_choice", targets=[{"id": "b"}, {"id": "b"}, {"id": "a"}]),
        "target-unknown": pending("target_choice", targets=[{"id": "unknown"}, {"id": "a"}]),
        "multi-target": pending("target_choice", targets=targets, multi_select=True, min_count=1, count=2),
        "town": pending("town_choice", towns=[{"town": "天津"}, {"town": "北京"}], cancellable=True),
        "option": pending("option_choice", options=["保留", "棄置"]),
        "card": pending("card_choice", cards=["樂捐者", "追隨者"]),
        "reaction": pending("reaction_choice", options=["不取消", "取消"]),
        "support": pending("support_flow_choice", options=["甲", "乙"]),
    }
    for key, choice in choices.items():
        yield f"choice-{key}", f"非本回合收到 {key} 選擇", view(current_player="A", pending_choice=choice)
    for key, extra in [("fixed", {"min_count": None}), ("omitted", {}),
                       ("optional", {"min_count": 0}), ("range", {"min_count": 1})]:
        choice = pending("multi_card_choice", cards=["樂捐者", "追隨者", "資助者"], count=2, **extra)
        yield f"choice-{key}", f"多選手牌 count=2，min_count={extra.get('min_count', '缺省')}", view(pending_choice=choice)

    own = pending("reaction_choice", options=["不取消", "取消"])
    yield "other-choice", "別人待選優先於紅軍回合", view(pending_choice={**own, "player_id": "a"})
    yield "missing-choice-id", "邊界：待選缺少 choice_id", view(pending_choice={**own, "choice_id": None})
    yield "finished", "遊戲結束仍有待選", view(game_phase="finished", winner="Red", pending_choice=own)
    yield "winner", "邊界：已有 winner，尚未標記 finished", view(winner="A", pending_choice=own)
    yield "event", "事件階段僅推進", view(["合作談判"], turn_phase="event")
    yield "other-turn", "另一席的回合", view(current_player="A")
    yield "missing-seat", "找不到紅軍席位", view(players=[])
    yield "base-wait", "等待他人選基地", view(game_phase="base_selection", pending_base_choices={})
    bases = view(game_phase="base_selection", pending_base_choices={"red": {"resolved": {"北京": ["北京"]}}})
    bases["players"][0]["base"] = None
    yield "base-select", "合成投影：紅軍待選北京", bases
    yield "hk-wait", "香港待遷移，current_player 仍為紅軍", view(
        rivals=[{"id": "a", "name": "A", "faction": "hong_kong"}],
        hk_free_base_relocation=True, hk_base_relocation_player_id="a", red_army_action_count=1)
    twins = [{"id": "a", "name": "Red"}]
    for key, extra in [("legacy", {}), ("own", {"current_player_id": "red"}), ("other", {"current_player_id": "a"})]:
        yield f"twins-{key}", f"同名玩家，回合 ID={key}", view(rivals=twins, turn_phase="event", **extra)
