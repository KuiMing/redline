# 本機版 HTTP 與 WebSocket 契約

基準：`83ed2f6` 的 `server/lobby_routes.py`、`server/main.py`、`server/map_data_routes.py`。呼叫端為 `static/app.js`、`static/leaflet_game_map_logic.js`、`mcp_server/redline_client.py`。以下是程式與測試對照，不是執行結果。路徑相對於儲存庫根目錄；範例的房號、席位、裝置與憑證皆為代號。

## 實作與測試入口

| 契約 | TypeScript 實作 | 測試範圍 |
|---|---|---|
| 本機 HTTP、靜態檔、WS 握手 | `apps/local/main.ts` → `apps/local/server.ts`；`apps/local/backend.ts` 分派資料路由、大廳與對局 | `apps/local/server.test.ts` 用替身隔離傳輸層；`tests/e2e/game.test.ts` 對接 Node 入口 |
| 大廳與身分 | `packages/room/lobby.ts` 的 `LobbyService` | `packages/room/lobby.test.ts`：設定、重試、滿桌、權限、恢復與開局 |
| 陣營與卡牌 | `packages/room/presentation.ts` 的 `buildPresentation` | `packages/room/presentation.test.ts`：年代、能力、家族、基地與 CSV 印刷變體 |
| WS 格式與規則 | `packages/protocol/index.ts` 的 `parseAction` → `packages/engine/dispatch.ts` 的 `apply` | `packages/protocol/index.test.ts`：欄位及界限；`packages/engine/dispatch.test.ts`：回合、選擇 ID、參數與錯誤 |
| 分席畫面與重連 | `packages/room/session.ts` 的 `Session.connect` → `packages/engine/game.ts` 的 `project(playerId)` | `tests/e2e/game.test.ts`：瀏覽器、地圖第二條連線、mock Bridge；`tests/e2e/mcp_client.py`：MCP 出牌、斷線與續玩 |

## HTTP

本機只監聽 `127.0.0.1`。`Host` 須是 `127.0.0.1` 或 `localhost` 搭配實際埠；有 `Origin` 時須同源，否則 HTTP 與 WS 升級皆拒絕（403）。POST 空本文視為 `{}`，非 JSON 物件回 400，超過 64 KiB 回 413。大廳業務錯誤用 HTTP 200 的 `{"error":"Game not found"}` 等物件表示，不能只檢查狀態碼。

| GET | 回應與對照 |
|---|---|
| `/`、`/static/*`、`/map-test`、`/new-game` | `static/index.html`、靜態資產、`static/map_test.html`、303 至 `/?new_game=1`。Node 回傳首頁與地圖頁時將 Leaflet 1.9.4 的 CDN 路徑改為本機 `/leaflet/`。一般入口不提供 `/test/*`。 |
| `/server-info` | 例：`{"base_url":"http://127.0.0.1:8100","lan_ip":"127.0.0.1","port":8100}`。本機不採用代理標頭或探索區網 IP。 |
| `/map-data`、`/map-geo-coordinates`、`/town-coordinates` | 依序為 `data/map.json`、`data/map_geo_coordinates.v1.json`、`data/town_coordinates.v1.json` 原始 JSON。`static/map_data_loader.js` 用前兩項；地圖測試頁用第一、三項。E2E 比對前兩項城鎮鍵。 |
| `/factions`、`/card-presentation` | `categories[]` 的 `options[]` 含 `base_options`、`base_resolved`；`cards` 以牌名為鍵，奧援保留 `support_variants`。 |
| `/lobby/{game_id}` | `players` 為依加入順序排列的 `[[player_id,name],…]`，另有 `host_id`、`count`、`factions`、`bases`、`ready`、`started`、`required_faction_by_player` 及四項建房設定。不含憑證、裝置 ID 或虛擬 AI 席。 |

下表「本席」代表 `game_id`、`player_id`、`resume_token`；「房主」須以 `host_id` 作為 `player_id`，並使用房主的 token。`device_id` 不能授權選陣營、準備或房主操作。

| POST | 輸入 → 成功；常見拒絕 |
|---|---|
| `/create` | 可傳 `name`、`device_id`、`create_request_id` 及設定 → `game_id`、`host_id`、`resume_token`。預設 `ai_red_army:false`、`market_mode:"sample_53"`、`control_mode:"computer"`、`joycon_count:null`。`joycon` 模式須 1–4 支，AI 開啟時至多 3 支。 |
| `/join` | `game_id`、非空 `name` → `player_id`、`resume_token`、`resumed:false`；新席超額回 `Room full`。帶既有 `player_id` 並以原裝置或 token 驗證，開局前可改名且保留選擇與準備狀態。TypeScript 版若收到不存在的 `player_id`，回 `Player not found in lobby`，不會自動新增席位。 |
| `/resume` | `game_id`、`player_id` 加正確 token 或原本非空 `device_id` → `success`、`game_id`、`player_id`、`name`、`resume_token`、`started`、`faction_id`、`base`。限同一程序仍存在的房間。 |
| `/choose-faction` | 本席＋`faction_id`、選填 `base_name` → `success`、`factions`、`bases`，重設本席準備。主陣營不可重複；基地須是展開後的可選城鎮且未占用，否則 `Invalid base option` 或 `Base already taken`。 |
| `/ready` | 本席＋`ready` → `success`、全席 `ready`；未選陣營回 `Choose faction before ready`，錯誤憑證回 `Invalid player credentials`。 |
| `/market-mode`、`/ai-red-army` | 房主＋`market_mode`（`sample_53` 或 `all_cards`）或 `enabled`（布林）→ `success` 及 `market_mode` 或 `ai_red_army`。開局後回 `Game already started`。 |
| `/start` | 房主 → `{"success":true,"market_mode":"sample_53","ai_red_army":false}`；重複啟動回 `{"success":true,"reused":true}`。非房主回 `Only host can start`；冒用房主 ID 回 `Host authentication failed`。 |

開局後席位固定：可用 `/resume` 或已驗證的 `/join` 恢復原席，但不再改名。新增席位、變更陣營或準備狀態會回 `Game already started`。

開局採用已儲存的難度。共 2–4 席，真人皆須選陣營並準備，紅軍恰好一席。四名真人尚無紅軍時，第四席只能選紅軍。AI 啟用時最多三名真人，真人不可選紅軍；開局才在末尾加入 `ai-red-army-{game_id}`，不發憑證。

### 遺失回應時如何重試

1. **建房**：例 `{"name":"P1","device_id":"D","create_request_id":"retry-browser-00001"}`。請用隨機且不公開的 16–200 字元 ID。同一程序內保留 15 分鐘、至多 512 筆；仍在快取時，相同 ID、去除首尾空白後的名稱與裝置、相同設定回原房及原憑證。變更輸入回 `{"error":"Create request payload conflict"}`。MCP 可只傳 `{"name":"Host"}`，不去重。
2. **同機輪流（hotseat）加入**：若 `POST /join` 的 `{"game_id":"G","name":"P2","device_id":"D"}` 已建席但回應遺失，`static/hotseat_ui.js` 重新讀取 `/lobby/G`。`static/hotseat_core.js` 的 `orphanSeatId` 找出名稱為 P2 且本機尚未保存的席位，例如 `p2`。
3. 重送 `{"game_id":"G","name":"P2","player_id":"p2","device_id":"D"}` → `{"player_id":"p2","resume_token":"T2","resumed":true}`。先驗證舊席再檢查容量，滿桌也能恢復；同裝置可有多席，不能單靠裝置去重。只有公開 ID、沒有原裝置或正確 token 時回 `{"error":"Resume authentication failed"}`。`lobby.test.ts` 涵蓋服務層；Python 的斷線情境見 `scripts/tests/test_start_flow_browser.py`，不等於 Node 瀏覽器斷線測試。

## WebSocket

`/ws/{game_id}/{player_id}` 使用第一個 `Sec-WebSocket-Protocol` 值傳 `resume_token`，不是 URL 參數。瀏覽器用 `new WebSocket(url, resumeToken)`，MCP 用 `subprotocols=[session.resume_token]`。未開局、未知席位、AI 席或驗證失敗時只回 `{"error":"Resume authentication failed"}` 並以 1008 關閉，不傳畫面。主頁、地圖與 MCP 可同席並存；關閉一條不可移除其他連線。

首包與成功廣播皆為各席的 JSON 畫面，不是共用快照。欄位包括 `turn`、`game_phase`、`turn_phase`、`current_player`（名稱）、`players`、`map`、`pending_choice`、`action_log`、`winner`。他人手牌顯示 `未知手牌`，非當事人看不到待決選項與 ID。`era_notification.runtime_effects` 的抽牌結果也依席位遮蔽：本人可見牌名，其他席每張只見 `未知手牌`。重連時適用相同規則。結算畫面保留 `winner`（名稱或 `red_army`），並用 `winner_player_id` 識別實際勝者；不可用同名玩家的排序猜測。`state(null)`／回放的 `__public__` 可見全部手牌，禁止廣播。

`Session.broadcast` 遞增 `revision`。沒有待決選擇時才可附 `last_action_result`；其他席只收允許公開的欄位或省略該欄。非法操作只向發送者回原席畫面並附 `error`（如 `Invalid action`、`Not your turn`），不遞增 `revision`。MCP 以是否含 `turn` 區分畫面與拒絕；斷線後先取新畫面，不盲目重送。

每則訊息為一個含 `action` 的 JSON 文字物件；操作者由連線決定，不接受另傳 `player_id`。二進位、非物件或無法解析、超過 64 KiB 分別以 1003、1007、1009 關閉。

| `action` | 其他欄位及範例 |
|---|---|
| `advance`、`use_topdeck_right` | 無。例 `{"action":"advance"}`。 |
| `set_base`、`relocate_base`、`keep_hong_kong_base` | 前兩者傳 `town`；`set_base` 可加 `label`，保留香港基地不帶參數。 |
| `play_card`、`buy_card`、`buy_cards` | `{"action":"play_card","index":0,"mode":"resource"}`；亦可用 `action` 模式，指定 `target_player_id` 或 `target_player_ids`，不可並用。購買用 `index` 或批次 `indices`，均從 0 起算。 |
| `build`、`move`、`dissolve` | 建立只傳 `town`；移動例 `{"action":"move","from":"北京","to":"天津","mode":"rail"}`，預設 `road`；瓦解傳 `town`、`defender`（席位 ID 或名稱）。 |
| `faction_action` | `name`，依能力另傳 `target_player_id` 或 `guess`（`odd`／`even`）。 |
| `resolve_choice`、`cancel_choice` | 皆須最新 `choice_id`。解決用 `index`（單值或陣列）或 `target_player_ids`；借牌可同傳單一索引與目標。地圖若在選待決目標，送 `{"action":"resolve_choice","choice_id":"C","index":0}`，不是額外建立或瓦解。舊 ID 回 `Stale pending choice`。 |
| `ai_public_hold`、`ack_ai_red_army` | 前者傳布林 `enabled`，後者不帶參數。由房間處理公開等待與確認。最後一條要求等待的連線斷開即解除等待。 |

地圖卡牌按出牌順序結算。前一個選擇完成後，伺服器會依最新地圖重新計算下一張牌的合法目標。連續建設期間若移動組織，請以最新畫面的城鎮清單及 `choice_id` 為準，不可沿用舊索引。過期 ID 回覆 `Stale pending choice`。AI 回答 `multi_card_choice` 時取 `min_count` 張；若未指定或為 `null`，則取 `count` 張。明確指定 `min_count: 0` 時可不選牌。

`Session` 以 `choice_id` 對應反應期限：10 秒未答視為不取消（索引 0）。AI 依 `packages/ai/index.ts` 選動作，每次成功廣播後至少等 3 秒才進行下一次 AI 決策，公開確認最多等 10 秒。策略只能使用紅軍可見資訊。AI 紅軍的手牌投影會列出可用的目標席位 ID，依公開盤面和手牌張數判定射程及代價，不使用其他玩家的牌名。只可被動反應或沒有目標時改用資源模式。國安部只列出付得起代價的目標。反取消消耗最後一張牌而無合法目標時，照常結算反應與行動次數，不瓦解棋子。若舊版空手待選仍有合法目標，AI 用原索引回答；否則用原 ID 正式取消。沒有 ID 不派送。連續推進未改變回合或階段且無待選時，停止重試；策略拋錯則保留反應期限，等待狀態改變。`packages/ai/index.test.ts` 檢查候選與目標，不是計時測試。

格式檢查不代表動作合法。`dispatch.test.ts` 區分待決當事人跨回合回答與取消；`tests/e2e/game.test.ts` 的地圖案例檢查第二條連線和換手，不操作外部圖磚。原始索引見 [Python 測試對照](python-tests.md)，逐項證據見[遊戲移植報告](../typescript-port/report.md)。
