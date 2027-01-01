# 本機 TypeScript 遊戲伺服器驗收

**結果：** 在 macOS 上，Node.js 可獨立提供現有 UI、大廳和對局。兩名玩家以獨立瀏覽器環境完成 20 回合，兩席均顯示紅軍獲勝。遊戲不需要 Python 後端或 Cloudflare。重新整理可恢復原席；停止伺服器後不能續局。

對照版本：`83ed2f6`。原有的 `server/`、`static/`、`data/` 與 Python 回放基準均未修改。詳見[啟動步驟](../../../README.md#本機-typescript-版)、[HTTP 與 WebSocket 契約](contracts.md)、[Python 測試對照](python-tests.md)。

## 重跑與結果

完整驗收環境：Node.js 26.15.1、pnpm 10.34.10、Playwright 1.62.1 與 Chromium。另以 Node.js 22.17.0 確認首頁、Leaflet、`app.js`、`/server-info` 和 `/card-presentation` 均回應 200。

| 在儲存庫根目錄執行 | 結果 |
| --- | --- |
| `pnpm install --frozen-lockfile`、`pnpm typecheck` | 從無 `node_modules` 的工作區安裝；strict TypeScript 檢查通過。 |
| `pnpm test` | 199 項 Vitest 與 304 項既有 JavaScript 測試通過。ES modules 限於新 workspace，不改舊 `.js` 的 CommonJS 載入方式。 |
| `pnpm test:replay` | 46 項通過，包含四組回放、逐步還原、規則不變量與操作分派。屬於 `pnpm test`，不重複計數。 |
| `pnpm test:room` | 69 項通過，涵蓋席位、兩房隔離、連線、AI 與期限。屬於 `pnpm test`。 |
| `uv sync --frozen`、`uv run --frozen python -m pytest -q scripts/tests/test_game_replay_regression.py` | Python 原版 4 項通過。另逐欄比對 `/factions` 的 9 個類別與 `/card-presentation` 的 55 項資料，結果相同。 |
| `pnpm exec playwright install chromium`、`pnpm test:e2e` | 9 項通過，無跳過。完整測試需要上一步的 Python MCP Client。 |

### 回放怎麼比

原版檢查點：雙人 71、陣營能力 48、一般主動能力 29、紅軍行動 37，共 **185**。每組都跑兩次：連續執行，以及每一步將快照轉成 JSON 再還原。兩次均符合既有基準。比較範圍包括各席畫面、診斷畫面、步驟標記與附加結果。`tests/replay/replay.ts` 保留原版在情境結束時才序列化的共享欄位，另即時檢查每次還原的前後畫面。

`tests/replay/random.json` 記錄抽取索引與洗牌排列，兩種語言不必共用亂數演算法。若要核對輸入，執行 `uv run --frozen python tests/replay/export_random.py`，再執行 `git diff --exit-code -- tests/replay/random.json`。前者比對 Python 基準後只重建亂數輸入，不會重寫 `scripts/tests/fixtures/`。

原版回放移除 `choice_id`，且 `__public__` 實際可見全部手牌。另以 `packages/engine/invariants.test.ts`、`packages/room/session.test.ts` 驗證：建立選擇時即分配 ID、拒絕舊 ID、同名牌與借牌取消仍指向原實體、重複讀取不改狀態、私密抽牌與待決內容不外洩。連線只讀取該席的 `project`，不使用完整快照或診斷畫面。

### 房間與瀏覽器

- 以 `pnpm dev` 啟動，確認 `127.0.0.1:8100` 的監聽程序為 Node.js，首頁及 `/server-info` 可讀，建房後可查大廳。一般入口沒有 `/test/*` 勝利捷徑。
- 瀏覽器測試另啟 `node --import tsx apps/local/main.ts`，使用獨立本機埠。雙人簡單模式先點擊出牌、重整、換手，之後透過原頁面 `sendAction` 出牌、處理待決選擇和換手，直到結算。三人與四人一般模式各完成一輪。測試也檢查兩種購買牌池的 53／245 張牌、變體與常設供應。
- 地圖使用原有 Leaflet iframe 和同席的第二條 WebSocket。換手後兩邊 `revision` 與地圖一致。Node.js 從本機提供 Leaflet 1.9.4，測試不載入外部圖磚、字型或音訊。
- `reaction.test.ts` 在獨立測試程序中指定「領導」與「爆料黑幕」起手牌並排除事件干擾，經兩個瀏覽器驗證取消與隱私。此設定不影響完整對局或一般啟動。另用可控制的時鐘驗證每位反應者有 10 秒、重連不重設期限、逾時不重複結算。
- 內建紅軍只取得自己的畫面，與真人使用相同操作驗證。測試涵蓋 3 秒行動間隔、公開報告、提前確認、重連、顯示端離線及 10 秒自動釋放。Python MCP Client 另驗證建房、延後選基地、出牌、斷線、恢復及結算。模擬 Bridge 驗證雙手把配對與雙向換席，確認前看不到手牌。

每次執行會印出 `Local E2E evidence` 暫存目錄。主套件的 `server.log` 記錄 Node.js 啟動方式；`requests.log` 只保留方法、遮蔽房號和席位的路徑及 HTTP 狀態，不保存 token 或訊息內容。兩個測試檔各自留下 `results.log` 和截圖，包含 `02-resumed.png`、`04-victory.png`、`strategic-map.png`、`handoff-masked.png` 與 `reaction-choice.png`。暫存檔不提交。

## 差異與回復

1. Python `server/game.py` 在歸還常設牌時把剩餘 0 當成 1，再加 1。TypeScript 從 0 歸還一張後為 1。無合法目標而拒絕出牌時，也不額外寫入遊戲記錄。原版與基準檔未改。
2. 開局後不再新增只存在於大廳的席位，也不允許變更姓名、陣營或準備狀態。已驗證的玩家仍可恢復原席。選擇 ID、手牌、選項與私人結果不廣播給其他人。
3. 本機只監聽 loopback。按 `Ctrl+C` 後再啟動，新程序查詢原房或嘗試 `/resume` 均回 `Game not found`。要切回 Python，可在停止 Node.js 後執行 `uv run --frozen uvicorn server.main:app --host 127.0.0.1 --port 8100`。已確認首頁、伺服器資訊、另開新房與大廳查詢。兩版不互相匯入進行中的房間。
4. 測試未窮舉所有卡牌組合與勝利條件。既有 UI 的玩家動態縮小提示偶爾會遮到結算視窗左下按鈕；已驗證勝利內容與鍵盤收合，未改前端版面。

## 後續驗證與發布限制

本次沒有部署，也未驗證實體 Joy-Con。後續的本機 workerd 驗證另見[Worker 驗收與回復](../cloudflare/WORKER_VALIDATION.md)。以下外部工作仍需另行啟動：

1. **Cloudflare 管理者**：先提供已授權的隔離 staging 與費用上限。目標是一房一個 SQLite-backed Durable Object。需驗證建房重試路由、提交後才廣播、WebSocket Hibernation、Alarm 重試、跨部署恢復及相容版本回退。分別量測真人、AI、大廳、閒置、重連與清理用量，再判定每月 10,000 場能否低於 US$10。本機快照測試不能證明持久化或成本達標。
2. **實機測試者**：以 HTTPS staging 與只允許指定 Origin 的本機 Bridge 測試左右 Joy-Con 配對、換席、地圖及重連，記錄 macOS 與瀏覽器版本。不要關閉瀏覽器安全檢查。
3. **發布負責人**：先確認上述結果及 [LICENSE.md](../../../LICENSE.md) 的出處與非商用限制。安排舊房結束、新房切換與相容回復演練。不得將持久化房間直接轉回 Python。付費、公開部署及 DNS 切換均需另行授權。
