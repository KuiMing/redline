# Redline：Python → TypeScript 重寫驗收

**結論：核心遊戲能脫離 Python 跑完，但規則尚未完整移植，專案也不能直接刪除 Python。** 2026-12-24 至 25 在 macOS arm64 本機驗收。這是指定版本的結果，不是正式環境驗證。

| 問題 | 判定與依據 |
|---|---|
| 與舊版完全相同嗎？ | 否。使用共享組織時，TypeScript 可能讓同一枚組織被扣兩次。另有刻意修正與 AI 行為差異。 |
| 能替代 Python 遊戲伺服器嗎？ | Node.js 與本機 Worker 各自能完成 2、3、4 席對局，包含真人／AI 紅軍和兩方勝利。共享目標規則尚未通過，不能視為無差異替代。 |
| 能刪掉 Python 嗎？ | 否。現有 Docker、macOS App、MCP、實體手把 Bridge、外部控制器及舊版驗證工具仍使用 Python。 |

[逐案結果 parity.csv](parity.csv) · [194 個原版測試檔的對照索引 sources.csv](sources.csv) · [重跑程式](../../../tests/parity/) · [無 Python 對局證據與命令](../../../tests/parity/games/SUMMARY.md) · [六局逐步紀錄](games/)

## 先修什麼

### 1. 共享起點也被列為瓦解目標：會損壞組織數

`board.spy-shared` 在兩版引擎中建立同一盤面。客家以梅州為基地，綠線臺灣以臺北為基地且在天津有 1 個組織，紅軍在北京、濟南各有 1 個組織。客家打出「派遣間諜」，選共享的天津作犧牲起點，綠線同意。

| 步驟 | Python | TypeScript |
|---|---|---|
| 打出時顯示可選目標數 | 2 | 3 |
| 同意後可選的目標 | 北京、濟南 | **天津**、北京、濟南 |
| 若選單提供天津就選它 | 沒有該項；仍待選，天津為 1 | 結算後天津為 `NaN`，不能表示有效棋子數 |

Python [依值排除 `(owner, town)`](../../../server/game_support_target_rules.py#L189)。TypeScript [以 `===` 比較兩個分別建立的陣列](../../../packages/engine/support-target-rules.ts#L203)，即使內容相同也不相等。瓦解目標之後，[犧牲起點又扣一次](../../../packages/engine/card-play.ts#L2782)。已重現引擎錯誤，沒有假設公開網站或實際持久化後的結果。

同一問題另有 4 個案例。客家共用綠線的廣州、紅軍只在北京時，Python 拒絕無目標的「派遣間諜」及「北國奧援」；TS 卻開啟選擇（`effects.action.235`、`effects.support.135`）。紅軍再有深圳、長沙兩個目標時，TS 仍多算廣州（`effects.action.236–237`）。連續執行及還原後均重現。

建議先按席位 ID 和城鎮值排除起點，在結算前再次核對兩者不同。回歸測試應要求無合法目標時不出牌、不誤扣；有合法目標時只能選鄰敵，結算後所有組織數都是有限的非負整數。這次驗收不修改規則。

### 2. 紅軍 AI：一個共通停滯、兩個邊界輸入

| 案例與最短操作 | Python → TypeScript | 影響 |
|---|---|---|
| `ai/run-blocked`：空手紅軍用國安部選天津的蒙古組織 | 盟旗學校要求棄牌；同一選擇被拒 3 次 → 1 次。兩版都 `stalled` 且仍待紅軍選擇。 | 重試次數不同，停滯是兩版共通問題。先避免選擇付不起的目標，再測有牌的 `ai/run-security`。 |
| `ai/missing-choice-id`：給 AI 自己的待決反應，但無 `choice_id` | 嘗試提交第 0 項 → 不提交 | 合成邊界；非已證明的一般對局回歸。 |
| `ai/base-select`：給 AI 仍需選北京的開局視圖 | 候選未帶標籤與城鎮 → 兩者皆為北京 | 合成邊界；一般開局會預留北京。 |

後兩項沒有足夠的變更依據可列為刻意修改，不建議為追求字面一致而恢復原行為。8 筆不符是 5 筆共享目標和 3 筆 AI 觀察，**不是 8 個獨立缺陷**。

## 比對範圍

Python `83ed2f6e8dfee3bf34ef312326752f96dfb2d5a7` 是第一次 TypeScript 合併前的版本。受驗程式是 `c6820d81aaebc8fc22d4845dbe3b90ecb7cae099`。兩者的 `data/` 和 `scripts/tests/fixtures/` 無差異。新版 `server/lobby_routes.py`、`server/main.py` 和共用 `static/` 已更新，故不用新版 Python 取代舊版基準。

| 案例組 | 一致 | 有依據的刻意差異 | 不符 | 合計 |
|---|---:|---:|---:|---:|
| 即時回放（4 組 × 2 模式） | 8 | 0 | 0 | 8 |
| 棋盤、購買、待選與反應 | 37 | 1 | 1 | 39 |
| 勝負與輪末 | 372 | 0 | 0 | 372 |
| 行動牌 | 229 | 5 | 3 | 237 |
| 奧援 | 130 | 23 | 1 | 154 |
| 陣營能力 | 146 | 0 | 0 | 146 |
| 事件與年代 | 126 | 0 | 0 | 126 |
| AI | 51 | 7 | 3 | 61 |
| HTTP、WebSocket（兩端） | 26 | 10 | 0 | 36 |
| **合計** | **1,125** | **46** | **8** | **1,179** |

一列是一個比較案例，可能包含多次操作，也可能重複觸發同一規則。`match`、`intentional`、`different` 分別對應上表前三欄。未驗證的範圍另列在下方和索引的 `scope_limit`，不算通過。不要用列數換算重寫完成率。

- **回放**：比對 Python 實際抽取索引與洗牌排列。4 組共 185 個檢查點，分別在連續執行、逐步 JSON 還原時比對每席即時深拷貝、診斷視角及額外結果。刻意改錯副本的第 2 步，能定位 `[1].states.p1.turn`。隨機遊戲 ID 和選擇 ID 不比字面值。另用 `packages/engine/invariants.test.ts`、`packages/room/session.test.ts` 驗舊 ID、逾時、重連和私密選項；`__public__` 是全知診斷，不是玩家視圖。
- **勝利**：60 個陣營、61 條條件各有 `exact` 和 `short`。含 22 條純計數、37 條指定地點、紅軍存活與臺灣壓制。另驗區域、缺地點、共享、共同勝者、末手瓦解、同時達標和第 20 輪。檢查結算次數及終局重試沒有重複發獎。這些是合成盤面，不代表每個陣營都從開局打到終局。
- **購買**：在 0 至 4 座軍火庫買「武裝集團＋武裝者＋宣傳家」，兩版依序扣 6、4、2、1、1 資金，均另扣 3 宣傳。非暴力陣營買武裝牌、印度研究分析室買其他旗幟牌、直接買內鬥或分神、常設牌售罄時，整批拒絕且牌區和各席盤面不變。
- **規則**：棋盤、勝負、卡牌、奧援、陣營、事件與年代均比對連續操作及 TS 快照還原。比對 289 城鎮的鄰居、兩步可達集合、牆內判斷及 17 個地區別名。檢查兩種購買牌池、44 張結構化行動牌、9 種奧援共 17 種有效印刷組合，以及能力、反應、取消、棄牌、共享和排隊。按觸發條件選正反例，相同技能不逐一窮舉每個持有陣營。18 筆事件定義中，5 筆 `second_*` 不直接進入執行時牌池，另用指定事件驗證；`events/deck` 檢查 25 取 20 及「歲月靜好」。8 個年代均驗觸發門檻、作用範圍和生命週期。
- **刻意差異**：常設牌庫存 0 歸還一張由 2 改為 1，拒絕無目標出牌不再添日誌，開局後鎖席（[先前記錄](../typescript-local/LOCAL_VALIDATION.md#差異與回復)）。`e2d161b` 修正 AI 強制棄牌；`2ce7958` 增加紅軍基地保留、同名席位辨識、特定換手及終局等待。CSV 每筆附具體案例。Worker 公開房間、SQLite 與 Alarm 屬新增功能，沒有計入舊版一致數。

## 實際對局與 Python 依賴

網頁測試以獨立瀏覽器驗證建房、換手、重整與結算，其中完整對局部分操作由頁面送出動作，不是全程以滑鼠點擊。另在 `PATH` 只有 Node 的環境，分別啟動 Node 和本機 Worker，以公開 HTTP／WebSocket 直接打到結算，不啟動 Python 或使用測試路由。各端跑 AI 紅軍雙人、真人紅軍三人及四人局，檢查每一席的勝者、共同勝者、回合及組織；苗族及紅軍均有勝局。每局自然洗牌，不以兩局回合數不同判定規則不符。

| 入口 | 若移除 Python |
|---|---|
| `apps/local/main.ts`、`apps/worker/index.ts`、`packages/ai` | 這兩種對局不需要 Python 伺服器。Node 只監聽 loopback、重開即清空；本機 Worker 自用 SQLite，兩者不互相續局。不是原 Python 區網入口的直接替代。 |
| `static/` | 仍是共用 JavaScript 前端，非整個專案都轉成 TypeScript。 |
| `mcp_server/`、`red_army_controller/` | 現有 MCP Server、Python Client 和外部控制器不能運作。可改用瀏覽器與內建 AI，但不是相同的工具介面。 |
| `tools/joycon_bridge/` | 現有實體手把通道需 Python。鍵盤和滑鼠仍可用，mock Bridge 不代表藍牙實機。 |
| `Dockerfile`、`docker-compose.yml`、`tools/macos_app/launcher.py` | 預設 Docker 遊戲程序仍是 Uvicorn。macOS 打包器及內嵌伺服器仍使用 Python，使用者不必另裝直譯器不等於可以刪原始碼。可改用 Node 本機入口，但會失去原包裝與功能。 |
| 舊版測試、差異工具與完整 E2E | `scripts/tests/`、`scripts/validate/`、本次 Python 對照及 E2E 的 MCP Client 仍需 Python。一般 TypeScript 測試與無 Python 對局可分開執行。 |

測試追蹤以 `rules.md` 的準備、回合、操作、勝利條件為索引，另參考 `scripts/validate/` 的 `validate_turn20_victory_declaration.py`、`validate_support_card_effects_runtime.py`、`validate_movement_rules.py` 和 `validate_shared_dissolve_phase8.py`。這些舊驗證器不是本次的執行結果。

**未驗證／不適用**：舊版 194 個 `test_*.py` 已逐檔索引，142 個直接匯入 `server`，其餘 52 個包含 HTTP、前端與外部工具。索引是追蹤線索，不代表所有舊斷言都重跑或移植。FastAPI `/test/*` 的註冊機制不適用，遊戲行為另用合成盤面測試。未逐項驗證所有 UI／手勢（含勝後重開的 P1 控制權）、實體 Joy-Con、跨 LAN、Docker／DMG 啟動、公開部署、雲端費用或所有多牌組合。未改變正式程式、舊測試或基準快照。

## 重跑

在含此驗收程式的儲存庫根目錄執行。準備另一個乾淨的 `83ed2f6` 原版目錄，將 `baseline` 指向它。驗收程式不建立或刪除 checkout。受驗程式須與 `c6820d8` 相同；若要評估修正後版本，另行固定目標並保留本次報告。環境：Node.js 26.15.1、pnpm 10.34.10、uv 0.9.26、CPython 3.11.14、Playwright 1.62.1。沒有 `pnpm` 時可改用 `npx -y pnpm@10.34.10`。

```bash
baseline=/absolute/path/to/python-baseline
(cd "$baseline" && uv sync --frozen && uv run --frozen python -m pytest -q scripts/tests/test_game_replay_regression.py)
uv sync --frozen
uv run --frozen python -m pytest -q scripts/tests/test_game_replay_regression.py
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm test:worker
pnpm exec playwright install chromium  # 首次使用
pnpm test:e2e
pnpm test:e2e:worker
pnpm check:worker  # dry-run，不部署

out=$(mktemp -d)
uv run --frozen python tests/parity/audit.py "$baseline" > "$out/parity.csv"
# 僅檢查這份歷史驗收能否重現，不代表所有規則一致。
cmp docs/records/typescript-parity/parity.csv "$out/parity.csv"
# 只重現棋盤與即時回放（含 board.spy-shared）
uv run --frozen python tests/parity/steps/run.py "$baseline" > "$out/steps.json"
```

其餘單組可將 `steps` 換成 `victory`、`effects`、`events`、`ai` 或 `transport`。腳本執行成功表示取得資料，**仍須檢視 `different`**。`transport` 只啟動本機暫存服務；Worker 建置不可併行。無 Python 完整對局另依 [games/SUMMARY.md](../../../tests/parity/games/SUMMARY.md) 執行，保留本機 JSONL，不提交連線資訊。

另在原版目錄用 Bash 選測 13 檔：

```bash
(cd "$baseline" && uv run --frozen python -m pytest -q scripts/tests/{test_all_victory_scopes,test_victory_round_wrap,test_all_era_trigger_scopes,test_event_multiplayer_outcomes,test_game_support_target_rules,test_build_entitlement_queue,test_batch_purchase,test_dissolve_target_cancel,test_pending_choice_board_action_guards,test_game_map_rules,test_red_army_ai_strategy,test_red_army_policy_scoring,test_reaction_timeout_and_privacy}.py)
```

固定版本原有檢查：兩版 Python 回放各 4 項；上述原版選測 206 項通過。TypeScript 型別、245 項 Vitest、309 項 JavaScript、28 項 Worker、16 項 Node E2E、25 項 Worker E2E 通過。Node 另跳過僅適用 Worker 的 9 項公開大廳案例，已在 Worker 執行，不重複加總。Wrangler 僅 dry-run。另在交付檢查時，`tests/worker/recovery.test.ts` 的請求限流案例曾有一次 `Missing dynamic request limit`，未修改測試或程式，整組重跑 28 項通過。原因未確定。
