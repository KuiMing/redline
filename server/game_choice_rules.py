"""Pure pending_choice classification (reads a choice dict only, no Game
mutation or state access).
"""

# 強制棄牌：`cards` 是被指定玩家（choice 擁有者）自己的手牌，牌名只能投影給擁有者。
# 提示與來源只含公開資訊（卡名／時代名、張數），其他玩家仍可看到。
PRIVATE_FORCED_DISCARD_CHOICE_KEYS = frozenset({
    'armed_target_discard',             # 武裝者／武裝小隊／武裝集團
    'bait_exhaustion_target_discard',   # 誘導虛耗
    'tianfang_support_target_discard',  # 天方奧援
    'era_bonus_discard_on_red_card',    # 時代加成：紅軍打出指定卡牌後，對手棄牌
})


def choice_is_card_map_interaction(choice):
    if not isinstance(choice, dict):
        return False
    if choice.get('choice_key') == 'card_build_organization':
        return True
    context = choice.get('context') if isinstance(choice.get('context'), dict) else {}
    effect_type = context.get('effect_type')
    return bool(
        choice.get('choice_key') == 'intel_network_dissolve_target'
        or (
            choice.get('choice_key') == 'support_interaction'
            and choice.get('step') == 'town'
            and effect_type in {
                'interactive_build_anywhere_inner',
                'interactive_build_near_inner',
            }
        )
        or (
            choice.get('choice_key') in {'support_interaction', 'card_dissolve_interaction'}
            and choice.get('step') == 'target'
            and effect_type in {
                'interactive_dissolve_many_near',
                'interactive_dissolve_and_build',
                'interactive_dissolve_self_and_enemy',
            }
        )
    )
