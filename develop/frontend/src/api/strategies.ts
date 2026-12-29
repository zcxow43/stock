// Wire contract: specs/backend/strategy-scan.md, implemented by
// develop/backend/src/main/java/com/stock/controller/StrategyController.java

import { ApiError, type ApiErrorBody } from './stocks'

export type StrategyCode =
  | 'BOX_BREAKOUT'
  | 'HIGHER_LOWS'
  | 'RISING_SUPPORT'
  | 'REBOUND'
  | 'CUMULATIVE_RISE'
  | 'INSTITUTIONAL_NET_RATIO'
  | 'INSTITUTIONAL_CONSECUTIVE_BUY'
  | 'INSTITUTIONAL_STRENGTH_RANK'
  | 'MACD_GOLDEN_CROSS'
  | 'KDJ_GOLDEN_CROSS'
  | 'MA_BREAKOUT'
  | 'VOLUME_SURGE'
  | 'MA_SQUEEZE_BREAKOUT'
  | 'SURGE_BASE_BREAKOUT'
export type PresetCode = 'STRICT' | 'STANDARD' | 'LOOSE'
export type InvestorCode = 'FOREIGN' | 'TRUST'

export interface PresetOption {
  code: PresetCode
  name: string
  description: string
}

/** One option of a `multiSelect` param (e.g. `investors`'s `FOREIGN`/`TRUST`) — `code` is
 * what goes out in the request array, `name` is the checkbox label. */
export interface StrategyParamOption {
  code: string
  name: string
}

/** A field every `StrategyParam` variant shares regardless of `type`. `code` is deliberately
 * a plain `string`, not a fixed union — the set of param names is the backend's to grow, and
 * the frontend must render whatever it's given without a matching code change. `group`, when
 * present, names an entry in the strategy's own `paramGroups` — this input is part of that
 * optional, all-or-nothing group (see `ParamGroup`). Absent means the input always applies
 * and can never be disabled. */
interface StrategyParamBase {
  code: string
  name: string
  group?: string
}

/** A plain numeric input (`CUMULATIVE_RISE`'s `days`/`risePercent`, `REBOUND`'s `dropDays`/
 * `dropPercent`/`riseDays`/`risePercent`, the institutional cards' `windowDays`/
 * `ratioPercent`/`buyDays`/`topN`). No `type` field — its absence is what distinguishes it
 * from `StrategyMultiSelectParam` below. `unit`/`default`/`min`/`max`/`step` all come from
 * here — never hard-coded in the frontend (specs/backend/strategy-scan.md「presets 與
 * params 的關係」). */
export interface StrategyNumberParam extends StrategyParamBase {
  type?: undefined
  unit: string
  default: number
  min: number
  max: number
  step: number
  /** Names another numeric param `code` on the SAME strategy that this param's value must
   * stay strictly less than (today only `MACD_GOLDEN_CROSS`'s `fastPeriod`, pointing at
   * `slowPeriod`). Absent means no such relationship. The frontend enforces this purely off
   * the field's presence — never off a strategy or param `code` (specs/frontend/
   * strategy.md「參數間的大小限制（lessThan）」). */
  lessThan?: string
}

/** A complex-select input (today only the institutional cards' `investors`) — one checkbox
 * per `options` entry, `default` is the pre-checked option `code`s. The frontend decides to
 * render checkboxes purely from `type === 'multiSelect'` — never from this param's own
 * `code` or its strategy's `code` (specs/frontend/strategy.md「複選參數」). */
export interface StrategyMultiSelectParam extends StrategyParamBase {
  type: 'multiSelect'
  options: StrategyParamOption[]
  default: string[]
  /** Minimum number of options that must stay checked; below this the card blocks
   * submission with 「請至少勾選一個<name>」. */
  minSelected: number
}

/** One card input, discriminated on `type` so TypeScript itself enforces that a caller
 * narrows before reading a shape-specific field (`unit`/`min`/`max`/`step` only exist on the
 * numeric variant; `options`/`minSelected` only on the multiSelect one). */
export type StrategyParam = StrategyNumberParam | StrategyMultiSelectParam

/** One optional, all-or-nothing group of `params` entries sharing the same `group` code
 * (currently only `REBOUND`'s `rise` group). Rendered as a single checkbox — unchecking
 * it disables every param in the group and omits all of them from the scan request.
 * Purely data-driven: which strategy has which groups, and which params belong to them,
 * comes entirely from `GET /api/strategies`, never from a `code`/name branch. */
export interface ParamGroup {
  code: string
  name: string
  default: boolean
}

export interface StrategyCatalogItem {
  code: StrategyCode
  name: string
  /** Strategy-level description, only present (and only meaningful) when `presets` is
   * empty — the card shown for a no-sensitivity strategy uses this instead of a preset's
   * own `description`. */
  description?: string
  /** `presets` empty is what decides a card has no sensitivity dropdown and draws its
   * `params` as numeric inputs instead — never branch on `code` for this (see the same
   * spec section). */
  presets: PresetOption[]
  params?: StrategyParam[]
  paramGroups?: ParamGroup[]
}

export interface StrategyCatalogResponse {
  strategies: StrategyCatalogItem[]
}

export interface BoxBreakoutDetail {
  boxHigh: number
  boxLow: number
  breakoutClose: number
  breakoutPercent: number
  volumeRatio: number
}

export interface LowPoint {
  tradeDate: string
  /** 5-day close moving average as of this swing low — what 底底高's rise-vs-previous
   * comparison is actually computed on (「以 5 日均線為基準」). */
  ma5: number
  /** The day's raw lowest price, kept only for side-by-side comparison — never used to
   * compute the累計漲幅 column or to decide a hit. */
  low: number
}

export interface HigherLowsDetail {
  lows: LowPoint[]
}

export interface ConfirmClosePoint {
  tradeDate: string
  close: number
}

export interface RisingSupportDetail {
  supportClose: number
  riseClose: number
  risePercent: number
  priorHighClose: number
  confirmCloses: ConfirmClosePoint[]
}

export interface ReboundDetail {
  peakDate: string
  peakClose: number
  troughDate: string
  troughClose: number
  dropPercent: number
  /** Absent when the scan ran with `requireRise: false` (漲段條件已取消) — the card's
   * "反彈幅度" column must render the weak-text `—` in that case, not `0.00%`. */
  risePercent?: number
}

export interface CumulativeRiseDetail {
  troughDate: string
  troughClose: number
  peakClose: number
  risePercent: number
}

/** Shared by all three institutional (法人籌碼) detail shapes — `matchedInvestors` lists
 * which side(s) actually hit (「FOREIGN」/「TRUST」 order), `foreign`/`trust` are `null`
 * when that side wasn't requested or didn't hit. The per-strategy numeric fields inside
 * `foreign`/`trust` (rank/strength/net shares…) are judgement detail this table never
 * shows (specs/frontend/strategy.md「名次、佔比與強度屬於判定明細…不在表上呈現」) — only
 * `matchedInvestors` and (`INSTITUTIONAL_NET_RATIO` only) `direction` feed the UI. */
export interface InstitutionalNetRatioDetail {
  windowStartDate: string
  volumeShares: number
  matchedInvestors: InvestorCode[]
  foreign: { netShares: number; ratioPercent: number; direction: 'BUY' | 'SELL' } | null
  trust: { netShares: number; ratioPercent: number; direction: 'BUY' | 'SELL' } | null
}

export interface InstitutionalConsecutiveBuyDetail {
  windowStartDate: string
  matchedInvestors: InvestorCode[]
  foreign: { netBuyShares: number } | null
  trust: { netBuyShares: number } | null
}

export interface InstitutionalStrengthRankDetail {
  windowStartDate: string
  volumeShares: number
  matchedInvestors: InvestorCode[]
  foreign: { rank: number; strengthPercent: number; netBuyShares: number } | null
  trust: { rank: number; strengthPercent: number; netBuyShares: number } | null
}

/** `MACD_GOLDEN_CROSS`'s judgement detail — signal-day `dif`/`dea`/`osc` plus the prior
 * trading day's `osc`, four-decimal precision (specs/backend/strategy-scan.md「技術指標
 * 型態」). Not rendered anywhere in the merged table (「判定明細…不在本表呈現」) — modeled
 * here purely so `item.detail`'s shape matches the wire contract exactly. */
export interface MacdGoldenCrossDetail {
  dif: number
  dea: number
  osc: number
  prevOsc: number
}

/** `KDJ_GOLDEN_CROSS`'s judgement detail — signal-day `k`/`d`/`j` plus the prior trading
 * day's `k`/`d`/`j`. Same non-rendering rationale as `MacdGoldenCrossDetail`. */
export interface KdjGoldenCrossDetail {
  k: number
  d: number
  j: number
  prevK: number
  prevD: number
  prevJ: number
}

/** `MA_BREAKOUT`'s judgement detail — only `matchedPeriods` (option `code`s of the lines that
 * actually crossed, in the backend's fixed order) feeds the UI; the rest is modeled so
 * `item.detail` matches the wire contract (specs/backend/strategy-scan.md 「站上均線
 * MA_BREAKOUT」). `maN`/`prevMaN` are `null` for a line that was not selected. */
export interface MaBreakoutDetail {
  close: number
  prevClose: number
  matchedPeriods: string[]
  ma5: number | null
  ma20: number | null
  ma60: number | null
  prevMa5: number | null
  prevMa20: number | null
  prevMa60: number | null
}

/** `VOLUME_SURGE`'s judgement detail — signal-day volume vs the average of the prior 5
 * trading days, plus the same figures for the day before. Only `increasePercent` is rendered
 * (the「命中策略與訊號日」bracket,「量多（+67.45%） {signalDate}」); the rest is modeled so
 * `item.detail` matches the wire contract
 * (specs/backend/strategy-scan.md「量多 VOLUME_SURGE」). */
export interface VolumeSurgeDetail {
  volume: number
  averageVolume: number
  increasePercent: number
  prevVolume: number
  prevAverageVolume: number
  prevIncreasePercent: number | null
}

/** `MA_SQUEEZE_BREAKOUT`'s judgement detail — signal-day close and three MAs, the previous
 * day's MA5, the squeeze window's first day and its widest spread. Nothing of it is rendered
 * (「均線糾結突破 {signalDate}」carries no bracket); it is modeled so `item.detail` matches the
 * wire contract (specs/backend/strategy-scan.md「均線糾結突破 MA_SQUEEZE_BREAKOUT」). */
export interface MaSqueezeBreakoutDetail {
  close: number
  ma5: number
  ma20: number
  ma60: number
  prevMa5: number
  squeezeStartDate: string
  maxSpreadPercent: number
}

/** `SURGE_BASE_BREAKOUT`'s judgement detail — the prior high, the base it rose from, the
 * consolidation low and the four averages. Nothing of it is rendered; it is modeled so
 * `item.detail` matches the wire contract (specs/backend/strategy-scan.md「急漲整理突破」). */
export interface SurgeBaseBreakoutDetail {
  close: number
  priorHighDate: string
  priorHighClose: number
  baseClose: number
  lowClose: number
  consolidationDays: number
  risePercent: number
  retracePercent: number
  ma5: number
  ma20: number
  ma60: number
  ma20FiveDaysAgo: number
}

export type StrategyDetail =
  | BoxBreakoutDetail
  | HigherLowsDetail
  | RisingSupportDetail
  | ReboundDetail
  | CumulativeRiseDetail
  | InstitutionalNetRatioDetail
  | InstitutionalConsecutiveBuyDetail
  | InstitutionalStrengthRankDetail
  | MacdGoldenCrossDetail
  | KdjGoldenCrossDetail
  | MaBreakoutDetail
  | VolumeSurgeDetail
  | MaSqueezeBreakoutDetail
  | SurgeBaseBreakoutDetail

export interface StrategyHit {
  stockId: string
  stockName: string
  signalDate: string
  /** The entry date this hit reports for backtesting — for `RISING_SUPPORT` this is the
   * confirmation-complete day D+2 (`signalDate` stays D); for the three institutional
   * strategies this is the next trading day after `signalDate` (法人日報收盤後才發布);
   * every other strategy's `buyDate` equals its `signalDate`. The frontend never recomputes
   * this itself — it's a strategy definition detail owned by the backend
   * (specs/backend/strategy-scan.md「buyDate 為這一次命中的進場日」). */
  buyDate: string
  detail: StrategyDetail
}

export interface StrategyResult {
  strategy: StrategyCode
  /** `preset`/`days`/(`dropDays` etc.)/(`investors` etc.) are mutually exclusive — a
   * strategy with a sensitivity dropdown reports `preset`; `CUMULATIVE_RISE` reports
   * `days`; `REBOUND` reports `requireRise`/`dropDays`/`dropPercent` (and `riseDays`/
   * `risePercent` when `requireRise` is `true`); the three institutional strategies report
   * `investors` plus their own subset of `windowDays`/`ratioPercent`/`buyDays`/`topN`. */
  preset?: PresetCode
  days?: number
  requireRise?: boolean
  dropDays?: number
  dropPercent?: number
  riseDays?: number
  risePercent?: number
  /** `BOX_BREAKOUT` only — echoes whether the volume condition was actually applied
   * (`false` when its `volume` paramGroup was turned off). Present alongside `preset`,
   * the one exception to `preset` being mutually exclusive with the other fields — see
   * specs/backend/strategy-scan.md「箱型突破」. */
  requireVolume?: boolean
  /** Institutional strategies only — the法人 actually applied, `FOREIGN`/`TRUST` order. */
  investors?: InvestorCode[]
  windowDays?: number
  ratioPercent?: number
  buyDays?: number
  topN?: number
  /** Institutional strategies only — latest trade date `stock_institutional_trade` has
   * data through within the scanned period; `null` when there's none at all
   * (specs/frontend/strategy.md「法人籌碼型態必須帶出法人資料的日期」). */
  dataThroughDate?: string | null
  /** `MACD_GOLDEN_CROSS` only — echoes the fast/slow EMA periods actually used, plus the
   * fixed signal-line period (always `9`, but read from here rather than hard-coded — see
   * specs/frontend/strategy.md「signalPeriod 亦取自回應」). */
  fastPeriod?: number
  slowPeriod?: number
  signalPeriod?: number
  /** `KDJ_GOLDEN_CROSS` only. */
  jThreshold?: number
  /** `RISING_SUPPORT` only — echoes the confirmation-day count actually used (`1` or `2`,
   * default `2`), orthogonal to `preset` and present alongside it (specs/frontend/
   * strategy.md「本次採用參數那一行」). The frontend never derives this from what it
   * submitted — always read from here. */
  confirmBars?: number
  /** `MA_BREAKOUT` only — the option `code`s actually applied, echoed from the response
   * (never from the card's current checkboxes). */
  maPeriods?: string[]
  /** `VOLUME_SURGE` only — the 量增門檻 (%) actually applied, echoed from the response. */
  increasePercent?: number
  /** `MA_SQUEEZE_BREAKOUT` only — the 糾結天數／糾結幅度 (%) actually applied, echoed from the
   * response (never from the card's current inputs). */
  squeezeDays?: number
  squeezePercent?: number
  /** `SURGE_BASE_BREAKOUT` only (alongside `risePercent`) — the 回檔上限 (%) actually applied. */
  retracePercent?: number
  matchedCount: number
  items: StrategyHit[]
  insufficientData: string[]
  pendingConfirm: string[]
}

export interface ScanResponse {
  startDate: string
  endDate: string
  scannedStocks: number
  results: StrategyResult[]
}

/** One entry of `ScanRequest.strategies[]`. `preset` is mutually exclusive with the
 * params-driven fields (`days` for `CUMULATIVE_RISE`; `dropDays`/`dropPercent`/
 * `requireRise`/`riseDays`/`risePercent` for `REBOUND`) — a sensitivity-driven strategy
 * sends `preset` (+ optional `risePercent` override) and never the others. */
export interface ScanStrategySelection {
  code: StrategyCode
  preset?: PresetCode
  days?: number
  risePercent?: number
  dropDays?: number
  dropPercent?: number
  requireRise?: boolean
  riseDays?: number
  /** `BOX_BREAKOUT` only — derived from its `volume` paramGroup, never hard-coded (see
   * `requireFieldName` in `StrategyTab.tsx`). Sent alongside `preset`, the one exception to
   * `preset`/params-driven fields being mutually exclusive. */
  requireVolume?: boolean
  /** Only sent by the three institutional strategies. */
  investors?: InvestorCode[]
  windowDays?: number
  ratioPercent?: number
  buyDays?: number
  topN?: number
  /** Only sent by `MACD_GOLDEN_CROSS`. */
  fastPeriod?: number
  slowPeriod?: number
  /** Only sent by `KDJ_GOLDEN_CROSS`. */
  jThreshold?: number
  /** Only sent by `RISING_SUPPORT` — orthogonal to `preset`, sent alongside it (the same
   * exception `requireVolume` gets for `BOX_BREAKOUT`). */
  confirmBars?: number
  /** Only sent by `MA_BREAKOUT` — the checked option `code`s in `options` order. */
  maPeriods?: string[]
  /** Only sent by `VOLUME_SURGE`. */
  increasePercent?: number
  /** Only sent by `MA_SQUEEZE_BREAKOUT`. */
  squeezeDays?: number
  squeezePercent?: number
  /** Only sent by `SURGE_BASE_BREAKOUT`. */
  retracePercent?: number
}

export interface ScanRequest {
  strategies: ScanStrategySelection[]
  stockIds?: string[]
  startDate?: string
  endDate?: string
  /** Only sent for a "全市場" scan (`stockIds` omitted) — the page-level 只看上市普通股
   * setting from specs/frontend/stock-list.md. "指定股票" never sends this field. */
  commonStocksOnly?: boolean
}

async function parseErrorBody(response: Response): Promise<ApiErrorBody | null> {
  try {
    return (await response.json()) as ApiErrorBody
  } catch {
    return null
  }
}

/** One entry of `BacktestRequest.items[]` — one `(stockId, buyDate)` position. `buyDate` is
 * taken verbatim from the scan response's own `buyDate` for that hit (for `RISING_SUPPORT`
 * this is D+2, not the `signalDate`) — the frontend never recomputes an entry date itself.
 * Several hits (even from different strategies, even with different `signalDate`s) that
 * land on the SAME `buyDate` send exactly one item for that day (dedupe key is the pair,
 * not the stock, and not the signal date); a stock with several distinct buy dates sends
 * one item per distinct date. The frontend is responsible for this dedupe before sending —
 * the backend rejects a duplicate `(stockId, buyDate)` pair with `DUPLICATE_BACKTEST_ITEM`
 * (specs/frontend/strategy.md「一檔多筆的展開列」/「API 整合」). */
export interface BacktestRequestItem {
  stockId: string
  buyDate: string
}

export interface BacktestRequest {
  /** The last day of the sell window: the `endDate` of the scan response that produced `items`,
   * sent verbatim, so no sell date is later than the scanned range (specs/frontend/strategy.md
   * 「掃描後自動回測」, specs/backend/strategy-backtest.md「賣出窗口的迄日」). */
  endDate: string
  items: BacktestRequestItem[]
}

export interface BacktestResultItem {
  stockId: string
  /** Echoed verbatim from the request's own `buyDate` — the response never carries a
   * `signalDate` field (specs/backend/strategy-backtest.md「回應不含 signalDate」). */
  buyDate: string
  /** `null` when the stock could not be bought on the buy date — no price row that day, an
   * open of 0, or a buy date after the request's `endDate`
   * (specs/backend/strategy-backtest.md「無法回測的標的」). The item stays in `items`
   * and must still render, just with dashes. */
  buyPrice: number | null
  /** `null` exactly when `buyPrice` is `null`; never later than the request's `endDate`. When
   * the buy date is the stock's last trading day on or before `endDate` there is no later day
   * to sell on, and the backend sells at the buy day's own open:
   * `sellDate === buyDate`, `sellPrice === buyPrice`, a small negative return that is fees and
   * tax only (同一份 spec「窗口為空時的退路」). The frontend renders that like any other item. */
  sellDate: string | null
  sellPrice: number | null
  /** `profit ÷ cost × 100`, already net of trading cost — the frontend never derives this
   * from `buyPrice`/`sellPrice` itself (specs/backend/strategy-backtest.md「交易成本」). */
  returnPercent: number | null
  /** Net of buy/sell brokerage fee and sell-side securities transaction tax — `null` only
   * when unbacktestable. The frontend renders this value as-is; it must never recompute a
   * gross `(sellPrice − buyPrice) × lotSize` figure itself. */
  profit: number | null
  /** Buy-side brokerage fee (元); present whenever `buyPrice` is non-null. */
  buyFee: number | null
  /** Sell-side brokerage fee (元); `null` whenever `sellDate` is `null`. */
  sellFee: number | null
  /** Securities transaction tax (元); `null` whenever `sellDate` is `null`. */
  sellTax: number | null
  /** `buyPrice × lotSize + buyFee` (元) — the frontend sums THIS field for 總成本／父列合計,
   * never `buyPrice × lotSize` on its own (specs/frontend/strategy.md「總成本以回應各筆的
   * cost 加總，前端未寫死 1000，也未自行計算手續費」). Present whenever `buyPrice` is
   * non-null, `null` otherwise. */
  cost: number | null
}

export interface BacktestResponse {
  asOfDate: string
  /** Shares per lot, currently always 1000 — the frontend must read this rather than
   * hard-code the constant (specs/frontend/strategy.md「總成本以回應的 lotSize 計算」). */
  lotSize: number
  totalCost: number
  totalProfit: number
  /** `null`, not `0`, when no item in the batch was backtestable. */
  totalReturnPercent: number | null
  backtestedCount: number
  items: BacktestResultItem[]
  /** Brokerage fee rate (percentage), always `0.1425` — echoed back rather than hard-coded
   * in the frontend, same rationale as `lotSize` (specs/backend/strategy-backtest.md). */
  feeRatePercent: number
  /** Securities transaction tax rate (percentage), always `0.3`. */
  taxRatePercent: number
}

/** 「未來報酬」request: one item per stock, bought on the stock's first traded day on or after
 * `buyOnOrAfter` — the backend finds that day (specs/backend/strategy-backtest.md「以某日（含）
 * 以後的第一個交易日買進」). */
export interface FutureBacktestRequest {
  /** Last day of the sell window, inclusive: the 未來報酬日 the user picked. */
  endDate: string
  items: { stockId: string; buyOnOrAfter: string }[]
}

/** `buyDate` is the day the backend resolved, `null` (with every other field) when the stock has
 * no traded day in the window. */
export type FutureBacktestResultItem = Omit<BacktestResultItem, 'buyDate'> & { buyDate: string | null }

export type FutureBacktestResponse = Omit<BacktestResponse, 'items'> & { items: FutureBacktestResultItem[] }

/** POST /api/strategies/backtest — sends every hit stock regardless of the UI's checkbox
 * state (checkboxes are a display/aggregation filter applied to this response afterwards,
 * never a request filter). */
export function backtestStrategies(payload: BacktestRequest, signal?: AbortSignal): Promise<BacktestResponse> {
  return postBacktest<BacktestResponse>(payload, signal)
}

/** The same endpoint, asked for the 未來報酬 of each hit stock. */
export function backtestFutureReturns(payload: FutureBacktestRequest, signal?: AbortSignal): Promise<FutureBacktestResponse> {
  return postBacktest<FutureBacktestResponse>(payload, signal)
}

async function postBacktest<T>(payload: BacktestRequest | FutureBacktestRequest, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch('/api/strategies/backtest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new ApiError(null, '網路連線失敗')
  }

  if (!response.ok) {
    const body = await parseErrorBody(response)
    throw new ApiError(body?.code ?? null, `請求失敗（${response.status}）`)
  }

  return (await response.json()) as T
}

/** GET /api/strategies — catalogue of strategies/presets, including description text.
 * Never hard-code strategy names or preset descriptions in the frontend; this is the sole source. */
export async function fetchStrategyCatalog(signal?: AbortSignal): Promise<StrategyCatalogResponse> {
  let response: Response
  try {
    response = await fetch('/api/strategies', { signal })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new ApiError(null, '網路連線失敗')
  }

  if (!response.ok) {
    const body = await parseErrorBody(response)
    throw new ApiError(body?.code ?? null, `請求失敗（${response.status}）`)
  }

  return (await response.json()) as StrategyCatalogResponse
}

/** POST /api/strategies/scan */
export async function scanStrategies(payload: ScanRequest, signal?: AbortSignal): Promise<ScanResponse> {
  let response: Response
  try {
    response = await fetch('/api/strategies/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new ApiError(null, '網路連線失敗')
  }

  if (!response.ok) {
    const body = await parseErrorBody(response)
    throw new ApiError(
      body?.code ?? null,
      `請求失敗（${response.status}）`,
      null,
      body?.unknownIds ?? null,
      body?.strategy ?? null,
      body?.param ?? null,
    )
  }

  return (await response.json()) as ScanResponse
}
