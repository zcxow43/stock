# 策略型態掃描與回測

從只有種子股票的初始狀態，走過「更新股票清單 → 同步日 K → 按條件區最右邊的「設定」進入設定模式，隱藏用不到的 KDJ 黃金交叉、把「量多」拖到第七位，按「完成」回到卡片 → 於剩下的十一張策略卡片中勾選三個（箱型突破、MACD 黃金交叉、站上均線）掃描 → 命中彙總表以**命中策略數由多到少**的新預設排序呈現並自動回測（五個批次框預設勾選，表格一出現就是報酬率降冪） → 取消勾選「取消買進價高於 500 元」讓被藏起來的筆勾回並重新顯示 → 展開一檔的多個買進日 → 取消其中一筆重算總計（排序位置不動） → 勾選「取消全選」 → 取消勾選「取消全選」全部勾回 → 勾選「僅選取全符合」只留下三個策略都命中過的那幾檔 → 往下捲動、三個總計浮動跟隨 → 捲回頂端，在「加入模擬以 {D} 起第一個交易日開盤買進」預設勾選下按一筆「加入模擬」（實際區間止於今日，{D} 以後尚無行情 → 加入失敗），取消勾選後逐列「加入模擬」一筆，再以批次列的「報酬率 [N] % 以上 [加入模擬]」一次加入其餘達標的筆 → 股票範圍改選「月統計」（不選區間，統計本月與前三個月） → 按「開始掃描」，18 段逐段掃描並回測 → 月統計表每段列出總成本、總報酬率、總收益 → 切回「全市場」掃描一段過去的區間 → 勾選「啟用未來報酬」、選定日期並按「未來報酬」，每檔下面多一列未來報酬並依其收益降冪排序，批次勾選框與三個總計改以它為準」的完整流程。

選三個而不是十三個策略，是因為「僅選取全符合」要求一檔被**每一個**已選策略各命中過至少一次——選滿十三個時幾乎不會有任何一檔全中，每一列都會被取消勾選、三個總計顯示「—」，那一步就看不出這個框在做什麼。

![storyboard](strategy/storyboard.png)

放大瀏覽：[瀏覽器開啟 (storyboard.html)](strategy/storyboard.html) ・ [PDF](strategy/storyboard.pdf)

## 呼叫的後端 API

分鏡上每一格已標出該步驟送出的請求，這裡是同一份清單的文字版，一列一個呼叫。

| 步驟 | 觸發 | 後端 API | 用途 | 契約 |
|---|---|---|---|---|
| 1 | 進頁載入 | `GET /api/strategies` | 取策略清單、靈敏度選項與說明文字，以及反彈／累積上漲／三個法人籌碼型態／MACD／KDJ 的參數定義（含外資／投信複選、MACD 短期 EMA 須小於長期 EMA 的 `lessThan` 限制、KDJ 無單位且可為負的 J 門檻）；目錄共十二筆，第十二筆「量多」以 `params` 的一筆數字參數 `increasePercent`（「量增門檻」、單位 %、預設 50、範圍 0～1000）廣告它唯一的輸入；站上均線以 `params` 的 `maPeriods` 複選廣告 MA5／MA20／MA60（預設全選、至少一個），與法人的 `investors` 走同一套 `type: multiSelect` 機制；卡片上的群組勾選框取自各條目的 `paramGroups`——反彈的 `rise`（另外要求反彈漲幅）與箱型突破的 `volume`（要求量增，預設開啟、不轄任何參數） | [strategy-scan](../backend/strategy-scan.md) |
| 1 | 進頁載入 | `GET /api/stocks/sync/progress?jobType=PRICE_BACKFILL` | 取 `lastSyncedAt` 顯示最後同步時間 | [stock-price-ingestion](../backend/stock-price-ingestion.md) |
| 1 | 進頁載入 | `GET /api/stocks?page=1&size=1` | 只取 `total` 顯示常駐的「共 N 檔」 | [stock-catalog](../backend/stock-catalog.md) |
| 2 | 按「更新股票清單」 | `POST /api/stocks/universe/import` | **此端點即是向交易所抓取上市股票清單的起點**，同時匯入官方產業別 | [stock-universe-import](../backend/stock-universe-import.md) |
| 2 | 匯入完成 | `GET /api/stocks?page=1&size=1` | 重取 `total` 更新「共 N 檔」 | [stock-catalog](../backend/stock-catalog.md) |
| 3 | 按「同步日 K 至今日」 | `POST /api/stocks/sync/backfill` | **此端點即是抓取歷史日 K 的起點**；全市場模式逐交易日各向交易所取一次當日全市場快照 | [stock-price-ingestion](../backend/stock-price-ingestion.md) |
| 3 | 同步執行中（每 5 秒） | `GET /api/stocks/sync/progress?jobType=PRICE_BACKFILL` | 輪詢進度，更新已完成檔數 | [stock-price-ingestion](../backend/stock-price-ingestion.md) |
| 4 | 同步完成 | `GET /api/stocks/sync/progress?jobType=PRICE_BACKFILL` | 重取 `lastSyncedAt` | [stock-price-ingestion](../backend/stock-price-ingestion.md) |
| 5 | 按「設定」 | —（不發請求） | 進入設定模式：卡片換成設定清單，列出 `GET /api/strategies` 第 1 步已取回的全部十三個策略；純前端 | [strategy-scan](../backend/strategy-scan.md) |
| 6 | 按某一列的「隱藏」 | —（不發請求） | 隱藏只寫瀏覽器的 `localStorage`（以策略 `code` 記），即時生效、後端不知情 | [strategy-scan](../backend/strategy-scan.md) |
| 7 | 拖拉某一列（或按「上移」「下移」） | —（不發請求） | 順序同樣只寫 `localStorage`；它同時決定卡片排列與之後掃描請求 `strategies` 的先後 | [strategy-scan](../backend/strategy-scan.md) |
| 8 | 按「完成」、勾選三個策略 | —（不發請求） | 回到卡片：只畫未隱藏的十二張、依設定的順序；勾選純前端 | [strategy-scan](../backend/strategy-scan.md) |
| 9 | 按「開始掃描」 | `POST /api/strategies/scan` | 一次送入本輪勾選的三個策略——箱型突破（除 `preset`／`risePercent` 外另帶 `requireVolume`，取自卡片上的「要求量增」勾選框、此處為預設的 `true`）、MACD 黃金交叉（帶 `fastPeriod`／`slowPeriod`，指標由日線即時算出、不讀指標表）、站上均線（帶 `maPeriods` 複選，此處為 MA5／MA20／MA60 全選，不帶 `preset`）；只送未隱藏且已勾選的策略、依卡片顯示順序排列，未勾選的八張卡片與被隱藏的 KDJ 黃金交叉不在請求裡。回應組成單一命中彙總表與標題下的採用參數那一行，每一筆另帶 `buyDate`（＝確認完成日之後的下一個交易日）與各型態的 `detail`（站上均線為 `matchedPeriods`，供命中策略欄標出是哪一條均線）；訊號落在該檔最新一根日線、其後還沒有交易日的命中沒有 `buyDate`，回在 `pendingConfirm`，不進表。本端點只讀已入庫的資料，**不會**向交易所抓取 | [strategy-scan](../backend/strategy-scan.md) |
| 9 | 掃描成功且命中 ≥ 1 檔時**自動送出**（無按鈕） | `POST /api/strategies/backtest` | 對命中清單**逐買進日**算買賣結果（一檔有幾個相異買進日就送幾筆、以 `(stockId, buyDate)` 去重；十二個型態一律以確認完成日之後的下一個交易日為買進日，上漲支撐為 D+`confirmBars`+1、其餘十一個為訊號日的次一交易日）；失敗時「重試回測」以同一份內容重送 | [strategy-backtest](../backend/strategy-backtest.md) |
| 10 | 自動回測完成 | —（不發請求） | 第 9 步的回測回應抵達，填入表格右側六欄、標題右側總成本／總報酬率／總收益三個標籤、標題列下方五個批次勾選框與最右的「報酬率 [10] % 以上 [加入模擬]」；初始勾選狀態為「全部勾選 → 隱藏資料不齊 → 取消買進價高於 N 元 → 僅選取報酬率 n% 以上 → 僅選取全符合」五步的結果，初始排序即報酬率降冪。買進日就是該檔最新交易日的筆（緯創）在回應裡以買進日的開盤價賣出（`sellDate` 等於 `buyDate`、`sellPrice` 等於 `buyPrice`），有賣出日所以留在表上；回應沒有任何 `sellDate` 為 `null` 的筆，「隱藏資料不齊」因此 disabled 未勾選。這些預設不發出任何額外請求 | [strategy-backtest](../backend/strategy-backtest.md) |
| 11 | 取消勾選「取消買進價高於 500 元」 | —（不發請求） | 被它隱藏的筆依回應各筆的 `buyPrice` 一次勾回並重新顯示，金額輸入恢復可編輯；報酬率框不追溯這些回來的筆，排序維持降冪；純前端 | [strategy-backtest](../backend/strategy-backtest.md) |
| 12 | 點展開鈕 | —（不發請求） | 展開狀態純前端；該檔各買進日的數字在第 10 步的回應裡已經全部拿到了，子列依同一欄同方向排序 | [strategy-backtest](../backend/strategy-backtest.md) |
| 13 | 點選某一筆的列（等同點其勾選框） | —（不發請求） | 勾選狀態純前端，父列合計與三個總計就地重算、列的位置不因合計改變而重排；回應已含每筆 `buyPrice`／`sellPrice`／`cost`／`profit` 與 `lotSize`，不需再打一次端點 | [strategy-backtest](../backend/strategy-backtest.md) |
| 14 | 勾選「取消全選」 | —（不發請求） | 一次取消全部筆的勾選並把隱藏的筆全部顯示，其餘批次框隨之變為未勾選，父列合計與三個總計就地重算為「—」；純前端 | [strategy-backtest](../backend/strategy-backtest.md) |
| 15 | 取消勾選「取消全選」 | —（不發請求） | 全部的筆一次勾回，總計回到全勾時的值（等於回應的 `totalCost`／`totalReturnPercent`／`totalProfit`） | [strategy-backtest](../backend/strategy-backtest.md) |
| 16 | 勾選「僅選取全符合」 | —（不發請求） | 以**股票**為單位重算勾選：未被三個已選策略各命中過至少一次的股票，其每一筆都取消勾選但**不隱藏**（因此不多出「另 K 筆已隱藏」那一行）；純前端 | [strategy-scan](../backend/strategy-scan.md) |
| 17 | 往下捲動 | —（不發請求） | 三個總計浮在畫面頂端跟隨，數字與原位同一份；純呈現 | [strategy-backtest](../backend/strategy-backtest.md) |
| 18 | 捲回頁面頂端 | —（不發請求） | 條件區回到畫面上，股票範圍有全市場／指定股票／月統計三個選項；純呈現 | [strategy-scan](../backend/strategy-scan.md) |
| 19 | 按鴻海那一列的「加入模擬」（「加入模擬以 2026-08-31 起第一個交易日開盤買進」預設勾選） | `POST /api/simulated-trades` | body `{stockId:"2317", buyOnOrAfter:"2026-08-31", priceBasis:"OPEN"}`：由後端取該檔 2026-08-31（含）以後第一個有開盤價的交易日、以該日開盤價加入；實際區間止於今日 2026-08-30，尚無以後的行情 → `400 NO_PRICE_ON_OR_AFTER`，按鈕顯示「加入失敗」 | [simulated-trade](../backend/simulated-trade.md) |
| 20 | 取消勾選「加入模擬以 2026-08-31 起第一個交易日開盤買進」 | —（不發請求） | 之後逐列與批次的「加入模擬」改以該筆回測的買進日開盤價加入；各列按鈕改顯示未勾選模式下的狀態；純前端 | [simulated-trade](../backend/simulated-trade.md) |
| 21 | 按鴻海那一列的「加入模擬」（勾選框未勾選） | `POST /api/simulated-trades` | body `{stockId:"2317", buyDate:"2026-08-25", priceBasis:"OPEN"}`：以該筆的買進日加入模擬交易，買進價由後端讀該日開盤價，與這一列回測的買進價 264.50 同一個數字；成功（或 `409` 已加入過）時按鈕改為「已加入」。按鈕不切換勾選、不改變總計 | [simulated-trade](../backend/simulated-trade.md) |
| 22 | 把「報酬率 [10] % 以上」改成 2、按批次列的「加入模擬」 | `POST /api/simulated-trades` | 作用範圍（顯示中、報酬率 ≥ 2%、尚未「已加入」，不看勾選）內的每一筆依表格順序各送一次、前一筆回應後才送下一筆，body 與逐列按鈕相同：先 `{stockId:"2881", buyDate:"2026-08-27", priceBasis:"OPEN"}`，再 `{stockId:"2330", buyDate:"2026-08-25", priceBasis:"OPEN"}`；鴻海已加入、跳過不重送。成功的筆按鈕改為「已加入」 | [simulated-trade](../backend/simulated-trade.md) |
| 23 | 按台積電父列名稱後的複製按鈕 | —（不發請求） | 純前端：代號「2330」寫入剪貼簿；2330 的父列與子列整列換成「已複製」樣式（背景 `#241F38`、代號 `#B9A2F5`），記入 `sessionStorage` 的 `copiedStockIds`，與模擬交易分頁共用；不切換勾選、不展開 | [strategy](../../specs/frontend/strategy.md) |
| 24 | 股票範圍改選「月統計」 | —（不發請求） | 區間列換成「統計月份」那一行，上一次的命中彙總表維持不變；純前端 | [strategy-scan](../backend/strategy-scan.md) |
| 25 | 按「開始掃描」（月統計） | `POST /api/strategies/scan` | 每一段各送一次、前一段結束後才送下一段：`strategies` 與第 9 步相同，`commonStocksOnly=true`、不帶 `stockIds`，`startDate`／`endDate` 為該段起始週的週一／結束週的週日（結束週為本週或更晚時送今日）；此刻已送第 1～4 段。只讀已入庫的日線，不向交易所抓取 | [strategy-scan](../backend/strategy-scan.md) |
| 25 | 該段掃描命中 ≥ 1 筆時**自動送出** | `POST /api/strategies/backtest` | `items` 為該段全部命中依 `(stockId, buyDate)` 去重後的每一筆；回應各筆的 `buyPrice`／`sellDate`／`cost`／`profit` 用來算該段三個總計（只計 `sellDate` 不為 `null` 且 `buyPrice` ≤ 500 的筆）。此刻已送第 1～3 段 | [strategy-backtest](../backend/strategy-backtest.md) |
| 26 | 其餘各段依序跑完 | `POST /api/strategies/scan` | 第 5～18 段各送一次，body 只換 `startDate`／`endDate`；最後兩段的結束週 08/31–09/06 還沒到，送 `2026-08-24`／`2026-08-30` 與 `2026-08-03`／`2026-08-30` | [strategy-scan](../backend/strategy-scan.md) |
| 26 | 其餘各段依序跑完 | `POST /api/strategies/backtest` | 第 4～18 段中命中 ≥ 1 筆的各送一次（零命中的段不送）；回應的 `feeRatePercent`／`taxRatePercent` 用於表格下方的說明行 | [strategy-backtest](../backend/strategy-backtest.md) |
| 27 | 切回「全市場」、區間改為 2026-08-03 ~ 2026-08-23，按「開始掃描」 | `POST /api/strategies/scan` | 三個策略與參數同第 9 步，只換 `startDate`／`endDate`；只讀已入庫的日線，不向交易所抓取 | [strategy-scan](../backend/strategy-scan.md) |
| 27 | 掃描成功且命中 ≥ 1 檔時**自動送出** | `POST /api/strategies/backtest` | 同第 9 步的回測，`endDate=2026-08-23`，`items` 為該清單逐買進日的每一筆 | [strategy-backtest](../backend/strategy-backtest.md) |
| 28 | 勾選「啟用未來報酬」、日期選 2026-08-28，按「未來報酬」 | `POST /api/strategies/backtest` | body `endDate=2026-08-28`、`items` 每檔恰一筆 `{stockId, buyOnOrAfter:"2026-08-23"}`（含被隱藏的檔）；買進日由後端查出後放在回應的 `buyDate`。之後切換「啟用未來報酬」、排序、批次勾選框與三個總計的重算都不發請求 | [strategy-backtest](../backend/strategy-backtest.md) |

本流程**不呼叫**任何指標運算、分 K 或漲幅排行端點——掃描與回測讀的都是同步流程已寫入的日線，指標、分 K 與產業別漲幅由各自的頁面負責。整張命中彙總表由第 9 步那一次 `POST /api/strategies/scan` 的回應組成，前端不再為每個策略各發一次請求；回測是另一支獨立端點，掃描本身不附帶回測結果，而是第 9 步掃描成功後由前端自動接著送出；第 10～17 步的五步預設勾選與報酬率降冪初始排序、展開、勾選切換、五個批次勾選框與捲動則完全不觸網——一檔的每個買進日在第 10 步就已各自回了一筆，這是回測回應保留逐筆 `buyPrice`、`cost` 與 `lotSize` 的用途。第 5～8 步的設定（隱藏、排序）同樣不觸網，只讀寫瀏覽器的 `localStorage`。第 18 步的捲動與第 21 步的切換股票範圍不觸網；第 19 步的「加入模擬」與第 20 步批次列的「加入模擬」是本頁唯二寫入另一個功能（模擬交易）的請求，兩者送的是同一支端點、同一種 body；第 22～23 步的月統計沒有自己的端點，用的是第 9 步那兩支——每一段各一次掃描、命中時各一次回測，三個總計由前端從回測回應算出；第 28 步的未來報酬也沒有自己的端點，用的是同一支回測端點，只是每筆改帶 `buyOnOrAfter`。第 2 步匯入的產業別本頁自己不用，它是給[動態分頁](momentum.md)分組顯示用的。
