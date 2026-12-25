# Redline 遊戲移植驗收

**驗收對象是遊戲伺服器，不是整套發行工具。** Node.js 和本機 Cloudflare Worker 都使用 TypeScript 規則與既有瀏覽器介面。建房、出牌、結算和再開一局不必啟動 Python。MCP Client 相容測試、保留的前端測試及跨語言對照仍需要 Python。

## 如何讀結果

- 原版：`83ed2f6e8dfee3bf34ef312326752f96dfb2d5a7`。修正前：`c6820d81aaebc8fc22d4845dbe3b90ecb7cae099`。[首次驗收](../typescript-parity/report.md)記錄 1,179 筆：1,125 一致、46 有據差異、8 不符。移植起點 `ccb279b53bf60dbc67553522e1d408650ee0a04d` 重跑與歷史 CSV 逐位元組一致。
- 修正後的逐筆預期是[原表](../typescript-parity/parity.csv)加上 [changes.csv](changes.csv)。後者只列原 8 筆、1 筆新發現的抽牌隱私修正及 43 筆新增交叉案例。原有 46 筆差異仍須逐欄相同。這兩份檔案不是當次執行的證明；請以受驗 commit 的命令輸出和 PR 檢查紀錄為準。
- 共 1,222 筆。原始 `status` 預期為 1,168 `match`、51 `intentional`、3 `different`。判定 `verdict` 應為 1,167 一致、54 有據差異、1 負向控制、0 失敗。`ai/run-budget` 刻意拒絕所有候選，檢查重試上限，不算成能玩完的證據。意外停滯、未驗證、缺列、重複、未知案例或欄位改變都要調查。
- [coverage.csv](coverage.csv) 依原版 194 個檔案中的 1,739 個測試函式和 5 個模組腳本追蹤。1,217 項有對應檢查，527 項列明排除原因。`assertions` 指向來源，`reason` 記錄行號或排除原因；`entry` 是實作，`evidence` 是案例 ID 或 `路徑#測試名稱`，多項以分號分隔。`covered` 表示有對應檢查，還須實際執行通過。`out_of_scope` 包含測試路由的註冊、純測資注入、Python 內部結構、工具及包裝；路由內可觀察的遊戲操作另驗。列數不表示完成百分比。

## 變更與判定依據

| 情境 | 修正與證據 |
| --- | --- |
| `board.spy-shared`、`effects.action.235`–`.237` | 舊版把同一枚共享棋子同時列為起點和敵人，重複扣除後可變成 `NaN`。比對實體擁有者和城鎮，在同意、刷新、支付時重查。天津只能選北京或濟南；廣州沒有鄰敵時不能出牌。四筆與原版一致。 |
| `effects.support.135` | 北國奧援同樣拒絕，TS 不為被拒絕的動作新增日誌。依[拒絕不改盤面契約](../typescript-local/LOCAL_VALIDATION.md)。 |
| `ai/run-blocked` | 兩版都曾卡在空手對蒙古用國安部。依[盟旗學校](../../../rules.md)，不能省略棄牌代價。改走政工部並換手。有牌仍須棄一張。舊版已停滯、仍有有效 ID 且可取消的同類待選，由正常指令取消；不補造 ID。 |
| `ai/missing-choice-id`、`ai/base-select` | 正常開局預留北京，待選建立及還原均有 ID。合成邊界下 TS 不發無效回答，選基地時明確提供北京。原始候選仍不同，見[協定](../typescript-local/contracts.md)與 `packages/room/session.test.ts`。 |
| `events/era/kazakh/lifecycle` | 原版和先前 TS 都從年代通知洩漏抽到的牌名。本人以外只顯示張數及 `未知手牌`。`tests/e2e/board-flow.test.ts` 檢查三席完整訊息及重連。 |
| `events/shared/empty`、`spy-options`、`north-options` | 打出的牌不能再支付防禦代價。沒有可付費的敵人就拒絕；有南京可選時只計一個。這三筆及前一列除保留首次差異外，還在 `events/run.py` 比對兩種模式的完整修正後畫面。 |

其餘回歸用直接測試驗證，不併入跨語言案例數：

- **待選與供應**：建設間移動不能把舊宜蘭選項改打新北；共享移動耗盡棋子時結算剩餘效果，不留空選單。舊版錯列犧牲起點的選單改用穩定的新 ID，無合法目標仍可取消。天方和東洋奧援刷新時不重用舊 ID；南洋奧援棄牌後才結算商貿組織補抽。
- **紅軍**：無目標的間諜和武裝牌、只可被動使用的反應牌不會耗盡重試次數。離間會指定對手。舊版國安部待選仍有可支付目標時保留原索引。反取消用掉最後一張可棄的牌時，手動略過及逾時都能繼續。公開報告出錯不回滾動作，決策例外不無限重試。
- **同名席位**：紅軍與綠線同名時，舊版漏列兩名共同勝者。依規則達標的實際席位決定勝者，透過 `winner_player_id` 標亮唯一的一列。前端不把無法分辨席位的文字日誌當成他人通知。舊版的 `winner` 仍保留。
- **介面**：同機換席後，手把連線晚於陣營確認時不會重開選單遮住準備按鈕。離線地圖聚焦單一城鎮仍可點擊。縮小的通知和首次手把說明不阻擋終局操作。驗證跨畫面長按、防止其他手把操作及 P2 重開確認被結算打斷。

## 驗證方式

1. **同一輸入**：四組回放共 185 個檢查點，各跑連續操作和逐步 JSON 還原。使用記錄的抽取索引及洗牌排列，不只設定相同 seed。另驗原 372 筆勝負、60 個陣營、61 條勝利條件及新增 6 筆末手與共同勝利。`__public__` 僅供診斷。
2. **規則與交叉情境**：44 張結構化行動牌、17 種有效奧援印刷組合、陣營與基地能力、289 個城鎮、18 個事件、8 個年代。分開驗證條件成立與未成立、批次購買與供應、反應及取消、強制棄牌、連續建設、香港遷移與多人排程。`events/deck/full-rounds` 走實際抽牌流程；5 個 `second_*` 定義不直接入池，另指定事件驗證。有限案例不窮舉所有牌序和組合。
3. **玩家操作**：兩端以真實 HTTP 和 WebSocket 驗證各席手牌、日誌、選擇、地圖第二連線、回首頁、重連及逾時。Worker 另驗 SQLite、休眠與 Alarm。`game.test.ts` 用滑鼠／鍵盤走完 20 輪；`restart.test.ts` 以合法 WebSocket 操作推進中段，模擬手把操作 P2 末手、P1 結算及重開後首次換手。特定手勢用隔離的測試盤面；`settlement.test.ts` 從 Worker 最後一手驗共同勝者，不注入勝者。沒有新增正式測試路由。
   `recipients.test.ts` 的情報網與 MCP 案例只用 Node 傳輸，`pad-deal.ts` 的特殊牌手勢用隔離的 Session。兩者即使由 Worker 測試指令執行，也不計為 Worker 後端證據。
4. **自然洗牌**：另用只含 Node 的 `PATH` 各跑 2／3／4 席，涵蓋兩個牌池、AI 及真人紅軍。逐席核對 revision、結果和共同勝者。自然洗牌不作為與 Python 相等的證據。

## 在乾淨的受驗提交重跑

從專案根目錄執行。需要完整 Git 歷史、Node.js ≥22.19、pnpm 10.34.10、uv、Python 3.11、Playwright Chromium，以及已準備好的獨立、乾淨原版目錄。`BASELINE` 指向上述 Python SHA。所有 Worker 檢查均為本機或 dry-run。命令共用建置輸出，請依序執行。

```sh
set -e
: "${BASELINE:?set BASELINE to the original Python checkout}"
unset REDLINE_E2E
out=$(mktemp -d)
git rev-parse HEAD > "$out/commit"
uv sync --frozen
uv run --frozen python -m pytest -q scripts/tests/test_game_replay_regression.py tests/parity/test_acceptance.py tests/parity/test_traces.py
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm typecheck
pnpm test
pnpm test:worker
pnpm test:e2e
pnpm test:e2e:worker
pnpm check:worker
uv run --frozen python tests/parity/audit.py "$BASELINE" --target "$(git rev-parse HEAD)" \
  > "$out/observed.csv" 2> "$out/audit.log"
mkdir "$out/bin"
ln -s "$(command -v node)" "$out/bin/node"
TMPDIR="$out" PATH="$out/bin" node --import tsx tests/parity/games/run.ts
uv run --frozen python tests/parity/shared.py
```

`shared.py` 只選清單引用的保留測試，包括共用介面、資料和客戶端；部分會啟動 Python 測試伺服器。完整 E2E 使用 Python MCP Client。只有六局對戰命令限制 `PATH`，輸出的六個 JSONL 位於它列出的暫存目錄，格式見[對局說明](../../../tests/parity/games/SUMMARY.md)。Node 略過的 Worker 專屬案例須在 Worker 執行。

`audit.log` 記錄完整 SHA、組別和判定；`observed.csv` 保留兩版實際觀察、判定及理由。失敗時按案例 ID、首個不符欄位及 `evidence` 定位。不要用新輸出覆寫舊表。未指定 `--target` 的命令仍驗證舊版遊戲來源，不適合修正後的 checkout。

## 復原及界限

舊版失去計時器的國安部反應若符合已知條件，還原時使用原到期時間。舊版因共用移動用完供應而留下的空建設選單，還原時結清剩餘效果並提交一次。

如有錯誤勝者、隱私外洩、棋子損壞或無法完成待選，先停止切換，保留去識別化的最短操作序列。用相容的舊版本及測試快照重現，不要把進行中的房間直接移到另一個執行環境。本次未變更存檔版本。Node 程序停止即失去記憶體房間；Worker 由自己的持久儲存恢復。

這不驗證實體 Joy-Con、實際 LAN、正式 Cloudflare 環境、Docker 或 macOS App／DMG 的替換，也不移除 Python、MCP Server、Bridge 或外部紅軍控制器。沒有部署或發布步驟。
