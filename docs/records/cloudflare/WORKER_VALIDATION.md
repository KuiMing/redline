# Redline Worker：本機驗收與回復

**只驗證本機。** 2026-12-24，以 Phase A `3fc0e3a` 為對照，使用 macOS arm64、Node.js 26.15.1、pnpm 10.34.10、Wrangler 4.177.0、Miniflare 5.20261217.1、workerd 1.20261217.1。沒有建立遠端資源、部署、變更 DNS 或驗證實體手把。這不是正式環境的可用性或帳單證明。

## 重現

在根目錄使用 Node.js ≥22.19 與 [README](../../../README.md#cloudflare-worker-本機預覽) 所列工具。Python 只用於原版回放與獨立 MCP Client。

```bash
pnpm install --frozen-lockfile
uv sync --frozen
pnpm exec playwright install chromium
pnpm typecheck
pnpm test
pnpm test:replay
pnpm test:room
uv run --frozen python -m pytest -q scripts/tests/test_game_replay_regression.py
pnpm test:worker
pnpm test:e2e
pnpm test:e2e:worker
pnpm check:worker
```

若無 Corepack，把 `pnpm` 換成 `npx -y pnpm@10.34.10`。建置會重建 `apps/worker/dist/public/`，請依序執行，不要同時跑兩個建置。`pnpm test:worker` 與兩組 E2E 會各自開啟 loopback 服務，不需要先啟動預覽。每次 Worker 測試使用獨立暫存資料；不讀寫開發者的 Wrangler 房間。

| 檢查 | 本機結果與證據 |
| --- | --- |
| 原有行為 | Python 4 組，共 185 個檢查點。TypeScript 連續及逐步還原回放都須逐席一致。不更新基準來消除差異。 |
| Worker HTTP、WS 與資產 | `tests/worker/http.test.ts` 逐項比對 Node，包含版本查詢、中文圖檔、Range、地圖、相同建房重試、權限、重連與雙房隔離。Miniflare 另以 HTTPS URL 驗證同源判斷，未測公開 TLS。 |
| 重建與中斷 | `tests/worker/recovery.test.ts` 驅逐物件但保留連線，讓 Alarm 實際結算一次反應。SQLite 寫入失敗不廣播；排定 Alarm 後、提交前中斷會回滾；提交後、廣播前中斷則從新版本恢復。含 AI 顯示端釋放、補排、拒寫與獨立清理測試。 |
| 瀏覽器與 MCP | Node 與 Worker 都檢查區網介面的部署差異。兩種牌組、雙人 20 回合至勝負、三／四人換手、Leaflet 同席雙連線、私密反應取消、紅軍 AI、MCP 重新連線、模擬雙 Joy-Con。一般入口沒有測試捷徑。 |
| Wrangler | `pnpm dev:worker` 使用同一隔離資料目錄重開，重送相同請求可找回原房與憑證。`pnpm check:worker` 只執行 `deploy --dry-run`。檢查 ASSETS、三個 SQLite 類別及三個速率限制，沒有 production 路由。 |

E2E 的 `server.log` 會註明服務與 `/server-info`；Worker 另核對 `X-Redline-Runtime: worker`。`usage.jsonl` 記錄每個瀏覽器情境的請求數和耗時，`requests.log` 遮蔽房號與席位。截圖只留在本機測試輸出目錄；分享前先檢查房號、玩家資料、手牌及開發者工具內容。不要上傳原始快照、憑證或含 `Sec-WebSocket-Protocol` 的記錄。

## 入口、房號與持久化

- `pnpm dev` 是 Node 記憶體房；`pnpm dev:worker` 是 Wrangler 本機 SQLite 房。兩者沿用 [HTTP／WS 契約](../typescript-local/contracts.md)。正式入口需 HTTPS／WSS，只有 loopback 可用 HTTP。瀏覽器須同源，MCP 可省略 Origin。遊戲 WebSocket 的第一個 subprotocol 為憑證；房號與席位 ID 不是憑證。重連先讀最新的本席畫面；舊版動作沒有操作 ID，不可盲目重送。
- `ROOMS` 每房一個 `RoomDO`，大廳與對局不分開搬移。未傳 `create_request_id` 時直接配置新房。傳入時，`CREATES` 以私密 ID 定位獨立的短期 `CreateReceipt`，只保存隨機房號和到期時間。相同輸入在 15 分鐘內回同席，衝突拒絕。到期後可建立不同房間，不覆寫舊房。`CREATES` 不用於列出房間。公開目錄只保留招募摘要及內部路由，不共用席位。
- SQLite 的 `room` 表只存一列完整私有狀態。儲存版本 `revision` 也涵蓋大廳及連線 hold 變更；玩家畫面的 `revision` 屬於 `Session`，兩者不必相等。先驗證候選狀態，再把版本、快照與最近期限的 Alarm 一起提交。等待 `sync()` 後才送出已按席遮罩的畫面。只有已認證的房號、席位與連線 ID 放進 attachment。
- 遊戲期限用絕對毫秒值，不保存 timer 或函式。每位反應者 10 秒、AI 間隔 3 秒、公開視窗最長 10 秒。重連不順延。手動回覆、延遲投遞或舊 callback 都須比對目前事件與版本。沒有常駐倒數計時器。
- **保留政策待核准。** 建房收據到期不等於房間到期。一般房間不設定 `expiresAt`，未開局、進行中與已結束房間均不自動清除。只在隔離測試中為合成資料指定到期時間，驗證清理不影響另一房、已清理房間不因查詢而復活。正式開放前須核定三種期限、活動定義、通知方式及現有房間安排。未清理的 SQLite 資料會持續累計儲存費。
- 請求和入站訊息上限各 64 KiB。Worker 對動態入口每來源 IP 限 240 次／10 秒，建房另限 20 次／60 秒，回 429；訊息按房號和席位限 100 則／10 秒，超額關閉連線。這是區域性速率限制，不是全域費用上限。實際 namespace ID 及共用網路下的限制須在 staging 核對。
- `apps/worker/build.ts` 只複製清單內的靜態檔與 Leaflet。CSV 在建置時轉成顯示資料；原始目錄、測試入口、`presentation.json` 及 Python 伺服器不在公開目錄。預覽樣本為 196 個檔案，最大 3,483,971 bytes，低於每檔 25 MiB。底圖與字型仍可能使用第三方網路。

## 房間清除提案（待維護者核准，尚未啟用）

建議只套用於政策生效後建立的 Worker 房間。以下皆為提案值，不是目前的自動清除期限。

| 狀態 | 建議期限 | 起算與更新 |
| --- | --- | --- |
| 未開局 | 24 小時 | 自建房或最後一次實際變更席位、設定、陣營、根據地或準備狀態起算。 |
| 遊戲中 | 30 天 | 自開局或最後一次成功改變遊戲狀態的玩家操作起算。 |
| 已結束 | 7 天 | 自首次結算起算。查看結算、重連不延長。 |

輪詢、目錄報到、重送相同請求與失敗操作不延長期限。建議在建房前說明政策，在作戰室、遊戲與結算畫面顯示到期時間。既有房間保持原狀，待另行確認通知與寬限期。

核准後由伺服器計算 `expiresAt`，隨快照和最早的 Alarm 一併提交，不接受用戶端指定期限。Alarm 醒來重讀最新期限，只清除已到期的單一房間並關閉連線。若 Alarm 遺失，下一個房間請求會補排，即使請求已晚於期限也不會恢復房間。`tests/worker/recovery.test.ts` 使用指定期限的隔離資料測試未開局及已結束房間的清理、其他房間的隔離，以及沒有期限的房間仍可續局。

## Worker 專用公開目錄

Worker 建置會移除首頁的區網區塊，不依網址猜測環境。`/server-info` 仍供工具核對。Node 和 Python 不提供以下擴充。代碼加入及 `/resume` 共用 [TypeScript 大廳契約](../typescript-local/contracts.md)。

| 路徑 | 契約 |
| --- | --- |
| `POST /leave` | 訪客送出自己的 `game_id`、`player_id`、`resume_token`，只釋出自己的席位。 |
| `POST /kick` | 房主送出自己的 `game_id`、`player_id`、`resume_token`，另以 `target_player_id` 指定訪客。不能移除房主。 |
| `POST /listing` | 傳入 `game_id`、房主的 `player_id`、`resume_token` 及 `action`。只有未開局電腦房可用。`publish` 發布，`status` 查詢而不續期；`renew`、`unpublish` 必須附目前的 `listing_id`。有效時回傳公開 ID 與 `until`（Unix 毫秒）。若回覆 `synced: false`，房內已提交但列表尚未同步。 |
| `GET /rooms` | 回傳 `version`、`rooms`、`next_cursor`。每頁最多 20 筆，從最近發布排序，使用 `?cursor=` 加上編碼後的游標。只含 `listing_id`、`label`、`ai_red_army`、`market_mode`、`human_count`、`human_capacity`、`requires_red_army`。 |
| `GET /rooms/ws` | 同源 WebSocket，需 Origin，不帶查詢參數、席位或憑證。訂閱及可見異動時只傳 `{"version":1}` 形式的通知。頁面合併通知後重讀快照；背景或離開首頁即停，返回或重連時補讀。 |
| `POST /join` | 公開路徑只傳 `listing_id`、`name`、`device_id`、每次加入新產生的私密隨機 `join_request_id`（16–200 字元）。與 `game_id` 路徑互斥。成功另回 `game_id`；2 分鐘內原請求可重取原席，滿房及已開始也不可新增席位。不要記錄請求本文。 |

兩個釋出席位的操作只適用於未開局的 Worker 電腦房，不以當下是否列在目錄為準。成功回 `{"success":true}`，清除該訪客的席位和選擇。連線中斷或返回主畫面不會釋出席位。房內依序提交開局與名單變更，開局後不允許變更。尚未到期的加入收據保留至原期限，重送時若對應席位已不存在則拒絕，不會重建。若招募仍有效，釋出席位會更新公開人數，滿房時隱藏的房間也能再次列出。停止公開後則不會重新公開。

`DIRECTORY` 在每個環境使用一個名為 `public` 的 SQLite `RoomDirectory`。房主每 30 秒報到，最後一次成功後 90 秒不再列出。房間提交後才按版本更新目錄；過期更新不能覆蓋新資料。目錄 Alarm 清理過期摘要和短期重試路由，與房內 Alarm 分開。舊房無 `listing` 即未列出。停止公開不是撤銷房號，伺服器仍在房內決定加入資格。

`tests/worker/directory.test.ts` 覆蓋目錄失效、隱私、版本、過期、多人搶位、休眠與重試。`tests/e2e/directory.test.ts` 驗證首頁即時異動、掉回應後同席重試、打牌與重整；也驗證訪客主動退出、房主移除離線訪客及被移除的線上訪客返回主畫面。若發生跨房、資料外洩或費用異常，使用保留三個綁定與儲存格式、停止公開發布與列表加入的相容版本；保留代碼加入及續局。不要刪除 namespace 或自動公開歷史房間。以兩席確認手牌遮罩、續局、代碼加入及無區網畫面後再恢復。

## 本機用量樣本與預算

下方為加入公開目錄前的歷史樣本，**未包含目錄成本**。新版本 `usage.jsonl` 另記 `directoryConnections` 和 `directoryNotifications`。100 個可見首頁約需 100 個訂閱；一次異動可能觸發 100 次快照讀取。每間持續招募的房間每小時約 120 次續期，單純續期不廣播。H1 要另量測廣播、補讀、Alarm、SQLite 和 DO 活躍時間。

以下是一次本機測試，不是玩家流量分布。HTTP 欄不含 `/static/` 和 WebSocket 升級，包含頁面、地圖與 Leaflet。`run_worker_first` 已開啟，算 Worker 成本時仍須納入經過 Worker 的資產請求。靜態檔不會喚醒 RoomDO。重連、大廳等子項重疊，不能將所有列相加。

| 情境 | HTTP／靜態回應 | WS 建連／入站訊息 | Alarm 與儲存觀察 | 場次權重 |
| --- | --- | --- | --- | --- |
| 雙人真人，完整 20 回合含重整 | 50／167 | 4／87 | 87 次操作，實際寫入列數待 H1 | 待 H1 |
| 大廳（前列子集） | 22 次 `/lobby` | 另計遊戲連線 | 讀取既有大廳，不建立新房 | 待 H1 |
| 重連（前列子集） | 1 次 `/resume` | 含於前列 | 先讀已提交的席位 | 待 H1 |
| 內建 AI，單次換手 | 17／31 | 1／1 | 另有伺服器決策，不代表完整一場 | 待 H1 |
| 閒置與喚醒 | 隔離雙席 | 2 條既有連線 | 1 個反應 Alarm，等候 10 秒後僅結算一次 | 待 H1 |
| 到期清理 | 隔離資料 | 到期後關閉 | 移除資料與 Alarm，實際刪除計量待 H1 | 待 H1 |

每列的 Worker CPU ms、DO 計費秒數、實際 Alarm 嘗試、SQLite 讀寫列及 GB-month 均**待 H1**，不可用 0 代替。範例：雙人 87 次操作從送出至各席更新，依最近秩計 p50 為 135 ms，p95 為 286 ms。這包含瀏覽器與測試等待，不是 CPU 時間。待決反應的 JSON 樣本約 39 KB，寫入前限制為 7,900,000 bytes，低於 8 MB 單列限制；這不是所有對局的最大值，也不等於實體資料庫大小。

**用量試算（US$／月）**：假設 Workers Paid 只供此專案、每月 10,000 場。每場 350 次房間 HTTP／建連、600 則入站 WS 訊息（20:1）、20 次遊戲 Alarm、1 次建房收據 RPC 和 2 次重試資料清理 Alarm，共 403 個 DO 計費請求。實際重新建連和重試須另計。假設含資產在內的 Worker 請求與 CPU 分別未超過 1,000 萬次和 3,000 萬 ms，SQL 未超過讀 250 億列、寫 5,000 萬列及 5 GB-month。

- 基本費 5；DO 超額請求 `ceil((403 × 10,000 − 1,000,000) / 1,000,000) × 0.15 = 0.60`。
- 合計兩類 DO 每場平均計費 `t` 秒。用量為 `t × 0.125 × 10,000` GB-s。扣除 400,000 GB-s 後，超額部分每百萬 GB-s 進位計 12.50。假設 `t = 60`，總計 **5.60**；假設無法休眠且 `t = 4,320`，總計 **68.10**。
- 目標是低於 10。上述假設下 `t` **不能超過 320 秒**。僅多一個計費單位就增加 12.50。其他服務佔用免費額度時，門檻還會降低。不得只依 WebSocket 連線時長或本機延遲判定達標。

發布前重查 [Workers 定價](https://developers.cloudflare.com/workers/platform/pricing/)、[Durable Objects 定價及進位方式](https://developers.cloudflare.com/durable-objects/platform/pricing/)、[Workers 限制](https://developers.cloudflare.com/workers/platform/limits/) 與 [DO 限制](https://developers.cloudflare.com/durable-objects/platform/limits/)。

## 版本相容與回復演練

| 資料 | 讀寫條件 |
| --- | --- |
| SQLite 房間 v1、Session v1 | 同一房號、目錄、遊戲狀態與有效期限版本。只有同時認得三個 DO binding、namespace 與儲存格式的 Worker 才能接手。 |
| 引擎快照 v2 | 校驗規則版本及目錄內容和索引順序的摘要，用固定型別標記還原共享物件與 RNG。 |
| 可信的 Phase A 引擎 v1 | 僅原目錄與已知規則可讀；下次寫出 v2。這不是把 Python 或記憶體房間匯入 DO 的工具。 |
| 未知 schema 或不相容規則 | 不改寫原列。HTTP 回 503，停止受影響寫入，改用相容修復。 |

`pnpm test:worker` 以同一隔離資料目錄演練壓縮版 → 未壓縮版 → 壓縮版。保留原選擇 ID、期限與兩席畫面，取消只接受一次。另將合成資料標成未知版本，驗證拒寫後內容不變，再恢復測試資料。這是本機相容性演練，不代表已做過遠端部署或回退。

1. 切換前只導入新房。舊房保留在原服務直到結束，必要時先暫停建房。不同 runtime 之間不能匯入進行中對局。
2. 若出現已確認操作遺失、跨席洩漏、重複結算、無法續局或不相容，停止新房及受影響的寫入。只記錄版本、時間、錯誤分類和去識別的事件順序。
3. 核對 class、binding、namespace、schema 和規則摘要。只有全部相容才回退；否則保留原資料並向前修復。不刪除 namespace、不重建原房、不轉回 Python。
4. 以兩席重連核對版本、手牌遮罩、牌序與選擇，完成一次回應再重送舊事件。確認只結算一次才恢復流量。

## 尚需取得的證據

1. **H1，帳戶管理者**：先批准獨立 staging、測試窗口與費用上限。不得共用正式 namespace。分情境量測真實休眠、重新部署、斷線、Alarm 重試、使用量及帳戶剩餘額度，按實際場次權重重算。超標時先查長駐 I/O、重連、輪詢及寫入。
2. **H2，實機測試者**：在獲准的 HTTPS 來源連到本機 [Joy-Con Bridge](../../joycon_controller.md)，驗證左右手把、配對、換席遮罩、地圖與重連，記錄 OS 和瀏覽器版本。不得關閉安全檢查。
3. **H3，發布負責人**：核定保留政策、支援範圍、[原作出處與非商用限制](../../../LICENSE.md)、發布與回復版本、舊房處理及切換窗口。付費、建立雲端資源、公開部署、DNS 與流量切換皆需另行授權。
