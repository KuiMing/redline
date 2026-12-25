# 直接依賴 Python 伺服器的測試

基準 `83ed2f6`：`scripts/tests/test_*.py` 共 **194 檔**。以 Python `ast.walk` 檢查 `Import` 與 `ImportFrom`，模組為 `server` 或以 `server.` 開頭者共 **142 檔**。函式內匯入也算。其餘 52 檔不列入，例如只在字串中匯入、間接匯入或透過 HTTP 呼叫的測試。以下按主要行為每檔列一次，不是測試執行結果。

- **移植（15）**：有針對同一行為的 TypeScript 測試。
- **整合取代（20）**：改用回放或端對端測試檢查可觀察結果，不代表逐條斷言等價。
- **保留（107）**：仍以 Python 為該情境的對照，含僅供舊版使用的測試路由。所有 Python 原檔均保留。

**E2E** 指 `tests/e2e/game.test.ts`（含 `tests/e2e/mcp_client.py`）與 `tests/e2e/reaction.test.ts`。**回放**指 `tests/replay/scenarios.ts` 的四組情境，由 `tests/replay/replay.test.ts` 與 `tests/replay/restore.test.ts` 對照既有 185 個檢查點。回放會移除 `choice_id`，不能證明舊 ID 失效或連線隱私。HTTP、WS 及同機補席流程見[契約對照](contracts.md)。

## 大廳與通訊（17）

| 處理與行為 | 對應範圍與缺口 | Python 檔名 |
|---|---|---|
| 移植：房主設定、憑證、恢復、紅軍人數限制 | `packages/room/lobby.test.ts`；同機多席與遺失回應另見[契約](contracts.md)。 | `test_ai_red_army_toggle.py`、`test_game_session_resume.py`、`test_host_only_game_difficulty.py`、`test_lobby_player_auth.py`、`test_red_army_lobby_requirement.py`、`test_start_flow_room_settings.py` |
| 移植：陣營、年代與卡牌顯示 | `packages/room/presentation.test.ts`；不比對 Python 模組再匯出。 | `test_card_presentation_catalog.py`、`test_faction_picker_era_stage.py`、`test_faction_presentation_module.py` |
| 移植：主機資訊 | `apps/local/server.test.ts`；本機不採用代理標頭或探索區網 IP。 | `test_server_info.py` |
| 整合取代：開局陣營與先後手 | `packages/room/lobby.test.ts` ＋ E2E；未逐一固定首張自動事件、紅軍每種座次及延後選基地。 | `test_lobby_faction_assignment_race.py`、`test_lobby_start_seat_order.py` |
| 整合取代：地圖資料與同席連線 | `apps/local/server.test.ts` ＋ E2E；比對城鎮鍵與第二條連線，不代表所有座標值或 Leaflet 重連。 | `test_map_data_routes.py`、`test_map_socket_resilience.py` |
| 移植：事件階段的紅軍能力與拒絕原因 | `packages/engine/dispatch.test.ts` 檢查時機及錯誤轉換，不含按鈕版面。 | `test_red_army_ability_timing_ws.py`、`test_ws_action_error_surfacing.py` |
| 移植：企業人脈 | `packages/room/session.test.ts` 比對 `last_action_result`、移動次數與其他席位的畫面。 | `test_business_network_ws_result.py` |

## 引擎與回放（57）

| 處理與行為 | 對應範圍與缺口 | Python 檔名 |
|---|---|---|
| 整合取代：開局、出牌與批次購買 | 回放 `2p`、`faction_abilities`；未窮舉交易失敗與每種費用。 | `test_batch_purchase.py`、`test_game_base_setup.py`、`test_game_card_rules.py`、`test_game_market_cost_rules.py`、`test_game_market_transactions.py` |
| 整合取代：陣營與主動能力 | 回放 `faction_abilities`、`generic_activated_abilities`、`red_army_actions` 的固定組合。 | `test_faction_ability_trigger_paths.py`、`test_game_faction_ability_triggers.py`、`test_game_faction_rules.py`、`test_game_generic_activated_ability_triggers.py`、`test_game_red_army_action_triggers.py` |
| 整合取代：席位畫面、日誌與輪末結算 | 回放 ＋ E2E；第 20 輪紅軍存活不等於所有勝利優先序或日誌隱私分支。 | `test_game_log_rules.py`、`test_game_state_projection_helpers.py`、`test_victory_round_wrap.py` |
| 保留：目錄、區域與路網 | 顯示資料和回放不能代替逐檔、逐城與鐵路邊界比對。 | `test_board_towns_retirement.py`、`test_game_catalog.py`、`test_game_map_rules.py`、`test_map_authoritative_regions.py`、`test_map_data_single_source.py`、`test_rail_route_edges.py` |
| 保留：基地、組織與移動限制 | 待補瓦解、建立佇列、區域限制、香港遷移與行動者。 | `test_base_dissolve_rules.py`、`test_build_entitlement_queue.py`、`test_game_build_eligibility_rules.py`、`test_game_organization_scope_rules.py`、`test_hong_kong_base_relocation.py`、`test_hong_kong_base_relocation_actor_state.py` |
| 保留：卡牌與指定目標 | 待補個別效果、文案與複合情境。 | `test_action_card_regressions.py`、`test_current_playtest_batch.py`、`test_divide_targets.py`、`test_negotiation_targeting.py`、`test_nonviolence_wording.py`、`test_red_army_empty_ability_feedback.py` |
| 保留：奧援 | 待補主導權、目標、觸發點及事件進度。 | `test_game_support_rules.py`、`test_game_support_target_rules.py`、`test_support_card_hook_audit.py`、`test_support_card_region_leadership.py`、`test_support_event_progress.py` |
| 保留：待決選擇、取消、反應與隱私 | `packages/engine/dispatch.test.ts` 有舊 ID 案例，仍須分別檢查反應鏈、取消復原及其他席可見資料。 | `test_dissolve_target_cancel.py`、`test_draw_log_privacy.py`、`test_game_choice_rules.py`、`test_intel_network_cancel_reaction_proof.py`、`test_intel_network_recipient_choice.py`、`test_pending_choice_board_action_guards.py`、`test_reaction_timeout_and_privacy.py`、`test_reaction_trigger_paths_projection.py` |
| 保留：年代與勝利 | 待補各陣營範圍、門檻及生命週期。 | `test_all_era_trigger_scopes.py`、`test_all_victory_scopes.py`、`test_era_lifecycle.py`、`test_era_trigger.py`、`test_game_era_rules.py`、`test_inside_wall_era_and_status.py` |
| 保留：事件 | 待補每位玩家的進度、多人結算、顯示與跨輪觸發。 | `test_event_cycle_boundary.py`、`test_event_multiplayer_outcomes.py`、`test_event_per_player_outcomes.py`、`test_game_event_display.py`、`test_game_event_effect_triggers.py`、`test_game_event_triggers.py`、`test_national_people_congress_all_players.py` |

## 紅軍 AI 與同機輪流（8）

| 處理與行為 | 對應範圍與缺口 | Python 檔名 |
|---|---|---|
| 移植：候選、目標及決策 | `packages/ai/index.test.ts`：候選排序、指定目標、他人待決與停止決策。 | `test_red_army_ai_strategy.py`、`test_red_army_policy_state_machine.py` |
| 整合取代：完整策略入口、AI 行動及公開資訊 | E2E 觀察換手、公開進度與手牌遮罩，不涵蓋所有非法提交、排程及報告欄位。 | `test_ai_red_army_public_report.py`、`test_red_army_ai_lifecycle.py`、`test_red_army_policy_entry_point.py` |
| 保留：公開確認與勝後操控 | 一般 mock Bridge 換席不涵蓋同一連線確認、跨席手把確認或重開局控制權。 | `test_ai_ack_same_socket.py`、`test_hotseat_ai_ack_joycon_browser.py`、`test_victory_restart_p1_control_browser.py` |

## Python 測試路由（60）

這 60 檔檢查 FastAPI 的測試場景建置、註冊或回傳資料，全部**保留**。本機版不移植 `/test/*`；E2E 只檢查 `/test/setup-victory-proof` 不可用，不取代各場景的遊戲規則斷言。

| 行為 | Python 檔名 |
|---|---|
| 大廳、手牌、牌庫與隱私 | `test_card_scenario_test_route.py`、`test_discard_reshuffle_test_route.py`、`test_discard_topdeck_choice_test_route.py`、`test_draw_privacy_test_route.py`、`test_end_turn_topdeck_test_route.py`、`test_force_base_selection_test_route.py`、`test_hand_preview_test_route.py`、`test_peer_choice_notice_test_route.py`、`test_purchase_deck_ui_test_route.py`、`test_set_hand_test_route.py`、`test_trash_choice_ui_test_route.py` |
| 地圖、建立、移動與瓦解 | `test_build_queue_test_route.py`、`test_build_view_persistence_test_route.py`、`test_business_network_transport_test_route.py`、`test_destroyed_red_base_marker_test_route.py`、`test_enemy_occupancy_test_route.py`、`test_hong_kong_safehouse_test_route.py`、`test_inside_wall_test_route.py`、`test_move_confirmation_test_route.py`、`test_pending_choice_board_guard_test_route.py`、`test_safehouse_range_test_route.py`、`test_scope_audit_test_route.py`、`test_shared_dissolve_test_route.py` |
| 卡牌、待決選擇與反應 | `test_bait_exhaustion_ui_test_route.py`、`test_ccdi_choice_test_route.py`、`test_expand_results_test_route.py`、`test_intel_network_reaction_test_routes.py`、`test_intel_network_test_route.py`、`test_negotiation_test_route.py`、`test_planning_lobby_ui_test_route.py`、`test_press_advantage_test_route.py`、`test_recruit_talent_test_route.py`、`test_remove_to_purchase_test_route.py`、`test_show_strength_choice_test_route.py`、`test_spy_test_route.py`、`test_underground_party_test_route.py` |
| 陣營與奧援 | `test_faction_action_used_test_route.py`、`test_hu_taiwan_shared_test_route.py`、`test_india_support_purchase_test_route.py`、`test_red_army_abilities_test_route.py`、`test_red_support_test_route.py`、`test_support_card_play_test_route.py`、`test_support_test_route.py`、`test_taiwan_support_test_route.py` |
| 年代與事件、勝利 | `test_belt_road_red_turn_test_route.py`、`test_elite_defection_discard_test_route.py`、`test_elite_defection_event_test_route.py`、`test_era_event_layout_test_route.py`、`test_era_notification_test_route.py`、`test_era_restrict_ignore_distance_test_route.py`、`test_event_card_test_route.py`、`test_hong_kong_era_red_discard_test_route.py`、`test_manchuria_era_reorder_test_route.py`、`test_npc_inner_build_test_route.py`、`test_npc_red_dissolve_test_route.py`、`test_tibet_era_red_build_test_route.py`、`test_trade_war_event_test_route.py`、`test_urumqi_event_test_route.py`、`test_uyghur_era_red_dissolve_test_route.py`、`test_victory_test_route.py` |
