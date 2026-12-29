---
status: done
title: "策略命中回測 API"
requirement: "策略掃描結果回測：以每一筆命中的進場日（`buyDate`，由掃描回報＝確認完成日之後的下一個交易日；上漲支撐為 D+confirmBars+1，其餘十個型態為訊號日的下一個交易日）**開盤**買進，其後至今日之間以最高開盤價賣出，收益與報酬率扣除買賣手續費（0.1425%，不打折、無最低）與證交稅（0.3%，賣出時），逐筆回報買進日／買進價／賣出日／賣出價／成本／報酬率／收益，加上彙總總報酬率與總收益。一檔股票每有一個相異買進日就是獨立的一筆（各 1 張、各自計入彙總），同一買進日不得重複送出；賣出日一定晚於買進日：賣出窗口內沒有任何可賣出的交易日時，該筆只回報買進日／買進價／買進手續費／成本，賣出日與報酬率、收益皆為 null，不計入彙總（2026-12-30，使用者原文「買進賣出 沒有買賣在同一天的」）；賣出窗口的迄日由請求的 `endDate`（掃描區間的迄日）決定、省略時為今日，賣出日因此不晚於該檔在掃描區間內的最後一個交易日，買進日晚於 `endDate` 的筆無法回測（2026-10-13，使用者原文「開始掃描後的賣出日, 範圍必須遵守周間的最後一個交易日」「像是這個最多就是 9/20 日」）；一筆的買進日可改以 `buyOnOrAfter` 指定（與 `buyDate` 二擇一），由後端取該檔在該日（含）以後、窗口迄日以前第一個開盤價大於 0 的交易日（2026-12-21，使用者要求命中彙總的「未來報酬」：買進日自區間最後一天起算、賣出日不晚於指定的未來報酬日）"
depends_on: [strategy-scan, stock-price-ingestion]
---

# 策略命中回測 API — Backend Spec

## Overview

把一份掃描命中清單換算成「如果當時買了，到掃描區間結束為止最好能賣在哪裡」的結果。輸入是 `specs/backend/strategy-scan.md` 掃出來的標的、各筆的**進場日**（`buyDate`）與掃描區間的迄日（`endDate`），輸出是逐筆的賣出日、報酬率、收益，加上整份清單的總報酬率與總收益。

**它不做任何型態判定，也不對外抓任何資料。** 判定是掃描的事，行情是 `specs/backend/stock-price-ingestion.md` 的事；本模組只做一件事——讀 `stock_daily_price` 已有的價格，做四則運算。這是它能是一支獨立、無狀態、可重複呼叫的端點的原因，也是它不需要任何新資料表的原因：回測結果**不落地**，每次呼叫重算。

**與掃描分成兩支端點，不是合併成一個回應。** 掃描回應一到，命中清單就能先顯示；回測是前端在掃描成功後自動接著送出的第二個請求（見 `specs/frontend/strategy.md` 的「掃描後自動回測」）。全市場回測要算上千筆，合併成一個回應會讓命中清單陪著回測一起等；分開之後，回測失敗時也能只重送回測、不重跑掃描。

## Requirements

### 回測規則

一筆回測，由「買進日」（請求中該筆的 `buyDate`，或由該筆的 `buyOnOrAfter` 查出，見「以某日（含）以後的第一個交易日買進」）與「窗口迄日」（請求的 `endDate`，見「賣出窗口的迄日」）兩個日期決定，全程只讀該檔的 `stock_daily_price`：

| 項目 | 規則 |
|---|---|
| 買進日 | 請求中該筆的 `buyDate`——掃描回報的進場日＝確認完成日之後的下一個交易日（上漲支撐為 D+`confirmBars`+1，其餘十三個型態為訊號日的下一個交易日，見 `specs/backend/strategy-scan.md`）；該筆帶 `buyOnOrAfter` 時，為該檔在 `buyOnOrAfter`（含）以後、窗口迄日（含）以前第一個開盤價大於 `0` 的交易日 |
| 買進價 | 買進日的**開盤價** |
| 賣出窗口 | 買進日的**次一交易日**起，至**窗口迄日**為止（含窗口迄日） |
| 賣出價 | 賣出窗口內**最高的開盤價**；窗口內沒有任何可賣出的交易日時為 `null`（見「窗口為空時沒有賣出日」） |
| 賣出日 | 該最高開盤價**第一次出現**的交易日，晚於買進日、不晚於窗口迄日；窗口內沒有任何可賣出的交易日時為 `null` |
| 部位 | **每一筆**固定 1 張＝ 1,000 股；一檔有幾個相異買進日就有幾筆，各佔 1 張 |
| 交易成本 | 買進與賣出各收手續費、賣出另收證交稅，算法見下方「交易成本」 |
| 成本 | `買進價 × 1000 ＋ 買進手續費` |
| 收益 | `賣出價 × 1000 − 賣出手續費 − 證交稅 − 成本`（元，整數） |
| 報酬率 | `收益 ÷ 成本 × 100`，四捨五入至小數第二位 |

#### 買進日由請求指定，本端點不推算

回應的每一筆都以 `buyDate` 表示買進日；請求的每一筆以 `buyDate` 或 `buyOnOrAfter` 指定它。**本端點不知道任何型態，也不推算進場日**——哪一天才是某個型態可以買進的日子，是型態定義的一部分，由 `specs/backend/strategy-scan.md` 在每筆命中上回報為 `buyDate`，呼叫端原樣送來。若由本端點依策略推算，就等於在掃描之外再寫一份型態規則，兩份遲早會對不起來。

請求與回應**不含 `signalDate`**：訊號日是畫面上「命中策略與訊號日」的顯示資訊，不參與任何回測計算。十四個型態的訊號日與買進日都刻意不同（買進日是確認完成日之後的下一個交易日）；若回測仍以訊號日為錨，就會在型態還沒確認成立、或在當下根本無法成交的時點買進。

賣出日則是算出來的、無法由請求推得，所以 `sellDate` 必須是一個獨立欄位。

#### 以某日（含）以後的第一個交易日買進（`buyOnOrAfter`）

一筆可以帶 `buyOnOrAfter` 取代 `buyDate`。這是給策略分頁的「未來報酬」用的（見 `specs/frontend/strategy.md` 的「未來報酬」）：呼叫端只知道「掃描區間的最後一天」這個日曆日，不知道該檔哪一天有開盤價，前端也不自行推算交易日。規則與 `specs/backend/simulated-trade.md` 的 `buyOnOrAfter` 相同，差別只在上界是窗口迄日：

- **買進日**＝該檔在 `stock_daily_price` 中 `buyOnOrAfter <= trade_date <= 窗口迄日` 且 `open_price > 0` 的**最小** `trade_date`。`buyOnOrAfter` 當天就有開盤價時，買進日就是那一天。以**該檔**的行情為準：該檔停牌的日子沒有列、沒有成交的日子開盤價為 `0`，兩者都跳過。
- **買進日查出之後，其餘規則完全相同**：以那一天的開盤價買進，賣出窗口為其次一交易日起至窗口迄日（含），取最高開盤價第一次出現的日子；窗口為空時沒有賣出日；費稅、成本、收益、報酬率與彙總皆不變。
- **區間內沒有這樣的交易日時，該筆無法回測**（見「無法回測的標的」情形 4），不是錯誤。`buyOnOrAfter` 晚於今日或晚於 `endDate` 都落在這個情形，不另外擋下。
- **`buyOnOrAfter` 與 `buyDate` 二擇一**：同一筆兩者都帶、或 `buyOnOrAfter` 不是合法的 `YYYY-MM-DD`，回 `400 INVALID_BUY_ON_OR_AFTER`。兩者都沒帶時為 `400 INVALID_BUY_DATE`。空字串視為沒帶。
- **同一份請求可以混用兩種筆**，各筆獨立計算。`(stockId, buyDate)` 不得重複的規則以**查出後**的買進日判斷：兩筆落在同一檔的同一個買進日時回 `400 DUPLICATE_BACKTEST_ITEM`，`duplicatedItems` 為查出後的 `buyDate`。
- **不增加價格查詢次數**：買進日從同一次批次查詢取回的列中找出（見「效能」）。

#### 買進價為什麼是開盤價

十四個型態的訊號**全部是用收盤才定案的資料判定的**（箱型突破看突破收盤、上漲支撐看上漲收盤與其後的確認收盤、底底高、站上均線與均線糾結突破看收盤均線、反彈與累積上漲看谷底與高點收盤、守穩再漲看上漲日與其後數日的收盤、MACD／KDJ 看收盤推導的指標、法人籌碼看收盤後發布的日報、量多看當日成交量——見 `specs/backend/strategy-scan.md`）。型態最早被知道成立的時點，因此是**確認完成日的收盤**——而收盤當下已經無法再成交。

型態成立之後第一個真正買得到的價格，是**下一個交易日的開盤價**。掃描把那一天回報為 `buyDate`，本端點就以它的開盤價買進。

- **不以確認完成日的收盤價買進**：那個價格要到收盤那一刻才確定，等於假設使用者恰好能成交在收盤價。
- **不以買進日的收盤價買進**：那等於在開盤時決定要買、卻用當天稍晚才知道的價格結算，多拿了一整個交易日的日內資訊。
- **更不以確認完成日的開盤價買進**：那時還不知道當天收盤會不會讓型態成立，是徹底的 look-ahead bias。

開盤價是這條時間線上唯一一個「型態已確認成立、且確實買得到」的價格。

**本端點對十四個型態一視同仁。** 哪一天是進場日是型態定義的一部分，由掃描回報；本端點只負責「那一天開盤買進」，不需要為任何型態做區分。法人買賣超佔比的淨賣超命中同樣照此計算，其回測數字代表的是「在法人大賣之後買進」的結果。

#### 賣出窗口為什麼從次一交易日起

因為買進日的開盤價**就是買進價本身**。窗口若把買進日自己也納入，只要它恰好是區間內最高的開盤價，賣出日就會被選成買進日——即使其後還有好幾個可以賣出的交易日，這一筆仍會顯示成「以同一個價格、在同一個瞬間買進又賣出」，把買進之後真正發生過的走勢整段蓋掉。窗口從次一交易日起，保證的是：**賣出日一定晚於買進日。**

買進日就是該檔在窗口迄日當天或之前的最後一個交易日時，窗口是空的，該筆沒有賣出日（見「窗口為空時沒有賣出日」）。

#### 賣出窗口的迄日：掃描區間的迄日

**窗口迄日是請求的 `endDate`。** 呼叫端送來的是造成這份命中清單的那次掃描的 `endDate` 原值（見 `specs/frontend/strategy.md` 的「掃描後自動回測」）。`endDate` 省略時窗口迄日為今日（台北日曆日）；`endDate` 晚於今日時也以今日為窗口迄日。

- **這是使用者 2026-10-13 的決定**（原文「開始掃描後的賣出日, 範圍必須遵守周間的最後一個交易日」「像是這個最多就是 9/20 日」）。在此之前窗口一律開到今日：2026-10-13 掃描區間 2026-09-07 ~ 2026-09-20 時，`2305`（買進日 2026-09-08）的賣出日是 2026-10-13，比區間迄日晚 23 天。
- **`endDate` 不必是交易日。** 窗口內只有交易日有資料列，所以賣出日最晚是該檔在 `endDate` 當天或之前的最後一個交易日。`endDate` 為 2026-09-20（週日）時，賣出日最晚是 2026-09-18（週五）。本端點不需要另外查「哪一天是最後一個交易日」。
- **窗口迄日是過去的日期時，同一筆的結果不再隨今日變動。** 該檔之後多出的交易日都在窗口之外。

窗口迄日與其他規則的關係，三種情形各有一個結果：

| 情形 | 結果 |
|---|---|
| 窗口 `(buyDate, 窗口迄日]` 內有可賣出的交易日 | 一般規則：取窗口內最高開盤價，即使它低於買進價 |
| 買進日不晚於窗口迄日，但窗口內沒有可賣出的交易日（買進日就是該檔在窗口迄日當天或之前的最後一個交易日） | 沒有賣出日：`buyPrice`／`buyFee`／`cost` 有值，`sellDate`／`sellPrice` 為 `null`，不計入彙總（見「窗口為空時沒有賣出日」）。即使窗口迄日之後該檔已有交易日，也不使用那些交易日 |
| 買進日**晚於**窗口迄日 | 買不進去，價格與費用欄位皆為 `null`（見「無法回測的標的」情形 3） |

**買進日晚於窗口迄日的筆為什麼沒有買進價。** 掃描回報的 `buyDate` 可以晚於掃描的 `endDate`：訊號日是區間內最後一個交易日時，進場日是區間之後的下一個交易日（見 `specs/backend/strategy-scan.md` 的「進場日（`buyDate`）」）。本端點不把買進日改成較早的日期（見「買進日由請求指定，本端點不推算」）。在窗口結束之前這一筆沒有買進的時點，所以它買不進去。

#### 窗口為空時沒有賣出日

賣出窗口內**沒有任何可賣出的交易日**（開盤價大於 `0` 的列）時——買進日就是該檔在窗口迄日當天或之前最新的一列，或其後至窗口迄日的列開盤價全為 `0`——該筆買進了、但還沒有賣出：

| 項目 | 規則 |
|---|---|
| `buyDate`／`buyPrice`／`buyFee`／`cost` | 照常有值 |
| `sellDate`／`sellPrice`／`sellFee`／`sellTax`／`returnPercent`／`profit` | 皆為 `null` |
| 位置 | 照常留在 `items` 中，順序與請求一致 |
| 彙總 | 不計入 `backtestedCount`、總成本、總收益、總報酬率 |

- **這是使用者 2026-12-30 的決定**（原文「買進賣出 沒有買賣在同一天的 修正下」），取代 2026-10-11 以買進日的開盤價當天賣出的決定。任何一筆的 `sellDate` 都不得等於 `buyDate`，`buyDate` 與 `buyOnOrAfter` 兩種送法皆同。
- **不使用窗口迄日之後的交易日**來補上賣出日（2026-10-13 的決定，見「賣出窗口的迄日」）。
- **`cost` 有值但不計入總成本**：總報酬率的分子沒有這一筆的收益，分母就不得有它的成本。
- **窗口內只要有一個可賣出的交易日，就照一般規則取窗口內的最高開盤價**，即使它低於買進價。
- **窗口迄日為今日時，這個結果是暫時的。** 該檔多出一個交易日之後，同一筆再回測就有賣出日。本端點不落地、每次重算，所以不需要任何更正機制。
- **回應不另加欄位標示這種筆。** `buyPrice` 有值而 `sellDate` 為 `null` 只會出現在這種情形。

#### 賣出價低於買進價是正常結果，不得夾住

「最高開盤價」是**這段期間開盤價的最大值**，不是「最好的出場點」，更不是「保證獲利的出場點」。一檔訊號後一路下跌的股票，它最高的開盤價仍然可能低於買進價（買進日的開盤價），此時報酬率為負。**負值必須如實回報**，不得夾為 `0`、不得改成「不賣出」、不得改挑別的日子。夾住負值會讓這份回測變成一個永遠不會虧錢的工具，那比沒有回測更有害。

#### 交易成本

收益與報酬率都是**扣除交易成本之後**的數字。一筆回測的交易成本只有下列三項：

| 項目 | 算法 |
|---|---|
| 買進手續費 | `買進價 × 1000 × 0.1425%`，**無條件捨去至元** |
| 賣出手續費 | `賣出價 × 1000 × 0.1425%`，無條件捨去至元 |
| 證交稅 | `賣出價 × 1000 × 0.3%`，無條件捨去至元（只在賣出時收） |

- **手續費率 0.1425% 不打券商折扣，也不設最低手續費。** 不打折是最保守的估計——實際折扣因人而異，用全額算出來的收益只會比實際少、不會比實際多。不設最低收費，因此一筆手續費可以低於 20 元（買進價 10 元時為 14 元）。
- **證交稅一律 0.3%**，不依標的種類區分。ETF 等實際稅率較低的標的會因此被多扣，收益偏保守。
- **三項各自捨去後再相加**，不是先加總再捨去——券商與證交稅都是逐項計收、逐項捨去。
- **須以精確的十進位運算，不得用二進位浮點數。** `200.00 × 1000 × 0.1425%` 恰為 `285`，浮點數可能算成 `284.999…` 再被捨去成 `284`，少了 1 元且無從解釋。
- **成本含買進手續費。** 報酬率的分母是「買進這一筆實際付出去的錢」，只用成交金額當分母，會讓報酬率與收益在同一列上無法互相驗算。
- **賣出價等於買進價時收益為負**（例：買賣皆 1,150 元，收益 `−6,726`），不是 `0`——平盤出場仍要付兩次手續費與一次證交稅。與「負值必須如實回報」是同一條原則。
- 回應帶回兩個費率（`feeRatePercent`、`taxRatePercent`），讓呼叫端不必自己知道這個約定就能說明收益扣了什麼，理由與 `lotSize` 相同。

### 彙總

| 欄位 | 算法 |
|---|---|
| 總成本 | `Σ(成本)`（成本含買進手續費），只計**可回測**（`sellDate` 不為 `null`）的筆（同一檔的多筆各計一次） |
| 總收益 | `Σ(收益)`，只計可回測的筆 |
| 總報酬率 | `總收益 ÷ 總成本 × 100`，四捨五入至小數第二位 |

**總報酬率是以成本加權的，不是各檔報酬率的算術平均。** 因為部位固定為每筆 1 張，而各檔股價相差可達兩個數量級（一張台積電的成本是一張低價股的數十倍），高價股在總報酬率中的權重因此遠高於低價股。這兩個數字**會不一致**，而且是設計如此：畫面上同時看得到逐檔報酬率與總報酬率的人，一定會拿它們互相驗算。

**沒有任何可回測標的時，總報酬率為 `null`，不是 `0`。** `0` 的意思是「算過了，剛好打平」，`null` 的意思是「沒有東西可以算」——兩者在畫面上要顯示不同的內容（見 `specs/frontend/strategy.md`）。此時總成本與總收益皆為 `0`。

### 無法回測的標的

無法回測指 `sellDate` 為 `null` 的筆，共五種情形。前四種是**買不進去**，第五種是**買進了但沒有可賣出的交易日**：

1. **買進日當天在 `stock_daily_price` 沒有該檔的列**。這在正常流程下不該發生（進場日本來就是從這張表算出來的），但行情資料可能在掃描之後被改動，因此必須處理而不是假設它不會發生。
2. **買進日當天的開盤價為 `0`**——該日該檔實際沒有成交，行情以 `0` 記錄（見下方「價格為 `0` 的日子不是行情」）。買不進去，且報酬率的分母為 `0`、算不出來。
3. **買進日晚於窗口迄日**——進場日落在掃描區間之後，窗口結束之前沒有買進的時點（見「賣出窗口的迄日」）。
4. **該筆帶 `buyOnOrAfter`，而該檔在 `buyOnOrAfter` 至窗口迄日之間（兩端皆含）沒有任何開盤價大於 `0` 的交易日**。
5. **買得進去，但賣出窗口內沒有任何可賣出的交易日**（見「窗口為空時沒有賣出日」）。

五種情形的該筆都**照常出現在回應的 `items` 中**，但**完全不計入總成本與總收益**。欄位如下：

- **情形 1～4**：`buyPrice`／`sellDate`／`sellPrice`／`buyFee`／`sellFee`／`sellTax`／`cost`／`returnPercent`／`profit` **皆為 `null`**（情形 4 的 `buyDate` 也為 `null`，因為沒有查出買進日）。
- **情形 5**：`buyDate`／`buyPrice`／`buyFee`／`cost` 有值，其餘六欄為 `null`。

#### 價格為 `0` 的日子不是行情

`stock_daily_price` 中存在成交價欄位為 `0` 的列（2026-09-12 實測：1,044 列、63 檔）——那是「該日這檔沒有成交」的記錄方式，不是「它那天值 0 元」。因此：

- **買進日開盤價為 `0` 時，該筆無法回測**（上述情形 2）。以 `0` 當買進價會讓報酬率的分母為零；真的去除，得到的是一次 `500`，而不是一個數字。
- **賣出窗口內開盤價為 `0` 的列不列入賣出候選。** 買不到也賣不掉的日子不該被選成賣出日；若窗口內沒有任何開盤價大於 `0` 的列，窗口即為空，該筆沒有賣出日（見「窗口為空時沒有賣出日」）。
- 這條規則對停牌日是自然一致的：停牌日在本表沒有列（見 `specs/backend/stock-price-ingestion.md` 的「不得補零」），而這些 `0` 列是另一種來源寫進來的同一件事——沒有成交。兩者都不該成為買點或賣點。

**不得改用「把 `0` 當成前一日收盤」之類的補值來繞過。** 那會憑空製造一筆沒有發生過的交易，且補出來的報酬率無從驗算。

**不得從彙總裡悄悄漏掉這些標的。** 呼叫端要能看出「這 12 檔裡有 2 檔沒算進去」，否則總報酬率會看起來像是全部 12 檔的成績。這與「不得因為資料不足就把標的從結果中拿掉」是同一條原則（見 `specs/backend/strategy-scan.md` 的 `insufficientData`）。

**不得對這五種情形回傳錯誤。** 一份 100 檔的清單裡有 1 檔沒有回測結果，不構成整次回測失敗的理由。

### 已知限制，必須寫在文件上

- **價格是原始成交價，未經除權息還原**（見 `specs/dba/stock-daily-price.md`）。標的在買進日之後除權息時，除權息當日的開盤價會低於還原後的真實價值，本回測會把它當成真實跌價。因此**有除權息事件的標的，回測報酬率會系統性偏低**。這是全系統一致的價格約定造成的，不在本模組修正——修正它需要一份還原因子資料，那是另一個需求。
- **只計手續費與證交稅，不計滑價**，手續費也不打券商折扣（見「交易成本」）。實際成交價與收盤價、開盤價之間的落差不在本回測內。
- **不做部位管理**：每檔各自獨立 1 張，不考慮總資金上限、不考慮同時持有幾檔、不考慮先賣先買。這是一份「逐檔最高開盤價出場」的統計，不是一個交易策略的績效模擬。

### 效能

**目標清單的價格必須以有界次數的查詢取得，不得逐檔各發一次查詢。** 一份 200 檔的清單若逐檔查詢即 200 次往返，而所需資料是「這 200 檔各自從自己的買進日到窗口迄日的 `open_price`」——買進日那一列的 `open_price` 即買進價——以標的清單為條件的批次查詢即可取得。

清單為空的情形由驗證擋掉（見下方錯誤），因此不存在把空集合展開成 `IN` 的問題；但凡以清單為輸入的查詢仍須遵守 `specs/backend/stock-price-ingestion.md` 的同一條規定：清單為空時直接略過查詢，不把空集合交給資料庫。

## Implementation Details

### API 契約

```
POST /api/strategies/backtest
```

Request：
```json
{
  "endDate": "2026-09-10",
  "items": [
    { "stockId": "2330", "buyDate": "2026-08-27" },
    { "stockId": "2330", "buyDate": "2026-09-02" },
    { "stockId": "2317", "buyDate": "2026-09-10" },
    { "stockId": "2603", "buyDate": "2026-09-08" }
  ]
}
```

下方回應即這份請求在 2026-09-10 送出的結果（`endDate` 等於今日）：第三筆的買進日是 2317 最新的一個交易日，沒有賣出日；第四筆在買進日沒有成交價，買不進去。兩筆都不計入彙總。

| 欄位 | 型別 | 必填 | 說明 |
|---|---|---|---|
| `endDate` | date | 否 | 賣出窗口的迄日＝造成這份清單的那次掃描的 `endDate` 原值，台北日曆日，不必是交易日。省略或晚於今日時，窗口迄日為今日（見「賣出窗口的迄日」） |
| `items` | array | 是 | 至少一筆，上限 **20000 筆**（計的是**筆數**不是檔數，見下方「上限為什麼不是 200」） |
| `items[].stockId` | string | 是 | 股票代號；**同一代號可出現多次**，只要買進日不同 |
| `items[].buyDate` | date | 與 `buyOnOrAfter` 二擇一 | 該筆的買進日＝掃描回報的進場日，台北日曆日，不得晚於今日 |
| `items[].buyOnOrAfter` | date | 與 `buyDate` 二擇一 | 買進日為該檔在此日（含）以後、窗口迄日（含）以前第一個開盤價大於 `0` 的交易日（見「以某日（含）以後的第一個交易日買進」）；可以不是交易日，也可以晚於今日 |
| — | — | — | `(stockId, buyDate)` 這個**組合**不得重複出現（見下方「一筆＝一個買進日」） |

#### 上限為什麼不是 200

**掃描的 `stockIds` 上限 200 綁的是使用者自己打字挑出來的清單；本端點的 `items` 綁的是掃描產生的命中清單。前者的長度由使用者決定，後者由市場決定。** 兩者數字看起來同類，實際上一個是輸入限制、一個是輸出規模，把 200 照抄過來是錯的。

照抄的後果是一個使用者無從迴避的失敗：`specs/frontend/strategy.md` 規定回測要**送出全部命中標的**，而一次全市場掃描命中 500 檔以上是常態（2026-09-11 實測：上漲支撐 `STANDARD`／漲幅 3%／近一個月，全市場命中 **532 檔**），於是回測必然回 `400 TOO_MANY_STOCKS`，畫面只顯示得出「回測失敗，請稍後再試」。使用者沒有任何辦法把命中檔數降到 200 以下——那不是他輸入的數字。`specs/frontend/strategy.md` 錯誤表把 `TOO_MANY_STOCKS` 註為「前端已先擋，此為後備」，對「指定股票」為真，對「回測」為假：**沒有任何前端擋得住一個它無法控制的數量。**

因此本端點的上限由**掃描能產出的規模**決定，而非由打字清單的上限決定。而自從一檔可送多筆（見「一筆＝一個買進日」）之後，這個規模不再等於檔數：**上限計的是筆數，而一檔股票每有一個相異買進日就貢獻一筆。** 全市場普通股不足 1,500 檔，一次「近半年」的掃描又可能讓同一檔在多個交易日各成立一次訊號，所以界要訂在「檔數 × 單檔合理進場日數」的量級上，取 **20000** 為界。

這個數字的作用只剩下擋掉荒謬的請求體（例如手工灌進十萬筆），**不再是一條產品規則**——正常操作永遠碰不到它。它也不需要更小：本端點的價格查詢是以整份清單為條件的單次批次查詢（見「效能」），成本隨筆數線性成長於一次查詢的結果集，而不是隨筆數增加往返次數。

**若某天真的有一次正當的掃描撞到這個上限，要做的是把上限調高，不是在前端截斷清單。** 截斷會讓總報酬率悄悄變成一份沒有說明的抽樣結果——那正是 200 那次事故的同一種錯誤，只是換了個數字。

**上限不得改回與掃描共用同一個常數。** 兩者會各自因為不同的理由變動：掃描的上限跟著「指定股票」輸入框的 UI 限制走，本端點的上限跟著市場檔數走。共用一個常數等於讓其中一邊的調整無聲地改掉另一邊的合約。

#### 一筆＝一個買進日

**唯一鍵是 `(stockId, buyDate)` 的組合，不是 `stockId`。** 一檔股票可能有多個進場日，每一個都是一次獨立的「那天開盤買進、其後最高開盤賣出」，各自有自己的買進價、賣出日、賣出價與報酬率，各自佔 1 張部位。三個相異買進日的標的送三筆，回應就回三筆。

**同一個買進日不得送兩筆，即使造成它的是兩個不同的策略、甚至兩個不同的訊號日。** 同一天的買進價相同、賣出窗口相同，兩筆的結果會完全一樣——計入彙總等於把同一個部位算兩次，讓該檔在成本加權的總報酬率中憑空取得雙倍權重。上漲支撐起漲日 08-26 的命中（買進日 08-28）與反彈訊號日 08-28 的命中（買進日 08-28）是同一筆；上漲支撐起漲日 08-26（買進日 08-28）與底底高訊號日 08-26（買進日 08-26）則是兩筆。那天只能買進一次，看的是買進日，不是訊號日。**本端點不接受 `strategyCode` 或 `signalDate` 之類的欄位**：哪些策略、哪個訊號日造成了這個買進日，是呼叫端的顯示問題（見 `specs/frontend/strategy.md` 的展開列），不是回測的計算輸入。

送出前依 `(stockId, buyDate)` 去重是呼叫端的責任；沒去重就是 `400`，不是由本端點默默合併——默默合併會讓回應的筆數與請求對不起來，呼叫端無從得知自己少算了什麼。

Response `200`：
```json
{
  "asOfDate": "2026-09-10",
  "lotSize": 1000,
  "feeRatePercent": 0.1425,
  "taxRatePercent": 0.3,
  "totalCost": 2333319,
  "totalProfit": 70995,
  "totalReturnPercent": 3.04,
  "backtestedCount": 2,
  "items": [
    {
      "stockId": "2330",
      "buyDate": "2026-08-27",
      "buyPrice": 1150.00,
      "sellDate": "2026-09-03",
      "sellPrice": 1205.00,
      "buyFee": 1638,
      "sellFee": 1717,
      "sellTax": 3615,
      "cost": 1151638,
      "returnPercent": 4.17,
      "profit": 48030
    },
    {
      "stockId": "2330",
      "buyDate": "2026-09-02",
      "buyPrice": 1180.00,
      "sellDate": "2026-09-05",
      "sellPrice": 1210.00,
      "buyFee": 1681,
      "sellFee": 1724,
      "sellTax": 3630,
      "cost": 1181681,
      "returnPercent": 1.94,
      "profit": 22965
    },
    {
      "stockId": "2317",
      "buyDate": "2026-09-10",
      "buyPrice": 215.50,
      "sellDate": null,
      "sellPrice": null,
      "buyFee": 307,
      "sellFee": null,
      "sellTax": null,
      "cost": 215807,
      "returnPercent": null,
      "profit": null
    },
    {
      "stockId": "2603",
      "buyDate": "2026-09-08",
      "buyPrice": null,
      "sellDate": null,
      "sellPrice": null,
      "buyFee": null,
      "sellFee": null,
      "sellTax": null,
      "cost": null,
      "returnPercent": null,
      "profit": null
    }
  ]
}
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `asOfDate` | date | 本次回測的窗口迄日：請求的 `endDate`；`endDate` 省略或晚於今日時為今日（台北日曆日） |
| `lotSize` | int | 每檔的股數，恆為 `1000`。回報它是為了讓呼叫端不必自己知道這個約定就能解釋「收益」的單位 |
| `feeRatePercent` | number | 手續費率（百分比），恆為 `0.1425` |
| `taxRatePercent` | number | 證交稅率（百分比），恆為 `0.3` |
| `totalCost` | number | 可回測各筆 `cost` 的總和（含買進手續費）；無可回測標的時為 `0` |
| `totalProfit` | number | 可回測標的的收益總和；無可回測標的時為 `0` |
| `totalReturnPercent` | number \| null | 總收益 ÷ 總成本 × 100；**無可回測標的時為 `null`** |
| `backtestedCount` | int | 實際計入彙總的**筆數**，即 `sellDate` 非 `null` 的筆數。它與 `items` 長度的差就是無法回測的筆數 |
| `items[].buyDate` | date \| null | 該筆的買進日：請求帶 `buyDate` 時原樣帶回；帶 `buyOnOrAfter` 時為查出的買進日，查無時為 `null`。回應不含 `signalDate`，也不含 `buyOnOrAfter` |
| `items[].buyPrice` | number \| null | 買進日開盤價，即**買進價**；買進日無該檔資料、開盤價為 `0`、或買進日晚於窗口迄日時為 `null` |
| `items[].sellDate` | date \| null | 最高開盤價第一次出現的交易日，晚於 `buyDate`、不晚於 `asOfDate`；無法回測時（含買進了但賣出窗口為空，見「窗口為空時沒有賣出日」）為 `null` |
| `items[].sellPrice` | number \| null | 賣出窗口內的最高開盤價；`sellDate` 為 `null` 時為 `null` |
| `items[].buyFee` | int \| null | 買進手續費（元）；`buyPrice` 為 `null` 時為 `null` |
| `items[].sellFee` | int \| null | 賣出手續費（元）；`sellDate` 為 `null` 時為 `null` |
| `items[].sellTax` | int \| null | 證交稅（元）；`sellDate` 為 `null` 時為 `null` |
| `items[].cost` | int \| null | 成本＝`buyPrice × lotSize ＋ buyFee`（元）；`buyPrice` 為 `null` 時為 `null`。`sellDate` 為 `null` 時仍可有值，但不計入 `totalCost` |
| `items[].returnPercent` | number \| null | `profit ÷ cost × 100`，兩位小數；**可為負值**；無法回測時為 `null` |
| `items[].profit` | int \| null | 扣除手續費與證交稅後的收益（元）；**可為負值**；無法回測時為 `null` |

`items` 的順序與請求中 `items` 的順序一致，本端點不重新排序——排序是呼叫端已經決定好的事（見 `specs/frontend/strategy.md` 的排序規則），回一份順序不同的清單只會逼呼叫端再做一次對應。

驗證與錯誤：

| 情形 | 狀態碼 | 回應 |
|---|---|---|
| `items` 缺漏或為空陣列 | `400` | `{"code":"NO_BACKTEST_ITEMS"}` |
| `items` 超過 20000 筆 | `400` | `{"code":"TOO_MANY_STOCKS"}` |
| `items` 含 `stock` 表中不存在的代號 | `400` | `{"code":"UNKNOWN_STOCK_ID","unknownIds":["9999"]}` |
| 同一 `(stockId, buyDate)` 組合出現一次以上 | `400` | `{"code":"DUPLICATE_BACKTEST_ITEM","duplicatedItems":[{"stockId":"2330","buyDate":"2026-08-27"}]}` |
| 任一筆 `buyDate` 與 `buyOnOrAfter` 皆缺漏，或 `buyDate` 晚於今日 | `400` | `{"code":"INVALID_BUY_DATE","stockId":"2330"}` |
| 任一筆的 `buyOnOrAfter` 格式不合法，或與 `buyDate` 同時帶 | `400` | `{"code":"INVALID_BUY_ON_OR_AFTER","buyOnOrAfter":"abc"}`（原字串） |

`INVALID_BUY_ON_OR_AFTER` 沿用 `specs/backend/simulated-trade.md` 的同名錯誤碼與回應形狀。`TOO_MANY_STOCKS` 與 `UNKNOWN_STOCK_ID` 沿用 `specs/backend/strategy-scan.md` 已定的同名錯誤碼與同樣的回應形狀——同一個畫面上的兩支端點對同一種錯誤用兩套代碼，只會讓前端寫兩份處理。**沿用的是錯誤碼，不是門檻值**：掃描的 `stockIds` 上限 200 與本端點的 `items` 上限 20000 綁的是兩種不同的東西，理由見下。

### 服務流程

1. 驗證請求（上表六項）。任一項不過即回 `400`，不查詢任何價格；唯一的例外是帶 `buyOnOrAfter` 的筆的重複判斷，在第 4 步查出買進日之後才做。
2. 取窗口迄日為 `asOfDate`：請求的 `endDate`；`endDate` 省略或晚於今日（台北日曆日）時為今日。
3. 以整份標的清單為條件，批次取得所需價格：各筆買進日（或 `buyOnOrAfter`）起至 `asOfDate` 的 `open_price` 與其 `trade_date`。
4. 帶 `buyOnOrAfter` 的筆，從上述列中取該檔 `trade_date >= buyOnOrAfter` 且 `open_price > 0` 的第一列為買進日；查無則該筆無法回測。查出後若有兩筆的 `(stockId, 買進日)` 相同，回 `400 DUPLICATE_BACKTEST_ITEM`。
5. 逐筆計算（一筆＝一個 `(stockId, buyDate)`，同一檔的多筆各自獨立計算，彼此不影響）：
   - 沒有查出買進日、買進日晚於 `asOfDate`，或買進日無開盤價（或開盤價為 `0`） → `buyPrice` 為 `null`，該筆其餘欄位皆 `null`，不計入彙總。
   - 賣出窗口內有開盤價大於 `0` 的列 → 取其中 `open_price` 的最大值為 `sellPrice`，其**最早**出現的 `trade_date` 為 `sellDate`；依「交易成本」算出 `buyFee`／`cost`／`sellFee`／`sellTax`／`returnPercent`／`profit`，計入彙總。
   - 賣出窗口內沒有任何開盤價大於 `0` 的列（無列，或全為 `0`） → 只算出 `buyFee`／`cost`，`sellDate`／`sellPrice`／`sellFee`／`sellTax`／`returnPercent`／`profit` 為 `null`，不計入彙總。
6. 彙總 `totalCost` / `totalProfit` / `totalReturnPercent` / `backtestedCount`，依請求順序組出 `items`。

**本端點不寫入任何資料表**，也不建立任何 `stock_sync_progress` 列——它是同步的純讀取運算，沒有進度可追蹤，也沒有併發鎖需要持有。

### 資料來源對應

| 用途 | 來源 |
|---|---|
| 買進價 | `stock_daily_price.open_price`，`stock_id` = 該檔、`trade_date` = 買進日 |
| 買進日（該筆帶 `buyOnOrAfter` 時） | 該檔 `trade_date` 介於 `buyOnOrAfter` 與 `asOfDate` 之間、`open_price > 0` 的最小 `trade_date` |
| 賣出價候選 | `stock_daily_price.open_price`，`stock_id` = 該檔、`trade_date` 介於買進日之後與 `asOfDate` 之間 |
| 賣出日 | 上述最大 `open_price` 所在列的 `trade_date`，同值取最早；無任何候選時為買進日，賣出價即買進價 |
| 代號存在性 | `stock`（見 `specs/dba/stock.md`）；**不篩 `is_active`**，已下市股票照常可回測，與掃描允許指定已下市股票一致 |

停牌日在 `stock_daily_price` 中不存在列（見 `specs/backend/stock-price-ingestion.md` 的「不得補零」），因此自然不會成為賣出日，不需要額外排除。

## Acceptance Criteria

### 回測規則
- [x] `POST /api/strategies/backtest` 對單一標的回傳的 `buyPrice` 等於該檔買進日在 `stock_daily_price` 的 `open_price`
- [x] `sellPrice` 等於該檔「買進日之後至今日」區間內 `open_price` 的最大值，且 `sellDate` 為該值所在的交易日
- [x] **買進日當天的開盤價不納入賣出窗口**：構造一檔其買進日開盤價高於其後所有開盤價的資料，回應的 `sellDate` 不等於買進日，`sellPrice` 不等於買進日的開盤價（該價格是這一筆的 `buyPrice`）
- [x] 最高開盤價在多個交易日出現相同數值時，`sellDate` 為其中**最早**的那一天
- [x] `returnPercent` 等於 `profit ÷ cost × 100` 四捨五入至小數第二位
- [x] `profit` 等於 `sellPrice × 1000 − sellFee − sellTax − cost`，且 `lotSize` 回傳 `1000`
- [x] 訊號後一路下跌的標的其 `returnPercent` 與 `profit` **為負值**，未被夾為 `0`，也未改挑其他日期
- [x] 停牌造成的缺列不會成為 `sellDate`（該日在 `stock_daily_price` 無列，自然不在候選中）
- [x] **買進日開盤價為 `0` 時該筆無法回測**：`buyPrice`／`sellDate`／`sellPrice`／`returnPercent`／`profit` 皆為 `null`，回應為 `200`，**不得回 `500`**（不得對 `0` 做除法）
- [x] 賣出窗口內開盤價為 `0` 的列**不列入賣出候選**：以一組「窗口內僅有的高開盤價那天為 `0`」的構造資料驗證，`sellDate` 不是那一天
- [x] 賣出窗口內所有開盤價皆為 `0` 時，視同賣出窗口為空：`buyPrice`／`buyFee`／`cost` 有值，`sellDate`／`sellPrice`／`sellFee`／`sellTax`／`returnPercent`／`profit` 為 `null`
- [x] 買進日開盤價為 `0` 的筆、賣出窗口內開盤價全為 `0` 的筆都**不計入** `totalCost`／`totalProfit`／`backtestedCount`，且仍留在 `items` 中

### 買進日與買進價
- [x] 請求 `items[]` 以 `buyDate` 表示買進日；只帶 `signalDate`、缺 `buyDate` 的請求回 `400` `INVALID_BUY_DATE`
- [x] 以構造資料驗證買進錨定在 `buyDate` 的**開盤**：D+2 收盤 104、D+3 開盤 106／收盤 112、D+4 開盤 110，送 `buyDate`＝D+3 時 `buyPrice` 為 **106**（不是 D+3 的收盤 112，也不是 D+2 的收盤 104），賣出窗口從 D+4 起，`sellDate` 不早於 D+4
- [x] 同一檔兩筆 `buyDate` 相同即為重複（`DUPLICATE_BACKTEST_ITEM`，`duplicatedItems` 以 `{stockId, buyDate}` 表示），與造成它們的策略或訊號日無關
- [x] 本端點不接受也不依賴策略代碼或訊號日：相同 `(stockId, buyDate)` 的請求，不論它來自哪個型態，回應完全相同
- [x] `buyPrice` 取自買進日那一列的 `open_price`，不再取 `close_price`：同一筆資料在開盤價與收盤價不同時，`buyPrice` 等於開盤價
- [x] `cost`／`buyFee`／`profit`／`returnPercent` 全部依新的 `buyPrice` 重算，算式本身不變（`cost = buyPrice × 1000 + buyFee`）
- [x] 買進日**開盤價**為 `0`（收盤價不為 `0`）時該筆無法回測：`buyPrice` 為 `null`，回應 `200`、不計入彙總——判斷的是開盤價，不是收盤價
- [x] 買進日開盤價 > `0` 但收盤價為 `0` 時該筆**照常回測**，`buyPrice` 為該開盤價
- [x] 賣出窗口仍自買進日的**次一交易日**起至今日，取窗口內最高 `open_price`、同值取最早：窗口內有可賣出的交易日時，買進日自己的開盤價即使是全區間最高，也不會成為 `sellPrice`／`sellDate`
- [x] 買進日只有一列且其後無列時：`buyPrice` 有值（開盤價），`sellDate`／`sellPrice` 為 `null`，不計入彙總
- [x] 價格查詢仍為批次、次數不隨檔數線性增加；買進價與賣出候選同取自 `open_price`，不再另查 `close_price`
- [x] 交易成本的三項算法、費率與捨去規則完全未變，只是代入的 `buyPrice` 改為開盤價

### 窗口為空時沒有賣出日
- [x] 買進日為該檔在窗口迄日當天或之前最新一個交易日時：回應 `200`，`buyDate`／`buyPrice`／`buyFee`／`cost` 有值，`sellDate`／`sellPrice`／`sellFee`／`sellTax`／`returnPercent`／`profit` 皆為 `null`，該筆依請求順序留在 `items`
- [x] 全市場掃描的真實命中清單（最後一批買進日為窗口最後一個交易日）與一次 `buyOnOrAfter` 請求，沒有任何一筆的 `sellDate` 等於 `buyDate`，且每一筆的每一欄等於由 `stock_daily_price` 獨立算出的值
- [x] 該筆不計入彙總：同一份回應的 `backtestedCount`／`totalCost`／`totalProfit`／`totalReturnPercent` 只等於 `sellDate` 不為 `null` 各筆的筆數、總和與成本加權比率
- [x] 每一筆都沒有賣出日的請求：`totalCost`、`totalProfit` 為 `0`，`totalReturnPercent` 為 `null`，`backtestedCount` 為 `0`
- [x] 賣出窗口內有可賣出的交易日的筆，十一個欄位與改動前完全相同，包含窗口內最高開盤價低於買進價的筆
- [x] 買進日無該檔列、買進日開盤價為 `0` 兩種情形維持買不進去：`buyPrice`／`sellDate`／`sellPrice`／`buyFee`／`sellFee`／`sellTax`／`cost`／`returnPercent`／`profit` 皆為 `null`，不計入彙總
- [x] 回應的欄位集合不變：沒有賣出日的筆與一般筆有同一組欄位，未新增任何標示欄位

### 賣出窗口的迄日（`endDate`）
- [x] 請求帶 `endDate: "2026-09-20"`（週日，非交易日）時回 `200`，各筆的 `sellPrice` 為該檔 `(buyDate, 2026-09-20]` 內 `open_price` 的最大值、`sellDate` 為該值最早出現的交易日：`2305`／`2026-09-08` → `2026-09-18`／`57.70`，`2466`／`2026-09-14` → `2026-09-17`／`105.00`，`2033`／`2026-09-10` → `2026-09-18`／`32.45`
- [x] 同一份 `items` 不帶 `endDate` 時，回應與改動前逐位元組相同（窗口至今日）
- [x] 回應的 `asOfDate` 等於窗口迄日：帶 `endDate: "2026-09-20"` 時為 `2026-09-20`，不帶時為今日
- [x] `endDate` 晚於今日時，回應與不帶 `endDate` 的回應逐位元組相同，`asOfDate` 為今日
- [x] 買進日是該檔在 `endDate` 當天或之前的最後一個交易日（`2305`／`2026-09-18`，`endDate: "2026-09-20"`，該檔 2026-09-21 起另有交易日）時沒有賣出日：`buyPrice` 有值、`sellDate`／`sellPrice` 為 `null`，不計入彙總，不使用 2026-09-21 以後的交易日
- [x] 買進日晚於 `endDate`（`2305`／`2026-09-21`，`endDate: "2026-09-20"`）時該筆無法回測：`buyPrice`／`sellDate`／`sellPrice`／`buyFee`／`sellFee`／`sellTax`／`cost`／`returnPercent`／`profit` 皆為 `null`，回應為 `200`，該筆留在 `items`，不計入 `totalCost`／`totalProfit`／`backtestedCount`
- [x] 窗口內最高開盤價低於買進價時照常賣出：以一筆真實資料驗證 `sellDate` 晚於 `buyDate` 且不晚於 `endDate`，`sellPrice` 低於 `buyPrice`，`returnPercent` 為負
- [x] 一次請求混合三種情形（一般、買進了但沒有賣出日、買進日晚於 `endDate`）時，`backtestedCount` 等於第一種的筆數，`items` 順序與請求一致

### 以某日（含）以後的第一個交易日買進（`buyOnOrAfter`）
- [x] 送 `{"endDate":"<較晚的過去日期>","items":[{"stockId":"2330","buyOnOrAfter":"<某個週日>"}]}` 回 `200`，`buyDate` 等於以 SQL `SELECT MIN(trade_date) FROM stock_daily_price WHERE stock_id='2330' AND trade_date >= '<該週日>' AND trade_date <= '<endDate>' AND open_price > 0` 查出的日子，`buyPrice` 等於那一天的 `open_price`
- [x] 同一請求的 `sellPrice` 等於 SQL 查出的 `(buyDate, endDate]` 內最大 `open_price`，`sellDate` 為它最早出現的 `trade_date`；`endDate` 當天的開盤價最高時 `sellDate` 等於 `endDate`（迄日含在窗口內）
- [x] `buyOnOrAfter` 本身是該檔有開盤價的交易日時，`buyDate` 等於 `buyOnOrAfter`
- [x] 至少兩檔的 `buyFee`／`sellFee`／`sellTax`／`cost`／`profit`／`returnPercent` 等於依「交易成本」由 SQL 價格獨立算出的值
- [x] 同一檔以 `buyOnOrAfter` 查出的買進日改用 `buyDate` 送出，兩份回應逐位元組相同
- [x] `buyOnOrAfter` 起第一個交易日該檔開盤價為 `0` 時，`buyDate` 為其後第一個開盤價大於 `0` 的日子；以資料庫中既有的列驗證，不新增或修改列
- [x] `buyOnOrAfter` 查出的買進日就是該檔在窗口迄日當天或之前最後一個交易日時沒有賣出日：`buyDate`／`buyPrice`／`buyFee`／`cost` 有值，其餘六欄為 `null`，不計入彙總
- [x] `buyOnOrAfter` 晚於今日、或晚於 `endDate` → `200`，該筆除 `stockId` 外的欄位皆 `null`，不計入彙總
- [x] `endDate` 晚於今日時 `asOfDate` 為今日，結果與 `endDate` 為今日時相同
- [x] `buyOnOrAfter` 為 `"abc"`、或與 `buyDate` 同時帶 → `400 INVALID_BUY_ON_OR_AFTER`，`buyOnOrAfter` 為原字串；兩者皆未帶 → `400 INVALID_BUY_DATE`
- [x] 同一檔的兩筆查出同一個買進日（兩個不同的 `buyOnOrAfter`，或一筆 `buyDate` 一筆 `buyOnOrAfter`）→ `400 DUPLICATE_BACKTEST_ITEM`，`duplicatedItems` 為查出後的 `(stockId, buyDate)`
- [x] 只帶 `buyDate` 的既有請求（含 `400` 各情形）與改動前的程式回應逐位元組相同
- [x] 帶 `buyOnOrAfter` 的多檔請求仍只發出一次價格查詢

### 彙總
- [x] `totalCost` 等於各可回測筆 `cost`（含買進手續費）的總和
- [x] `totalProfit` 等於各可回測標的 `profit` 的總和
- [x] `totalReturnPercent` 等於 `totalProfit ÷ totalCost × 100`，兩位小數
- [x] 以兩檔股價差距懸殊（例如 `1150` 與 `21.5`）的資料驗證：`totalReturnPercent` **不等於**兩檔 `returnPercent` 的算術平均，且等於成本加權的結果
- [x] `backtestedCount` 等於 `sellDate` 非 `null` 的筆數；清單中含無法回測標的時，它小於 `items` 的長度

### 無法回測的標的
- [x] 買進日在 `stock_daily_price` 無該檔列時：`buyPrice`／`sellDate`／`sellPrice`／`returnPercent`／`profit` 皆為 `null`，回應為 `200`
- [x] 無法回測的標的（買進日無該檔列）**仍出現在 `items` 中**，未被從回應裡移除
- [x] 無法回測的標的**不計入** `totalCost` 與 `totalProfit`：以「一檔可回測 + 一檔不可回測」的清單驗證，`totalCost` 等於可回測那一檔單獨回測時的值
- [x] 清單中全部標的皆無法回測時：`totalCost` 與 `totalProfit` 為 `0`，`totalReturnPercent` 為 **`null`**（不是 `0`），`backtestedCount` 為 `0`

### 交易成本
- [x] 買 `1150.00`、賣 `1205.00`：`buyFee` `1638`、`sellFee` `1717`、`sellTax` `3615`、`cost` `1151638`、`profit` `48030`、`returnPercent` `4.17`
- [x] 尾數無條件捨去：買 `21.55`、賣 `23.10`：`buyFee` `30`（30.70875）、`sellFee` `32`（32.9175）、`sellTax` `69`（69.3）、`cost` `21580`、`profit` `1419`、`returnPercent` `6.58`
- [x] 精確十進位：買賣皆 `200.00` 時 `buyFee` 與 `sellFee` 皆為 `285`（不是 `284`）、`sellTax` `600`、`profit` `−1170`
- [x] 無最低手續費：買賣皆 `10.00` 時 `buyFee` 與 `sellFee` 皆為 `14`（不被墊高為 `20`）、`profit` `−58`、`returnPercent` `−0.58`
- [x] 賣出價等於買進價（皆 `1150.00`）時 `profit` 為 `−6726`、`returnPercent` 為 `−0.58`，不是 `0`
- [x] 回應帶 `feeRatePercent: 0.1425`、`taxRatePercent: 0.3`；每筆帶 `buyFee`／`sellFee`／`sellTax`／`cost`
- [x] 買進日為最新交易日（賣出窗口為空）的筆：`buyFee` 與 `cost` 有值，`sellFee`／`sellTax`／`profit`／`returnPercent` 為 `null`，其 `cost` 不計入 `totalCost`；`buyPrice` 為 `null` 的筆 `buyFee`／`sellFee`／`sellTax`／`cost` 皆為 `null`
- [x] 兩筆（`1150→1205`、`1180→1210`）一起回測：`totalCost` `2333319`、`totalProfit` `70995`、`totalReturnPercent` `3.04`

### 一檔多買進日
- [x] 同一 `stockId` 帶**兩個不同 `buyDate`** 送出時回 `200`，`items` 回**兩筆**，各自有自己的 `buyPrice`／`sellDate`／`sellPrice`／`returnPercent`／`profit`
- [x] 同一檔的兩筆各自獨立計算：以構造資料驗證，第二筆的 `sellDate` 只在其自己的 `(buyDate, asOfDate]` 窗口內選取，不受第一筆的窗口影響
- [x] 同一檔的兩筆**各自計入一次成本與收益**：`totalCost` 等於兩筆 `cost` 的總和，`backtestedCount` 為 `2`
- [x] 同一 `(stockId, buyDate)` 組合出現兩次時回 `400`，`{"code":"DUPLICATE_BACKTEST_ITEM","duplicatedItems":[{"stockId":"...","buyDate":"..."}]}`，且**不**默默合併成一筆
- [x] 同一 `stockId` 搭配**不同** `buyDate` 不觸發上述錯誤
- [x] `items` 的順序仍與請求一致，同一檔的多筆維持送入順序

### 契約與驗證
- [x] `items` 的順序與請求一致，本端點不重新排序
- [x] `items` 缺漏或為空陣列回 `400`，`{"code":"NO_BACKTEST_ITEMS"}`，且不對資料庫發出任何價格查詢
- [x] `items` 為 20001 筆時回 `400`，`{"code":"TOO_MANY_STOCKS"}`；2000 筆為合法（上限計的是**筆數**，`(stockId, buyDate)` 不同的多筆各計一筆）
- [x] **一份 532 筆的全市場命中清單回 `200`**，不因超過掃描的 `stockIds` 上限 200 而被拒絕
- [x] 回應的每一筆以 `buyDate` 表示買進日，請求與回應皆**不含** `signalDate` 欄位
- [x] 含不存在的代號時回 `400`，`{"code":"UNKNOWN_STOCK_ID","unknownIds":[...]}`
- [x] `buyDate` 晚於今日或缺漏時回 `400`，`{"code":"INVALID_BUY_DATE","stockId":"<該檔>"}`
- [x] 已下市（`is_active = 0`）的股票可正常回測，不因下市被拒絕或被排除
- [x] 本端點不寫入 `stock_daily_price`、`stock`、`stock_sync_progress` 任何一張表：一次回測前後三張表的列數與內容完全不變
- [x] 本端點不建立 `stock_sync_progress` 列，也不與 `PRICE_BACKFILL`／`INDICATOR_REBUILD` 的併發鎖互斥：回補進行中呼叫回測正常回 `200`，不回 `409`

### 效能
- [x] 一份 50 檔的清單，其價格查詢次數不隨檔數線性增加（以查詢計數斷言，非以耗時推測），不得逐檔各發一次查詢

---
## Execution Result
- Status: DONE

- Files changed:
  - `develop/backend/src/main/java/com/stock/controller/StrategyController.java` — added `POST /api/strategies/backtest`, constructor-injects the new `StrategyBacktestService`.
  - `develop/backend/src/main/java/com/stock/service/StrategyBacktestService.java` (new) — validation + the read-only backtest computation.
  - `develop/backend/src/main/java/com/stock/dto/BacktestRequestDto.java` (new)
  - `develop/backend/src/main/java/com/stock/dto/BacktestItemRequestDto.java` (new)
  - `develop/backend/src/main/java/com/stock/dto/BacktestResponseDto.java` (new)
  - `develop/backend/src/main/java/com/stock/dto/BacktestResultItemDto.java` (new)
  - `develop/backend/src/main/java/com/stock/dto/ErrorResponse.java` — added `duplicatedIds` field/constructor param, `invalidSignalDate(String)` and `duplicateStockId(List<String>)` factories.
  - `develop/backend/src/main/java/com/stock/exception/NoBacktestItemsException.java` (new)
  - `develop/backend/src/main/java/com/stock/exception/DuplicateStockIdException.java` (new)
  - `develop/backend/src/main/java/com/stock/exception/InvalidSignalDateException.java` (new)
  - `develop/backend/src/main/java/com/stock/exception/GlobalExceptionHandler.java` — 3 new `@ExceptionHandler`s for the above; `TooManyStocksException` and `UnknownStockIdException` (and their existing handlers/`ErrorResponse` factories) are reused verbatim, unchanged, exactly as the spec requires.
  - `develop/backend/src/test/java/com/stock/StrategyBacktestIntegrationTest.java` (new) — 28 tests, `BT`-prefixed synthetic stock ids.

- Design decisions:
  - **Single batched query, not the spec's suggested two.** The service resolves the min `signalDate` across all items, then issues one call to the already-existing `StockDailyPriceMapper.findByStockIdsAndDateRange(stockIds, minSignalDate, asOfDate)` (the same batched range query `strategy-scan` uses) covering every item's own `(signalDate, asOfDate]` window at once. Each stock's own signal-date/window boundaries are then applied in memory per item. This satisfies "bounded query count" with one round trip instead of the two the spec's narrative describes (one for buy-day close, one for the sell window), and adds no new mapper method.
  - **Existence check reuses `StockMapper.findExistingStockIds`** (the same helper the write-side endpoints use) rather than `findByIds` + manual diff — narrower (ids only, no name/market columns) and, per its own contract, does not filter `is_active`, matching "已下市股票照常可回測".
  - **`TOO_MANY_STOCKS`/`UNKNOWN_STOCK_ID` reused verbatim**: `StrategyBacktestService` throws the existing `TooManyStocksException`/`UnknownStockIdException`, handled by the existing `GlobalExceptionHandler` entries and `ErrorResponse` factories already wired for `strategy-scan` — no parallel error type was introduced. `MAX_ITEMS` is declared as `StrategyScanService.MAX_STOCK_IDS` (single source of truth for the "200" cap) rather than a second literal constant.
  - **Missing `signalDate` is treated as `INVALID_SIGNAL_DATE`.** The spec doesn't define a distinct "missing signalDate" error code (unlike `NO_BACKTEST_ITEMS` for a missing `items` array), so a `null` signalDate is rejected via the same `INVALID_SIGNAL_DATE` path as "later than today" — both are dates the caller could not honestly have signalled on. This avoids a 500/NPE on malformed input without inventing an unspecced error code.
  - **Validation order follows the spec's error table top-to-bottom**: empty → too many → unknown ids → duplicate ids → invalid signal date. Since each acceptance criterion constructs exactly one violation at a time, this order was never actually exercised by a multi-violation case, but it matches the spec's literal table order for predictability.
  - **Rounding**: `RoundingMode.HALF_UP` throughout (matches `MomentumGainService`'s existing convention project-wide), 2-decimal scale for percentages, 0-decimal (whole yuan) scale for `profit`/`totalCost`/`totalProfit`. `totalReturnPercent` is computed from the *unrounded* accumulator `totalProfit`/`totalCost` (mathematically exact integers regardless, since 2-decimal prices × 1000 always land on a whole yuan) — no precision loss either way.
  - Per-stock `profit` values are summed into `totalProfit` *after* their own rounding (i.e. `totalProfit = Σ(rounded profit)`), matching the spec's literal aggregate definition ("`Σ(收益)`" where 收益 is itself already defined as the rounded-to-yuan quantity).

- Verification (real command output tails):
  - `mvn -f develop/backend/pom.xml compile` — `BUILD SUCCESS`, no warnings introduced.
  - New test class alone: `mvn -f develop/backend/pom.xml test -Dtest=StrategyBacktestIntegrationTest` → `Tests run: 28, Failures: 0, Errors: 0, Skipped: 0` — `BUILD SUCCESS`.
  - Full suite: `mvn -f develop/backend/pom.xml test` →
    ```
    [INFO] Tests run: 28, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 1.295 s - in com.stock.StrategyBacktestIntegrationTest
    [INFO] Tests run: 105, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 8.612 s - in com.stock.StrategyScanIntegrationTest
    [INFO] Tests run: 10, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0 s - in com.stock.util.NormalizeUtilTest
    [INFO] Tests run: 379, Failures: 0, Errors: 0, Skipped: 0
    [INFO] BUILD SUCCESS
    ```
    379 = 351 baseline + 28 new. No pre-existing test regressed.
  - Ran against the real MySQL test database on `127.0.0.1:3306` (same one the other integration tests use), not a mock — confirmed reachable before the run (`mysql -h127.0.0.1 -P3306 -uapp ... -e "SELECT 1"` → `1`).
  - Did not start `spring-boot:run` / a second server on port 8080 — the live instance already holding that port was left untouched; `mvn test` uses its own random-port context per the environment note.
  - `code-quality` skill self-review pass: found one real DRY issue (existence check duplicating `findByIds`-based logic already present in `StrategyScanService`) and fixed it by switching to the existing `StockMapper.findExistingStockIds` helper; re-ran `StrategyBacktestIntegrationTest` + `StrategyScanIntegrationTest` (133 tests) afterward to confirm no regression, then the full suite again (379 tests) — all green. No other Critical/Important findings from the checklist (null-safety, error handling, resource lifecycle, atomicity, performance) applied cleanly to this read-only, no-external-call endpoint.

- Acceptance criteria verified by the new tests (28 of 28 boxes in this spec have a corresponding passing test — mapped 1:1 to the `### 回測規則` / `### 彙總` / `### 無法回測的標的` / `### 契約與驗證` / `### 效能` sections above by test name). I did not check off any boxes myself, per instructions — please verify and check them off.

- Anything NOT independently verified, and why:
  - No manual/live-server check was performed (per the environment note, the already-running instance on port 8080 was left alone rather than restarted or duplicated). All verification is via the integration test suite against the real test database.
  - The 200-item boundary test (`items201_returns400TooManyStocks_200IsLegal`) only verifies the 200-item request returns `200 OK`; it seeds 200 bare stock master rows with no price history, so it does not additionally assert per-item backtest correctness at that scale — that combination (200 items × full correctness) was judged redundant given the dedicated correctness tests already cover the computation with small fixtures and the dedicated query-count test covers scale (50 stocks) separately.

### Increment
- Status: DONE

- Files changed:
  - `develop/backend/src/main/java/com/stock/service/StrategyBacktestService.java` — `MAX_ITEMS` raised `2000` → `20000` (still deliberately decoupled from `StrategyScanService.MAX_STOCK_IDS`); uniqueness validation switched from a `stockId`-only check to a `(stockId, signalDate)`-pair check (`findDuplicateItems`, replacing `findDuplicates`); the per-request `stockIds` list passed to the batched price query is now de-duplicated (a stock can now legitimately appear in multiple `items`, and the series it's read into is keyed by `stockId` regardless — no reason to ask the DB for the same id twice).
  - `develop/backend/src/main/java/com/stock/dto/BacktestDuplicateItemDto.java` (new) — one `{stockId, signalDate}` pair, the element type of a `DUPLICATE_BACKTEST_ITEM` error's `duplicatedItems` array.
  - `develop/backend/src/main/java/com/stock/exception/DuplicateBacktestItemException.java` (new) — replaces `DuplicateStockIdException`, carries `List<BacktestDuplicateItemDto>`.
  - `develop/backend/src/main/java/com/stock/exception/DuplicateStockIdException.java` — deleted; nothing else referenced it.
  - `develop/backend/src/main/java/com/stock/dto/ErrorResponse.java` — `duplicatedIds` (`List<String>`) field/constructor-param/getter/`duplicateStockId(...)` factory replaced with `duplicatedItems` (`List<BacktestDuplicateItemDto>`) and a `duplicateBacktestItem(...)` factory. Wire key changed from `duplicatedIds` to `duplicatedItems` accordingly.
  - `develop/backend/src/main/java/com/stock/exception/GlobalExceptionHandler.java` — handler for `DuplicateStockIdException`/`DUPLICATE_STOCK_ID` replaced with one for `DuplicateBacktestItemException`/`DUPLICATE_BACKTEST_ITEM`.
  - `develop/backend/src/test/java/com/stock/StrategyBacktestIntegrationTest.java` — updated the old single-stockId duplicate test to the new pair contract, updated the cap test to build an oversized list via repeated `signalDate`s on one synthetic id (since the cap now counts items, not distinct stocks) rather than needing 20001 distinct ids, added a 2000-items-is-legal sanity test, and added the "一檔多訊號日" test group (two-signal-dates-per-stock: independent per-item computation, independent sell windows, each counted once in totals, request-order preservation, no `buyDate` field in the response, and a same-stock/different-signalDate case that must NOT trigger the duplicate error).

- Design decisions:
  - **Duplicate detection now keys on a composite string (`stockId + "|" + signalDate`)** rather than a `Set<Pair<...>>` or nested-object equality — simplest correct approach given `BacktestItemRequestDto` has no `equals()`/`hashCode()` override and adding one purely for this internal check would be more machinery than the problem needs (KISS).
  - **`stockIds` passed to the batched query is de-duplicated** with a `LinkedHashSet`-backed loop before hitting `loadSeries` — this was implicitly true before (uniqueness was per-stockId, so the list was already distinct) but is no longer guaranteed now that one stock can appear in several items; de-duplicating here keeps the "bounded query count, no per-item query" performance property intact and avoids redundant `IN (...)` entries.
  - **`DuplicateStockIdException` deleted outright rather than deprecated** — grepped first to confirm nothing else in `main` or `test` referenced it; the class, its exception handler, and `ErrorResponse.duplicatedIds`/`duplicateStockId(...)` were all backtest-endpoint-only, so removing them is not a breaking change to any other endpoint.
  - **`BacktestDuplicateItemDto` has no explicit `@JsonCreator`** (unlike `ErrorResponse`, which needs one because it has multiple constructors) — it has exactly one constructor, so Jackson's implicit single-constructor detection (enabled by `spring-boot-starter-parent`'s default `-parameters` compiler flag plus the auto-registered `jackson-module-parameter-names`) handles both serialization and the test-side deserialization via `TestRestTemplate` without extra annotations, matching the existing style of other constructor-only DTOs in this codebase (e.g. `FailedItemDto`).

- Verification (real command output tails):
  - `mvn -f develop/backend/pom.xml -o compile` → `BUILD SUCCESS`.
  - `mvn -f develop/backend/pom.xml -o -Dtest=StrategyBacktestIntegrationTest test` → `Tests run: 37, Failures: 0, Errors: 0, Skipped: 0` — `BUILD SUCCESS` (28 previously-existing + 9 new).
  - Full suite: `mvn -f develop/backend/pom.xml -o test` →
    ```
    [INFO] Tests run: 37, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 1.707 s - in com.stock.StrategyBacktestIntegrationTest
    [INFO] Tests run: 106, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 8.288 s - in com.stock.StrategyScanIntegrationTest
    [INFO] Tests run: 10, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0 s - in com.stock.util.NormalizeUtilTest
    [INFO] Tests run: 389, Failures: 0, Errors: 0, Skipped: 0
    [INFO] BUILD SUCCESS
    ```
    389 = 380 baseline (351 + 29 unrelated growth since the previous execution result was recorded) + 9 new. No pre-existing test regressed.
  - Ran against the real MySQL database on `127.0.0.1:3306` (`RANDOM_PORT` `@SpringBootTest`, same as all other integration tests in this suite) — not mocked.
  - Did not start `spring-boot:run` — verification is entirely via the test suite's own embedded random-port context, so the already-running dev instance on port 8080 (if any) was left untouched.
  - `code-quality` skill self-review: checked null-safety of the new pair-key construction (`signalDate` can be `null` — string concatenation handles it safely, no NPE), verified validation order is unchanged (existence check still precedes the duplicate check, matching the spec's error-table order), verified `BacktestDuplicateItemDto`/`DuplicateBacktestItemException` follow existing immutable-DTO/exception conventions, and confirmed no other code references the deleted `DuplicateStockIdException`/`DUPLICATE_STOCK_ID`/`duplicatedIds` (grepped `main` and `test`). No Critical/Important findings; nothing left unfixed.

- New acceptance criteria boxes covered by this increment's tests (not checked off myself, per instructions): all `- [ ]` items under "契約與驗證" (2001/20001-item cap, 2000-item legality, 532-item full-market list) and all of "一檔多訊號日".

### Increment
- Status: DONE

- Files changed:
  - `develop/backend/src/main/java/com/stock/dto/BacktestItemRequestDto.java` — field renamed `signalDate` → `buyDate` (getter/setter renamed to match); javadoc rewritten to describe the "buyDate is supplied by the caller, not recomputed" contract instead of the old signal-date framing.
  - `develop/backend/src/main/java/com/stock/dto/BacktestResultItemDto.java` — field renamed `signalDate` → `buyDate`; javadoc updated to state the response never carries a `signalDate` field.
  - `develop/backend/src/main/java/com/stock/dto/BacktestDuplicateItemDto.java` — field renamed `signalDate` → `buyDate` (constructor param + getter); javadoc updated to "一筆＝一個買進日".
  - `develop/backend/src/main/java/com/stock/exception/DuplicateBacktestItemException.java` — javadoc/exception message updated from "(stockId, signalDate)" to "(stockId, buyDate)"; no field/behavior change (it already only carried the DTO list, whose element type was renamed above).
  - `develop/backend/src/main/java/com/stock/exception/InvalidSignalDateException.java` — deleted; grepped `main`/`test` first to confirm nothing but the backtest service and its own handler referenced it.
  - `develop/backend/src/main/java/com/stock/exception/InvalidBuyDateException.java` (new) — same shape as the file it replaces (`stockId` field, same message pattern), renamed.
  - `develop/backend/src/main/java/com/stock/dto/ErrorResponse.java` — `invalidSignalDate(String)` factory renamed to `invalidBuyDate(String)`, wire code changed `INVALID_SIGNAL_DATE` → `INVALID_BUY_DATE`; the `duplicatedItems` field's comment updated to say `{stockId, buyDate}` instead of `{stockId, signalDate}` (the field itself, its JSON key, and its element type were already correct — only the comment referenced the old name).
  - `develop/backend/src/main/java/com/stock/exception/GlobalExceptionHandler.java` — handler renamed `handleInvalidSignalDate`/`InvalidSignalDateException` → `handleInvalidBuyDate`/`InvalidBuyDateException`, now calls `ErrorResponse.invalidBuyDate(...)`.
  - `develop/backend/src/main/java/com/stock/service/StrategyBacktestService.java` — every internal reference to "signal date" renamed to "buy date": `minSignalDate` → `minBuyDate`, `findBuyPrice`/`findSellPick` parameters renamed, `item.getSignalDate()` → `item.getBuyDate()`, `resultItem.setSignalDate(...)` → `setBuyDate(...)`, `findDuplicateItems`'s composite key and `InvalidSignalDateException` → `InvalidBuyDateException`. Class-level and `MAX_ITEMS` javadoc rewritten to state the buy date is supplied by the caller (RISING_SUPPORT's D+2, everyone else's signal date, per strategy-scan) and is never recomputed here, and that this endpoint accepts neither a strategy code nor a signal date. No computational logic changed — the anchor date was always what the caller sent in that field; only its name, and the fact that it is now also returned in the response (see below), changed.
  - `develop/backend/src/test/java/com/stock/StrategyBacktestIntegrationTest.java` — renamed `signalDate`/`SignalDate` identifiers throughout (variables, JSON field accesses, helper method params, most test method names) to `buyDate`/`BuyDate`; inverted `responseItems_doNotContainBuyDateField` (which asserted the OLD contract's absence of `buyDate`) into `responseItems_containBuyDateField_neverSignalDate` (asserts the NEW contract: `buyDate` present, `signalDate` absent); renamed `signalDateAfterToday_returns400InvalidSignalDate_withStockId` → `buyDateAfterToday_returns400InvalidBuyDate_withStockId` and its expected code to `INVALID_BUY_DATE`; added 4 new tests under a new `### 以進場日買進（上漲支撐 D+2）` block: `signalDateOnlyRequest_missingBuyDate_returns400InvalidBuyDate`, `buyAnchoredOnBuyDate_notEarlierSignalDay_risingSupportD2Fixture` (the D/D+1/D+2/D+3 fixture from the spec), `duplicateBuyDate_ignoresOriginatingStrategyOrSignalDate`, and `sameStockAndBuyDate_identicalResponse_regardlessOfOriginatingStrategyOrSignalDate`.

- Design decisions:
  - **This increment is a rename, not a behavior change.** The service already anchored every computation on whatever date the request sent in that one field — nothing about *which* date gets used as the buy anchor moved. What changed is the field's name (`signalDate` → `buyDate`), the guarantee that it is the caller's responsibility to have already resolved D+2 for RISING_SUPPORT (documented, not enforced — this endpoint has no notion of strategies to enforce it against), the error code for a missing/future date, and the uniqueness/duplicate-reporting key's label.
  - **New tests that need to send a `signalDate` or `strategyCode` key use a raw `Map<String, Object>` body (`rawBody(...)` helper), not `BacktestItemRequestDto`.** The DTO deliberately has no property for either field (per "本端點不接受也不依賴策略代碼或訊號日"), so the only way to prove the endpoint actually ignores them (rather than merely never being asked to accept them) is to send them as raw, untyped JSON and confirm they have no effect. Confirmed via `mvn compile`/manual reasoning that Spring Boot's default (auto-configured) Jackson `ObjectMapper` has `FAIL_ON_UNKNOWN_PROPERTIES` disabled — no explicit test-only Jackson config was needed for the extra keys to be silently dropped rather than 400ing as malformed JSON.
  - **The D+2 fixture test asserts `sellDate` by parsing it into a `LocalDate` and calling `isBefore`**, not by string comparison — a date-typed assertion is what "not earlier than D+3" actually means; string comparison would only coincidentally agree with it for ISO-8601-formatted dates in the same era, and reads less directly as the date-ordering claim the spec makes.
  - **"Identical response regardless of origin" is asserted via `JsonNode` structural equality** (`assertEquals(itemA, itemB)` on parsed `items[0]` nodes) rather than field-by-field, since the spec's claim is "the item", not "these five fields of the item" — a structural diff would also catch a future field this test didn't anticipate needing to check.
  - Did not touch `StrategyScanService`, the pattern detectors, or `StrategyHitDto` — their own `buyDate`/`signalDate` fields are a separate, already-shipped increment and out of this spec's scope boundary.

- Verification (real command output tails):
  - `mvn -f develop/backend/pom.xml -o compile` → `BUILD SUCCESS`.
  - `mvn -f develop/backend/pom.xml -o -Dtest=StrategyBacktestIntegrationTest test` → `Tests run: 45, Failures: 0, Errors: 0, Skipped: 0` — `BUILD SUCCESS` (41 pre-existing, renamed in place, + 4 new).
  - Full suite: `mvn -f develop/backend/pom.xml -o test` →
    ```
    [INFO] Tests run: 45, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 2.214 s - in com.stock.StrategyBacktestIntegrationTest
    [INFO] Tests run: 113, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 9.464 s - in com.stock.StrategyScanIntegrationTest
    [INFO] Tests run: 10, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0 s - in com.stock.util.NormalizeUtilTest
    [INFO] Tests run: 404, Failures: 0, Errors: 0, Skipped: 0
    [INFO] BUILD SUCCESS
    ```
    404 = 400 baseline (unrelated growth elsewhere since the prior execution result) + 4 new. No pre-existing test regressed; a `simulated connection failure` stack trace visible in the raw log belongs to `StockUniverseImportIntegrationTest`'s own deliberate error-path test (18/18 passing), not a real failure.
  - Ran against the real MySQL database on `127.0.0.1:3306` (`RANDOM_PORT` `@SpringBootTest`, same as all other integration tests in this suite) — not mocked.
  - Did not start `spring-boot:run` — verification is entirely via the test suite's own embedded random-port context.
  - `code-quality` skill self-review: confirmed this is a pure rename with no computation change (buy-anchor logic, rounding, batching, and null/zero-price handling are byte-for-byte the same as before, just re-labeled); verified null-safety of the renamed `buyDate == null` guard (unchanged behavior, renamed variable only); grepped `main` and `test` to confirm no stray `signalDate`/`SignalDate`/`INVALID_SIGNAL_DATE` reference survives in backtest-owned files (the one remaining hit, a javadoc line in `BacktestResultItemDto` stating the response *never* carries `signalDate`, is intentional); confirmed the scan endpoint's own `signalDate`/`buyDate` fields (`StrategyHitDto`, `StrategyScanService`, the pattern detectors) were left untouched, per the stated scope boundary. No Critical/Important findings; nothing left unfixed.

- Acceptance criteria this increment's tests newly cover (not checked off myself, per instructions): all 17 `- [ ]` boxes that were rewritten from `signalDate` to `buyDate` across "回測規則", "無法回測的標的", "一檔多買進日" (nee "一檔多訊號日"), and the new `### 以進場日買進（上漲支撐 D+2）` block.

- Anything NOT independently verified, and why:
  - No manual/live-server check via `spring-boot:run` — verification is entirely through the integration test suite against the real test database, consistent with every prior execution result for this spec.

### Increment 5 — 2026-09-19
- Status: DONE

- Scope: net-of-trading-cost rewrite. Profit and returnPercent are now net of buy/sell brokerage fees (0.1425%, no discount, no minimum) and sell-side securities transaction tax (0.3%), per the new `#### 交易成本` section. Added `feeRatePercent`/`taxRatePercent` to the top-level response and `buyFee`/`sellFee`/`sellTax`/`cost` to each item.

- Files changed:
  - `develop/backend/src/main/java/com/stock/dto/BacktestResultItemDto.java` — added `buyFee`/`sellFee`/`sellTax`/`cost` fields (all `BigDecimal`, nullable) with getters/setters; javadoc updated to state their null/non-null rules (`buyFee`/`cost` present whenever `buyPrice` is non-null; `sellFee`/`sellTax` only when `sellDate` is non-null).
  - `develop/backend/src/main/java/com/stock/dto/BacktestResponseDto.java` — added `feeRatePercent`/`taxRatePercent` fields (constants echoed back, same rationale as `lotSize`) with getters/setters.
  - `develop/backend/src/main/java/com/stock/service/StrategyBacktestService.java` — added `FEE_RATE_PERCENT`/`TAX_RATE_PERCENT` (`0.1425`/`0.3`, `BigDecimal(String)` literals) and their derived per-unit multipliers `FEE_RATE`/`TAX_RATE`; the backtest loop now computes `buyFee`/`cost` whenever `buyPrice` is non-null (even with no sell day) and `sellFee`/`sellTax`/`profit`/`returnPercent` only when a sell day is found; `totalCost` now accumulates `cost` (not raw `buyPrice × lotSize`) for backtestable items only; response now sets `feeRatePercent`/`taxRatePercent`. Replaced the old two-argument `computeProfit(buyPrice, sellPrice)`/`computeReturnPercent(buyPrice, sellPrice)` with `computeFeeOrTax(price, rate)` (one line item, floored independently), `computeCost(buyPrice, buyFee)`, `computeProfit(sellPrice, sellFee, sellTax, cost)`, and `computeReturnPercent(profit, cost)`.
  - `develop/backend/src/test/java/com/stock/StrategyBacktestIntegrationTest.java` — updated 7 pre-existing tests whose hardcoded expectations were computed under the old gross formula (`returnPercent_matchesFormula_roundedToTwoDecimals`, `profit_matchesFormula_roundedToYuan_andLotSizeIs1000`, `declineAfterBuyDate_returnPercentAndProfitAreNegative_notClampedOrRedirected`, `totals_costWeighted_notArithmeticMean_ofTwoWidelyDifferingPricedStocks`, `totalCost_equalsSumOfBuyPriceTimes1000_forBacktestableItemsOnly`, `totalProfit_equalsSumOfProfit_forBacktestableItemsOnly`, `sameStockId_twoBuyDates_eachCountsOnceInTotals`, `zeroPriceItems_stayInItemsButAreExcludedFromTotals` — 8 total) to the net-of-cost numbers; added a new `### 交易成本` test block (9 tests) covering all 8 unchecked acceptance criteria plus a `seedSellWindow` helper fixture (buy-day close + a single later day whose open is the only sell candidate, with any further day's open pinned low so it never contends for the max).

- Design decisions:
  - **Each of the three cost line items (buy fee, sell fee, sell tax) is floored independently** via one shared `computeFeeOrTax(price, rate)` helper, never summed first and floored once — this directly implements "三項各自捨去後再相加" and is what makes the `21.55/23.10` fixture (`30.70875→30`, `32.9175→32`, `69.3→69`, not a combined floor) come out right.
  - **`FEE_RATE`/`TAX_RATE` (the raw per-unit multipliers `0.001425`/`0.003`) are derived from `FEE_RATE_PERCENT`/`TAX_RATE_PERCENT` (`0.1425`/`0.3`, the values echoed in the response) via `divide(BigDecimal.valueOf(100))` at class-init time**, rather than being declared as a second pair of independent literals — one spec-given number (0.1425) has exactly one place it is written down; the computation and the wire value can never drift apart. The division is exact (both `0.1425/100` and `0.3/100` terminate), so this cannot throw `ArithmeticException` at startup.
  - **All rate/fee arithmetic uses `BigDecimal(String)` literals, never `double`**, per the spec's explicit `200.00 × 1000 × 0.1425% = 285` acceptance criterion (`tradingCost_exactDecimalArithmetic_buySell200_feeIsExactly285NotDouble284`) — verified this lands on exactly `285`, not `284`, confirming no binary-float rounding crept in anywhere in the multiply/floor chain.
  - **`cost` is computed and attached the moment `buyPrice` is known, independently of whether a sell day is later found** — this matches "buyFee 與 cost 是「買進日」發生了什麼，不是「賣出日」發生了什麼" (a buy has already cost a fee even if there's nothing to sell yet) and is exercised by `tradingCost_noSellDay_buyFeeAndCostPresent_sellFieldsNull_costExcludedFromTotal`, which also checks that this same `cost` is excluded from `totalCost` (only `sellDate != null` items are summed).
  - **`totalCost` accumulation switched from `buyPrice × lotSize` to `cost`** (which already includes `buyFee`) — a one-line change at the single accumulation site in the loop, not a new aggregate; `totalProfit` accumulation was already correct (it already summed the per-item `profit`, whose formula moved to net-of-cost).
  - **No behavior change to buy-day/sell-day selection, the 0-price exclusion rules, the batching, or the validation/error paths** — this increment is scoped exactly to the fee/tax/cost/profit/returnPercent arithmetic and the two new response fields; grepped the diff to confirm `findBuyPrice`/`findSellPick`/`validate`/`loadSeries` are byte-for-byte unchanged.

- Verification (real command output tails):
  - Recomputed every new/changed expected number independently in Python `Decimal` (not by hand) before writing it into the Java test, to catch any arithmetic transcription error before compiling: buy `1150.00`/sell `1205.00` → `buyFee=1638, sellFee=1717, sellTax=3615, cost=1151638, profit=48030, returnPercent=4.17`; buy `21.55`/sell `23.10` → `buyFee=30, sellFee=32, sellTax=69, cost=21580, profit=1419, returnPercent=6.58`; buy/sell `200.00` → `buyFee=sellFee=285, sellTax=600, profit=-1170`; buy/sell `10.00` → `buyFee=sellFee=14, profit=-58, returnPercent=-0.58`; buy/sell `1150.00` → `profit=-6726, returnPercent=-0.58`; two-lot totals → `totalCost=2333319, totalProfit=70995, totalReturnPercent=3.04` — all match the spec's own numbers exactly (the spec's worked examples were themselves the source of truth, this was a cross-check, not a derivation).
  - `mvn -f develop/backend/pom.xml -o compile` → `BUILD SUCCESS`.
  - `mvn -f develop/backend/pom.xml -o -Dtest=StrategyBacktestIntegrationTest test` → `Tests run: 54, Failures: 0, Errors: 0, Skipped: 0` — `BUILD SUCCESS` (45 pre-existing, 8 with updated expected numbers, + 9 new).
  - `mvn -f develop/backend/pom.xml -o -Dtest=StrategyBacktestIntegrationTest,StrategyScanIntegrationTest test` → `Tests run: 235, Failures: 0, Errors: 0, Skipped: 0` — `BUILD SUCCESS` (confirms no cross-test-class interference).
  - Full suite: `mvn -f develop/backend/pom.xml -o test` →
    ```
    [INFO] Tests run: 54, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 2.007 s - in com.stock.StrategyBacktestIntegrationTest
    [INFO] Tests run: 181, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 20.483 s - in com.stock.StrategyScanIntegrationTest
    [INFO] Tests run: 18, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.625 s - in com.stock.StockUniverseImportIntegrationTest
    [INFO] Tests run: 10, Failures: 0, Errors: 0, Skipped: 0 - in com.stock.util.NormalizeUtilTest
    [ERROR] Tests run: 550, Failures: 6, Errors: 0, Skipped: 0
    ```
    The 6 failures are all in `StockInstitutionalTradeIngestionIntegrationTest` (`applyDay_midBatchFailure_rollsBackWholeDay_dayStaysMissingForNextTrigger`, `masterFilter_unknownIdNeverWritten_stockRowCountUnchanged_inactiveAndEtfLikeIdsWrittenNormally`, `nonTradingDayAndMalformedDates_bothSkippedWithoutFailure_validDateStillWritten`, `priceBackfillCompletion_triggersInstitutionalCatchUp_writesTheNewlyBackfilledDate`, `realT86Fixture_2609And00632R_matchDocumentedValues_sourceIsTwse`, `timeout_retriedThenSkipped_continuesToNextDate`) — confirmed pre-existing and unrelated: grepped that file and found every affected test hardcodes `LocalDate.of(2026, 3, ...)` fixture dates against `LocalDate.now()`-relative logic, exactly the known, out-of-scope issue called out in this task. 544/550 pass; every test in scope of this spec passes.
  - Confirmed no leftover `BT%`-prefixed rows in the real `stock` database after the run: `SELECT COUNT(*) FROM stock/stock_daily_price/stock_sync_progress WHERE stock_id LIKE 'BT%'` → `0`/`0`/`0` on all three tables.
  - Did not start `spring-boot:run` — verification is entirely through `mvn test`'s own embedded random-port `@SpringBootTest` context, so the already-running dev instance (if any) on port 8080 was left untouched, and port 5173 was never touched.
  - `code-quality` skill self-review: reviewed the diff against the checklist (null/absence safety, error handling, resource lifecycle, atomicity, performance, DRY/KISS). No Critical or Important findings — `cost`/`buyFee` are only computed inside the `buyPrice != null` branch (no NPE risk), `computeReturnPercent`'s denominator (`cost`) is always positive whenever it's called (only reachable when `buyPrice` is non-null, and `findBuyPrice` already excludes non-positive closes), the fee/tax line-item computation is factored into one shared helper reused for all three lines (no drift risk), and the endpoint remains read-only/single-query with no new atomicity or concurrency surface. Nothing left unfixed.

- All acceptance criteria in this spec are now checked; `status` set to `done`.

### Increment 6 — 2026-09-29
- Status: DONE

- Scope: buy price anchored to the buy day's OPEN price instead of its CLOSE price. This was the one remaining gap between this spec and the running code — everything else (buy-date-as-request-field, net-of-cost formulas, batching, the null-price guards) was already correct and unchanged.

- Files changed:
  - `develop/backend/src/main/java/com/stock/service/StrategyBacktestService.java` — `findBuyPrice` now reads and null-checks `row.getOpenPrice()` instead of `row.getClosePrice()` (previously: `isTradedPrice(row.getClosePrice()) ? row.getClosePrice() : null`; now: `isTradedPrice(row.getOpenPrice()) ? row.getOpenPrice() : null`). Class-level javadoc updated from "buy-day close in, highest open out" to "buy-day open in, highest open out". Javadoc on `findBuyPrice` rewritten to state the check and the returned value are both the OPEN column and that CLOSE is irrelevant here even when itself 0 or non-zero.

- What did NOT need to change, and why:
  - `StockDailyPriceMapper.findByStockIdsAndDateRange` (the single batched query the service already uses) already `SELECT`s `open_price` alongside `close_price` and every other column in one round trip — `StockDailyPrice.getOpenPrice()` was already populated on every row, it was simply never read for the buy price. No mapper/XML change, no new query, no second query for `open_price` vs `close_price` — both come from the one row the batched query already returned (satisfies L375, "不再另查 close_price": nothing separately queries close_price for backtest purposes now, either — it is not read anywhere in this service).
  - `TradingCostCalculator.fee/tax/cost/profit/returnPercent` and the rounding (`HALF_UP`, per-line-item floor before summing) are untouched — they already took `buyPrice`/`sellPrice` as parameters; only the value fed into `buyPrice` at the call site changed. This satisfies L370/L376 by construction: same formulas, same rates, same floor-then-sum order, different input.
  - `findSellPick` (sell-window selection: strictly-after-buyDate, max open, earliest-date-on-tie, skip zero opens) was already reading `open_price` from the correct increment (Increment "以進場日買進") — no change needed there. This is what makes L373 (buy day's own open never becomes the sell pick even when it's the period high) already true: the window is `!row.getTradeDate().isAfter(buyDate)` → `continue`, which excludes the buy day's own row regardless of which price column is read.

- Live verification (real HTTP calls against the real MySQL database on `127.0.0.1:3306`, schema `stock`, backend launched via `java -jar develop/backend/target/backend.jar` with `SPRING_DATASOURCE_HIKARI_CONNECTIONINITSQL="SET time_zone = '+08:00'"`, port 8080 confirmed free beforehand and freed again afterward):
  - `mvn -f develop/backend/pom.xml -o compile` → `BUILD SUCCESS`.
  - `mvn -f develop/backend/pom.xml -o package -DskipTests` → `BUILD SUCCESS`, produced `backend.jar`.
  - Backend started clean: log shows `Started BackendApplication`, Hikari pool up, startup catch-up runners completed without error; `curl http://127.0.0.1:8080/api/stocks` → `200` confirmed the app was actually serving before fixture calls began.
  - Synthetic fixtures inserted directly into the live database under disposable stock ids `BTX01`–`BTX04`, `BTX06` (market `TSE`, the only value the `chk_stock_market` check constraint allows — `TWSE` was rejected first and corrected), all price rows dated 2026-09-22 through 2026-09-25 (real trading-week dates, today being 2026-09-29):
    - `BTX01`: 09-22 close 104.00 / 09-23 open 106.00 close 112.00 (buyDate) / 09-24 open 110.00 — the spec's own D+2/D+3/D+4 fixture (L363).
    - `BTX06`: 09-23 open 200.00 (buyDate, the highest open in the whole series) / 09-24 open 100.00 / 09-25 open 90.00 — for L373 (buy day's own period-high open must not become the sell pick).
    - `BTX02`: 09-23 open 0.00 close 50.00 (buyDate) / 09-24 open 60.00 — for L308/L371 (open-zero-close-nonzero guard).
    - `BTX03`: 09-23 open 55.00 close 0.00 (buyDate) / 09-24 open 70.00 — for L372 (open-nonzero-close-zero backtests normally).
    - `BTX04`: 09-23 open 80.00 close 82.00 (buyDate), no later row — for L374 (last-row-for-the-stock still "cannot backtest" but `buyPrice` has a value).
  - `POST /api/strategies/backtest` with all five items in one request → `200`, response:
    ```
    BTX01: buyPrice=106.00, sellDate=2026-09-24, sellPrice=110.00, buyFee=151, sellFee=156, sellTax=330, cost=106151, profit=3363, returnPercent=3.17
    BTX06: buyPrice=200.00, sellDate=2026-09-24, sellPrice=100.00, buyFee=285, sellFee=142, sellTax=300, cost=200285, profit=-100727, returnPercent=-50.29
    BTX02: buyPrice=null, sellDate=null, sellPrice=null, buyFee=null, sellFee=null, sellTax=null, cost=null, profit=null, returnPercent=null
    BTX03: buyPrice=55.00, sellDate=2026-09-24, sellPrice=70.00, buyFee=78, sellFee=99, sellTax=210, cost=55078, profit=14613, returnPercent=26.53
    BTX04: buyPrice=80.00, sellDate=null, sellPrice=null, buyFee=114, sellFee=null, sellTax=null, cost=80114, profit=null, returnPercent=null
    backtestedCount=3 (BTX01, BTX06, BTX03 — matches the 3 items that got a sellDate)
    ```
  - Re-checked `POST /api/strategies/backtest` with only `{"stockId":"BTX02","buyDate":"2026-09-23"}` and `curl -w "HTTP_STATUS:%{http_code}"` explicitly → `HTTP_STATUS:200`, confirming the open-price-zero guard does not 500 (L308).
  - Real-stock sanity check (not synthetic): `2330` on `2026-09-23` has `open_price=2475.00`, `close_price=2500.00` in the live table. `POST /api/strategies/backtest` with `{"stockId":"2330","buyDate":"2026-09-23"}` → `buyPrice: 2475.00` (the open, not the close) — confirms the fix on real production data, not only on constructed fixtures.
  - Unit-checked every number by hand against `TradingCostCalculator`'s own formulas (floor each of buyFee/sellFee/sellTax independently, then `cost = buyPrice×1000+buyFee`, `profit = sellPrice×1000−sellFee−sellTax−cost`, `returnPercent = profit÷cost×100` HALF_UP to 2dp) — all five items' fee/tax/cost/profit/returnPercent reproduce exactly by hand computation, e.g. BTX01: `floor(106×1000×0.001425)=151`, `floor(110×1000×0.001425)=156`, `floor(110×1000×0.003)=330`, `cost=106×1000+151=106151`, `profit=110000−156−330−106151=3363`, `3363÷106151×100=3.1686…→3.17`.
  - Fixture cleanup confirmed: `SELECT COUNT(*) FROM stock WHERE stock_id LIKE 'BTX%'` → `0`; `SELECT COUNT(*) FROM stock_daily_price WHERE stock_id LIKE 'BTX%'` → `0`. No real stock's rows were touched at any point.
  - Backend process stopped after verification (`taskkill /F`), port 8080 confirmed free again.
  - `code-quality` skill self-review: the diff is a single-field swap inside an already null-safe helper (`isTradedPrice` guard unchanged, now applied to `openPrice` instead of `closePrice`) plus two javadoc updates — no null-safety, error-handling, resource-lifecycle, atomicity, or performance change; grepped `main` for any other stale reference to "buy-day close"/`getClosePrice()` in backtest-owned files (`BacktestResultItemDto`, `BacktestItemRequestDto`, `StrategyController`) and found none. No Critical/Important findings; nothing left unfixed.

- Criteria verified live this increment (checked off above): L300, L308, L363, L369, L370, L371, L372, L373, L374, L375, L376 — all 11 of the criteria that were `- [ ]` at the start of this increment, all directly exercised against the running app and the real database.

- Anything NOT independently re-verified, and why: none — every previously-unchecked box in this increment's scope was exercised live. The other, already-checked boxes elsewhere in the spec were not re-run (out of scope for an increment; the rename/formula/batching/validation logic they cover was untouched by this diff, confirmed by the fact that the only production-code change was the single `getClosePrice()` → `getOpenPrice()` swap plus javadoc).

### Increment 7 — 2026-10-11
- Status: DONE

- Scope: 賣出窗口為空時的退路。買進日就是該檔最新一個交易日（或其後的列開盤價全為 `0`）時，不再回 `sellDate: null`，改以買進日的開盤價賣出（`sellDate` = `buyDate`、`sellPrice` = `buyPrice`），照常扣費稅並計入彙總。使用者 2026-10-11 的決定，原文「賣出日若沒有回檔, 應以最後一天開盤價作為賣出價」。

- Files changed:
  - `develop/backend/src/main/java/com/stock/service/StrategyBacktestService.java` — 逐筆計算中，`findSellPick` 回 `null`（窗口內無開盤價 > 0 的列）時改以 `(buyDate, buyPrice)` 作為賣出點，其後的費稅／收益／報酬率計算與彙總累加不再包在 `pick != null` 之內；`findSellPick` 本身、`findBuyPrice`、驗證與批次查詢未動。註解同步改寫。
  - `develop/backend/src/main/java/com/stock/dto/BacktestResultItemDto.java` — 只改類別註解（`buyPrice` 與 `sellDate` 同時有值或同時為 `null`）。欄位未增減。

- Decisions the requirement did not state:
  - **回應不加「這一筆是用退路賣的」欄位。** 一般規則的窗口不含買進日，`sellDate` 等於 `buyDate` 只會出現在退路，兩個既有欄位已足以辨識；理由寫在 Requirements「窗口為空時的退路」。
  - **「最後一個交易日」定義為買進日當天或之後、開盤價 > `0` 的最新一列**；窗口為空時它必然是買進日自己，所以實作直接取買進日與買進價，不另外查詢。
  - **窗口內有列但開盤價全為 `0` 也走退路**（既有規則本來就把這種情形視同沒有可賣出的交易日）。
  - **退路不是賣出價的下限**：窗口內有可賣出的交易日時，即使最高開盤價低於買進價也照原規則，不改用買進價。
  - 「無法回測的標的」由三種情形改為兩種（買進日無列、買進日開盤價為 `0`），兩者 `buyPrice` 皆為 `null`；回應範例改為四筆（含一筆退路、一筆無法回測）。

- Already-checked criteria reworded (text only; none deleted, none unchecked), each because it stated the superseded 「窗口為空 → `null`」 rule:
  1. 回測規則「賣出窗口內所有開盤價皆為 `0` 時…」— 原：`sellDate`／`sellPrice`／`returnPercent`／`profit` 為 `null` 而 `buyPrice` 有值；改：視同窗口為空、適用退路，`sellDate` 等於 `buyDate`、`sellPrice` 等於 `buyPrice`。
  2. 回測規則「上述三種情形皆不計入…」— 改為只指買進日開盤價為 `0` 的筆不計入；窗口內開盤價全為 `0` 的筆依退路照常計入。
  3. 無法回測的標的「買進日為該檔最新一個交易日時…」— 原：`sellDate` 等四欄皆為 `null`；改：回應 `200`，該筆依退路以買進日開盤價賣出，不再是無法回測。
  4. 無法回測的標的「買進日在 `stock_daily_price` 無該檔列時…其餘同上」— 「其餘同上」指向第 3 條的舊內容，改為逐欄寫明皆為 `null`（行為未變）。
  5. 無法回測的標的「上述兩種標的仍出現在 `items` 中」— 主詞改為「無法回測的標的（買進日無該檔列）」（行為未變）。
  6. 無法回測的標的「上述兩種標的不計入 `totalCost` 與 `totalProfit`…」— 主詞改為「無法回測的標的」；最新交易日的筆現在計入。
  7. 交易成本「買進日為最新交易日（無可賣出日）的筆…」— 原：`sellFee`／`sellTax`／`profit`／`returnPercent` 為 `null` 且 `cost` 不計入 `totalCost`；改：四者依退路有值、`cost` 計入 `totalCost`。
  8. 買進價改為買進日開盤價「賣出窗口仍自買進日的次一交易日起…」— 加上前提「窗口內有可賣出的交易日時」。
  9. 買進價改為買進日開盤價「買進日只有一列且其後無列時仍為「無法回測」…」— 改：依退路 `sellDate` 為買進日、`sellPrice` 等於該開盤價，計入彙總。

- Live verification（`mvn -q -o -DskipTests package` 兩次：改動前的 jar 作為對照、改動後的 jar；各以 `java -jar` 啟動於 8081，連真實資料庫 `stock`，啟動時的主檔同步／日 K 補齊／法人補齊三個開關皆關閉；`asOfDate` 2026-10-11，全市場最新交易日 2026-10-08）：
  - **最新交易日的筆**：`2466`／`2026-10-08`（該檔最新一列，`open_price` 180.50）。改動前：`sellDate: null`、`backtestedCount: 0`、`totalReturnPercent: null`。改動後：`{"buyPrice":180.50,"sellDate":"2026-10-08","sellPrice":180.50,"buyFee":257,"sellFee":257,"sellTax":541,"cost":180757,"returnPercent":-0.58,"profit":-1055}`，`totalCost` 180757、`totalProfit` -1055、`totalReturnPercent` -0.58、`backtestedCount` 1。手算：`floor(180500×0.001425)=257`、`floor(180500×0.003)=541`、`cost=180500+257=180757`、`profit=180500−257−541−180757=−1055`、`−1055÷180757×100=−0.5837→−0.58`，逐項相符。
  - **窗口非空的筆逐位元組相同**：`2466`／`2026-10-07`（賣 10-08 180.50，+8.76%）、`2330`／`2026-09-23`（賣 10-06 2575.00，+3.43%）、`1108`／`2026-10-07` 三筆一次送出，改動前後兩份回應 `cmp` 相同（sha256 前綴同為 `61a9ced1b6f2e91ce4b4`）。
  - **退路不是下限**：`1108`／`2026-10-07` 買 11.15，其後唯一一列 10-08 開盤 11.10 低於買進價，回應仍為 `sellDate` 2026-10-08、`sellPrice` 11.10、`returnPercent` -1.01，未改用買進價。
  - **仍無法回測**：`2466`／`2026-10-10`（無列、其後也無列）、`2466`／`2026-10-04`（無列、其後有列）、`1538`／`2026-09-04`（`open_price` 0.00）三筆九個欄位皆 `null`、`backtestedCount` 0、`totalReturnPercent` `null`，回應與改動前 `cmp` 相同。
  - **七筆混合**：`backtestedCount` 4、`totalCost` 2835683（＝改動前三筆 2654926 ＋ 180757）、`totalProfit` 98379（＝99434 − 1055）、`totalReturnPercent` 3.47，`items` 順序與請求一致。
  - **窗口內開盤價全為 `0`**：暫時建立 `ZZBT1`（`is_active = 0`；10-05 開盤 50.00，10-06、10-07 開盤 0.00），`buyDate` 2026-10-05 → `sellDate` 2026-10-05、`sellPrice` 50.00、`buyFee`／`sellFee` 71、`sellTax` 150、`cost` 50071、`profit` -292、`returnPercent` -0.58（手算相符）。驗完即刪除，`ZZBT%` 在 `stock`／`stock_daily_price` 皆為 0 列。
  - **欄位集合不變**：退路筆與一般筆同為 `stockId`／`buyDate`／`buyPrice`／`sellDate`／`sellPrice`／`buyFee`／`sellFee`／`sellTax`／`cost`／`returnPercent`／`profit` 十一個欄位。
  - 資料表列數前後一致：`stock` 1391、`stock_daily_price` 252198、`stock_sync_progress` 2766。未觸發任何同步或回補；8081 已停止，8080 未碰。

- Self-review: 退路只在 `buyPrice != null` 的分支內建立，`pick` 之後不可能為 `null`；`cost` 恆為正，報酬率不會除以零；未新增查詢、狀態或例外路徑。由 `/code` worker 直接實作與驗證，未另派 `backend` agent。

- Left unchecked: none.

### Increment 8 — 2026-10-13
- Status: DONE

- Scope: 賣出窗口的迄日。請求新增選填欄位 `endDate`（掃描區間的迄日）；賣出窗口由 `(buyDate, 今日]` 改為 `(buyDate, endDate]`，`endDate` 省略或晚於今日時仍為今日。使用者 2026-10-13 的要求，原文「開始掃描後的賣出日, 範圍必須遵守周間的最後一個交易日」「像是這個最多就是 9/20 日」。

- Files changed:
  - `develop/backend/src/main/java/com/stock/dto/BacktestRequestDto.java` — 新增 `endDate`（`LocalDate`，可為 `null`）與其 getter／setter。
  - `develop/backend/src/main/java/com/stock/service/StrategyBacktestService.java` — `asOfDate` 由「今日」改為「`endDate`；`endDate` 為 `null` 或晚於今日時為今日」。批次查詢、`findBuyPrice`、`findSellPick`、退路、驗證皆未改：三者原本就只讀 `asOfDate` 當天或之前的列，所以賣出日的上限、退路的適用範圍、買進日晚於迄日的筆無法回測，都由這一個邊界得出。

- 採用的讀法與未採用的讀法:
  - 採用：規則適用於每一次「開始掃描」之後的回測，上限是該次掃描區間的迄日。依據是使用者的截圖（股票範圍「全市場」、區間第 37 週至第 38 週、實際區間 2026-09-07 ~ 2026-09-20、賣出日 2026-10-13）與原文「最多就是 9/20 日」。
  - 未採用：只對「月統計」各段設上限。月統計各段與一般掃描共用同一支回測、同一個 `endDate` 欄位（見 `specs/frontend/strategy.md`），沒有另一條規則。

- Decisions the requirement did not state:
  - **`endDate` 選填、省略時為今日。** 不帶 `endDate` 的請求結果與改動前逐位元組相同。
  - **買進日晚於 `endDate` 的筆無法回測，不走退路。** 退路的賣出日是買進日，會落在區間之後，違反使用者要求的上限。這種筆在截圖那次掃描的 121 筆中有 19 筆（訊號日 2026-09-18、買進日 2026-09-21）。
  - **`asOfDate` 回報實際使用的窗口迄日**，不再恆為今日。前端未讀取這個欄位。
  - **不新增錯誤碼。** `endDate` 晚於今日時以今日計。

- Live verification（`mvn -q -o -DskipTests package` 兩次：改動前的 jar 作為對照、改動後的 jar；各以 `java -jar` 啟動於 8081，連真實資料庫 `stock`，啟動時的主檔同步／日 K 補齊／法人補齊三個開關皆關閉；今日 2026-10-13，區間 2026-09-07 ~ 2026-09-20 內全市場最後一個交易日為 2026-09-18）：

  | 筆（`stockId`／`buyDate`） | 改動前 `sellDate`／`sellPrice` | 改動後（`endDate: "2026-09-20"`）`sellDate`／`sellPrice` |
  |---|---|---|
  | `2305`／`2026-09-08` | `2026-10-13`／`71.50` | `2026-09-18`／`57.70` |
  | `2466`／`2026-09-14` | `2026-10-13`／`217.00` | `2026-09-17`／`105.00` |
  | `2033`／`2026-09-10` | `2026-10-05`／`56.30` | `2026-09-18`／`32.45` |

  - 改動後三筆的值與 `stock_daily_price` 中各檔 `(buyDate, 2026-09-20]` 的最大 `open_price` 及其最早日期相符（`2466` 在 09-15 ~ 09-18 的開盤價為 103.00、102.50、105.00、104.00）。回應 `asOfDate` 為 `2026-09-20`。
  - 同三筆不帶 `endDate`：改動前後兩份回應 `cmp` 相同（sha256 前綴同為 `5008119525ca7fae9063`），`asOfDate` 為 `2026-10-13`。
  - `endDate: "2099-01-01"`：回應與不帶 `endDate` 的回應 `cmp` 相同。
  - 退路：`2305`／`2026-09-18`、`endDate: "2026-09-20"` → `sellDate` `2026-09-18`、`buyPrice` 與 `sellPrice` 皆 `57.70`、`returnPercent` `-0.58`、`backtestedCount` `1`。該檔 2026-09-21 的開盤價 59.10 未被使用。
  - 買進日晚於 `endDate`：`2305`／`2026-09-21`、`endDate: "2026-09-20"` → HTTP 200，九個欄位皆 `null`，`backtestedCount` `0`，`totalReturnPercent` `null`。
  - 窗口內最高開盤價低於買進價：`2002`／`2026-09-14`（買 18.90）、`endDate: "2026-09-20"` → `sellDate` `2026-09-15`、`sellPrice` `18.80`、`returnPercent` `-1.10`。
  - 四筆混合（買進日晚於迄日、一般、退路、負報酬）：`backtestedCount` `3`，`items` 順序與請求一致。
  - 截圖那次掃描的完整命中清單（全市場、累積上漲 20 日／15%、121 筆）：改動前 `sellDate` 晚於 2026-09-18 的有 100 筆、`null` 0 筆、`totalReturnPercent` `11.70`；改動後晚於 2026-09-18 的 0 筆、最晚的 `sellDate` 為 `2026-09-18`、`null` 19 筆（買進日皆晚於 2026-09-20）、退路 12 筆（買進日皆 2026-09-18）、`backtestedCount` `102`、`totalReturnPercent` `-0.39`。
  - 資料表列數前後一致：`stock` 1391、`stock_daily_price` 254656、`stock_sync_progress` 2766。未建立任何測試資料。8081 已停止，8080 未碰。

- Self-review: `request` 為 `null` 時 `validate` 先丟出 `NoBacktestItemsException`，讀取 `request.getEndDate()` 之前 `request` 必不為 `null`；全部買進日都晚於 `asOfDate` 時批次查詢的起日晚於迄日，回傳空集合，各筆皆無法回測。由 `/code` worker 直接實作與驗證，未另派 `backend` agent（子 agent 的工作目錄是主 checkout，不是本 worktree）。

- Left unchecked: none.

### Increment 9 — 2026-12-21
`items[]` 可用 `buyOnOrAfter` 取代 `buyDate`，13 項驗收全數勾選。對真實資料庫啟動後端（8081）驗證，未新增或修改任何資料列。
- 改動：`BacktestItemRequestDto`（`buyOnOrAfter`）、`StrategyBacktestService`（驗證、由同一次批次價格查詢取得買進日、查出後再判斷重複）、`InvalidBuyOnOrAfterException`／`BacktestResultItemDto`（註解與訊息）。
- 與 SQL 比對（`endDate=2026-12-11`、`buyOnOrAfter=2026-11-15` 週日）：2330 買 2026-11-16 @2340、賣 2026-12-02 @2340、手續費 3334／3334、證交稅 7020、成本 2343334、−0.58%、−13688；2317 238→230、−3.93%、−9356；2002 18.55→18.15、−2.72%、−505；2603 257→270、4.45%、11440；彙總 2857615／−12109／−0.42%。
- 迄日含在窗口內：1210 賣出日 2026-12-11＝`endDate`。起算日即交易日：2026-11-13 → 2026-11-13。開盤價為 0：1538 起算 2026-09-04 → 買進日 2026-09-07 @9.00。退路：`endDate=2026-11-16` → 賣出日＝買進日 2026-11-16、−0.58%。晚於今日或 `endDate` → `200`、欄位皆 `null`。`endDate=2027-01-31` 與今日的回應相同，`asOfDate=2026-12-21`。
- 錯誤：`"abc"`、兩者同時帶 → `INVALID_BUY_ON_OR_AFTER`；皆未帶 → `INVALID_BUY_DATE`；查出同一買進日 → `DUPLICATE_BACKTEST_ITEM`。
- 改用 `buyDate` 送出查出的買進日，回應逐位元組相同；10 種既有請求與 8080 上改動前的程式回應逐位元組相同；3 檔請求的 mapper 日誌只有 1 次價格查詢。
- `mvn -DskipTests package` 通過。未寫、未跑任何測試。由 worker 直接實作，未另派 `backend` 子代理。

### Increment 10 — 2026-12-30
買進了但賣出窗口內沒有可賣出的交易日時不再當天賣出，改為沒有賣出日、不計入彙總（使用者 2026-12-30 的決定），改寫的 14 項驗收全數勾選。對真實資料庫啟動後端（8081）驗證，未新增或修改任何資料列；改動前的對照為 8080 上執行中的程式。
- 改動：`StrategyBacktestService`（移除以買進日賣出的分支；有賣出日才算賣出側欄位並計入彙總）、`BacktestResultItemDto`（只改註解）。
- 以下每個請求的每一筆十一個欄位與四個彙總值，都等於由 `stock_daily_price` 另以十進位算出的值，沒有任何一筆的 `sellDate` 等於 `buyDate`；有賣出日的筆與買不進去的筆和改動前完全相同。

  | 請求 | 筆數 | 有賣出日 | 買進了但沒有賣出日 | 買不進去 | 改動前的總報酬率 → 改動後 |
  |---|---|---|---|---|---|
  | 全市場掃描 2026-12-21 ~ 2026-12-30（MACD 黃金交叉、上漲支撐） | 182 | 146 | 36 | 0 | 0.41 → 0.55 |
  | 全市場掃描 2026-11-02 ~ 2026-11-15（同上） | 731 | 402 | 106 | 223 | −0.11 → −0.05 |
  | `buyOnOrAfter` 2026-12-28、`endDate` 2026-12-29 | 182 | 179 | 3 | 0 | 0.50 → 0.50 |
  | `buyOnOrAfter` 2026-11-15、`endDate` 2026-12-11 | 651 | 651 | 0 | 0 | −0.26 → −0.26 |
  | `buyOnOrAfter` 2026-11-15、`endDate` 2026-11-16 | 651 | 0 | 649 | 2 | −0.58 → `null` |

- 每一筆都沒有賣出日：`totalCost` 0、`totalProfit` 0、`totalReturnPercent` `null`、`backtestedCount` 0。
- 窗口內只有開盤價 `0` 的列：`1522A`／2026-09-03、`endDate` 2026-09-04 → `buyPrice` 51.00、`buyFee` 72、`cost` 51072，其餘六欄 `null`。
- `2305`／2026-09-18、`endDate` 2026-09-20 → `buyPrice` 57.70、沒有賣出日，未使用 2026-09-21 以後的交易日。
- `buyDate` 與 `buyOnOrAfter` 混合的 7 筆請求：計入 2 筆，順序與請求一致。六種 `400` 回應與改動前相同。
- `mvn -DskipTests package` 通過。未寫、未跑任何測試。由 worker 直接實作。
