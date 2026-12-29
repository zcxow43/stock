import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError, fetchStocks, importStockUniverse, type StockListItem, type UniverseImportResponse } from '../api/stocks'
import {
  backtestFutureReturns,
  backtestStrategies,
  fetchStrategyCatalog,
  scanStrategies,
  type BacktestRequestItem,
  type BacktestResponse,
  type BacktestResultItem,
  type FutureBacktestResponse,
  type FutureBacktestResultItem,
  type InstitutionalConsecutiveBuyDetail,
  type InstitutionalNetRatioDetail,
  type InstitutionalStrengthRankDetail,
  type InvestorCode,
  type MaBreakoutDetail,
  type ParamGroup,
  type PresetCode,
  type ScanRequest,
  type ScanResponse,
  type ScanStrategySelection,
  type StrategyCatalogItem,
  type StrategyCode,
  type StrategyDetail,
  type StrategyNumberParam,
  type StrategyParam,
  type StrategyResult,
  type VolumeSurgeDetail,
} from '../api/strategies'
import { createSimulatedTrade, SimulatedTradeApiError } from '../api/simulatedTrades'
import { fetchSyncProgress, startBackfill, type ProgressResponse } from '../api/sync'
import StrategyCardSettingsList from '../components/StrategyCardSettingsList'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { applyCardOrder, useStrategyCardSettings } from '../hooks/useStrategyCardSettings'
import CopyCodeButton from '../components/CopyCodeButton'
import { useCopiedStockIds } from '../hooks/copiedStockIds'
import './StockListPage.css'

/** Matches the backend's configured startup catch-up start date
 * (specs/backend/stock-price-ingestion.md `app.backfill.startup-catch-up.start-date`).
 * Only matters for a stock that has never been synced at all — every other stock's
 * `catchUp` request resumes from its own `last_synced_date`, ignoring this value. */
const BACKFILL_START_DATE = '2026-01-01'
const POLL_INTERVAL_MS = 5000
const STOCK_ID_CAP = 200

type ScanStatus = 'idle' | 'scanning' | 'success' | 'error'
type SyncStatus = 'idle' | 'running'
type ShortcutKey = '1m' | '3m' | '6m'
type BacktestStatus = 'idle' | 'running' | 'success' | 'error'
/** 買進價／報酬率／收益欄排序 — the only three sortable columns, and the only two directions
 * in their click cycle (降冪 → 升冪 → 還原預設排序, `null` state meaning the latter). */
type SortColumn = 'buyPrice' | 'returnPercent' | 'profit'
type SortDirection = 'desc' | 'asc'
type SortState = { column: SortColumn; direction: SortDirection }
const RETURN_DESC: SortState = { column: 'returnPercent', direction: 'desc' }
const PROFIT_DESC: SortState = { column: 'profit', direction: 'desc' }

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function monthsAgo(months: number, from: Date): Date {
  // Plain `d.setMonth(d.getMonth() - months)` silently overflows when the source day
  // doesn't exist in the target month (e.g. Aug 30 minus 6 months lands on "Feb 30",
  // which JS Date normalizes into March 2 instead of clamping) — a real, user-visible
  // date-range bug for the 近半年/近三個月 shortcuts around month-end dates. Clamp the
  // day to the last day of the target month instead, matching calendar-correct
  // "N months ago" semantics.
  const targetMonthIndex = from.getMonth() - months
  const lastDayOfTargetMonth = new Date(from.getFullYear(), targetMonthIndex + 1, 0).getDate()
  const day = Math.min(from.getDate(), lastDayOfTargetMonth)
  return new Date(from.getFullYear(), targetMonthIndex, day)
}

/** The one notion of "today" this page uses anywhere a default/quick range or an upper
 * bound needs the current local date — every other call site reuses this instead of its
 * own `new Date()`, so there's never a second, subtly different definition of "now". */
function today(): Date {
  return new Date()
}

function parseIsoDate(value: string): Date {
  const [y, m, d] = value.split('-').map(Number)
  return new Date(y, m - 1, d)
}

function shiftDays(d: Date, days: number): Date {
  const result = new Date(d)
  result.setDate(result.getDate() + days)
  return result
}

type WeekInfo = { isoYear: number; isoWeek: number; monday: Date; sunday: Date }

/** ISO 8601 week info (Monday…Sunday, week 1 is the week containing the year's first
 * Thursday) for the week containing `date`. Computed via UTC-midnight arithmetic purely
 * to sidestep local DST transitions while walking day-by-day — the returned `monday`/
 * `sunday` are plain local-midnight `Date`s carrying the same calendar Y/M/D throughout,
 * so cross-year weeks (e.g. 2027-01-01 → ISO 2026 week 53, spanning 12/28–01/03) fall out
 * of the same formula as any other week with no special-casing. */
function isoWeekInfo(date: Date): WeekInfo {
  const utcMidnight = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
  const isoWeekday = utcMidnight.getUTCDay() || 7 // Mon=1 … Sun=7 (getUTCDay()'s Sun=0 becomes 7)
  const monday = new Date(utcMidnight)
  monday.setUTCDate(monday.getUTCDate() - (isoWeekday - 1))
  const sunday = new Date(monday)
  sunday.setUTCDate(sunday.getUTCDate() + 6)
  // The Thursday of a week always falls in the ISO week-year that week belongs to, and is
  // exactly `isoWeek` whole weeks after that year's own Jan-1-Thursday-block start.
  const thursday = new Date(monday)
  thursday.setUTCDate(thursday.getUTCDate() + 3)
  const isoYear = thursday.getUTCFullYear()
  const yearStart = Date.UTC(isoYear, 0, 1)
  const isoWeek = Math.floor((thursday.getTime() - yearStart) / 86400000 / 7) + 1
  return {
    isoYear,
    isoWeek,
    monday: new Date(monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate()),
    sunday: new Date(sunday.getUTCFullYear(), sunday.getUTCMonth(), sunday.getUTCDate()),
  }
}

function formatMonthDay(d: Date): string {
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`
}

/** 「{年} 第 {週次} 週（{MM/DD}–{MM/DD}）」— the one exact string every week selector must
 * show. A native `<input type="week">`'s own rendered value is locale-dependent and can't
 * be trusted to match this, so the label is built from `isoWeekInfo` and shown separately. */
function formatWeekLabel(info: WeekInfo): string {
  return `${info.isoYear} 第 ${info.isoWeek} 週（${formatMonthDay(info.monday)}–${formatMonthDay(info.sunday)}）`
}

type WeekRange = { startMonday: string; endMonday: string }

/** Start week = the ISO week containing (今日 minus N calendar months); end week = this
 * week — the shared formula behind both the default range and all three shortcut buttons
 * (default is just this called with `months=1`). */
function quickWeekRange(months: number): WeekRange {
  const now = today()
  return {
    startMonday: toIsoDate(isoWeekInfo(monthsAgo(months, now)).monday),
    endMonday: toIsoDate(isoWeekInfo(now).monday),
  }
}

/** Default range: start week = LAST week, end week = THIS week — deliberately not the
 * result of any of the three quick-range shortcuts (「近一個月」's start week is ~4 weeks
 * back, never exactly last week), so none of the shortcut buttons highlights on page load. */
function defaultWeekRange(): WeekRange {
  const thisWeekMonday = isoWeekInfo(today()).monday
  return {
    startMonday: toIsoDate(shiftDays(thisWeekMonday, -7)),
    endMonday: toIsoDate(thisWeekMonday),
  }
}

/** The 週選擇 control itself — two step buttons around a caption that always reads the
 * exact spec'd label text, never a native input's locale-formatted value. Stepping by a
 * week is the only way to move it, so there is no control anywhere on the page that can
 * land on a single day. */
function WeekSelector({
  ariaLabel,
  monday,
  onPrev,
  onNext,
  nextDisabled,
}: {
  ariaLabel: string
  monday: Date
  onPrev: () => void
  onNext: () => void
  nextDisabled?: boolean
}) {
  const info = isoWeekInfo(monday)
  return (
    <div className="st-week-select">
      <button type="button" className="st-week-step" aria-label={`${ariaLabel}往前一週`} onClick={onPrev}>
        ‹
      </button>
      <span className="st-week-caption">{formatWeekLabel(info)}</span>
      <button
        type="button"
        className="st-week-step"
        aria-label={`${ariaLabel}往後一週`}
        onClick={onNext}
        disabled={nextDisabled}
      >
        ›
      </button>
    </div>
  )
}

function formatPercent2(value: number | null | undefined): string {
  return value == null ? '—' : `${value.toFixed(2)}%`
}

/** 買進價／賣出價／父列成本加權均價 — two decimals (「數值格式」). Callers still branch on
 * `null` explicitly (matching `formatPercent2`'s call sites) so the muted-`—` span can
 * carry its own class; this only formats the non-null case. */
function formatPrice2(value: number): string {
  return value.toFixed(2)
}

/** Params-line only (「數值格式」: 兩位小數時去掉無意義的尾數，例如 10.0 寫成 10). Table
 * cells keep the fixed two-decimal `formatPercent2` — this is purely for the parenthetical
 * in the merged table's「本次採用參數」line. */
function formatTrimmedPercent(value: number): string {
  return `${Number(value.toFixed(2))}`
}

/** 收益／總收益 — thousand separator, no decimals, negative sign kept (「數值格式」). */
function formatAmount(value: number | null | undefined): string {
  return value == null ? '—' : Math.round(value).toLocaleString('en-US')
}

/** 漲跌色一律沿用全站規則: positive `#E04B45`(sl-up)／negative `#16A75C`(sl-down)／`0`
 * `#93A4B8`(sl-neutral, defined alongside sl-up/sl-down for the merged table + totals). */
function signColorClass(value: number | null | undefined): string {
  if (value == null) return 'sl-muted'
  if (value > 0) return 'sl-up'
  if (value < 0) return 'sl-down'
  return 'sl-neutral'
}

function formatSyncTime(value: string | null | undefined): string {
  if (!value) return '尚未同步'
  return value.slice(0, 16).replace('T', ' ')
}

/** The three remaining sensitivity-driven cards (BOX_BREAKOUT/HIGHER_LOWS/RISING_SUPPORT)
 * all share the same 0~20 「漲幅門檻」 range. REBOUND and CUMULATIVE_RISE no longer reach
 * this — both are always params-driven now, and get their range from their own `params`
 * entries instead (see `isParamInputInvalid`). */
const SENSITIVITY_RISE_PERCENT_RANGE = { min: 0, max: 20 }

/** The catalogue (`GET /api/strategies`) carries no dedicated numeric field for a preset's
 * rise/drop threshold — only human-readable `description` text. Every preset description
 * across all five strategies happens to state its overridable threshold as the *last*
 * "N%" figure in the sentence (earlier percentages, if any, describe a different,
 * non-overridable parameter, e.g. 箱型突破's 箱高 ratio) — so parsing that text is the
 * sole legitimate way to read a default that "取自 API，不在前端寫死". No percentage at
 * all (e.g. 箱型突破 LOOSE's「收盤突破上緣即計」) means the threshold is 0. */
function extractDefaultRisePercent(description: string | undefined): number {
  if (!description) return 0
  const matches = [...description.matchAll(/(\d+(?:\.\d+)?)%/g)]
  if (matches.length === 0) return 0
  return Number(matches[matches.length - 1][1])
}

function isRisePercentInputInvalid(value: string, range: { min: number; max: number }): boolean {
  if (value.trim() === '') return true
  const num = Number(value)
  if (!Number.isFinite(num)) return true
  if (num < range.min || num > range.max) return true
  // "最多一位小數"
  const rounded = Math.round(num * 10) / 10
  return Math.abs(rounded - num) > 1e-9
}

/** 「取消買進價高於 N 元」的金額輸入 — 0 以上、最多兩位小數，same decimal-place-check shape
 * as `isRisePercentInputInvalid`/`isParamInputInvalid` above (round to the allowed precision,
 * compare back to the parsed value). Empty, non-finite, negative, or >2-decimal input is
 * invalid — only the checkbox goes disabled+unchecked in that case; the amount itself is
 * never clamped or rewritten out from under the user while they're mid-edit. */
function isPriceThresholdInputInvalid(value: string): boolean {
  if (value.trim() === '') return true
  const num = Number(value)
  if (!Number.isFinite(num)) return true
  if (num < 0) return true
  const rounded = Math.round(num * 100) / 100
  return Math.abs(rounded - num) > 1e-9
}

/** 「僅選取報酬率 n% 以上」的門檻輸入 — `-100` ~ `100`（可為負數，報酬率本來就可能是負的），
 * 最多兩位小數，與 `isPriceThresholdInputInvalid` 同樣的形狀（四捨五入到允許的精度、比對回
 * 原始輸入）。留空、超出範圍或超過兩位小數時只讓勾選框 disabled，數字本身從不被清空或改寫。 */
function isReturnThresholdInputInvalid(value: string): boolean {
  if (value.trim() === '') return true
  const num = Number(value)
  if (!Number.isFinite(num)) return true
  if (num < -100 || num > 100) return true
  const rounded = Math.round(num * 100) / 100
  return Math.abs(rounded - num) > 1e-9
}

/** 總計浮動跟隨's on/off decision, isolated from DOM measurement so it's a plain,
 * unit-testable function — jsdom's `getBoundingClientRect` has no real layout engine behind
 * it, so the wiring around this (a scroll/resize listener reading two refs) can only be
 * exercised by mocking that measurement, never by asserting real pixel positions.
 * `anchorTop`: the in-flow 總成本／總報酬率／總收益 triplet's own `getBoundingClientRect().top`
 * — negative once it has scrolled above the viewport. `tableEndTop`: a sentinel placed
 * immediately after the hit table's last row — once IT has also scrolled above the viewport
 * (negative), the whole table is gone and the floating copy has nothing left to describe. */
function computeFloatingTotalsVisible(anchorTop: number, tableEndTop: number): boolean {
  return anchorTop < 0 && tableEndTop >= 0
}

/** Card shape is decided purely by whether `presets` is empty — never by inspecting
 * `code` — per specs/backend/strategy-scan.md「presets 與 params 的關係」. Today only
 * `CUMULATIVE_RISE` is params-driven, but nothing here names it. */
function isParamsDriven(strategy: StrategyCatalogItem | undefined): boolean {
  return (strategy?.presets.length ?? 0) === 0
}

function getStrategyParam(strategy: StrategyCatalogItem | undefined, code: string): StrategyParam | undefined {
  return strategy?.params?.find((p) => p.code === code)
}

function getParamGroup(strategy: StrategyCatalogItem | undefined, groupCode: string): ParamGroup | undefined {
  return strategy?.paramGroups?.find((g) => g.code === groupCode)
}

/** Whether a param-driven card's given group is currently switched on — from the user's
 * own toggle if they've touched it, otherwise the group's own `default`. Params without a
 * `group` are always "on" (they have no switch to turn off). */
function isGroupOn(
  strategy: StrategyCatalogItem | undefined,
  groupEnabled: Partial<Record<StrategyCode, Record<string, boolean>>>,
  param: StrategyParam,
): boolean {
  if (!param.group) return true
  const group = getParamGroup(strategy, param.group)
  const stored = strategy ? groupEnabled[strategy.code]?.[param.group] : undefined
  return stored ?? group?.default ?? true
}

/** Every `paramGroups` entry currently switched off, for either card shape (presets-driven
 * or params-driven) — drives the「已取消「{群組名稱}」，本次不套用該條件」note shown under a
 * card's own description text. Purely data-driven off `paramGroups`/`groupEnabled`, never a
 * branch on a strategy or group `code` (specs/frontend/strategy.md「選用參數群組」). */
function offParamGroups(
  strategy: StrategyCatalogItem | undefined,
  groupEnabled: Partial<Record<StrategyCode, Record<string, boolean>>>,
): ParamGroup[] {
  if (!strategy) return []
  return (strategy.paramGroups ?? []).filter((group) => {
    const stored = groupEnabled[strategy.code]?.[group.code]
    return (stored ?? group.default) === false
  })
}

/** A params-driven numeric input's validity, entirely from its own `params` entry —
 * `step === 1` means "整數" (day-count params); any other step (currently always `0.1`)
 * means "at most that many decimal places" (percent/amount params). Nothing here is keyed
 * by `code` or `unit`; it all comes from the numbers the API already sent. Only meaningful
 * for the numeric variant — every call site narrows to it first (either via an early
 * `type === 'multiSelect'` return, or by filtering the array it came from). */
function isParamInputInvalid(value: string, param: StrategyNumberParam): boolean {
  if (value.trim() === '') return true
  const num = Number(value)
  if (!Number.isFinite(num)) return true
  if (num < param.min || num > param.max) return true
  if (param.step === 1) return !Number.isInteger(num)
  const decimals = String(param.step).split('.')[1]?.length ?? 0
  const factor = 10 ** decimals
  const rounded = Math.round(num * factor) / factor
  return Math.abs(rounded - num) > 1e-9
}

/** The `lessThan` param and the param it points to, for a params-driven strategy — `null`
 * when the strategy has no such relationship (today only `MACD_GOLDEN_CROSS`'s `fastPeriod`
 * → `slowPeriod`). Purely data-driven off each param's own `lessThan` field — never keyed by
 * a strategy or param `code` (specs/frontend/strategy.md「參數間的大小限制（lessThan）」). */
function lessThanPair(
  strategy: StrategyCatalogItem | undefined,
): { param: StrategyNumberParam; other: StrategyNumberParam } | null {
  const param = strategy?.params?.find((p): p is StrategyNumberParam => p.type !== 'multiSelect' && !!p.lessThan)
  if (!param?.lessThan) return null
  const other = getStrategyParam(strategy, param.lessThan)
  if (!other || other.type === 'multiSelect') return null
  return { param, other }
}

/** 「{本參數名}需小於{對方參數名}」— shared by the live input check below and the backend
 * `INVALID_MACD_PERIODS` fallback, so both read the exact same names off the same pair. */
function lessThanErrorMessage(pair: { param: StrategyNumberParam; other: StrategyNumberParam }): string {
  return `${pair.param.name}需小於${pair.other.name}`
}

/** Live client-side check for a params-driven card's `lessThan` relationship — `null`
 * unless it's currently violated. A range error on either side always takes priority
 * (「任一格本身超出範圍時先顯示範圍錯誤，不同時顯示兩則」), so this only evaluates once both
 * sides are individually in range. Recomputed straight from render-time `values` on every
 * change to either field — no separate effect needed for 「兩格任一改變時即時重新檢查」. */
function lessThanViolationMessage(strategy: StrategyCatalogItem | undefined, values: Record<string, string>): string | null {
  const pair = lessThanPair(strategy)
  if (!pair) return null
  const ownValue = values[pair.param.code] ?? ''
  const otherValue = values[pair.other.code] ?? ''
  if (isParamInputInvalid(ownValue, pair.param) || isParamInputInvalid(otherValue, pair.other)) return null
  if (Number(ownValue) < Number(otherValue)) return null
  return lessThanErrorMessage(pair)
}

/** Accepts either variant so a caller that only knows "this is *some* `params` entry" (e.g.
 * a backend validation-error fallback naming a param by code) doesn't have to narrow first —
 * the `multiSelect` branch mirrors「複選參數」's own 「請至少勾選一個<參數名>」 wording. */
function paramErrorMessage(param: StrategyParam): string {
  if (param.type === 'multiSelect') return `請至少勾選一個${param.name}`
  return param.step === 1
    ? `${param.name}需介於 ${param.min} ~ ${param.max} 的整數`
    : `${param.name}需介於 ${param.min} ~ ${param.max}`
}

/** Maps a param group's own `code` to the boolean request field that switches it — e.g.
 * `rise` → `requireRise`, matching specs/backend/strategy-scan.md's request field name.
 * Derived from the group's `code` (API data), never from the strategy's `code`. */
function requireFieldName(groupCode: string): string {
  return `require${groupCode.charAt(0).toUpperCase()}${groupCode.slice(1)}`
}

/** The literal "窗口只有當天" hint text is spec-mandated copy that can't be derived from
 * `params` alone (「累積漲幅」/「跌幅」aren't literally either param's `name`) — keyed by
 * the day-count param's own `code`, not by strategy `code`, so it stays data-driven about
 * *which* card it applies to even though the wording itself is fixed. */
const ONE_DAY_WINDOW_HINT: Record<string, string> = {
  days: '天數為 1 時窗口只有當天，累積漲幅恆為 0%，不會有命中',
  dropDays: '下跌天數為 1 時窗口只有當天，跌幅恆為 0%，不會有命中',
}

/** 待確認行文案 — 十四個型態都可能出現，每個型態說明「已經發生了什麼」，一律以「次一交易日
 * 尚未到」收尾（箱型突破／上漲支撐另外還要等確認日，因此是「確認日或次一交易日尚未到」）。
 * 這段文字本身是逐型態固定措辭（specs/frontend/strategy.md「待確認：文案逐型態…」），因此
 * 以型態 `code` 為鍵是這段文案唯一合理的資料形狀——它不是「要不要畫這一行」的判斷（那一律由
 * `result.pendingConfirm.length > 0` 決定，十四個型態一致），只是每個型態各自的固定用語。 */
const PENDING_CONFIRM_LABEL: Record<StrategyCode, string> = {
  BOX_BREAKOUT: '已突破，但確認日或次一交易日尚未到',
  HIGHER_LOWS: '已成立，但次一交易日尚未到',
  RISING_SUPPORT: '已上漲，但確認日或次一交易日尚未到',
  REBOUND: '已反彈，但次一交易日尚未到',
  CUMULATIVE_RISE: '已達標，但次一交易日尚未到',
  INSTITUTIONAL_NET_RATIO: '已達標，但次一交易日尚未到',
  INSTITUTIONAL_CONSECUTIVE_BUY: '已達標，但次一交易日尚未到',
  INSTITUTIONAL_STRENGTH_RANK: '已達標，但次一交易日尚未到',
  MACD_GOLDEN_CROSS: '已交叉，但次一交易日尚未到',
  KDJ_GOLDEN_CROSS: '已交叉，但次一交易日尚未到',
  MA_BREAKOUT: '已站上，但次一交易日尚未到',
  VOLUME_SURGE: '已放量，但次一交易日尚未到',
  MA_SQUEEZE_BREAKOUT: '已突破，但次一交易日尚未到',
  HOLD_THEN_RISE: '已守穩再漲，但次一交易日尚未到',
}

/** Backend validation codes that all mean "a `multiSelect` param dropped below its
 * `minSelected`" — they share ONE handler that finds the card's multiSelect param by `type`
 * (`INVALID_INVESTORS` on the institutional cards, `INVALID_MA_PERIODS` on 站上均線, `INVALID_CONTEXTS` on 守穩再漲). A future
 * multiSelect strategy's code is a list entry here, not a new branch. */
const MULTI_SELECT_ERROR_CODES: string[] = ['INVALID_INVESTORS', 'INVALID_MA_PERIODS', 'INVALID_CONTEXTS']

/** The three 法人籌碼 strategy codes — the only place besides `formatStrategyParams`/
 * `renderScanNotes` that names them individually, both for copy that genuinely differs per
 * strategy (「資料不足」／「待確認」wording) and never for deciding what a *card* looks like
 * (that stays purely `type`/`presets`-driven, see `isParamsDriven`/`renderParamRow`). */
const INSTITUTIONAL_STRATEGY_CODES: StrategyCode[] = [
  'INSTITUTIONAL_NET_RATIO',
  'INSTITUTIONAL_CONSECUTIVE_BUY',
  'INSTITUTIONAL_STRENGTH_RANK',
]

/** Union of the three institutional detail shapes — everything downstream that only cares
 * about「哪一方達標」(never the per-strategy numeric judgement fields) works against this
 * narrower type instead of the full five-price-pattern-plus-three `StrategyDetail` union. */
type InstitutionalDetail = InstitutionalNetRatioDetail | InstitutionalConsecutiveBuyDetail | InstitutionalStrengthRankDetail

function investorLabel(code: string): string {
  return code === 'FOREIGN' ? '外資' : code === 'TRUST' ? '投信' : code
}

/** A hit's `detail` shape decides whether it's an institutional one — every institutional
 * detail (and only those) carries a `matchedInvestors` array (specs/backend/strategy-scan.md
 * 「三者共有…matchedInvestors」). This is a value-shape check, not a code/param-name branch. */
function hasMatchedInvestors(detail: StrategyDetail): detail is InstitutionalDetail {
  return 'matchedInvestors' in detail
}

/** A hit whose `detail` carries a `matchedPeriods` array is a multiSelect-driven MA hit
 * (today only `MA_BREAKOUT`) — detected structurally off the response shape, exactly like
 * `hasMatchedInvestors` above, never by strategy `code`. */
function hasMatchedPeriods(detail: StrategyDetail): detail is MaBreakoutDetail {
  return 'matchedPeriods' in detail
}

/** A hit whose `detail` carries its own `increasePercent` is a volume hit (today only
 * `VOLUME_SURGE`) — detected structurally off the response shape, like the two checks above,
 * never by strategy `code`. This is the hit's ACTUAL surge, not the threshold: the threshold
 * of the same name lives one level up, on the strategy's `results` entry. */
function hasIncreasePercent(detail: StrategyDetail): detail is VolumeSurgeDetail {
  return 'increasePercent' in detail
}

/** 「量多必須標出這一筆實際多了多少」— the bracket of「量多（+67.45%） {signalDate}」: fixed two
 * decimals, never trimmed (`50` -> `+50.00%`), always `+` (a hit is never below its threshold,
 * and the threshold's floor is 0). */
function formatSurgePercent(value: number): string {
  return `+${value.toFixed(2)}%`
}

/** Only `INSTITUTIONAL_NET_RATIO`'s `foreign`/`trust` carry a `direction` — the other two
 * institutional detail shapes don't have the field at all. Detected structurally via `in`
 * (again, off the response shape, not off a strategy code). */
function institutionalDirectionOf(detail: InstitutionalDetail, investor: InvestorCode): 'BUY' | 'SELL' | undefined {
  const side = investor === 'FOREIGN' ? detail.foreign : detail.trust
  return side && 'direction' in side ? side.direction : undefined
}

/** 「法人籌碼型態必須標出是哪一方達標」— 「{達標方}」segment of「{策略名稱}（{達標方}）
 * {signalDate}」, shared by the collapsed row's「命中策略與訊號日」cell and every expanded
 * child row (same format, per spec). `matchedInvestors` order is already `FOREIGN`/`TRUST`
 * (the backend's own order), so this never has to re-sort it. */
function institutionalMatchLabel(detail: InstitutionalDetail): string {
  return detail.matchedInvestors
    .map((inv) => {
      const direction = institutionalDirectionOf(detail, inv)
      const directionLabel = direction === 'SELL' ? '賣超' : direction === 'BUY' ? '買超' : ''
      return `${investorLabel(inv)}${directionLabel}`
    })
    .join('／')
}

interface UnionHit {
  strategyCode: StrategyCode
  signalDate: string
  /** The hit's own judgement detail — feeds the bracket in「命中策略與訊號日」(`unionHitLabel`:
   * 法人達標方、達標均線、量多的實際量增幅度). Unused for patterns that carry no bracket. */
  detail?: StrategyDetail
}

/** One distinct buy date for a stock — 「以買進日去重，不以策略、也不以訊號日去重」. A
 * position is `(stockId, buyDate)`, not `(stockId, signalDate)`: for RISING_SUPPORT the
 * `buyDate` is D+2 while `signalDate` stays D, so two hits with the same `signalDate` but
 * different `buyDate`s are two positions, while two hits with different `signalDate`s that
 * land on the same `buyDate` are one. `hits` holds every strategy (with its OWN
 * `signalDate`) that landed on this buy date. This is also the unit a backtest position is
 * computed on: one group = one `POST /api/strategies/backtest` item = one row when the
 * parent is expanded. */
interface BuyDateGroup {
  buyDate: string
  hits: UnionHit[]
}

interface UnionRow {
  stockId: string
  stockName: string
  /** Every hit across every distinct buy date — what the collapsed row's「命中策略與
   * 訊號日」cell renders (unaffected by expand/collapse, see「摺疊與展開都不改變...」). */
  hits: UnionHit[]
  /** The latest `signalDate` among this stock's hits — what the merged table sorts by.
   * Sorting stays keyed on `signalDate`, not `buyDate` — 父列排序不變. */
  latestSignalDate: string
  /** 預設排序第一層：該檔命中的**相異策略數**（跨全部筆的聯集，不是筆數）。父列與每個子列
   * 共用這一個值，所以一檔的幾筆不會被第一層拆到表格兩頭。 */
  strategyCount: number
  /** 「僅選取全符合」的判定，以**股票**為單位：這檔的 `stockId` 出現在掃描回應**每一筆**
   * `results` 的 `items` 中（列在 `pendingConfirm`／`insufficientData` 不算命中，因為那兩個
   * 清單本來就不進 `items`）。取自掃描回應而非畫面上的卡片，也不看買進日——一檔的所有筆共用
   * 同一個值。 */
  matchesAllStrategies: boolean
  /** This stock's distinct buy dates, newest first. Length 1 → no expand caret, the
   * single group IS the row. Length ≥ 2 → an expand caret reveals one child row per
   * group (specs/frontend/strategy.md「一檔多筆的展開列」). */
  buyDateGroups: BuyDateGroup[]
}

/** Union across every requested strategy's `items` (never `insufficientData`/`pendingConfirm` —
 * those never appear in `items` per specs/backend/strategy-scan.md), deduped by `stockId`,
 * then regrouped by each hit's `buyDate` (not `signalDate` — see `BuyDateGroup`). Hits are
 * appended in `result.results` array order, which the backend already returns in request
 * order — so no dependency on the component's current (possibly since-changed) selection
 * order is needed to keep "策略的排列順序與勾選順序一致". */
function buildUnionRows(result: ScanResponse): UnionRow[] {
  const map = new Map<string, { stockId: string; stockName: string; hits: (UnionHit & { buyDate: string })[] }>()
  for (const strategyResult of result.results) {
    for (const item of strategyResult.items) {
      let row = map.get(item.stockId)
      if (!row) {
        row = { stockId: item.stockId, stockName: item.stockName, hits: [] }
        map.set(item.stockId, row)
      }
      row.hits.push({
        strategyCode: strategyResult.strategy,
        signalDate: item.signalDate,
        buyDate: item.buyDate,
        detail: item.detail,
      })
    }
  }
  const withGroups: UnionRow[] = Array.from(map.values()).map((row) => {
    const matchesAllStrategies = result.results.every((r) => r.items.some((item) => item.stockId === row.stockId))
    const byBuyDate = new Map<string, UnionHit[]>()
    for (const hit of row.hits) {
      const plainHit: UnionHit = { strategyCode: hit.strategyCode, signalDate: hit.signalDate, detail: hit.detail }
      const bucket = byBuyDate.get(hit.buyDate)
      if (bucket) bucket.push(plainHit)
      else byBuyDate.set(hit.buyDate, [plainHit])
    }
    const buyDateGroups = Array.from(byBuyDate.entries())
      .map(([buyDate, hits]) => ({ buyDate, hits }))
      .sort((a, b) => (a.buyDate < b.buyDate ? 1 : a.buyDate > b.buyDate ? -1 : 0))
    const latestSignalDate = row.hits.reduce((max, h) => (h.signalDate > max ? h.signalDate : max), row.hits[0].signalDate)
    return {
      stockId: row.stockId,
      stockName: row.stockName,
      hits: row.hits.map((h) => ({ strategyCode: h.strategyCode, signalDate: h.signalDate, detail: h.detail })),
      latestSignalDate,
      strategyCount: new Set(row.hits.map((h) => h.strategyCode)).size,
      matchesAllStrategies,
      buyDateGroups,
    }
  })
  // 預設排序三層：命中策略數由多到少 → 最新 signalDate 由新到舊 → 同日 stockId 升冪。
  return withGroups.sort((a, b) => {
    if (a.strategyCount !== b.strategyCount) return b.strategyCount - a.strategyCount
    if (a.latestSignalDate !== b.latestSignalDate) return a.latestSignalDate < b.latestSignalDate ? 1 : -1
    return a.stockId < b.stockId ? -1 : a.stockId > b.stockId ? 1 : 0
  })
}

/** Composite key for `checkedItemKeys`/`backtestItemsByKey` — one `(stockId, buyDate)`
 * position, matching the backend's own uniqueness key for a backtest item. */
type AddSimState = { status: 'adding' | 'added' | 'failed'; message?: string }

function itemKey(stockId: string, buyDate: string): string {
  return `${stockId}::${buyDate}`
}

/** 送出全部命中標的的全部相異買進日，勾選狀態與展開狀態都不影響請求內容 — one item per
 * distinct `(stockId, buyDate)`, `buyDate` taken verbatim from the scan response (never
 * recomputed). Shared by the auto-triggered backtest and 「重試回測」 so the two always send
 * identically-shaped payloads for the same `unionRows` (specs/frontend/strategy.md「自動
 * 回測與「重試回測」送出的 items[] 完全相同」). */
function buildBacktestItems(rows: UnionRow[]): BacktestRequestItem[] {
  return rows.flatMap((row) => row.buyDateGroups.map((group) => ({ stockId: row.stockId, buyDate: group.buyDate })))
}

interface BacktestTotals {
  /** Positions (筆, not 檔) counted toward the two totals — checked, and with a non-null
   * `sellDate`. Includes every checked child of an expanded-or-not multi-signal-date stock;
   * unaffected by which rows are currently expanded (specs/frontend/strategy.md「摺疊狀態
   * 不影響總計」). */
  includedCount: number
  totalCost: number
  totalProfit: number
  /** `null` when `includedCount` is 0 — never `0`, per「不得顯示成 0%」. */
  totalReturnPercent: number | null
  /** `sellDate === null` — 「尚無可賣出交易日」, never counted regardless of checkbox state.
   * Counts 筆 (positions), not 檔. */
  uncountedNoSellDate: number
  /** Checked-eligible (`sellDate` non-null) but unchecked by the user. Counts 筆. A position
   * that is both unbacktestable and unchecked is counted only in `uncountedNoSellDate`
   * above, never here. */
  uncountedUnchecked: number
}

/** Recomputes the three merged-table totals client-side from the backtest response's own
 * per-item `cost`/`profit` (never a hard-coded 1000, never a self-computed fee/tax) — so
 * toggling a checkbox never has to re-call the endpoint. Iterates `result.items` directly
 * (one entry per `(stockId, buyDate)` position already, per the current backend contract)
 * rather than the union rows' grouping, so the totals are exactly「已勾選且可回測的各筆」
 * regardless of expand/collapse state. With every row checked this must equal the
 * response's own `totalCost`/`totalProfit`/`totalReturnPercent` exactly (specs/frontend/
 * strategy.md「全部勾選時…這兩條路徑必須交會」), since it excludes exactly the same
 * `sellDate === null` items the backend already excludes, sums the SAME `cost` field the
 * backend summed into its own `totalCost`, and applies the same weighted formula. */
function computeBacktestTotals(result: BacktestResponse, checkedItemKeys: Set<string>): BacktestTotals {
  let totalCost = 0
  let totalProfit = 0
  let includedCount = 0
  let uncountedNoSellDate = 0
  let uncountedUnchecked = 0
  for (const item of result.items) {
    if (item.sellDate === null) {
      uncountedNoSellDate += 1
      continue
    }
    if (!checkedItemKeys.has(itemKey(item.stockId, item.buyDate))) {
      uncountedUnchecked += 1
      continue
    }
    includedCount += 1
    totalCost += item.cost ?? 0
    totalProfit += item.profit ?? 0
  }
  const totalReturnPercent = includedCount > 0 && totalCost > 0 ? Math.round((totalProfit / totalCost) * 100 * 100) / 100 : null
  return { includedCount, totalCost, totalProfit, totalReturnPercent, uncountedNoSellDate, uncountedUnchecked }
}

/** The same three totals taken from the 未來報酬 rows instead: one lot per 檔 however many buy dates
 * it has, counted when its displayed row's checkbox is checked or 半選. Every count is therefore in
 * 檔. A stock with no visible 筆 is not on the table and is not counted anywhere
 * (specs/frontend/strategy.md「未來報酬」的「三個總計」). */
function computeFutureTotals(
  rows: UnionRow[],
  futureByStockId: Map<string, FutureBacktestResultItem>,
  checkedItemKeys: Set<string>,
  hiddenItemKeys: Set<string>,
): BacktestTotals {
  let totalCost = 0
  let totalProfit = 0
  let includedCount = 0
  let uncountedNoSellDate = 0
  let uncountedUnchecked = 0
  for (const row of rows) {
    const visibleKeys = row.buyDateGroups
      .map((group) => itemKey(row.stockId, group.buyDate))
      .filter((key) => !hiddenItemKeys.has(key))
    if (visibleKeys.length === 0) continue
    if (!visibleKeys.some((key) => checkedItemKeys.has(key))) {
      uncountedUnchecked += 1
      continue
    }
    const item = futureByStockId.get(row.stockId)
    if (item == null || item.cost == null || item.profit == null) {
      uncountedNoSellDate += 1
      continue
    }
    includedCount += 1
    totalCost += item.cost
    totalProfit += item.profit
  }
  const totalReturnPercent = includedCount > 0 && totalCost > 0 ? Math.round((totalProfit / totalCost) * 100 * 100) / 100 : null
  return { includedCount, totalCost, totalProfit, totalReturnPercent, uncountedNoSellDate, uncountedUnchecked }
}

/** 月統計模式 — one 週段 of one month: the (起始週, 結束週) pair resolved to the two dates the
 * scan request carries (specs/frontend/strategy.md「月統計模式」). */
interface MonthlySegment {
  /** `YYYY-MM` */
  month: string
  /** 「第一週 → 第二週」… 「第一週 → 月最末週」 — the label the table shows. */
  label: string
  startDate: string
  endDate: string
}

/** The three totals of one segment; `null` (instead of an object) means nothing was covered. */
interface MonthlyTotals {
  totalCost: number
  totalProfit: number
  /** `null` only when `totalCost` is not positive, so the rate cannot be formed. */
  returnPercent: number | null
}

type MonthlyRowStatus = 'waiting' | 'running' | 'done' | 'failed' | 'stopped'
interface MonthlyRow {
  segment: MonthlySegment
  status: MonthlyRowStatus
  totals: MonthlyTotals | null
}

/** 「買進價高於 500 元的筆不計入」 — the fixed amount of the 月統計 mode (no input for it). */
const MONTHLY_PRICE_CAP = 500
const MONTHLY_MONTH_COUNT = 4

/** Which of a month's Mondays each of the five fixed 週段 starts and ends on; `'last'` is the
 * month's last Monday (月最末週), `4` (第五週) only exists in a five-Monday month. */
const MONTHLY_WEEK_PAIRS: { from: number; to: number | 'last'; label: string }[] = [
  { from: 0, to: 1, label: '第一週 → 第二週' },
  { from: 1, to: 2, label: '第二週 → 第三週' },
  { from: 2, to: 3, label: '第三週 → 第四週' },
  { from: 3, to: 4, label: '第四週 → 第五週' },
  { from: 0, to: 'last', label: '第一週 → 月最末週' },
]

/** 統計月份 — the month `now` is in plus the three calendar months before it, oldest first. */
function monthlyRevenueMonths(now: Date): { year: number; monthIndex: number; text: string }[] {
  return Array.from({ length: MONTHLY_MONTH_COUNT }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (MONTHLY_MONTH_COUNT - 1 - i), 1)
    return { year: d.getFullYear(), monthIndex: d.getMonth(), text: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}` }
  })
}

/** Every Monday that falls inside the month — 「一週屬於它的週一所在的那個月」, so the N-th Monday
 * starts the month's N-th week and the last Monday starts its 月最末週. */
function mondaysOfMonth(year: number, monthIndex: number): Date[] {
  const firstWeekday = new Date(year, monthIndex, 1).getDay() || 7 // Mon=1 … Sun=7
  const result: Date[] = []
  for (let d = new Date(year, monthIndex, 1 + ((8 - firstWeekday) % 7)); d.getMonth() === monthIndex; d = shiftDays(d, 7)) {
    result.push(d)
  }
  return result
}

/** The segments a 月統計 run scans for the day `now`, in table order (oldest month first, then
 * the five fixed 週段). A segment is dropped when its month has no 第五週 (第四週 → 第五週) or
 * when its start week is after the current week (it would need a future `startDate`). `endDate` is
 * the end week's Sunday, or `now` itself once the end week is the current week or a later one.
 * Two segments with the same date range both stay — nothing is merged. Pure: the only input is
 * `now`, so it can be exercised with any day. */
function buildMonthlySegments(now: Date): MonthlySegment[] {
  const currentWeekMonday = isoWeekInfo(now).monday.getTime()
  const todayIso = toIsoDate(now)
  const segments: MonthlySegment[] = []
  for (const { year, monthIndex, text } of monthlyRevenueMonths(now)) {
    const mondays = mondaysOfMonth(year, monthIndex)
    for (const pair of MONTHLY_WEEK_PAIRS) {
      const startMonday = mondays[pair.from]
      const endMonday = mondays[pair.to === 'last' ? mondays.length - 1 : pair.to]
      if (!startMonday || !endMonday) continue
      if (startMonday.getTime() > currentWeekMonday) continue
      segments.push({
        month: text,
        label: pair.label,
        startDate: toIsoDate(startMonday),
        endDate: endMonday.getTime() >= currentWeekMonday ? todayIso : toIsoDate(shiftDays(endMonday, 6)),
      })
    }
  }
  return segments
}

/** A segment's three totals from its backtest response: only the items that were backtestable
 * (`sellDate` not `null`) and bought at `MONTHLY_PRICE_CAP` or below (`500.00` counts, `500.01`
 * does not). No other batch filter applies. `null` when no item is covered. */
function computeMonthlyTotals(result: BacktestResponse): MonthlyTotals | null {
  let covered = 0
  let totalCost = 0
  let totalProfit = 0
  for (const item of result.items) {
    if (item.sellDate === null || item.buyPrice === null || item.buyPrice > MONTHLY_PRICE_CAP) continue
    covered += 1
    totalCost += item.cost ?? 0
    totalProfit += item.profit ?? 0
  }
  if (covered === 0) return null
  const returnPercent = totalCost > 0 ? Math.round((totalProfit / totalCost) * 100 * 100) / 100 : null
  return { totalCost, totalProfit, returnPercent }
}

interface ParentAggregate {
  checkedChildren: number
  totalChildren: number
  /** Checked AND backtestable (`sellDate` non-null) children — what「{N} 筆」counts. */
  includedCount: number
  /** 買進均價 across `includedCount` children, already rounded half-up to 2 decimals;
   * `null` when 0 (specs/frontend/strategy.md「該檔沒有任何計入的筆時…顯示「—」」). */
  avgBuyPrice: number | null
  /** 賣出均價 — the SAME children, formula and rounding as `avgBuyPrice`, so the two are
   * always both numbers or both `null` (specs/frontend/strategy.md「同一批筆」). Both are
   * raw trade prices: no fee, no tax. */
  avgSellPrice: number | null
  /** Sum of `profit` across `includedCount` children — `0` is a real, displayable value
   * (only meaningful when `includedCount > 0`; callers check that before rendering it). */
  totalProfit: number
  /** Cost-weighted (`已勾選收益總和 ÷ 已勾選成本總和 × 100`) — the SAME formula as the two
   * header totals, never an arithmetic mean of the children's own return percentages
   * (specs/frontend/strategy.md「父列的算法必須與標題兩個總計同一套」). `null` when 0. */
  returnPercent: number | null
}

/** A multi-buy-date stock's collapsed-row aggregate, recomputed client-side from its
 * checked children only — never a network call (specs/frontend/strategy.md「父列隨子列的
 * 勾選即時重算，不重打端點」). */
function computeParentAggregate(
  stockId: string,
  groups: BuyDateGroup[],
  backtestItemsByKey: Map<string, BacktestResultItem>,
  checkedItemKeys: Set<string>,
  lotSize: number,
): ParentAggregate {
  let checkedChildren = 0
  let includedCount = 0
  // 買進均價／賣出均價 are share-weighted means of the raw trade prices (`price × lotSize` 的
  // 總和 ÷ 總股數) — unrelated to trading cost. They accumulate in integer 分 so the final
  // division rounds a true half (25.075) up instead of inheriting a binary-float 25.07499….
  // 報酬率 is cost-weighted on the response's own `cost` (含買進手續費) — a SEPARATE
  // accumulator, never derived from the price sums, so the frontend never has to compute a
  // fee itself to get the denominator right.
  let totalBuyCentShares = 0
  let totalSellCentShares = 0
  let totalCost = 0
  let totalProfit = 0
  for (const group of groups) {
    const checked = checkedItemKeys.has(itemKey(stockId, group.buyDate))
    if (checked) checkedChildren += 1
    const item = backtestItemsByKey.get(itemKey(stockId, group.buyDate))
    if (!checked || !item || item.sellDate === null) continue
    includedCount += 1
    totalBuyCentShares += Math.round((item.buyPrice ?? 0) * 100) * lotSize
    totalSellCentShares += Math.round((item.sellPrice ?? 0) * 100) * lotSize
    totalCost += item.cost ?? 0
    totalProfit += item.profit ?? 0
  }
  const totalShares = lotSize * includedCount
  const avgBuyPrice = totalShares > 0 ? Math.round(totalBuyCentShares / totalShares) / 100 : null
  const avgSellPrice = totalShares > 0 ? Math.round(totalSellCentShares / totalShares) / 100 : null
  const returnPercent = includedCount > 0 && totalCost > 0 ? Math.round((totalProfit / totalCost) * 100 * 100) / 100 : null
  return { checkedChildren, totalChildren: groups.length, includedCount, avgBuyPrice, avgSellPrice, totalProfit, returnPercent }
}

/** 「—」視為最小值 — represented as `-Infinity` so both a `null` value and any real number
 * compare correctly through one branch-free formula, and two `null`s naturally tie
 * (`compareBySortDirection` then returns `0`, falling back to whatever order the input
 * array already had — see `handleSortClick`'s stable sort over the default-ordered
 * `unionRows`). */
function sortKeyValue(value: number | null): number {
  return value == null ? Number.NEGATIVE_INFINITY : value
}

function compareBySortDirection(aValue: number | null, bValue: number | null, direction: SortDirection): number {
  const a = sortKeyValue(aValue)
  const b = sortKeyValue(bValue)
  if (a === b) return 0
  return direction === 'desc' ? b - a : a - b
}

/** The value a row currently DISPLAYS for a sortable column — a single-buy-date row's own
 * backtest item, or a multi-buy-date parent's cost-weighted aggregate (「一檔多筆的父列以它
 * 畫面上顯示的合計值排序」— never the raw per-child values, which would let the sort order
 * disagree with the number actually on screen). With `futureByStockId` given (未來報酬生效中) it is
 * the stock's 未來報酬 row that ranks it. */
function rowSortValue(
  row: UnionRow,
  column: SortColumn,
  backtestItemsByKey: Map<string, BacktestResultItem>,
  checkedItemKeys: Set<string>,
  lotSize: number,
  futureByStockId: Map<string, FutureBacktestResultItem> | null,
): number | null {
  if (futureByStockId) return futureByStockId.get(row.stockId)?.[column] ?? null
  if (row.buyDateGroups.length >= 2) {
    const agg = computeParentAggregate(row.stockId, row.buyDateGroups, backtestItemsByKey, checkedItemKeys, lotSize)
    if (column === 'buyPrice') return agg.avgBuyPrice
    if (column === 'returnPercent') return agg.returnPercent
    // 收益：已勾選子筆 profit 的總和 — same「子筆全被取消勾選時顯示「—」」rule as the other
    // two aggregates (`totalProfit` is otherwise a real, displayable `0`).
    return agg.includedCount > 0 ? agg.totalProfit : null
  }
  const group = row.buyDateGroups[0]
  if (!group) return null
  const item = backtestItemsByKey.get(itemKey(row.stockId, group.buyDate)) ?? null
  if (column === 'buyPrice') return item?.buyPrice ?? null
  if (column === 'returnPercent') return item?.returnPercent ?? null
  return item?.profit ?? null
}

/** What the batch checkboxes judge a 筆 by: its own backtest result, or its stock's 未來報酬 while
 * that is 生效中. */
type JudgedItem = Pick<BacktestResultItem, 'buyPrice' | 'sellDate' | 'returnPercent'>

/** 高價組：`buyPrice` 嚴格大於門檻金額的每一筆——逐筆判斷，`buyPrice` 為 `null` 的筆一律不
 * 屬於高價組。Pure and parameterised (never reads component state directly) so the batch
 * checkbox's own click handler AND the 回測成功時的四步預設初始化 both call this ONE
 * implementation — see `applyBacktestDefaults` below (specs/frontend/strategy.md「兩個門檻
 * 框改為預設勾選」：兩處不得各自維護一份判斷邏輯，否則會drift）。 */
function computeHighPriceGroupKeys(
  allItemKeys: string[],
  itemsByKey: Map<string, JudgedItem>,
  priceThresholdAmount: number | null,
): string[] {
  if (priceThresholdAmount === null) return []
  return allItemKeys.filter((key) => {
    const buyPrice = itemsByKey.get(key)?.buyPrice
    return buyPrice != null && buyPrice > priceThresholdAmount
  })
}

/** 資料不齊組：`sellDate` 為 `null` 的每一筆。Same reuse rationale as
 * `computeHighPriceGroupKeys` above. */
function computeIncompleteGroupKeys(allItemKeys: string[], itemsByKey: Map<string, JudgedItem>): string[] {
  return allItemKeys.filter((key) => itemsByKey.get(key)?.sellDate === null)
}

/** 目前顯示中（不在 `hiddenItemKeys` 內）、報酬率 < 門檻或為 `null` 的每一筆——已被其他框隱
 * 藏的筆一律不動，見「作用範圍」。Same reuse rationale as `computeHighPriceGroupKeys` above. */
function computeUnderReturnThresholdKeys(
  allItemKeys: string[],
  itemsByKey: Map<string, JudgedItem>,
  hiddenItemKeys: Set<string>,
  returnThresholdAmount: number | null,
): string[] {
  if (returnThresholdAmount === null) return []
  return allItemKeys.filter((key) => {
    if (hiddenItemKeys.has(key)) return false
    const returnPercent = itemsByKey.get(key)?.returnPercent
    return returnPercent == null || returnPercent < returnThresholdAmount
  })
}

/** 目前顯示中（不在 `hiddenItemKeys` 內）、且所屬股票不是「全符合」的每一筆——逐股票判定、該檔
 * 的每一筆同進同出，已被其他框隱藏的筆一律不動。Same reuse rationale as
 * `computeHighPriceGroupKeys`: the 勾選框's own click handler and the 回測成功時的第 5 步預設
 * 都呼叫這一份。 */
function computeNotAllMatchKeys(rows: UnionRow[], hiddenItemKeys: Set<string>): string[] {
  return rows
    .filter((row) => !row.matchesAllStrategies)
    .flatMap((row) => row.buyDateGroups.map((group) => itemKey(row.stockId, group.buyDate)))
    .filter((key) => !hiddenItemKeys.has(key))
}

/** The four batch checkboxes that remember their own state (「取消全選」 is derived instead). */
interface BatchBoxes {
  hideIncomplete: boolean
  highPrice: boolean
  returnThreshold: boolean
  allMatch: boolean
}

/** 「全部勾選」再依序套用勾著的批次框（隱藏資料不齊 → 取消買進價高於 → 僅選取報酬率 → 僅選取全符合）。
 * The 回測成功時的預設 and the 未來報酬 re-apply both come through here. A box with nothing to act on, or
 * whose threshold is not valid (`null`), comes back unticked — its own rule for being disabled. */
function applyBatchBoxes(
  rows: UnionRow[],
  itemsByKey: Map<string, JudgedItem>,
  boxes: BatchBoxes,
  priceThresholdAmount: number | null,
  returnThresholdAmount: number | null,
): { checkedItemKeys: Set<string>; hiddenItemKeys: Set<string>; boxes: BatchBoxes } {
  const allKeys = rows.flatMap((row) => row.buyDateGroups.map((group) => itemKey(row.stockId, group.buyDate)))
  const incompleteKeys = boxes.hideIncomplete ? computeIncompleteGroupKeys(allKeys, itemsByKey) : []
  const highPriceKeys = boxes.highPrice ? computeHighPriceGroupKeys(allKeys, itemsByKey, priceThresholdAmount) : []
  // 先藏後選：後兩框的作用範圍是此時仍顯示中的筆。
  const hiddenItemKeys = new Set([...incompleteKeys, ...highPriceKeys])
  const underReturnKeys = boxes.returnThreshold
    ? computeUnderReturnThresholdKeys(allKeys, itemsByKey, hiddenItemKeys, returnThresholdAmount)
    : []
  const notAllMatchKeys = boxes.allMatch ? computeNotAllMatchKeys(rows, hiddenItemKeys) : []

  const checkedItemKeys = new Set(allKeys)
  for (const key of [...highPriceKeys, ...underReturnKeys, ...notAllMatchKeys]) checkedItemKeys.delete(key)
  return {
    checkedItemKeys,
    hiddenItemKeys,
    boxes: {
      hideIncomplete: incompleteKeys.length > 0,
      highPrice: highPriceKeys.length > 0,
      returnThreshold: boxes.returnThreshold && returnThresholdAmount !== null,
      allMatch: boxes.allMatch,
    },
  }
}

/** Everything the user sets on the table that is judged by one basis (一般回測 or one 未來報酬). The
 * basis not on screen keeps its own copy, so switching 「啟用未來報酬」 swaps the two back unchanged. */
interface TableSelection {
  /** The 未來報酬 it is judged by; `null` for the normal backtest. */
  future: FutureBacktestResponse | null
  checkedItemKeys: Set<string>
  boxes: BatchBoxes
  sortState: SortState | null
  sortedRowOrder: string[] | null
  /** The shared threshold inputs it was last applied with. */
  priceThresholdInput: string
  returnThresholdInput: string
}

/** The one row-order computation: header clicks, the 報酬率降冪 that 「僅選取報酬率 n% 以上」 applies
 * (by hand or as step 4 of the defaults), and the 收益降冪 of a new 未來報酬 all call it.
 * The sort is stable over `rows`' own default order, which settles ties. `hiddenItemKeys` 用來過濾
 * 父列聚合時「顯示中」的子列，定義與 `visibleGroups` 一致。 */
function computeSortOrder(
  rows: UnionRow[],
  sort: SortState,
  backtestItemsByKey: Map<string, BacktestResultItem>,
  checkedItemKeys: Set<string>,
  lotSize: number,
  hiddenItemKeys: Set<string>,
  futureByStockId: Map<string, FutureBacktestResultItem> | null,
): string[] {
  const visibleGroupsOf = (row: UnionRow) =>
    row.buyDateGroups.filter((group) => !hiddenItemKeys.has(itemKey(row.stockId, group.buyDate)))
  return [...rows]
    .sort((a, b) =>
      compareBySortDirection(
        rowSortValue({ ...a, buyDateGroups: visibleGroupsOf(a) }, sort.column, backtestItemsByKey, checkedItemKeys, lotSize, futureByStockId),
        rowSortValue({ ...b, buyDateGroups: visibleGroupsOf(b) }, sort.column, backtestItemsByKey, checkedItemKeys, lotSize, futureByStockId),
        sort.direction,
      ),
    )
    .map((row) => row.stockId)
}

/** A checkbox that can additionally render the browser's native indeterminate (半選) glyph
 * — React has no JSX prop for `indeterminate` (it isn't a real DOM attribute), so it has to
 * be poked onto the element imperatively. Used for every merged-table row checkbox (both
 * the tri-state parent and the plain checked/unchecked child/single-group cases) so the
 * imperative-ref plumbing lives in exactly one place. */
function RowCheckbox({
  checked,
  indeterminate = false,
  onChange,
  ariaLabel,
}: {
  checked: boolean
  indeterminate?: boolean
  onChange: (checked: boolean) => void
  ariaLabel: string
}) {
  const ref = (el: HTMLInputElement | null) => {
    if (el) el.indeterminate = indeterminate
  }
  return (
    <input
      ref={ref}
      type="checkbox"
      className="st-row-checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      // 點選列＝點選該列勾選框：the row body above this checkbox also carries an onClick
      // that performs the exact same toggle. Without stopping propagation here, a click on
      // the checkbox itself would both fire this `onChange` AND bubble up to the row's own
      // `onClick`, toggling twice and visibly cancelling itself out. This keeps "click the
      // checkbox" and "click the row" as two paths to the same single toggle, not two
      // stacked toggles.
      onClick={(e) => e.stopPropagation()}
      aria-label={ariaLabel}
    />
  )
}

/** Collapsible "N 檔…" note used for both `insufficientData` and `pendingConfirm` —
 * both are "checked but excluded" lists that must stay visually distinct from the
 * matched-hits table, never merged into it and never silently dropped. */
function ExpandableNote({ label, ids }: { label: string; ids: string[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="st-note">
      <button type="button" className="st-note-toggle" onClick={() => setOpen((o) => !o)}>
        {label}
        <span className="st-note-caret">{open ? ' ▲' : ' ▼'}</span>
      </button>
      {open ? <div className="st-note-ids">{ids.join('、')}</div> : null}
    </div>
  )
}

export interface StrategyTabProps {
  /** Page-level "只看上市普通股" setting, owned by `StockListPage` and shared across all
   * three tabs (specs/frontend/stock-list.md「頁面層級設定」). Defaults to `true` so this
   * component still renders standalone (e.g. in tests that don't pass it). Only applies
   * to "全市場" scans — "指定股票" never sends it (specs/backend/strategy-scan.md). */
  commonStocksOnly?: boolean
}

export default function StrategyTab({ commonStocksOnly = true }: StrategyTabProps) {
  const copiedIds = useCopiedStockIds()
  // ---------- strategy catalogue ----------
  const [catalog, setCatalog] = useState<StrategyCatalogItem[]>([])
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'success' | 'error'>('loading')

  // Which cards are ticked. Membership only — the order strategies go out in is the card
  // order (`scanStrategyCodes` below), never the order the boxes happened to be clicked in.
  const [checkedStrategyCodes, setCheckedStrategyCodes] = useState<StrategyCode[]>([])
  // 策略設定：隱藏與排序 — persisted per browser, keyed by strategy `code`. `settingsMode` is
  // plain view state (never persisted): it only swaps the card grid for the settings list.
  const [cardSettings, updateCardSettings] = useStrategyCardSettings()
  const [settingsMode, setSettingsMode] = useState(false)
  const [selectedPresets, setSelectedPresets] = useState<Partial<Record<StrategyCode, PresetCode>>>({})
  // Per-card 漲幅門檻 input for the three sensitivity-driven cards only, kept as the raw
  // string the user typed so a partial entry (e.g. "2.") isn't clobbered mid-keystroke.
  // Populated with the current preset's parsed default the first time a card is checked,
  // and again whenever its preset changes. Params-driven cards (累積上漲／反彈) never use
  // this — their inputs live in `paramInputs` below.
  const [risePercentInputs, setRisePercentInputs] = useState<Partial<Record<StrategyCode, string>>>({})
  // Names the one card the backend's `INVALID_RISE_PERCENT` fallback error belongs to
  // (client-side validation already blocks this in normal use). Only for sensitivity-driven
  // cards — params-driven cards' backend fallbacks land in `paramServerError` instead.
  const [invalidRisePercentStrategy, setInvalidRisePercentStrategy] = useState<StrategyCode | null>(null)
  // Generic per-parameter input, raw string, keyed by strategy code then param `code` —
  // covers every params-driven card's every input (累積上漲's `days`/`risePercent`;
  // 反彈's `dropDays`/`dropPercent`/`riseDays`/`risePercent`). Populated once from each
  // param's own `default` the first time its card is checked, then entirely in the user's
  // hands (no refill mechanism — there's no preset to switch).
  const [paramInputs, setParamInputs] = useState<Partial<Record<StrategyCode, Record<string, string>>>>({})
  // Generic multiSelect param state (currently only the three institutional cards' own
  // `investors`), keyed by strategy code then param `code`, value = the currently-checked
  // option codes (not yet reordered to `options` order — that happens only when building the
  // scan payload). Populated once from each param's own `default` the first time its card is
  // checked, entirely data-driven off `params[].type === 'multiSelect'` — never keyed by a
  // param or strategy `code` (specs/frontend/strategy.md「複選參數」).
  const [multiSelectInputs, setMultiSelectInputs] = useState<Partial<Record<StrategyCode, Record<string, string[]>>>>({})
  // Optional param-group toggle state (currently only 反彈's `rise` group), keyed by
  // strategy code then group `code`. Populated from `paramGroups[].default` the first time
  // a params-driven card with groups is checked; purely data-driven off `paramGroups`.
  const [groupEnabled, setGroupEnabled] = useState<Partial<Record<StrategyCode, Record<string, boolean>>>>({})
  // Names the one card + message the current backend validation fallback belongs to.
  // Covers params-driven fallbacks (INVALID_DAYS/INVALID_DROP_DAYS/INVALID_RISE_DAYS/
  // INVALID_DROP_PERCENT/INVALID_RISE_PERCENT — client-side validation already blocks
  // these in normal use) and the three "not applicable" programmer-error codes
  // (PARAM_NOT_APPLICABLE/PRESET_NOT_APPLICABLE/DAYS_NOT_APPLICABLE), which can name
  // *any* card regardless of shape — rendered in both the params-driven and the
  // sensitivity-driven card branches below.
  const [paramServerError, setParamServerError] = useState<{ code: StrategyCode; message: string } | null>(null)

  // ---------- stock scope ----------
  const [scope, setScope] = useState<'ALL' | 'SELECTED' | 'MONTHLY'>('ALL')
  const [selectedStocks, setSelectedStocks] = useState<{ stockId: string; stockName: string }[]>([])
  const [stockSearch, setStockSearch] = useState('')
  const debouncedStockSearch = useDebouncedValue(stockSearch, 300)
  const [stockSuggestions, setStockSuggestions] = useState<StockListItem[]>([])

  // ---------- date range (以週選擇區間 — every control here only ever lands on a whole
  // ISO week, never a single day) ----------
  const [weekRange, setWeekRange] = useState<WeekRange>(defaultWeekRange())
  const [dateRangeServerError, setDateRangeServerError] = useState(false)
  const currentWeekMonday = toIsoDate(isoWeekInfo(today()).monday)
  // Monday strings sort chronologically exactly like the weeks they represent, so this
  // plain string compare is equivalent to comparing the two weeks themselves.
  const dateInvalid = weekRange.startMonday > weekRange.endMonday
  const scanStartDate = weekRange.startMonday
  // 結束週為本週時 endDate 為今日；否則為結束週的週日。No future date can ever come out of
  // this: every other end week is by construction no later than 本週 (stepping past it is
  // clamped in `shiftWeek`, and every quick-range result's end week literally is 本週).
  const scanEndDate =
    weekRange.endMonday === currentWeekMonday
      ? toIsoDate(today())
      : toIsoDate(isoWeekInfo(parseIsoDate(weekRange.endMonday)).sunday)
  // 起、迄週恰等於某個快捷鈕的結果時，該鈕呈選中樣式 — derived every render from the current
  // weeks themselves, not a separately-tracked flag, so stepping back to a week pair that
  // happens to match a shortcut highlights it even without clicking the button, and any
  // edit away from a match un-highlights it automatically.
  const activeShortcut: ShortcutKey | null =
    (['1m', '3m', '6m'] as ShortcutKey[]).find((key) => {
      const result = quickWeekRange(key === '1m' ? 1 : key === '3m' ? 3 : 6)
      return result.startMonday === weekRange.startMonday && result.endMonday === weekRange.endMonday
    }) ?? null

  // ---------- scan ----------
  const [scanStatus, setScanStatus] = useState<ScanStatus>('idle')
  const [scanResult, setScanResult] = useState<ScanResponse | null>(null)
  const [scanErrorMessage, setScanErrorMessage] = useState<string | null>(null)
  const [unknownIds, setUnknownIds] = useState<string[] | null>(null)
  const [lastScanPayload, setLastScanPayload] = useState<ScanRequest | null>(null)

  // ---------- 納入計算的勾選框 (per position — parent+child both key off this, front-end
  // only) ----------
  // Keyed by `itemKey(stockId, buyDate)`, one entry per distinct buy date. Populated
  // with every position checked the moment a scan succeeds; reset to "all checked" again on
  // the next 開始掃描 click, together with the backtest result itself.
  const [checkedItemKeys, setCheckedItemKeys] = useState<Set<string>>(new Set())

  // ---------- 「取消買進價高於 N 元」勾選框 ----------
  // The amount is page-level state, deliberately NOT reset by 開始掃描/重新掃描 (「金額在同一
  // 次進頁內保留…重新整理頁面回到 500」) — only this `useState` initializer, which only runs
  // once on mount, ever sets it back to '500'. Kept as a string (not a number) so a partial
  // keystroke like "1." is never silently clobbered, matching `risePercentInputs`'s shape.
  const [priceThresholdInput, setPriceThresholdInput] = useState('500')
  const [priceThresholdChecked, setPriceThresholdChecked] = useState(false)

  // ---------- 「僅選取報酬率 n% 以上」勾選框 ----------
  // Same persistence rule as the price threshold's own amount ('門檻值在同一次進頁內保留…
  // 重新整理頁面回到 2') — only this `useState` initializer (mount-only) ever resets it.
  const [returnThresholdInput, setReturnThresholdInput] = useState('2')
  const [returnThresholdChecked, setReturnThresholdChecked] = useState(false)

  // ---------- 「僅選取全符合」勾選框 ----------
  // A remembered switch (not derived from the row checkboxes), reset by every 開始掃描 and by
  // 取消全選. Whether it can be operated at all depends on the scan response having >= 2
  // strategies (see `allMatchAvailable` below).
  const [allMatchChecked, setAllMatchChecked] = useState(false)

  const [hideIncomplete, setHideIncomplete] = useState(false)

  // ---------- 總計浮動跟隨 ----------
  // `totalsAnchorRef`/`tableEndRef`/`unionBlockRef` are attached in `renderMergedTable`
  // below; `floatingTotalsVisible` and `floatingRightOffset` are recomputed by a scroll/
  // resize listener registered only while `backtestTotals` exists (see the effect further
  // down), never by a network response.
  const totalsAnchorRef = useRef<HTMLDivElement | null>(null)
  const tableEndRef = useRef<HTMLDivElement | null>(null)
  const unionBlockRef = useRef<HTMLDivElement | null>(null)
  const [floatingTotalsVisible, setFloatingTotalsVisible] = useState(false)
  const [floatingRightOffset, setFloatingRightOffset] = useState(0)

  // ---------- 展開狀態 (per stock, front-end only, never reset by 回測 — only by 開始掃描
  // implicitly starting a new scanResult) ----------
  // Default collapsed. Only meaningful for a stock with ≥ 2 distinct buy dates; toggling
  // it never re-fetches anything.
  const [expandedStockIds, setExpandedStockIds] = useState<Set<string>>(new Set())

  // ---------- 視窗寬 ≤ 1280px：買進日／賣出日、買進價／賣出價各自疊成一欄 ----------
  // Pure viewport-width state, independent of any backtest/scan state — the merge only
  // ever shows up once `backtestResult` exists (the four columns don't exist before that),
  // but the listener itself is unconditional so a resize crossing 1280px while a backtest
  // is already on screen re-renders immediately, with no reload and no network request.
  const [isNarrow, setIsNarrow] = useState(() => window.innerWidth <= 1280)
  useEffect(() => {
    const measure = () => setIsNarrow(window.innerWidth <= 1280)
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  // ---------- 買進價／報酬率欄排序 (front-end only; only meaningful once backtestResult
  // exists, reset to default — both `null` — on every 開始掃描) ----------
  // `sortState` names the current column + direction (`null` = 還原預設排序). `sortedRowOrder`
  // is a SNAPSHOT of the top-level row order, captured only at the moment a header is
  // clicked (see `handleSortClick`) — later checkbox toggles recompute what a parent row
  // DISPLAYS but must never move any row, so rendering always replays this frozen order
  // instead of re-deriving it from the (possibly since-changed) live aggregates.
  const [sortState, setSortState] = useState<SortState | null>(null)
  const [sortedRowOrder, setSortedRowOrder] = useState<string[] | null>(null)

  // ---------- 回測 (auto-triggered after a successful scan with ≥1 hit — no button) ----------
  const [backtestStatus, setBacktestStatus] = useState<BacktestStatus>('idle')
  // 「加入模擬」按鈕狀態，以 itemKey(stockId, buyDate) 對應；只存在畫面上，重新掃描／回測時清空。
  const [addSimStates, setAddSimStates] = useState<Map<string, AddSimState>>(new Map())
  // 「報酬率 N% 以上加入模擬」: threshold input (kept for the whole page visit, independent of
  // `returnThresholdInput`) and whether the sequential bulk run is in flight.
  const [bulkAddInput, setBulkAddInput] = useState('10')
  const [bulkAdding, setBulkAdding] = useState(false)
  // 「加入模擬以 {D} 起第一個交易日開盤買進」: default checked, kept for the whole page visit.
  const [buyOnOrAfterChecked, setBuyOnOrAfterChecked] = useState(true)
  const [backtestResult, setBacktestResult] = useState<BacktestResponse | null>(null)
  const [backtestErrorMessage, setBacktestErrorMessage] = useState<string | null>(null)
  // Distinguishes a running 重試回測 from the initial auto-backtest — both share
  // `backtestStatus === 'running'`, but only the retry keeps the failure message on screen
  // and swaps its own button label to 回測中… (the auto-backtest has no button at all, just
  // the 「開始掃描」-adjacent hint). Reset on every terminal outcome (success or failure).
  const [isRetryingBacktest, setIsRetryingBacktest] = useState(false)
  // Generation counter + in-flight AbortController — 「開始掃描」bumps the generation and
  // aborts whatever backtest was in flight the instant it's clicked (before the new scan
  // even starts), and every backtest response checks its own generation before applying
  // itself. Together these guarantee a stale backtest response (one started against an
  // older hit list) can never overwrite a newer one, however the two happen to race
  // (specs/frontend/strategy.md「回測進行中『開始掃描』仍可按…一律丟棄」).
  const backtestGenerationRef = useRef(0)
  const backtestAbortControllerRef = useRef<AbortController | null>(null)

  // ---------- 未來報酬 ----------
  // The checkbox switches the whole feature; it and the date survive a rescan, the fetched result
  // does not (specs/frontend/strategy.md「未來報酬」).
  const [futureEnabled, setFutureEnabled] = useState(false)
  const [futureDateInput, setFutureDateInput] = useState('')
  const [futureResult, setFutureResult] = useState<FutureBacktestResponse | null>(null)
  const [futureStatus, setFutureStatus] = useState<'idle' | 'running' | 'error'>('idle')
  // The request whose reply may still land. A newer click or a rescan replaces it, which both
  // aborts the old request and marks any reply it still delivers as stale.
  const futureRequestRef = useRef<AbortController | null>(null)
  /** The 未來報酬 on screen right now (生效中), `null` while switched off or not fetched. */
  const activeFuture = futureEnabled ? futureResult : null
  // The basis the current checkboxes, batch boxes and sort were applied for; see the switch below.
  const [appliedFuture, setAppliedFuture] = useState<FutureBacktestResponse | null>(null)
  // The other basis's copy of them: the normal one while 未來報酬 is on screen, and the reverse.
  const [parkedSelection, setParkedSelection] = useState<TableSelection | null>(null)

  // ---------- 月統計 (股票範圍「月統計」— one scan → backtest per segment, strictly one at a
  // time; the result area shows this table instead of the 命中彙總表 whenever `monthlyRows` is set) ----------
  const [monthlyRows, setMonthlyRows] = useState<MonthlyRow[] | null>(null)
  const [monthlyRunning, setMonthlyRunning] = useState(false)
  const [monthlyFee, setMonthlyFee] = useState<{ feeRatePercent: number; taxRatePercent: number } | null>(null)
  // Same pattern as the backtest generation counter: a run only keeps writing state while its
  // own id is still the current one; unmount bumps it and aborts the request in flight.
  const monthlyRunRef = useRef(0)
  const monthlyAbortControllerRef = useRef<AbortController | null>(null)

  // ---------- sync ----------
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null)
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle')
  const [syncProgress, setSyncProgress] = useState<ProgressResponse | null>(null)
  const [syncSummary, setSyncSummary] = useState<ProgressResponse | null>(null)
  // `targetCount`/`caughtUpCount` from the *this-run's* `202` accept response — kept
  // separate from `syncSummary` (which comes from the progress poll) because the two
  // requests race independently; combining them at render time (rather than baking one
  // into the other at whichever moment happens to resolve first) means whichever arrives
  // second still triggers a correct re-render instead of freezing in a half-known state.
  // Reset to `null` on every new click so a slow-to-arrive previous job's numbers can
  // never be attributed to the next job's completion.
  const [syncMeta, setSyncMeta] = useState<{ targetCount: number; caughtUpCount: number; commonStocksOnly: boolean } | null>(
    null,
  )
  const [syncErrorMessage, setSyncErrorMessage] = useState<string | null>(null)
  const [showFailedList, setShowFailedList] = useState(false)

  // ---------- stock universe (list) size + "更新股票清單" ----------
  const [totalStockCount, setTotalStockCount] = useState<number | null>(null)
  const [universeImportStatus, setUniverseImportStatus] = useState<SyncStatus>('idle')
  const [universeImportSummary, setUniverseImportSummary] = useState<UniverseImportResponse | null>(null)
  const [universeImportErrorMessage, setUniverseImportErrorMessage] = useState<string | null>(null)

  // Aborts whatever backtest request is still in flight if this component unmounts —
  // otherwise its `.then`/`.catch` would try to set state on an unmounted component.
  useEffect(() => () => backtestAbortControllerRef.current?.abort(), [])
  useEffect(() => () => futureRequestRef.current?.abort(), [])
  useEffect(
    () => () => {
      monthlyRunRef.current += 1
      monthlyAbortControllerRef.current?.abort()
    },
    [],
  )

  // Catalogue — the sole source of strategy names / preset names / description text.
  useEffect(() => {
    const controller = new AbortController()
    fetchStrategyCatalog(controller.signal)
      .then((resp) => {
        setCatalog(resp.strategies ?? [])
        setCatalogStatus('success')
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        setCatalogStatus('error')
      })
    return () => controller.abort()
  }, [])

  // Last-synced time on entry; also detect a sync already in flight (e.g. the startup
  // catch-up, or another tab having just started one) so we start polling right away.
  useEffect(() => {
    const controller = new AbortController()
    fetchSyncProgress('PRICE_BACKFILL', controller.signal)
      .then((resp) => {
        setLastSyncedAt(resp.lastSyncedAt ?? null)
        setSyncProgress(resp)
        if ((resp.pending ?? 0) > 0 || (resp.running ?? 0) > 0) {
          setSyncStatus('running')
        }
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        // Non-fatal — the page just keeps whatever last-synced display it already has.
      })
    return () => controller.abort()
  }, [])

  // Stock universe size on entry — `GET /api/stocks?page=1&size=1`, `size=1` because only
  // `total` is needed here, not the list content.
  useEffect(() => {
    const controller = new AbortController()
    // Unfiltered — this widget shows the raw active-stock universe size (matches
    // `totalActiveCount` from 更新股票清單), not the page-level 只看上市普通股 setting.
    fetchStocks(
      { keyword: '', market: 'ALL', includeInactive: false, page: 1, size: 1, sort: 'stockId', order: 'asc' },
      false,
      controller.signal,
    )
      .then((resp) => setTotalStockCount(resp.total))
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        // Non-fatal — the page just keeps whatever count is already shown.
      })
    return () => controller.abort()
  }, [])

  // Poll while a sync is running. Stays alive even while this tab is hidden
  // (display:none) because StockListPage keeps both tabs mounted.
  useEffect(() => {
    if (syncStatus !== 'running') return
    let cancelled = false

    const poll = () => {
      fetchSyncProgress('PRICE_BACKFILL')
        .then((resp) => {
          if (cancelled) return
          setSyncProgress(resp)
          if (resp.pending === 0 && resp.running === 0) {
            setSyncStatus('idle')
            setLastSyncedAt(resp.lastSyncedAt ?? null)
            setSyncSummary(resp)
          }
        })
        .catch(() => {
          // Transient network hiccup — keep polling on the next tick rather than giving up.
        })
    }

    poll()
    const timer = setInterval(poll, POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [syncStatus])

  // Stock-scope search suggestions.
  useEffect(() => {
    if (scope !== 'SELECTED' || !debouncedStockSearch) {
      setStockSuggestions([])
      return
    }
    const controller = new AbortController()
    // Unfiltered — 指定股票 lets the user name any stock explicitly (ETFs included);
    // the page-level 只看上市普通股 setting never applies to this branch (backend
    // doesn't filter it either, see specs/backend/strategy-scan.md「掃描範圍」).
    fetchStocks(
      {
        keyword: debouncedStockSearch,
        market: 'ALL',
        includeInactive: true,
        page: 1,
        size: 20,
        sort: 'stockId',
        order: 'asc',
      },
      false,
      controller.signal,
    )
      .then((resp) => setStockSuggestions(resp.items))
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        setStockSuggestions([])
      })
    return () => controller.abort()
  }, [scope, debouncedStockSearch])

  // Every strategy the API returned, in the user's order (hidden ones included — the
  // settings list shows them); the option area draws only the ones not hidden. Codes the
  // saved settings name but the API no longer returns drop out here.
  const orderedCatalog = applyCardOrder(catalog, cardSettings.order)
  const hiddenStrategyCodes = new Set(cardSettings.hidden)
  const visibleCatalog = orderedCatalog.filter((s) => !hiddenStrategyCodes.has(s.code))
  const anyStrategyHidden = visibleCatalog.length < orderedCatalog.length
  // What a scan sends, and in what order: the ticked cards, in card display order. A hidden
  // strategy has no card, so it can never be in here.
  const scanStrategyCodes = visibleCatalog.map((s) => s.code).filter((code) => checkedStrategyCodes.includes(code))

  /** Every change is written back whole and normalised to what the API currently returns,
   * so stale codes (and a corrupted stored value) are overwritten by the first change. */
  const saveCardSettings = (ordered: StrategyCatalogItem[], hidden: Set<string>) => {
    const order = ordered.map((s) => s.code)
    updateCardSettings({ order, hidden: order.filter((code) => hidden.has(code)) })
  }

  const moveStrategyCard = (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= orderedCatalog.length || toIndex === fromIndex) return
    const next = [...orderedCatalog]
    const [moved] = next.splice(fromIndex, 1)
    next.splice(toIndex, 0, moved)
    saveCardSettings(next, hiddenStrategyCodes)
  }

  /** 隱藏一個當下已勾選的策略時它同時變為未勾選；解除隱藏後回到未勾選、輸入值保留——
   * the same thing as unticking and re-ticking a card, so no input state is touched. */
  const toggleStrategyHidden = (code: string) => {
    const hidden = new Set(hiddenStrategyCodes)
    if (hidden.has(code)) {
      hidden.delete(code)
    } else {
      hidden.add(code)
      setCheckedStrategyCodes((codes) => codes.filter((c) => c !== code))
    }
    saveCardSettings(orderedCatalog, hidden)
  }

  const unhideAllStrategies = () => saveCardSettings(orderedCatalog, new Set())

  const toggleStrategy = (code: StrategyCode) => {
    setCheckedStrategyCodes((codes) => (codes.includes(code) ? codes.filter((c) => c !== code) : [...codes, code]))
    const strategy = catalog.find((s) => s.code === code)
    // `params`／`paramGroups` initialization applies to ANY card that declares them,
    // regardless of whether the card ALSO has `presets` — 「params 同樣與卡片形狀無關」.
    // Today this only adds anything for RISING_SUPPORT (`confirmBars`) among the
    // presets-driven cards; HIGHER_LOWS/BOX_BREOUT declare no `params` so these loops are
    // no-ops for them, never because of a branch keyed on `presets`/`code`.
    setParamInputs((inputs) => {
      if (inputs[code] !== undefined) return inputs
      const values: Record<string, string> = {}
      for (const param of strategy?.params ?? []) {
        if (param.type === 'multiSelect') continue
        values[param.code] = String(param.default)
      }
      return { ...inputs, [code]: values }
    })
    setMultiSelectInputs((inputs) => {
      if (inputs[code] !== undefined) return inputs
      const values: Record<string, string[]> = {}
      for (const param of strategy?.params ?? []) {
        if (param.type !== 'multiSelect') continue
        values[param.code] = Array.isArray(param.default) ? [...param.default] : []
      }
      return { ...inputs, [code]: values }
    })
    setGroupEnabled((state) => {
      if (state[code] !== undefined) return state
      const values: Record<string, boolean> = {}
      for (const group of strategy?.paramGroups ?? []) values[group.code] = group.default
      return { ...state, [code]: values }
    })
    if (isParamsDriven(strategy)) {
      // No sensitivity to pick a preset from — every param is populated once from its own
      // `default` (above) and is afterwards entirely in the user's hands (no refill
      // mechanism, unlike changePreset below).
      return
    }
    setSelectedPresets((presets) => (presets[code] ? presets : { ...presets, [code]: 'STANDARD' }))
    setRisePercentInputs((inputs) => {
      if (inputs[code] !== undefined) return inputs
      const presetMeta = strategy?.presets.find((p) => p.code === 'STANDARD')
      return { ...inputs, [code]: String(extractDefaultRisePercent(presetMeta?.description)) }
    })
  }

  /** 切換靈敏度會重新填入該靈敏度的漲幅值，覆蓋使用者已輸入的數字 — a preset is a named
   * bundle of defaults, so selecting one must show that bundle's own value, not a stale
   * number left over from whatever the user typed under the previous preset. */
  const changePreset = (code: StrategyCode, preset: PresetCode) => {
    setSelectedPresets((presets) => ({ ...presets, [code]: preset }))
    const presetMeta = catalog.find((s) => s.code === code)?.presets.find((p) => p.code === preset)
    setRisePercentInputs((inputs) => ({ ...inputs, [code]: String(extractDefaultRisePercent(presetMeta?.description)) }))
    setInvalidRisePercentStrategy((current) => (current === code ? null : current))
  }

  const changeRisePercentInput = (code: StrategyCode, value: string) => {
    setRisePercentInputs((inputs) => ({ ...inputs, [code]: value }))
    setInvalidRisePercentStrategy((current) => (current === code ? null : current))
  }

  const changeParamInput = (code: StrategyCode, paramCode: string, value: string) => {
    setParamInputs((inputs) => ({ ...inputs, [code]: { ...(inputs[code] ?? {}), [paramCode]: value } }))
    setParamServerError((current) => (current?.code === code ? null : current))
  }

  /** Toggles one option of a `multiSelect` param — resolving the *current* effective
   * selection (the user's own choice if any, else the param's own `default`) before
   * flipping the one option clicked. */
  const toggleMultiSelectOption = (code: StrategyCode, param: StrategyParam, optionCode: string) => {
    setMultiSelectInputs((state) => {
      const current = state[code]?.[param.code] ?? (Array.isArray(param.default) ? param.default : [])
      const next = current.includes(optionCode) ? current.filter((c) => c !== optionCode) : [...current, optionCode]
      return { ...state, [code]: { ...(state[code] ?? {}), [param.code]: next } }
    })
    setParamServerError((current) => (current?.code === code ? null : current))
  }

  /** Toggles one param group's checkbox — resolving its *current* effective state (the
   * user's own choice if any, else the group's own `default`) before flipping it, so the
   * very first click always flips away from what's actually displayed. */
  const toggleGroup = (strategy: StrategyCatalogItem, groupCode: string) => {
    const group = getParamGroup(strategy, groupCode)
    setGroupEnabled((state) => {
      const current = state[strategy.code]?.[groupCode] ?? group?.default ?? true
      return { ...state, [strategy.code]: { ...(state[strategy.code] ?? {}), [groupCode]: !current } }
    })
    setParamServerError((current) => (current?.code === strategy.code ? null : current))
  }

  const applyShortcut = (key: ShortcutKey) => {
    setWeekRange(quickWeekRange(key === '1m' ? 1 : key === '3m' ? 3 : 6))
    setDateRangeServerError(false)
  }

  /** Steps one side of the range by one whole week. `end` is clamped so it can never move
   * past 本週 — the only bound either side has; a start week that ends up after the end
   * week is left as-is and simply blocks the scan (see `dateInvalid`), not silently fixed. */
  const shiftWeek = (side: 'start' | 'end', deltaWeeks: number) => {
    setWeekRange((r) => {
      if (side === 'start') return { ...r, startMonday: toIsoDate(shiftDays(parseIsoDate(r.startMonday), deltaWeeks * 7)) }
      const next = toIsoDate(shiftDays(parseIsoDate(r.endMonday), deltaWeeks * 7))
      const max = toIsoDate(isoWeekInfo(today()).monday)
      return { ...r, endMonday: next > max ? max : next }
    })
    setDateRangeServerError(false)
  }

  const addStock = (stock: StockListItem) => {
    setSelectedStocks((list) => {
      if (list.length >= STOCK_ID_CAP) return list
      if (list.some((s) => s.stockId === stock.stockId)) return list
      return [...list, { stockId: stock.stockId, stockName: stock.stockName }]
    })
    setStockSearch('')
    setStockSuggestions([])
  }

  const removeStock = (stockId: string) => {
    setSelectedStocks((list) => list.filter((s) => s.stockId !== stockId))
    setUnknownIds((ids) => (ids ? ids.filter((id) => id !== stockId) : ids))
  }

  const buildScanPayload = (): ScanRequest => ({
    strategies: scanStrategyCodes.map((code): ScanStrategySelection => {
      const strategy = catalog.find((s) => s.code === code)
      if (isParamsDriven(strategy)) {
        // 這張卡片一律不送 preset — it has no sensitivity to name. Every param's current
        // value goes out by its own `code` as the request field name; a grouped param is
        // omitted entirely when its group is off, and each group's own on/off state goes
        // out under `require<Group>`. None of this branches on `code` — it all comes from
        // this strategy's own `params`/`paramGroups`.
        const values = paramInputs[code] ?? {}
        const multiValues = multiSelectInputs[code] ?? {}
        const groupState = groupEnabled[code] ?? {}
        const selection: ScanStrategySelection = { code }
        // Every field name below comes from the API's own data (a param's `code`, or
        // `require<Group>` derived from a group's `code`) — the object's shape can't be
        // known statically, so this is the one narrow spot that steps outside it.
        const bag = selection as unknown as Record<string, number | boolean | string[]>
        for (const group of strategy?.paramGroups ?? []) {
          bag[requireFieldName(group.code)] = groupState[group.code] ?? group.default
        }
        for (const param of strategy?.params ?? []) {
          if (!isGroupOn(strategy, groupEnabled, param)) continue
          if (param.type === 'multiSelect') {
            // 依 options 順序排列，例如 ["FOREIGN","TRUST"] — never the order the user
            // happened to click them in.
            const selectedCodes = multiValues[param.code] ?? (Array.isArray(param.default) ? param.default : [])
            bag[param.code] = (param.options ?? []).map((o) => o.code).filter((c) => selectedCodes.includes(c))
            continue
          }
          bag[param.code] = Number(values[param.code] ?? param.default)
        }
        return selection
      }
      // 有靈敏度的卡片同樣可能帶 paramGroups（目前只有箱型突破的 volume）— 送出時一律帶
      // `require<Group>`，欄位名由群組自身的 `code` 推導，與 params 驅動的卡片走同一份
      // `requireFieldName`，不得為此新增任何以策略或群組 `code` 寫死的分支。它也同樣可能帶
      // 未分組的 `params`（目前只有上漲支撐的 confirmBars）— 與 params 驅動的卡片走同一份
      // 迴圈，一律隨 preset 一起送出，不判斷策略 `code`。
      const groupState = groupEnabled[code] ?? {}
      const values = paramInputs[code] ?? {}
      const selection: ScanStrategySelection = {
        code,
        preset: selectedPresets[code] ?? 'STANDARD',
        // 值與該靈敏度預設值相同時仍照送 — every selected card's current number goes out,
        // never omitted just because it happens to match the preset's own default.
        risePercent: Number(risePercentInputs[code] ?? '0'),
      }
      const bag = selection as unknown as Record<string, number | boolean | string[] | PresetCode>
      for (const group of strategy?.paramGroups ?? []) {
        bag[requireFieldName(group.code)] = groupState[group.code] ?? group.default
      }
      for (const param of strategy?.params ?? []) {
        if (param.type === 'multiSelect') continue
        if (!isGroupOn(strategy, groupEnabled, param)) continue
        bag[param.code] = Number(values[param.code] ?? param.default)
      }
      return selection
    }),
    stockIds: scope === 'SELECTED' ? selectedStocks.map((s) => s.stockId) : undefined,
    // 起始週週一／結束週週日（本週時為今日）— never the week selectors' own values directly.
    startDate: scanStartDate,
    endDate: scanEndDate,
    // 使用者明確指名的代號不代為過濾 — only sent for a 全市場 scan.
    commonStocksOnly: scope !== 'SELECTED' ? commonStocksOnly : undefined,
  })

  // Maps a params-driven backend validation error code to the `params` entry it names —
  // data-driven off the strategy's own `params`, not a hard-coded per-code table.
  const PARAM_ERROR_CODE_TO_PARAM_CODE: Record<string, string> = {
    INVALID_DAYS: 'days',
    INVALID_DROP_DAYS: 'dropDays',
    INVALID_RISE_DAYS: 'riseDays',
    INVALID_DROP_PERCENT: 'dropPercent',
    INVALID_WINDOW_DAYS: 'windowDays',
    INVALID_RATIO_PERCENT: 'ratioPercent',
    INVALID_BUY_DAYS: 'buyDays',
    INVALID_TOP_N: 'topN',
    INVALID_FAST_PERIOD: 'fastPeriod',
    INVALID_SLOW_PERIOD: 'slowPeriod',
    INVALID_J_THRESHOLD: 'jThreshold',
    INVALID_INCREASE_PERCENT: 'increasePercent',
    INVALID_SQUEEZE_DAYS: 'squeezeDays',
    INVALID_SQUEEZE_PERCENT: 'squeezePercent',
    INVALID_RETRACE_PERCENT: 'retracePercent',
    INVALID_CONFIRM_BARS: 'confirmBars',
  }

  const setBatchBoxes = (boxes: BatchBoxes) => {
    setHideIncomplete(boxes.hideIncomplete)
    setPriceThresholdChecked(boxes.highPrice)
    setReturnThresholdChecked(boxes.returnThreshold)
    setAllMatchChecked(boxes.allMatch)
  }

  /** 回測成功當下的四步初始化（「全部勾選 → 隱藏資料不齊 → 取消買進價高於 N 元 → 僅選取報
   * 酬率 n% 以上」，順序是契約的一部分——見 specs/frontend/strategy.md「納入計算的勾選框」
   * 「兩個門檻框改為預設勾選」）。首次自動回測與「重試回測」成功時都跑這裡、用同一組純函式
   * （`applyBatchBoxes` 內的各個 `compute…Keys` 與 `computeSortOrder`）算出結果，那組函式正是
   * 三個批次框自己被點擊時各自呼叫的同一份實作，藉此保證「使用者手動點出來的結果」與「回測
   * 剛完成時的預設結果」永遠算不出兩種答案。
   *
   * 刻意以 `resp`／`rows` 為唯一輸入，完全不讀 `backtestResult`／`unionRows`／
   * `checkedItemKeys` 等元件狀態：這個函式在 `backtestStrategies(...).then(...)` 內執行時，
   * 那些狀態可能仍是「這次回測開始前」的舊值（例如重新掃描後才觸發的自動回測，`unionRows`
   * 閉包還停在上一批命中清單），讀舊狀態算出來的預設值就會套用在錯的一批筆上。 */
  const applyBacktestDefaults = (resp: BacktestResponse, rows: UnionRow[], strategyCount: number) => {
    const itemsByKey = new Map(resp.items.map((item) => [itemKey(item.stockId, item.buyDate), item]))
    // 「僅選取全符合」只在送出兩個以上策略時才預設勾選；其餘三框一律套用（沒有對象者回傳未勾選）。
    const applied = applyBatchBoxes(
      rows,
      itemsByKey,
      { hideIncomplete: true, highPrice: true, returnThreshold: true, allMatch: strategyCount >= 2 },
      isPriceThresholdInputInvalid(priceThresholdInput) ? null : Number(priceThresholdInput),
      isReturnThresholdInputInvalid(returnThresholdInput) ? null : Number(returnThresholdInput),
    )

    setCheckedItemKeys(applied.checkedItemKeys)
    setBatchBoxes({ ...applied.boxes, returnThreshold: true })
    setSortState(RETURN_DESC)
    // A new backtest never has 未來報酬 yet (clearBacktestState dropped the previous list's).
    setSortedRowOrder(
      computeSortOrder(rows, RETURN_DESC, itemsByKey, applied.checkedItemKeys, resp.lotSize, applied.hiddenItemKeys, null),
    )
  }

  /** Sends `POST /api/strategies/backtest` — called automatically once right after a scan
   * succeeds with ≥1 hit, and again (with the SAME `items`, re-derived from the same `rows`)
   * whenever「重試回測」is pressed. `endDate` is the `endDate` of the scan response `rows` came
   * from — never the range inputs' current value, which the user may have changed since — so
   * no sell date lands after the scanned range. `isRetry` only changes what's displayed while it's running
   * (重試 keeps the failure message on screen and swaps its own button label; the
   * auto-backtest has neither) — the request itself is identical either way. `rows` is passed
   * in explicitly by both call sites (never read from the component's own `unionRows`) for
   * the same staleness reason documented on `applyBacktestDefaults` above. */
  const runBacktest = (rows: UnionRow[], strategyCount: number, isRetry: boolean, endDate: string) => {
    backtestGenerationRef.current += 1
    const generation = backtestGenerationRef.current
    backtestAbortControllerRef.current?.abort()
    const controller = new AbortController()
    backtestAbortControllerRef.current = controller
    setBacktestStatus('running')
    setIsRetryingBacktest(isRetry)
    if (!isRetry) setBacktestErrorMessage(null)
    backtestStrategies({ endDate, items: buildBacktestItems(rows) }, controller.signal)
      .then((resp) => {
        // 回測進行中「開始掃描」仍可按，其回應若在新掃描之後才到，一律丟棄 — a newer scan
        // (or a newer retry) bumps the generation before this one's response can arrive, so
        // an outdated response can never overwrite a result it no longer corresponds to.
        if (backtestGenerationRef.current !== generation) return
        setBacktestResult(resp)
        setAddSimStates(new Map())
        applyBacktestDefaults(resp, rows, strategyCount)
        setBacktestStatus('success')
        setBacktestErrorMessage(null)
        setIsRetryingBacktest(false)
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        if (backtestGenerationRef.current !== generation) return
        setBacktestStatus('error')
        setBacktestErrorMessage('回測失敗，請稍後再試')
        setIsRetryingBacktest(false)
      })
  }

  /** 重新掃描一定清空回測結果，在按下的當下就做，不等新結果回來 — an old backtest is for an
   * old hit list; leaving it next to a new one would be two datasets that no longer
   * correspond, with nothing on screen to say so. Shared by the normal scan and the 月統計
   * run, both of which replace whatever the result area showed. */
  const clearBacktestState = () => {
    setBacktestStatus('idle')
    setBacktestResult(null)
    setAddSimStates(new Map())
    setPriceThresholdChecked(false)
    setReturnThresholdChecked(false)
    setAllMatchChecked(false)
    setHideIncomplete(false)
    setBacktestErrorMessage(null)
    setIsRetryingBacktest(false)
    // 重新掃描時排序回到預設，指示一併消失 — sorting only ever makes sense against the hit
    // list it was clicked on; a stale frozen order from the previous list must not survive
    // into the next one.
    setSortState(null)
    setSortedRowOrder(null)
    // 進行中的那次回測隨即作廢 — bump the generation and abort the in-flight request (if
    // any) the instant 開始掃描 is clicked, before the new scan itself even starts, so its
    // eventual response can never land in the new hit list.
    backtestGenerationRef.current += 1
    backtestAbortControllerRef.current?.abort()
    backtestAbortControllerRef.current = null
    futureRequestRef.current?.abort()
    futureRequestRef.current = null
    setFutureResult(null)
    setFutureStatus('idle')
    setAppliedFuture(null)
    setParkedSelection(null)
  }

  /** 股票範圍「月統計」的「開始掃描」: lists every segment, then strictly one segment at a time
   * runs scan → (backtest when there is at least one hit) → fills its row → next segment. The
   * `strategies` are built once, here, from the cards as they are at click time, so every
   * segment sends exactly what a 全市場 scan of the same cards would; `commonStocksOnly` is the
   * page-level checkbox's value at that same moment. A failed scan or backtest marks only its own
   * row 「失敗」 and the run goes on. Switching the scope radio never touches this loop. */
  const runMonthly = async () => {
    const segments = buildMonthlySegments(today())
    const { strategies } = buildScanPayload()
    const runId = monthlyRunRef.current + 1
    monthlyRunRef.current = runId
    const controller = new AbortController()
    monthlyAbortControllerRef.current = controller
    const isCurrent = () => monthlyRunRef.current === runId

    // 結果區原有的內容清空，改列出本次全部的段。
    setScanResult(null)
    setScanStatus('idle')
    setScanErrorMessage(null)
    setUnknownIds(null)
    setInvalidRisePercentStrategy(null)
    setParamServerError(null)
    setCheckedItemKeys(new Set())
    setExpandedStockIds(new Set())
    clearBacktestState()
    setMonthlyFee(null)
    setMonthlyRows(segments.map((segment) => ({ segment, status: 'waiting', totals: null })))
    setMonthlyRunning(true)

    const patchRow = (index: number, patch: Partial<MonthlyRow>) =>
      setMonthlyRows((rows) => (rows ? rows.map((row, i) => (i === index ? { ...row, ...patch } : row)) : rows))

    for (let i = 0; i < segments.length; i += 1) {
      if (!isCurrent()) return
      patchRow(i, { status: 'running' })
      try {
        const scan = await scanStrategies(
          { strategies, startDate: segments[i].startDate, endDate: segments[i].endDate, commonStocksOnly },
          controller.signal,
        )
        if (!isCurrent()) return
        const hitRows = buildUnionRows(scan)
        if (hitRows.length === 0) {
          patchRow(i, { status: 'done', totals: null })
          continue
        }
        const backtest = await backtestStrategies(
          { endDate: scan.endDate, items: buildBacktestItems(hitRows) },
          controller.signal,
        )
        if (!isCurrent()) return
        setMonthlyFee({ feeRatePercent: backtest.feeRatePercent, taxRatePercent: backtest.taxRatePercent })
        patchRow(i, { status: 'done', totals: computeMonthlyTotals(backtest) })
      } catch (err: unknown) {
        if (!isCurrent()) return
        if (err instanceof DOMException && err.name === 'AbortError') return
        patchRow(i, { status: 'failed', totals: null })
      }
    }
    if (!isCurrent()) return
    setMonthlyRunning(false)
  }

  /** 「停止統計」: ends the 月統計 run at once. Bumping the run id makes `runMonthly`'s loop return
   * at its next `isCurrent()` check without writing anything more, the abort cancels the scan or
   * backtest in flight, and every row that has no result yet (the running one and the waiting
   * ones) becomes 「已停止」. Rows that already have a result are left as they are. */
  const stopMonthly = () => {
    monthlyRunRef.current += 1
    monthlyAbortControllerRef.current?.abort()
    setMonthlyRows((rows) =>
      rows
        ? rows.map((row) => (row.status === 'waiting' || row.status === 'running' ? { ...row, status: 'stopped' } : row))
        : rows,
    )
    setMonthlyRunning(false)
  }

  const runScan = (payload: ScanRequest) => {
    setScanStatus('scanning')
    setScanErrorMessage(null)
    setUnknownIds(null)
    setInvalidRisePercentStrategy(null)
    setParamServerError(null)
    setLastScanPayload(payload)
    // 月統計表屬於上一次的「月統計」掃描，新的一般掃描一開始就換掉它。
    setMonthlyRows(null)
    setMonthlyFee(null)
    clearBacktestState()
    scanStrategies(payload)
      .then((resp) => {
        setScanResult(resp)
        setScanStatus('success')
        // 掃描完成當下即出現，預設全部勾選 — a fresh hit list is a different batch of
        // positions, so any prior checkbox state (including which rows were unchecked) must
        // not carry over. One key per distinct signal date, not per stock.
        const rows = buildUnionRows(resp)
        const initiallyChecked = new Set<string>()
        for (const row of rows) {
          for (const group of row.buyDateGroups) initiallyChecked.add(itemKey(row.stockId, group.buyDate))
        }
        setCheckedItemKeys(initiallyChecked)
        // 重新掃描時展開狀態沒有規定要保留或清空——新清單是不同的一批股票，沿用舊的展開
        // 對應不到新的列，乾脆重置回全部摺疊（預設狀態）。
        setExpandedStockIds(new Set())
        // 掃描成功且命中至少一檔時，不需任何使用者動作即自動送出一次回測；掃描失敗或命中
        // 0 檔時不送——沒有命中清單就沒有東西可以回測。
        if (rows.length > 0) runBacktest(rows, resp.results.length, false, resp.endDate)
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.code === 'UNKNOWN_STOCK_ID') {
          setUnknownIds(err.unknownIds ?? [])
          setScanStatus(scanResult ? 'success' : 'idle')
          return
        }
        if (err instanceof ApiError && err.code === 'INVALID_DATE_RANGE') {
          // Backend fallback only — client-side validation already blocks this in normal
          // use (`dateInvalid`). Same message, same place: below the range.
          setDateRangeServerError(true)
          setScanStatus(scanResult ? 'success' : 'idle')
          return
        }
        if (err instanceof ApiError && err.code === 'INVALID_RISE_PERCENT') {
          // Backend fallback only — client-side validation already blocks this in normal
          // use. Must name the offending card, not a page-wide generic error. `risePercent`
          // belongs to a params-driven card's own `params` for 累積上漲/反彈, and to the
          // dedicated 漲幅門檻 input for the three sensitivity-driven cards.
          const code = (err.strategy as StrategyCode) ?? null
          const strategy = code ? catalog.find((s) => s.code === code) : undefined
          if (code && isParamsDriven(strategy)) {
            const param = getStrategyParam(strategy, 'risePercent')
            setParamServerError({ code, message: param ? paramErrorMessage(param) : '漲幅門檻不合法' })
          } else {
            setInvalidRisePercentStrategy(code)
          }
          setScanStatus(scanResult ? 'success' : 'idle')
          return
        }
        if (err instanceof ApiError && err.code !== null && MULTI_SELECT_ERROR_CODES.includes(err.code)) {
          // Backend fallback only — client-side `minSelected` validation already blocks
          // this in normal use. Must name the offending card. The message names whichever
          // `multiSelect` param the card declares (`investors` on the institutional cards,
          // `maPeriods` on 站上均線), found by `type`, never by a hard-coded param `code`.
          const code = (err.strategy as StrategyCode) ?? null
          const strategy = code ? catalog.find((s) => s.code === code) : undefined
          const multiParam = strategy?.params?.find((p) => p.type === 'multiSelect')
          if (code) setParamServerError({ code, message: multiParam ? paramErrorMessage(multiParam) : '請至少勾選一個選項' })
          setScanStatus(scanResult ? 'success' : 'idle')
          return
        }
        if (err instanceof ApiError && err.code === 'INVALID_MACD_PERIODS') {
          // Backend fallback only — client-side `lessThanViolationMessage` already blocks
          // this in normal use. Same message either way, derived from the same `lessThan`
          // pair, never hard-coded to `fastPeriod`/`slowPeriod`'s own names.
          const code = (err.strategy as StrategyCode) ?? null
          const strategy = code ? catalog.find((s) => s.code === code) : undefined
          const pair = lessThanPair(strategy)
          if (code) setParamServerError({ code, message: pair ? lessThanErrorMessage(pair) : '參數不合法' })
          setScanStatus(scanResult ? 'success' : 'idle')
          return
        }
        if (
          err instanceof ApiError &&
          err.code !== null &&
          Object.prototype.hasOwnProperty.call(PARAM_ERROR_CODE_TO_PARAM_CODE, err.code)
        ) {
          // Backend fallback only — client-side validation already blocks this in normal
          // use. Must name the offending card, not a page-wide generic error.
          const code = (err.strategy as StrategyCode) ?? null
          const strategy = code ? catalog.find((s) => s.code === code) : undefined
          const param = strategy ? getStrategyParam(strategy, PARAM_ERROR_CODE_TO_PARAM_CODE[err.code]) : undefined
          if (code) setParamServerError({ code, message: param ? paramErrorMessage(param) : '參數不合法' })
          setScanStatus(scanResult ? 'success' : 'idle')
          return
        }
        if (
          err instanceof ApiError &&
          (err.code === 'PARAM_NOT_APPLICABLE' || err.code === 'PRESET_NOT_APPLICABLE' || err.code === 'DAYS_NOT_APPLICABLE')
        ) {
          // All three are treated as a programmer error: normal operation never produces
          // them — each card only ever renders the controls/fields its own catalogue entry
          // declares, so this combination of "selected strategy + submitted field" can't
          // arise from user interaction. Still must land under the named card, not go
          // page-wide, and must not clear existing results or lock 「開始掃描」 — this is a
          // localized diagnostic, not a scan failure. `param` (when present) is echoed
          // verbatim from the response, never hard-coded per strategy; when absent
          // (PRESET_NOT_APPLICABLE/DAYS_NOT_APPLICABLE typically don't carry one), a
          // generic message is shown instead.
          const code = (err.strategy as StrategyCode) ?? null
          if (code) {
            setParamServerError({
              code,
              message: err.param ? `帶入了不適用的參數：${err.param}` : '此策略不支援這次請求帶入的參數組合',
            })
          }
          setScanStatus(scanResult ? 'success' : 'idle')
          return
        }
        setScanStatus('error')
        setScanErrorMessage('掃描失敗，請稍後再試')
      })
  }

  const noStrategySelected = scanStrategyCodes.length === 0
  const noStockSelected = scope === 'SELECTED' && selectedStocks.length === 0
  const hasInvalidRisePercent = scanStrategyCodes.some((code) => {
    const strategy = catalog.find((s) => s.code === code)
    if (isParamsDriven(strategy)) return false
    return isRisePercentInputInvalid(risePercentInputs[code] ?? '', SENSITIVITY_RISE_PERCENT_RANGE)
  })
  const hasInvalidParams = scanStrategyCodes.some((code) => {
    // Checked for ANY selected strategy's own `params`, regardless of whether the card
    // also has `presets` — a presets-driven card with an empty `params` array (今 底底高／
    // 箱型突破) simply has nothing for `.some` below to find invalid, never because of a
    // branch keyed on `presets`/`code`.
    const strategy = catalog.find((s) => s.code === code)
    const values = paramInputs[code] ?? {}
    const multiValues = multiSelectInputs[code] ?? {}
    const rangeOrSelectionInvalid = (strategy?.params ?? []).some((param) => {
      if (!isGroupOn(strategy, groupEnabled, param)) return false
      if (param.type === 'multiSelect') {
        const selectedCodes = multiValues[param.code] ?? (Array.isArray(param.default) ? param.default : [])
        return selectedCodes.length < (param.minSelected ?? 0)
      }
      return isParamInputInvalid(values[param.code] ?? '', param)
    })
    if (rangeOrSelectionInvalid) return true
    return lessThanViolationMessage(strategy, values) !== null
  })
  const canScan =
    !noStrategySelected &&
    !noStockSelected &&
    // 月統計沒有區間可選，週選擇留下的值不該擋住它。
    (scope === 'MONTHLY' || !dateInvalid) &&
    !hasInvalidRisePercent &&
    !hasInvalidParams &&
    scanStatus !== 'scanning' &&
    !monthlyRunning

  const handleScanClick = () => {
    if (!canScan) return
    if (scope === 'MONTHLY') {
      void runMonthly()
      return
    }
    runScan(buildScanPayload())
  }

  const handleRetry = () => {
    if (lastScanPayload) runScan(lastScanPayload)
  }

  // Merged hit table — always one table regardless of how many strategies were selected.
  const unionRows = scanResult ? buildUnionRows(scanResult) : []

  /** Toggles a single position (single-group row, or one child of an expanded parent). */
  const toggleItemChecked = (stockId: string, buyDate: string) => {
    const key = itemKey(stockId, buyDate)
    setCheckedItemKeys((keys) => {
      const next = new Set(keys)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  /** Parent checkbox click — 「點擊半選狀態的父列勾選框，一律變成全部勾選」falls out of
   * this for free: the controlled `checked` prop is only `true` when every child is already
   * checked, so a half-checked (indeterminate) parent's native click event always reports
   * `newChecked === true` (browser toggles off the *checked* value, not off `indeterminate`),
   * landing in the "check every child" branch below rather than "uncheck every child". */
  const toggleParentChecked = (stockId: string, groups: BuyDateGroup[], newChecked: boolean) => {
    setCheckedItemKeys((keys) => {
      const next = new Set(keys)
      for (const group of groups) {
        const key = itemKey(stockId, group.buyDate)
        if (newChecked) next.add(key)
        else next.delete(key)
      }
      return next
    })
  }

  const toggleExpanded = (stockId: string) => {
    setExpandedStockIds((ids) => {
      const next = new Set(ids)
      if (next.has(stockId)) next.delete(stockId)
      else next.add(stockId)
      return next
    })
  }

  /** 「重試回測」— only rendered while `backtestStatus === 'error'` (see JSX below); re-sends
   * ONLY the backtest, with the exact same `items[]` `buildBacktestItems` would derive from
   * this same `unionRows` and the same scan's `endDate` (the scan itself is never re-run). */
  const handleRetryBacktest = () => {
    if (backtestStatus !== 'error' || !scanResult) return
    runBacktest(unionRows, scanResult.results.length, true, scanResult.endDate)
  }

  const handleSyncClick = () => {
    setSyncErrorMessage(null)
    setSyncMeta(null)
    setSyncStatus('running')
    // 沿用頁面層級的「只看上市普通股」設定 — captured from the prop at click time, not
    // re-read later, so the completion summary always describes the population this
    // particular request actually asked for.
    startBackfill({ startDate: BACKFILL_START_DATE, endDate: toIsoDate(today()), catchUp: true, commonStocksOnly })
      .then((resp) => {
        setSyncMeta({ targetCount: resp.targetCount, caughtUpCount: resp.caughtUpCount, commonStocksOnly })
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.code === 'JOB_ALREADY_RUNNING') {
          // Not an error — someone else's sync is already running; stay in the
          // running state and let the polling effect pick up its progress. We never
          // started that job ourselves, so its caughtUpCount/targetCount stay unknown
          // (syncMeta stays null) — the completion summary falls back to the plain
          // done/failed/skipped counts rather than guessing.
          return
        }
        setSyncStatus('idle')
        setSyncErrorMessage('同步啟動失敗，請稍後再試')
      })
  }

  // "更新股票清單" — a short synchronous action (single upstream request), deliberately
  // independent of `syncStatus`: neither button disables the other (no shared concurrency
  // lock on the backend either — see specs/backend/stock-universe-import.md 的「併發」).
  // Never polls a progress endpoint and never auto-triggers a sync or a re-scan.
  const handleImportUniverseClick = () => {
    setUniverseImportErrorMessage(null)
    setUniverseImportSummary(null)
    setUniverseImportStatus('running')
    importStockUniverse()
      .then((resp) => {
        setUniverseImportSummary(resp)
        setTotalStockCount(resp.totalActiveCount)
        setUniverseImportStatus('idle')
      })
      .catch((err: unknown) => {
        setUniverseImportStatus('idle')
        // All three failure paths leave `stock` completely unwritten — the displayed
        // "共 N 檔" (`totalStockCount`) is deliberately left untouched here.
        if (err instanceof ApiError && err.code === 'UPSTREAM_EMPTY') {
          setUniverseImportErrorMessage('交易所尚未發布今日清單，請稍後再試')
          return
        }
        if (err instanceof ApiError && (err.code === 'UPSTREAM_UNAVAILABLE' || err.code === 'UPSTREAM_MALFORMED')) {
          setUniverseImportErrorMessage('無法取得交易所股票清單，請稍後再試')
          return
        }
        setUniverseImportErrorMessage('更新股票清單失敗，請稍後再試')
      })
  }

  const completedCount = (p: ProgressResponse) => p.done + p.failed + p.skipped
  const progressPercent = (p: ProgressResponse) => (p.total > 0 ? Math.round((completedCount(p) / p.total) * 100) : 0)

  const strategyName = (code: StrategyCode) => catalog.find((s) => s.code === code)?.name ?? code
  /** Options of the strategy's `multiSelect` param (order and text both from the catalogue). */
  const multiSelectOptionsOf = (code: StrategyCode) => {
    const param = catalog.find((s) => s.code === code)?.params?.find((p) => p.type === 'multiSelect')
    return param && param.type === 'multiSelect' ? param.options : []
  }
  /** Display name of one option, falling back to the raw `code` if the catalogue doesn't list it. */
  const multiSelectOptionName = (code: StrategyCode, optionCode: string): string =>
    multiSelectOptionsOf(code).find((o) => o.code === optionCode)?.name ?? optionCode
  /** Sorts option codes into the catalogue's option order (MA5, MA20, MA60), unknown codes last. */
  const sortByOptionOrder = (code: StrategyCode, codes: string[]): string[] => {
    const order = multiSelectOptionsOf(code).map((o) => o.code)
    const rank = (c: string) => (order.includes(c) ? order.indexOf(c) : order.length)
    return [...codes].sort((a, b) => rank(a) - rank(b))
  }
  const presetName = (code: StrategyCode, preset: PresetCode) =>
    catalog.find((s) => s.code === code)?.presets.find((p) => p.code === preset)?.name ?? preset

  /** 「本次採用參數」一行的其中一段 — always sourced from the scan RESPONSE, never from
   * the current (possibly since-edited) card inputs, so editing an input after scanning
   * can never retroactively rewrite what the results say they were computed with.
   * `preset`/`days`/(`dropDays`+`dropPercent`[+`riseDays`+`risePercent`])/(`investors`+…) are
   * mutually exclusive on the response — whichever is present decides the format, never a
   * branch on `result.strategy`. */
  const formatStrategyParams = (result: StrategyResult): string => {
    const name = strategyName(result.strategy)
    if (result.preset !== undefined) {
      // 箱型突破是唯一會與 preset 並存回報 requireVolume 的型態、上漲支撐是唯一會並存回報
      // confirmBars 的型態；其餘型態這兩個欄位一律未回，兩段 suffix 因此天然只在各自的回應
      // 上出現，不需要另外檢查 result.strategy。
      const volumeSuffix = result.requireVolume === false ? '・不看量增' : ''
      const confirmBarsSuffix = result.confirmBars !== undefined ? `・確認 ${result.confirmBars} 日` : ''
      return `${name}（${presetName(result.strategy, result.preset as PresetCode)}${volumeSuffix}${confirmBarsSuffix}）`
    }
    if (result.days !== undefined) {
      return `${name}（${result.days} 日）`
    }
    if (result.dropDays !== undefined && result.dropPercent !== undefined) {
      const dropPart = `${result.dropDays} 日跌 ${formatTrimmedPercent(result.dropPercent)}%`
      const risePart =
        result.requireRise === true && result.riseDays !== undefined && result.risePercent !== undefined
          ? ` → ${result.riseDays} 日反彈 ${formatTrimmedPercent(result.risePercent)}%`
          : ''
      return `${name}（${dropPart}${risePart}）`
    }
    if (result.investors !== undefined) {
      const investorsPart = result.investors.map(investorLabel).join('／')
      // 「法人資料至 {dataThroughDate}」／`dataThroughDate` 為 null 時「尚無法人資料」—
      // 一律取自回應，不在畫面上另算。
      const dataPart = result.dataThroughDate ? `法人資料至 ${result.dataThroughDate}` : '尚無法人資料'
      if (result.ratioPercent !== undefined && result.windowDays !== undefined) {
        return `${name}（${investorsPart}・${result.windowDays} 日合計 ≥ ${formatTrimmedPercent(result.ratioPercent)}%・${dataPart}）`
      }
      if (result.buyDays !== undefined) {
        return `${name}（${investorsPart}・連 ${result.buyDays} 日・${dataPart}）`
      }
      if (result.topN !== undefined && result.windowDays !== undefined) {
        return `${name}（${investorsPart}・${result.windowDays} 日強度・各前 ${result.topN} 名・${dataPart}）`
      }
    }
    if (result.maPeriods !== undefined) {
      // 均線取自掃描回應的 maPeriods（與法人的 investors 同一種做法），不看畫面上的勾選狀態。
      return `${name}（${result.maPeriods.map((c) => multiSelectOptionName(result.strategy, c)).join('・')}）`
    }
    if (result.fastPeriod !== undefined && result.slowPeriod !== undefined) {
      // `signalPeriod` is always echoed by the backend (fixed at 9) but read from the
      // response here rather than hard-coded — see「MACD 的訊號線天數同樣取自回應的
      // signalPeriod，不在前端寫死 9」.
      const signalPart = result.signalPeriod !== undefined ? `／${result.signalPeriod}` : ''
      return `${name}（${result.fastPeriod}／${result.slowPeriod}${signalPart}）`
    }
    if (result.jThreshold !== undefined) {
      return `${name}（前一日 J < ${formatTrimmedPercent(result.jThreshold)}）`
    }
    if (result.increasePercent !== undefined) {
      return `${name}（量增 ≥ ${formatTrimmedPercent(result.increasePercent)}%）`
    }
    if (result.squeezeDays !== undefined && result.squeezePercent !== undefined) {
      return `${name}（糾結 ${result.squeezeDays} 日・幅度 < ${formatTrimmedPercent(result.squeezePercent)}%）`
    }
    if (result.retracePercent !== undefined && result.risePercent !== undefined && result.contexts !== undefined) {
      const contextsPart = result.contexts.map((c) => multiSelectOptionName(result.strategy, c)).join('／')
      return `${name}（漲 ≥ ${formatTrimmedPercent(result.risePercent)}%・回檔 ≤ ${formatTrimmedPercent(result.retracePercent)}%・${contextsPart}）`
    }
    return name
  }

  /** The bracket of「{策略名稱}（{標示}） {signalDate}」— 法人籌碼型態的達標方、站上均線的達標
   * 均線、量多的實際量增幅度; `null` (no bracket) for every other pattern. Decided purely by
   * the shape of this hit's own `detail`, never by `strategyCode`. Collapsed rows, parent rows
   * and expanded child rows all go through `renderUnionHits`, so they share this format. */
  const unionHitLabel = (hit: UnionHit): string | null => {
    const detail = hit.detail
    if (!detail) return null
    if (hasMatchedInvestors(detail)) return institutionalMatchLabel(detail)
    if (hasMatchedPeriods(detail)) {
      return sortByOptionOrder(hit.strategyCode, detail.matchedPeriods ?? [])
        .map((c) => multiSelectOptionName(hit.strategyCode, c))
        .join('／')
    }
    if (hasIncreasePercent(detail) && typeof detail.increasePercent === 'number') {
      return formatSurgePercent(detail.increasePercent)
    }
    return null
  }

  const renderUnionHits = (hits: UnionHit[]) => {
    const nodes: ReactNode[] = []
    hits.forEach((hit, idx) => {
      if (idx > 0) nodes.push(
        <span key={`sep-${hit.strategyCode}-${idx}`} className="st-union-sep">
          ・
        </span>,
      )
      const matchLabel = unionHitLabel(hit)
      nodes.push(
        <span key={`${hit.strategyCode}-${idx}`} className="st-union-tag">
          <span className="st-union-tag-name">
            {strategyName(hit.strategyCode)}
            {matchLabel ? `（${matchLabel}）` : ''}
          </span>{' '}
          <span className="st-union-tag-date">{hit.signalDate}</span>
        </span>,
      )
    })
    return nodes
  }

  const backtestItemsByKey = (() => {
    const map = new Map<string, BacktestResultItem>()
    if (backtestResult) for (const item of backtestResult.items) map.set(itemKey(item.stockId, item.buyDate), item)
    return map
  })()

  const futureByStockId = activeFuture ? new Map(activeFuture.items.map((item) => [item.stockId, item])) : null

  // D = the scan response's endDate + 1 day (not the live range input), so changing the end week
  // without rescanning leaves it alone.
  const buyOnOrAfterDate = scanResult ? toIsoDate(shiftDays(parseIsoDate(scanResult.endDate), 1)) : null
  const useBuyOnOrAfter = buyOnOrAfterChecked && buyOnOrAfterDate !== null
  // The state of an 加入模擬 button is that of the request it would send now: (stockId, D) when
  // checked — shared by every child row of a stock — else (stockId, buyDate). Modes never overwrite.
  const simKey = (stockId: string, buyDate: string): string =>
    useBuyOnOrAfter ? `${stockId}::on-or-after::${buyOnOrAfterDate}` : itemKey(stockId, buyDate)

  const handleAddSimulation = (stockId: string, buyDate: string): Promise<void> => {
    const key = simKey(stockId, buyDate)
    const onOrAfter = useBuyOnOrAfter ? buyOnOrAfterDate : null
    const generation = backtestGenerationRef.current
    const setState = (state: AddSimState) => {
      // A new scan/backtest bumps the generation; its button states start fresh, so a late reply is dropped.
      if (backtestGenerationRef.current !== generation) return
      setAddSimStates((prev) => new Map(prev).set(key, state))
    }
    setState({ status: 'adding' })
    return createSimulatedTrade(stockId, { buyDate, buyOnOrAfter: onOrAfter }, undefined, 'OPEN')
      .then(() => setState({ status: 'added' }))
      .catch((err: unknown) => {
        if (err instanceof SimulatedTradeApiError && err.code === 'DUPLICATE_SIMULATED_TRADE') {
          setState({ status: 'added' })
          return
        }
        const code = err instanceof SimulatedTradeApiError ? err.code : null
        const message =
          code === 'NO_PRICE_ON_BUY_DATE'
            ? `${stockId} 在 ${buyDate} 沒有開盤價，無法加入`
            : code === 'NO_PRICE_ON_OR_AFTER'
              ? `${stockId} 在 ${onOrAfter} 以後尚無開盤價，無法加入`
              : '加入失敗，請稍後再試'
        setState({ status: 'failed', message })
      })
  }

  /** 「加入模擬」按鈕 — only for a row standing for exactly one buy date; stops the click so it
   * neither toggles the row's checkbox nor expands/collapses anything. */
  const renderAddSimButton = (stockId: string, buyDate: string) => {
    const state = addSimStates.get(simKey(stockId, buyDate))
    // Checked: the request carries no buy date, so a null buyPrice on this row is irrelevant.
    const noPrice = !useBuyOnOrAfter && (backtestItemsByKey.get(itemKey(stockId, buyDate))?.buyPrice ?? null) === null
    const status = state?.status
    const label = status === 'adding' ? '加入中…' : status === 'added' ? '已加入' : status === 'failed' ? '加入失敗' : '加入模擬'
    return (
      <button
        type="button"
        className={`sl-btn sl-btn-sm st-add-sim-btn${status === 'added' ? ' is-added' : status === 'failed' ? ' is-failed' : ''}`}
        disabled={noPrice || status === 'adding' || status === 'added'}
        title={status === 'failed' ? state?.message : undefined}
        onClick={(e) => {
          e.stopPropagation()
          handleAddSimulation(stockId, buyDate)
        }}
      >
        {label}
      </button>
    )
  }

  const backtestTotals = backtestResult ? computeBacktestTotals(backtestResult, checkedItemKeys) : null

  // ---------- 總計浮動跟隨 ----------
  // A plain scroll/resize listener (not CSS `position: sticky`) so "should the floating
  // copy be showing right now" is an explicit, unit-testable boolean rather than something
  // only a real layout engine can prove — see `computeFloatingTotalsVisible` above.
  // Registered only while the three totals exist (回測完成後) and torn down the instant they
  // don't (重新掃描／回測前／回測中／回測失敗), per「只在回測完成後存在，與三個總計同生同
  // 滅」. Never issues a network request — pure DOM measurement, run once immediately on
  // registration (so a completed backtest reflects the scroll position the user is already
  // at) and again on every subsequent scroll/resize.
  const hasBacktestTotals = backtestTotals !== null
  useEffect(() => {
    if (!hasBacktestTotals) return
    const measure = () => {
      const anchor = totalsAnchorRef.current
      const tableEnd = tableEndRef.current
      const panel = unionBlockRef.current
      if (!anchor || !tableEnd || !panel) return
      setFloatingTotalsVisible(computeFloatingTotalsVisible(anchor.getBoundingClientRect().top, tableEnd.getBoundingClientRect().top))
      setFloatingRightOffset(window.innerWidth - panel.getBoundingClientRect().right)
    }
    measure()
    window.addEventListener('scroll', measure, { passive: true })
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
      setFloatingTotalsVisible(false)
    }
  }, [hasBacktestTotals])

  /** The three 總成本／總報酬率／總收益 items — shared verbatim between their in-flow
   * position and the floating copy that appears once they've scrolled out of view, so there
   * is exactly one computation and one set of formatting/color rules for both
   * (specs/frontend/strategy.md「總計浮動跟隨」「浮動的數字與原位的數字是同一份…不得另算一
   * 份」). */
  const renderTotalsTriplet = (totals: BacktestTotals) => (
    <>
      <div className="st-total-item">
        <span className="st-total-label">總成本{activeFuture ? '（未來報酬・每檔 1 張）' : '（每筆 1 張）'}</span>
        <span className="st-total-value">
          {totals.includedCount === 0 ? <span className="sl-muted">—</span> : formatAmount(totals.totalCost)}
        </span>
      </div>
      <div className="st-total-item">
        <span className="st-total-label">總報酬率{activeFuture ? '（未來報酬）' : null}</span>
        <span className={`st-total-value ${signColorClass(totals.totalReturnPercent)}`}>
          {formatPercent2(totals.totalReturnPercent)}
        </span>
      </div>
      <div className="st-total-item">
        <span className="st-total-label">總收益{activeFuture ? '（未來報酬・每檔 1 張）' : '（每筆 1 張）'}</span>
        <span className={`st-total-value ${signColorClass(totals.includedCount > 0 ? totals.totalProfit : null)}`}>
          {totals.includedCount === 0 ? '—' : formatAmount(totals.totalProfit)}
        </span>
      </div>
    </>
  )

  // ---------- 買進價／報酬率欄排序 ----------
  // Rows to actually render: `unionRows`'s own default order (命中策略數由多到少、最新 signalDate 由新到舊、
  // 同日 stockId 升冪) whenever no sort is active, or the frozen snapshot from the last
  // header click otherwise. Looking rows up by stockId rather than storing row objects
  // directly in `sortedRowOrder` keeps the snapshot itself trivially serializable state
  // (just stock IDs) while still always rendering the current `unionRows` row data.
  const displayRows = (() => {
    if (!sortState || !sortedRowOrder) return unionRows
    const byStockId = new Map(unionRows.map((row) => [row.stockId, row]))
    return sortedRowOrder.map((id) => byStockId.get(id)).filter((row): row is UnionRow => row != null)
  })()

  /** Header click for 買進價／報酬率 — 降冪 → 升冪 → 還原預設排序 循環；switching to the
   * OTHER sortable column always restarts at 降冪 for that column. The row order is
   * snapshotted here, from what's on screen at the moment of the click, into
   * `sortedRowOrder`; a later row-checkbox toggle never mutates that snapshot, so it
   * changes what a parent row DISPLAYS without moving it (specs/frontend/strategy.md「排序
   * 後切換勾選，列的位置不動…下一次點表頭時，才依當下顯示的值…重排」). */
  const handleSortClick = (column: SortColumn) => {
    if (!backtestResult) return
    const nextState: SortState | null =
      sortState?.column !== column
        ? { column, direction: 'desc' }
        : sortState.direction === 'desc'
          ? { column, direction: 'asc' }
          : null
    if (!nextState) {
      setSortState(null)
      setSortedRowOrder(null)
      return
    }
    setSortState(nextState)
    setSortedRowOrder(
      computeSortOrder(unionRows, nextState, backtestItemsByKey, checkedItemKeys, backtestResult.lotSize, hiddenItemKeys, futureByStockId),
    )
  }

  // ---------- 「取消全選」勾選框 ----------
  // Every position (筆) across every row — single-buy-date rows, every child of every
  // multi-buy-date stock, including unbacktestable positions and positions currently
  // hidden inside a collapsed parent. `checkedItemKeys` already tracks exactly this set
  // (populated in full the moment a scan succeeds, see `runScan`), so "全部的筆都沒有勾選"
  // is just "the tracked set is empty" — no separate derivation is needed.
  const allItemKeys = unionRows.flatMap((row) => row.buyDateGroups.map((group) => itemKey(row.stockId, group.buyDate)))
  // What the batch checkboxes judge each 筆 by. 未來報酬生效中 every 筆 of a stock is judged by the
  // stock's one 未來報酬, so they are all in or all out together.
  const judgedItemsByKey: Map<string, JudgedItem> = futureByStockId
    ? new Map(
        unionRows.flatMap((row) => {
          const item = futureByStockId.get(row.stockId)
          return item ? row.buyDateGroups.map((group) => [itemKey(row.stockId, group.buyDate), item] as const) : []
        }),
      )
    : backtestItemsByKey
  // 打勾代表「目前全部的筆都沒有勾選」——一個從各筆推導出來的值，不是獨立記住的旗標。
  const cancelAllChecked = backtestResult !== null && allItemKeys.length > 0 && checkedItemKeys.size === 0

  /** 勾選「取消全選」→ 全部取消；取消勾選「取消全選」→ 全部勾回。完全在前端完成，不重新
   * 呼叫任何端點——`allItemKeys` 已含表上（含摺疊中的子列與無法回測的筆）的每一筆。 */
  const toggleCancelAll = (turnOn: boolean) => {
    setCheckedItemKeys(turnOn ? new Set() : new Set(allItemKeys))
    setPriceThresholdChecked(false)
    setReturnThresholdChecked(false)
    setAllMatchChecked(false)
    setHideIncomplete(false)
  }

  // ---------- 「取消買進價高於 N 元」勾選框 ----------
  const priceThresholdInvalid = isPriceThresholdInputInvalid(priceThresholdInput)
  const priceThresholdAmount = priceThresholdInvalid ? null : Number(priceThresholdInput)
  // 高價組：`buyPrice` 嚴格大於金額的每一筆——單筆列與每一個子列各自判斷，包含摺疊中的子列；
  // `buyPrice` 為 null 的筆（無法回測）一律不屬於高價組。與回測剛完成時的預設初始化共用 `computeHighPriceGroupKeys`（見
  // `applyBacktestDefaults`），不看父列的成本加權均價——「逐筆判斷，不看父列均價」。
  const highPriceGroupKeys = computeHighPriceGroupKeys(allItemKeys, judgedItemsByKey, priceThresholdAmount)
  // 高價組為空、或金額本身不合法時 disabled（未勾選）——沒有東西可以作用，或連範圍都算不出來。
  const priceThresholdDisabled = backtestResult === null || priceThresholdInvalid || highPriceGroupKeys.length === 0

  /** 勾選「取消買進價高於 N 元」→ 高價組全部取消勾選；取消勾選 → 高價組全部勾回。其餘筆完
   * 全不動。完全在前端完成，不重新呼叫任何端點；**修改金額本身從不呼叫這個函式**——只有點
   * 擊勾選框才會，金額變動只改變 `highPriceGroupKeys` 這個推導範圍。 */
  const togglePriceThreshold = (turnOn: boolean) => {
    setPriceThresholdChecked(turnOn)
    setCheckedItemKeys((keys) => {
      const next = new Set(keys)
      for (const key of highPriceGroupKeys) {
        if (turnOn) next.delete(key)
        else next.add(key)
      }
      return next
    })
  }

  const incompleteGroupKeys = computeIncompleteGroupKeys(allItemKeys, judgedItemsByKey)
  const hiddenItemKeys = new Set([
    ...(priceThresholdChecked ? highPriceGroupKeys : []),
    ...(hideIncomplete ? incompleteGroupKeys : []),
  ])
  // What the three totals show: the 未來報酬 rows while they are on screen, else the normal rows.
  const shownTotals = futureByStockId
    ? computeFutureTotals(unionRows, futureByStockId, checkedItemKeys, hiddenItemKeys)
    : backtestTotals

  const returnThresholdInvalid = isReturnThresholdInputInvalid(returnThresholdInput)
  const returnThresholdAmount = returnThresholdInvalid ? null : Number(returnThresholdInput)

  // The basis changed: 未來報酬 arrived, or was switched off or on again. A new response re-applies the
  // ticked batch boxes to it and sorts once by 收益降冪; switching only swaps in the parked copy.
  // Adjusted during render, so no frame mixes one basis's rows with the other's checkboxes.
  if (appliedFuture !== activeFuture && backtestResult) {
    const current: TableSelection = {
      future: appliedFuture,
      checkedItemKeys,
      boxes: {
        hideIncomplete,
        highPrice: priceThresholdChecked,
        returnThreshold: returnThresholdChecked,
        allMatch: allMatchChecked,
      },
      sortState,
      sortedRowOrder,
      priceThresholdInput,
      returnThresholdInput,
    }
    const reapply = (boxes: BatchBoxes) => {
      const applied = applyBatchBoxes(unionRows, judgedItemsByKey, boxes, priceThresholdAmount, returnThresholdAmount)
      setCheckedItemKeys(applied.checkedItemKeys)
      setBatchBoxes(applied.boxes)
      return applied
    }
    setAppliedFuture(activeFuture)
    if (parkedSelection?.future === activeFuture) {
      const { boxes } = parkedSelection
      setParkedSelection(current)
      setSortState(parkedSelection.sortState)
      setSortedRowOrder(parkedSelection.sortedRowOrder)
      // The thresholds are shared: a ticked box whose number was edited meanwhile would no longer
      // match the rows it had taken out, so the boxes are applied again with the new number.
      const thresholdEdited =
        (boxes.highPrice && parkedSelection.priceThresholdInput !== priceThresholdInput) ||
        (boxes.returnThreshold && parkedSelection.returnThresholdInput !== returnThresholdInput)
      if (thresholdEdited) {
        reapply(boxes)
      } else {
        setCheckedItemKeys(parkedSelection.checkedItemKeys)
        setBatchBoxes(boxes)
      }
    } else {
      // From one 未來報酬 straight to the next, the parked copy is already the normal one.
      if (appliedFuture === null) setParkedSelection(current)
      const applied = reapply(current.boxes)
      // 「取消全選」 ticked with none of the boxes that untick rows: it is what emptied the table, so
      // it stays in force and nothing is checked again.
      if (cancelAllChecked && !priceThresholdChecked && !returnThresholdChecked && !allMatchChecked) {
        setCheckedItemKeys(checkedItemKeys)
      }
      setSortState(PROFIT_DESC)
      setSortedRowOrder(
        computeSortOrder(
          unionRows,
          PROFIT_DESC,
          backtestItemsByKey,
          applied.checkedItemKeys,
          backtestResult.lotSize,
          applied.hiddenItemKeys,
          futureByStockId,
        ),
      )
    }
  }

  // Compared with the scan response's endDate, not the live range input. ISO dates sort as text.
  const futureDateTooEarly = futureDateInput !== '' && scanResult !== null && futureDateInput <= scanResult.endDate
  const futureDisabled = !futureEnabled || futureDateInput === '' || futureDateTooEarly

  /** 「未來報酬」— one item per hit stock, hidden ones included so that unhiding needs no request. */
  const handleFutureReturns = () => {
    if (!scanResult || futureDisabled) return
    futureRequestRef.current?.abort()
    const controller = new AbortController()
    futureRequestRef.current = controller
    setFutureStatus('running')
    backtestFutureReturns(
      {
        endDate: futureDateInput,
        items: unionRows.map((row) => ({ stockId: row.stockId, buyOnOrAfter: scanResult.endDate })),
      },
      controller.signal,
    )
      .then((resp) => {
        if (futureRequestRef.current !== controller) return
        setFutureResult(resp)
        setFutureStatus('idle')
      })
      .catch(() => {
        // An aborted request is always one that has been replaced, so it stops here too.
        if (futureRequestRef.current !== controller) return
        setFutureStatus('error')
      })
  }

  const visibleGroups = (row: UnionRow) => row.buyDateGroups.filter((group) => !hiddenItemKeys.has(itemKey(row.stockId, group.buyDate)))

  // ---------- 「報酬率 N% 以上加入模擬」 ----------
  const bulkAddInvalid = isReturnThresholdInputInvalid(bulkAddInput)
  // Every 筆 shown (not hidden by the two hide toggles, collapsed children included) in table
  // display order, with a backtested returnPercent >= N and a button that is neither 已加入 nor
  // 加入中…. The checkbox state is deliberately not consulted.
  const bulkAddTargets: Array<{ stockId: string; buyDate: string }> = (() => {
    if (!backtestResult || bulkAddInvalid) return []
    const threshold = Number(bulkAddInput)
    const targets: Array<{ stockId: string; buyDate: string }> = []
    for (const row of displayRows) {
      for (const group of visibleGroups(row)) {
        const key = itemKey(row.stockId, group.buyDate)
        const returnPercent = backtestItemsByKey.get(key)?.returnPercent ?? null
        const status = addSimStates.get(simKey(row.stockId, group.buyDate))?.status
        if (returnPercent === null || returnPercent < threshold) continue
        if (status === 'added' || status === 'adding') continue
        // Checked: every child row of a stock sends the same body, so only the first goes out.
        if (useBuyOnOrAfter && targets.some((t) => t.stockId === row.stockId)) continue
        targets.push({ stockId: row.stockId, buyDate: group.buyDate })
      }
    }
    return targets
  })()

  const handleBulkAddSimulation = async () => {
    if (bulkAdding || bulkAddTargets.length === 0) return
    const generation = backtestGenerationRef.current
    setBulkAdding(true)
    try {
      for (const target of bulkAddTargets) {
        // A rescan/re-backtest started meanwhile: the table these targets came from is gone.
        if (backtestGenerationRef.current !== generation) break
        await handleAddSimulation(target.stockId, target.buyDate)
      }
    } finally {
      setBulkAdding(false)
    }
  }

  // ---------- 「僅選取報酬率 n% 以上」勾選框 ----------
  // 目前顯示中（未被「取消買進價高於 N 元」或「隱藏資料不齊」隱藏）、報酬率 < n% 或為 null
  // 的每一筆——逐筆判斷，不看父列合計；已被那兩個框隱藏的筆完全排除在外，本框永遠不會去動
  // 它們（見「作用範圍」）。與回測剛完成時的預設初始化共用 `computeUnderReturnThresholdKeys`
  // （見 `applyBacktestDefaults`）。
  const underReturnThresholdKeys = computeUnderReturnThresholdKeys(allItemKeys, judgedItemsByKey, hiddenItemKeys, returnThresholdAmount)
  // **不因「沒有筆會被取消」而 disabled**——即使顯示中的每一筆都達標，勾選它仍然會做排序這件
  // 事，因此唯一的 disabled 條件是回測尚未完成或數字本身不合法（範圍不含此二者的空集合檢查）。
  const returnThresholdDisabled = backtestResult === null || returnThresholdInvalid

  /** 勾選「僅選取報酬率 n% 以上」→ 顯示中不達標（含 null）的每一筆取消勾選、達標的每一筆
   * 維持／勾回勾選，接著表格改為依報酬率降冪排序（等同把排序切到「報酬率」欄的降冪那一
   * 步）；取消勾選 → 只把它剛才取消掉的那些筆（`underReturnThresholdKeys` 門檻鎖定不能修
   * 改，取消時重新算出來的範圍與勾選時完全相同）全部勾回，其餘筆與排序都不動。完全在前端完
   * 成，不重新呼叫任何端點。 */
  const toggleReturnThreshold = (turnOn: boolean) => {
    setReturnThresholdChecked(turnOn)
    setCheckedItemKeys((keys) => {
      const next = new Set(keys)
      for (const key of underReturnThresholdKeys) {
        if (turnOn) next.delete(key)
        else next.add(key)
      }
      return next
    })
    if (turnOn && backtestResult) {
      const lotSize = backtestResult.lotSize
      const updatedChecked = new Set(checkedItemKeys)
      for (const key of underReturnThresholdKeys) updatedChecked.delete(key)
      setSortState(RETURN_DESC)
      setSortedRowOrder(
        computeSortOrder(unionRows, RETURN_DESC, backtestItemsByKey, updatedChecked, lotSize, hiddenItemKeys, futureByStockId),
      )
    }
  }

  // ---------- 「僅選取全符合」勾選框 ----------
  // 掃描只送一個策略時每一檔都「全符合」，勾選它沒有任何意義——維持未勾選且 disabled。
  const allMatchAvailable = (scanResult?.results.length ?? 0) >= 2
  const allMatchDisabled = backtestResult === null || !allMatchAvailable
  // 目前顯示中、所屬股票不是全符合的每一筆；取消勾選時重新算出的範圍與勾選時相同（此框沒有
  // 可改的輸入，範圍只隨「顯示中」的集合而變）。
  const notAllMatchKeys = computeNotAllMatchKeys(unionRows, hiddenItemKeys)

  /** 勾選「僅選取全符合」→ 顯示中不是全符合的股票的每一筆取消勾選（不隱藏）；取消勾選 → 只把
   * 它剛才取消掉的那些筆勾回，其餘筆完全不動。**不改排序**，也不重新呼叫任何端點。 */
  const toggleAllMatch = (turnOn: boolean) => {
    setAllMatchChecked(turnOn)
    setCheckedItemKeys((keys) => {
      const next = new Set(keys)
      for (const key of notAllMatchKeys) {
        if (turnOn) next.delete(key)
        else next.add(key)
      }
      return next
    })
  }

  /** 各策略的 insufficientData／pendingConfirm — 合併表格下方逐策略各一行，行首標明策略
   * 名稱。這些標的不是命中，因此永遠不進入 `unionRows` 或回測請求。 */
  const renderScanNotes = () =>
    (scanResult?.results ?? []).flatMap((result) => {
      const notes: ReactNode[] = []
      const isInstitutional = INSTITUTIONAL_STRATEGY_CODES.includes(result.strategy)
      if (result.insufficientData.length > 0) {
        // 三個法人籌碼型態的原因可能是行情、也可能是法人資料不足，文字因此不同——其餘五個
        // 價格型態的資料不足文字不變。
        const reason = isInstitutional ? '因行情或法人資料不足而未納入判定' : '因區間前的歷史資料不足而未納入判定'
        notes.push(
          <ExpandableNote
            key={`${result.strategy}-insufficient`}
            label={`${strategyName(result.strategy)}：另有 ${result.insufficientData.length} 檔${reason}`}
            ids={result.insufficientData}
          />,
        )
      }
      if (result.pendingConfirm.length > 0) {
        const pendingLabel = PENDING_CONFIRM_LABEL[result.strategy]
        notes.push(
          <ExpandableNote
            key={`${result.strategy}-pending`}
            label={`${strategyName(result.strategy)}：另有 ${result.pendingConfirm.length} 檔${pendingLabel}`}
            ids={result.pendingConfirm}
          />,
        )
      }
      return notes
    })

  /** The six 買進日／買進價／賣出日／賣出價／報酬率／收益 cells for one position — shared by
   * a single-buy-date row (parent acting as its own only child) and every expanded child
   * row, so the null-dash handling and formatting live in exactly one place. The 未來報酬 row uses
   * it too; only there can `buyDate` be null (no traded day in its window). */
  const renderPositionCells = (buyDate: string | null, item: BacktestResultItem | FutureBacktestResultItem | null) => (
    <>
      {isNarrow ? (
        <>
          {/* 視窗寬 ≤ 1280px：買進日／賣出日疊成一欄，上行買進、下行賣出 — 買對買、賣對
              賣，不是「日期與價格疊一起」。數值、格式與顏色完全不變，只是換位置。 */}
          <td>
            <div className="st-stacked-cell">
              <div>{buyDate ?? <span className="sl-muted">—</span>}</div>
              <div>{item?.sellDate ?? <span className="sl-muted">—</span>}</div>
            </div>
          </td>
          <td className="sl-r">
            <div className="st-stacked-cell">
              <div>{item?.buyPrice != null ? formatPrice2(item.buyPrice) : <span className="sl-muted">—</span>}</div>
              <div>{item?.sellPrice != null ? formatPrice2(item.sellPrice) : <span className="sl-muted">—</span>}</div>
            </div>
          </td>
        </>
      ) : (
        <>
          <td>{buyDate ?? <span className="sl-muted">—</span>}</td>
          <td className="sl-r">{item?.buyPrice != null ? formatPrice2(item.buyPrice) : <span className="sl-muted">—</span>}</td>
          <td>{item?.sellDate ?? <span className="sl-muted">—</span>}</td>
          <td className="sl-r">{item?.sellPrice != null ? formatPrice2(item.sellPrice) : <span className="sl-muted">—</span>}</td>
        </>
      )}
      <td className={`sl-r ${signColorClass(item?.returnPercent)}`}>
        {item?.returnPercent == null ? <span className="sl-muted">—</span> : formatPercent2(item.returnPercent)}
      </td>
      <td className={`sl-r ${signColorClass(item?.profit)}`}>
        {item?.profit == null ? <span className="sl-muted">—</span> : formatAmount(item.profit)}
      </td>
    </>
  )

  /** One of the two sortable headers (買進價／報酬率) — hand-picked cursor + icon + text
   * color so the AC's「以 computed style 驗證」can read them straight off the rendered
   * `<th>`. Only ever called once `backtestResult` exists (the caller gates it), so the
   * click handler never needs its own null-check beyond `handleSortClick`'s own guard. */
  const renderSortableHeader = (column: SortColumn, label: string) => {
    const active = sortState?.column === column
    const icon = active ? (sortState!.direction === 'desc' ? '▼' : '▲') : '↕'
    return (
      <th
        className={`sl-r st-sortable${active ? ' st-sort-header-active' : ''}`}
        onClick={() => handleSortClick(column)}
        aria-sort={active ? (sortState!.direction === 'desc' ? 'descending' : 'ascending') : 'none'}
      >
        <span className="st-sort-label">{label}</span>
        <span className={`st-sort-icon ${active ? 'st-sort-icon-active' : 'st-sort-icon-idle'}`}>{icon}</span>
      </th>
    )
  }

  /** 視窗寬 ≤ 1280px 的日期表頭：兩行「買進日」「賣出日」，兩行皆不可排序. */
  const renderStackedDateHeader = () => (
    <th>
      <div className="st-stacked-header-lines">
        <div>買進日</div>
        <div>賣出日</div>
      </div>
    </th>
  )

  /** 視窗寬 ≤ 1280px 的價格表頭：上行「買進價」是買進價的排序控制（外觀與行為與寬視窗時的
   * 「買進價」表頭完全相同），下行「賣出價」不可排序、純文字. */
  const renderStackedPriceHeader = () => {
    const column: SortColumn = 'buyPrice'
    const active = sortState?.column === column
    const icon = active ? (sortState!.direction === 'desc' ? '▼' : '▲') : '↕'
    return (
      <th className="sl-r">
        <div className="st-stacked-header-lines st-stacked-header-lines-r">
          <div
            className={`st-sortable st-stacked-sort-line${active ? ' st-sort-header-active' : ''}`}
            onClick={() => handleSortClick(column)}
            aria-sort={active ? (sortState!.direction === 'desc' ? 'descending' : 'ascending') : 'none'}
          >
            <span className="st-sort-label">買進價</span>
            <span className={`st-sort-icon ${active ? 'st-sort-icon-active' : 'st-sort-icon-idle'}`}>{icon}</span>
          </div>
          <div>賣出價</div>
        </div>
      </th>
    )
  }

  /** 月統計表 — the only thing the result area holds in 月統計 mode: title, one note line, one
   * row per segment, then the fee line once any backtest response has arrived. No selection, sort,
   * row click or floating totals. A row without a result merges its three total cells into one
   * (`colSpan`). Layout lives on the table elements only — no `<td>`/`<th>` gets a display class. */
  const renderMonthlyTable = (rows: MonthlyRow[]) => (
    <div className="st-result-block st-monthly-block">
      <h3 className="st-result-title">月統計</h3>
      <p className="st-monthly-note">買進價高於 {MONTHLY_PRICE_CAP} 元的筆不計入</p>
      <table className="sl-table st-result-table st-monthly-table">
        <thead>
          <tr>
            <th>月份</th>
            <th>週段</th>
            <th>實際區間</th>
            <th className="sl-r">總成本（每筆 1 張）</th>
            <th className="sl-r">總報酬率</th>
            <th className="sl-r">總收益（每筆 1 張）</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ segment, status, totals }) => (
            <tr key={`${segment.month}|${segment.label}`}>
              <td>{segment.month}</td>
              <td>{segment.label}</td>
              <td className="st-monthly-range">
                {segment.startDate} ~ {segment.endDate}
              </td>
              {status === 'done' ? (
                totals ? (
                  <>
                    <td className="sl-r">{formatAmount(totals.totalCost)}</td>
                    <td className={`sl-r ${signColorClass(totals.returnPercent)}`}>{formatPercent2(totals.returnPercent)}</td>
                    <td className={`sl-r ${signColorClass(totals.totalProfit)}`}>{formatAmount(totals.totalProfit)}</td>
                  </>
                ) : (
                  <>
                    <td className="sl-r sl-muted">—</td>
                    <td className="sl-r sl-muted">—</td>
                    <td className="sl-r sl-muted">—</td>
                  </>
                )
              ) : (
                <td colSpan={3} className={status === 'failed' ? 'st-monthly-failed' : 'st-monthly-pending'}>
                  {status === 'failed' ? '失敗' : status === 'running' ? '統計中…' : status === 'stopped' ? '已停止' : '等待中'}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {monthlyFee ? (
        <div className="st-uncounted-notes st-monthly-fee">
          <p className="st-uncounted-note">
            收益已扣手續費 {monthlyFee.feeRatePercent}%（買賣各一次）與證交稅 {monthlyFee.taxRatePercent}%
          </p>
        </div>
      ) : null}
    </div>
  )

  const renderMergedTable = () => (
    <div className="st-result-block st-union-block" ref={unionBlockRef}>
      {shownTotals && floatingTotalsVisible ? (
        // 總計浮動跟隨 — a separate, position:fixed copy of the SAME `shownTotals`
        // object (via the shared `renderTotalsTriplet`, never a second computation),
        // right-aligned to this panel's own right edge. Only the three totals float —
        // the title, both batch checkboxes, and the 「未計入」notes never leave their
        // in-flow position (they simply aren't part of this block).
        <div className="st-floating-totals" style={{ right: `${floatingRightOffset}px` }}>
          {renderTotalsTriplet(shownTotals)}
        </div>
      ) : null}
      <div className="st-union-header">
        <h3 className="st-result-title">命中彙總 — 共 {unionRows.length} 檔</h3>
        {shownTotals ? (
          <div className="st-backtest-totals">
            <div className="st-totals-anchor" ref={totalsAnchorRef}>
              {renderTotalsTriplet(shownTotals)}
            </div>
          </div>
        ) : null}
      </div>
      <div className="st-result-details">
        {scanResult && scanResult.results.length > 0 ? (
          <p className="st-params-line">{scanResult.results.map(formatStrategyParams).join('・')}</p>
        ) : null}
        {backtestTotals ? (
          <div className="st-batch-controls">
            <label className="st-total-item st-selectall-item">
              <input
                type="checkbox"
                className="st-row-checkbox"
                checked={cancelAllChecked}
                onChange={(e) => toggleCancelAll(e.target.checked)}
                aria-label="取消全選"
              />
              <span className="st-total-label">取消全選</span>
            </label>
            <div className="st-total-item st-price-threshold-item">
              <div className="st-price-threshold-row">
                <input
                  type="checkbox"
                  className="st-row-checkbox"
                  checked={priceThresholdChecked}
                  disabled={priceThresholdDisabled}
                  onChange={(e) => togglePriceThreshold(e.target.checked)}
                  aria-label="取消買進價高於金額元"
                />
                <span className={`st-total-label${priceThresholdDisabled ? ' st-total-label-disabled' : ''}`}>
                  取消買進價高於
                </span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  className="st-price-threshold-input"
                  value={priceThresholdInput}
                  disabled={priceThresholdChecked}
                  onChange={(e) => setPriceThresholdInput(e.target.value)}
                  aria-label="取消買進價高於的金額"
                />
                <span className={`st-total-label${priceThresholdDisabled ? ' st-total-label-disabled' : ''}`}>元</span>
              </div>
              {priceThresholdInvalid ? (
                <p className="st-inline-error st-price-threshold-hint">金額需為 0 以上、最多兩位小數</p>
              ) : null}
            </div>
            <div className="st-total-item st-price-threshold-item">
              <div className="st-price-threshold-row">
                <input
                  type="checkbox"
                  className="st-row-checkbox"
                  checked={returnThresholdChecked}
                  disabled={returnThresholdDisabled}
                  onChange={(e) => toggleReturnThreshold(e.target.checked)}
                  aria-label="僅選取報酬率百分比以上"
                />
                <span className={`st-total-label${returnThresholdDisabled ? ' st-total-label-disabled' : ''}`}>
                  僅選取報酬率
                </span>
                <input
                  type="number"
                  min={-100}
                  max={100}
                  step="0.01"
                  className="st-price-threshold-input"
                  value={returnThresholdInput}
                  disabled={returnThresholdChecked}
                  onChange={(e) => setReturnThresholdInput(e.target.value)}
                  aria-label="僅選取報酬率的百分比門檻"
                />
                <span className={`st-total-label${returnThresholdDisabled ? ' st-total-label-disabled' : ''}`}>% 以上</span>
              </div>
              {returnThresholdInvalid ? (
                <p className="st-inline-error st-price-threshold-hint">報酬率需介於 -100 ~ 100、最多兩位小數</p>
              ) : null}
            </div>
            <label className="st-selectall-item st-allmatch-item">
              <input
                type="checkbox"
                className="st-row-checkbox"
                checked={allMatchChecked}
                disabled={allMatchDisabled}
                onChange={(e) => toggleAllMatch(e.target.checked)}
                aria-label="僅選取全符合"
              />
              <span className={`st-total-label${allMatchDisabled ? ' st-total-label-disabled' : ''}`}>僅選取全符合</span>
            </label>
            <label className="st-selectall-item st-incomplete-item">
              <input
                type="checkbox"
                className="st-row-checkbox"
                checked={hideIncomplete}
                disabled={incompleteGroupKeys.length === 0}
                onChange={(e) => setHideIncomplete(e.target.checked)}
                aria-label="隱藏資料不齊（無賣出日）"
              />
              <span className={`st-total-label${incompleteGroupKeys.length === 0 ? ' st-total-label-disabled' : ''}`}>隱藏資料不齊（無賣出日）</span>
            </label>
            <div className="st-total-item st-price-threshold-item st-bulk-add-item">
              <div className="st-price-threshold-row">
                <span className="st-total-label">報酬率</span>
                <input
                  type="number"
                  min={-100}
                  max={100}
                  step="0.01"
                  className="st-price-threshold-input"
                  value={bulkAddInput}
                  disabled={bulkAdding}
                  onChange={(e) => setBulkAddInput(e.target.value)}
                  aria-label="報酬率幾趴以上加入模擬的門檻"
                />
                <span className="st-total-label">% 以上</span>
                <button
                  type="button"
                  className="sl-btn sl-btn-sm st-bulk-add-btn"
                  disabled={bulkAdding || bulkAddInvalid || bulkAddTargets.length === 0}
                  onClick={() => void handleBulkAddSimulation()}
                >
                  {bulkAdding ? '加入中…' : '加入模擬'}
                </button>
              </div>
              {bulkAddInvalid ? (
                <p className="st-inline-error st-price-threshold-hint">報酬率需介於 -100 ~ 100、最多兩位小數</p>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      {shownTotals ? (
        <div className="st-uncounted-notes">
          {/* 收益與報酬率必須讓使用者知道已扣交易成本 — fixed position directly under the
              three totals, above the 「未計入」/「已隱藏」lines, never floating (it isn't
              part of `renderTotalsTriplet`, which is the only thing that floats). The two
              rates are echoed from the response AS-IS (never rounded/trimmed) so a
              feeRatePercent like `0.1425` renders exactly `0.1425`, not `0.14`. */}
          {backtestResult ? (
            <p className="st-uncounted-note">
              收益已扣手續費 {backtestResult.feeRatePercent}%（買賣各一次）與證交稅 {backtestResult.taxRatePercent}%
            </p>
          ) : null}
          {shownTotals.includedCount === 0 ? (
            <p className="st-uncounted-note">
              {(activeFuture ?? backtestResult)?.totalReturnPercent === null || (activeFuture && shownTotals.uncountedNoSellDate > 0)
                ? '沒有可回測的標的'
                : '未勾選任何標的'}
            </p>
          ) : null}
          {shownTotals.uncountedNoSellDate > 0 ? (
            <p className="st-uncounted-note">
              另 {shownTotals.uncountedNoSellDate} {activeFuture ? '檔沒有未來報酬' : '筆尚無可賣出交易日'}，未計入
            </p>
          ) : null}
          {shownTotals.uncountedUnchecked > 0 ? (
            <p className="st-uncounted-note">
              另 {shownTotals.uncountedUnchecked} {activeFuture ? '檔' : '筆'}未勾選，未計入
            </p>
          ) : null}
          {hiddenItemKeys.size > 0 ? <p className="st-uncounted-note">另 {hiddenItemKeys.size} 筆已隱藏</p> : null}
        </div>
      ) : null}
      {backtestTotals && buyOnOrAfterDate ? (
        <div className="st-table-controls">
          <label className="st-selectall-item st-buy-on-or-after-item">
            <input
              type="checkbox"
              className="st-row-checkbox"
              checked={buyOnOrAfterChecked}
              disabled={bulkAdding}
              onChange={(e) => setBuyOnOrAfterChecked(e.target.checked)}
              aria-label="加入模擬以隔日起第一個交易日開盤買進"
            />
            <span className="st-total-label">加入模擬以 {buyOnOrAfterDate} 起第一個交易日開盤買進</span>
          </label>
          <div className="st-future-controls">
            <label className="st-selectall-item st-future-switch">
              <input
                type="checkbox"
                className="st-row-checkbox"
                checked={futureEnabled}
                onChange={(e) => setFutureEnabled(e.target.checked)}
                aria-label="啟用未來報酬"
              />
              <span className="st-total-label">啟用未來報酬</span>
            </label>
            <input
              type="date"
              className="st-price-threshold-input st-future-date"
              value={futureDateInput}
              onChange={(e) => setFutureDateInput(e.target.value)}
              aria-label="未來報酬日"
            />
            <button type="button" className="sl-btn sl-btn-sm st-bulk-add-btn" disabled={futureDisabled} onClick={handleFutureReturns}>
              未來報酬
            </button>
            {futureDateTooEarly ? <span className="st-future-error">未來報酬日需晚於 {scanResult?.endDate}</span> : null}
            {futureEnabled && futureStatus === 'running' ? <span className="st-backtest-hint">未來報酬計算中…</span> : null}
            {futureEnabled && futureStatus === 'error' ? <span className="st-future-error">未來報酬計算失敗，請稍後再試</span> : null}
          </div>
        </div>
      ) : null}
      {unionRows.length === 0 ? (
        <div className="st-result-zero">
          <p>此區間內沒有命中的股票</p>
          <p className="st-last-sync-hint">最後同步：{formatSyncTime(lastSyncedAt)}</p>
        </div>
      ) : (
        <table className={`sl-table st-result-table st-union-table${backtestResult ? ' st-union-table-backtested' : ''}`}>

          <thead>
            <tr>
              <th className="st-expand-col" aria-label="展開"></th>
              {backtestResult ? <th className="st-checkbox-col" aria-label="納入計算"></th> : null}
              <th>代號 / 名稱</th>
              <th>命中策略與訊號日</th>
              {backtestResult ? (isNarrow ? renderStackedDateHeader() : <th>買進日</th>) : null}
              {backtestResult ? (isNarrow ? renderStackedPriceHeader() : renderSortableHeader('buyPrice', '買進價')) : null}
              {backtestResult && !isNarrow ? <th>賣出日</th> : null}
              {backtestResult && !isNarrow ? <th className="sl-r">賣出價</th> : null}
              {backtestResult ? renderSortableHeader('returnPercent', '報酬率') : null}
              {backtestResult ? renderSortableHeader('profit', '收益（每筆 1 張）') : null}
            </tr>
          </thead>
          <tbody>
            {displayRows.flatMap((row) => {
              const groups = visibleGroups(row)
              if (groups.length === 0) return []
              const hasChildren = groups.length >= 2
              const isExpanded = hasChildren && expandedStockIds.has(row.stockId)
              const lotSize = backtestResult?.lotSize ?? 0

              // ---- parent/single-group row's own backtest cells ----
              let backtestCells: ReactNode = null
              let parentChecked = true
              let parentIndeterminate = false
              if (backtestResult) {
                if (hasChildren) {
                  const agg = computeParentAggregate(row.stockId, groups, backtestItemsByKey, checkedItemKeys, lotSize)
                  parentChecked = agg.checkedChildren === agg.totalChildren && agg.totalChildren > 0
                  parentIndeterminate = agg.checkedChildren > 0 && agg.checkedChildren < agg.totalChildren
                  backtestCells = (
                    <>
                      {isNarrow ? (
                        <>
                          {/* 視窗寬 ≤ 1280px：日期欄每一筆佔上下兩行（上行買進日、下行賣出
                              日），筆與筆之間依買進日由新到舊（groups 本身已是這個順序）；
                              已勾選／未勾選配色與寬視窗時的兩個獨立欄位完全相同，只是同一筆
                              的買、賣兩行現在相鄰。 */}
                          <td>
                            <div className="st-stacked-cell st-stacked-parent-cell">
                            {groups.map((group) => {
                              const checked = checkedItemKeys.has(itemKey(row.stockId, group.buyDate))
                              const item = backtestItemsByKey.get(itemKey(row.stockId, group.buyDate)) ?? null
                              const sellDate = item?.sellDate ?? null
                              const sellMuted = !checked || sellDate == null
                              return (
                                <div key={group.buyDate} className="st-stacked-pair">
                                  <div className={checked ? undefined : 'sl-muted'}>{group.buyDate}</div>
                                  <div className={sellMuted ? 'sl-muted' : undefined}>{sellDate ?? '—'}</div>
                                </div>
                              )
                            })}
                            </div>
                          </td>
                          {/* 價格欄：上行為買進均價、下行為賣出均價（同一批計入的筆）；沒有
                              計入的筆時兩行皆為弱化色「—」。 */}
                          <td className="sl-r">
                            <div className="st-stacked-cell">
                              <div>
                                {agg.avgBuyPrice != null ? formatPrice2(agg.avgBuyPrice) : <span className="sl-muted">—</span>}
                              </div>
                              <div>
                                {agg.avgSellPrice != null ? formatPrice2(agg.avgSellPrice) : <span className="sl-muted">—</span>}
                              </div>
                            </div>
                          </td>
                        </>
                      ) : (
                        <>
                          {/* 買進日：該檔每一筆的 buyDate，由新到舊逐行列出，一行一筆；已勾選
                              為主要文字色（繼承 td 預設值），未勾選為弱化色（重用 sl-muted）。 */}
                          <td>
                            {groups.map((group) => {
                              const checked = checkedItemKeys.has(itemKey(row.stockId, group.buyDate))
                              return (
                                <div key={group.buyDate} className={checked ? undefined : 'sl-muted'}>
                                  {group.buyDate}
                                </div>
                              )
                            })}
                          </td>
                          <td className="sl-r">
                            {agg.avgBuyPrice != null ? formatPrice2(agg.avgBuyPrice) : <span className="sl-muted">—</span>}
                          </td>
                          {/* 賣出日：與買進日欄同一順序、同一行數，第 k 行屬於同一筆；無法回測的
                              那一筆該行為弱化色「—」，已勾選／未勾選的配色同買進日欄。 */}
                          <td>
                            {groups.map((group) => {
                              const checked = checkedItemKeys.has(itemKey(row.stockId, group.buyDate))
                              const item = backtestItemsByKey.get(itemKey(row.stockId, group.buyDate)) ?? null
                              const sellDate = item?.sellDate ?? null
                              const muted = !checked || sellDate == null
                              return (
                                <div key={group.buyDate} className={muted ? 'sl-muted' : undefined}>
                                  {sellDate ?? '—'}
                                </div>
                              )
                            })}
                          </td>
                          {/* 賣出價：與買進價同一批計入的筆的賣出均價，沒有計入的筆時為弱化色
                              「—」；需與同欄其他列的賣出價同樣靠右對齊（sl-r，過去這裡漏掉，造成
                              錯位）。 */}
                          <td className="sl-r">
                            {agg.avgSellPrice != null ? formatPrice2(agg.avgSellPrice) : <span className="sl-muted">—</span>}
                          </td>
                        </>
                      )}
                      <td className={`sl-r ${agg.includedCount > 0 ? signColorClass(agg.returnPercent) : 'sl-muted'}`}>
                        {agg.includedCount > 0 && agg.returnPercent != null ? (
                          formatPercent2(agg.returnPercent)
                        ) : (
                          <span className="sl-muted">—</span>
                        )}
                      </td>
                      <td className={`sl-r ${agg.includedCount > 0 ? signColorClass(agg.totalProfit) : 'sl-muted'}`}>
                        {agg.includedCount > 0 ? formatAmount(agg.totalProfit) : <span className="sl-muted">—</span>}
                      </td>
                    </>
                  )
                } else {
                  const group = groups[0]
                  const item = backtestItemsByKey.get(itemKey(row.stockId, group.buyDate)) ?? null
                  parentChecked = checkedItemKeys.has(itemKey(row.stockId, group.buyDate))
                  backtestCells = renderPositionCells(group.buyDate, item)
                }
              }
              // 父列只在其全部子筆都未勾選時才整列反灰，半選狀態下不反灰 — 單訊號日的列則
              // 直接看自己的勾選狀態，行為與過去一致。
              const rowUnchecked = backtestResult ? !parentChecked && !parentIndeterminate : false

              // 點選列＝點選該列勾選框：before a successful 回測 there is no checkbox column
              // at all, so the row body does nothing — no handler is attached. After 回測,
              // clicking anywhere in the row body toggles exactly what clicking its own
              // checkbox would: a plain single-group row flips that one position, and a
              // multi-buy-date parent flips its whole group (checking everything when
              // fully unchecked OR half-checked, unchecking everything only when fully
              // checked — the same `!parentChecked` a native click on the (possibly
              // indeterminate-but-`checked=false`) checkbox itself would report).
              const handleParentRowClick = backtestResult
                ? () => {
                    if (hasChildren) toggleParentChecked(row.stockId, groups, !parentChecked)
                    else toggleItemChecked(row.stockId, groups[0].buyDate)
                  }
                : undefined

              // The 檔's own checkbox: on its row, or on its 未來報酬 row while that is on screen.
              const stockCheckbox = hasChildren ? (
                <RowCheckbox
                  checked={parentChecked}
                  indeterminate={parentIndeterminate}
                  onChange={(next) => toggleParentChecked(row.stockId, groups, next)}
                  ariaLabel={`納入 ${row.stockId} 全部計算`}
                />
              ) : (
                <RowCheckbox
                  checked={parentChecked}
                  onChange={() => toggleItemChecked(row.stockId, groups[0].buyDate)}
                  ariaLabel={`納入 ${row.stockId} 計算`}
                />
              )

              const parentRow = (
                <tr
                  key={row.stockId}
                  className={`sl-row${rowUnchecked ? ' st-row-unchecked' : ''}${copiedIds.has(row.stockId) ? ' st-row-copied' : ''}`}
                  onClick={handleParentRowClick}
                >
                  <td className="st-expand-col">
                    {hasChildren ? (
                      <button
                        type="button"
                        className={`st-expand-btn${isExpanded ? ' st-expand-btn-open' : ''}`}
                        onClick={(e) => {
                          // 展開鈕只展開／收合，不切換勾選 — stop the click from also
                          // reaching the row's own onClick above, which would otherwise
                          // toggle the checkbox on every expand/collapse.
                          e.stopPropagation()
                          toggleExpanded(row.stockId)
                        }}
                        aria-label={`${isExpanded ? '收合' : '展開'} ${row.stockId} 的訊號日明細`}
                        aria-expanded={isExpanded}
                      >
                        {isExpanded ? '▾' : '▸'}
                      </button>
                    ) : null}
                  </td>
                  {backtestResult ? (
                    <td className="st-checkbox-col">
                      {futureByStockId ? null : stockCheckbox}
                    </td>
                  ) : null}
                  <td>
                    <span className="st-code">{row.stockId}</span> {row.stockName}
                    <CopyCodeButton code={row.stockId} />
                    {backtestResult && !hasChildren ? renderAddSimButton(row.stockId, groups[0].buyDate) : null}
                  </td>
                  <td>
                    <div className="st-union-hits">{renderUnionHits(groups.flatMap((group) => group.hits))}</div>
                  </td>
                  {backtestCells}
                </tr>
              )

              // 未來報酬行 — one per 檔, always last under it whether collapsed or expanded. It
              // holds the 檔's checkbox, and like any row a click on it toggles that checkbox.
              const futureItem = futureByStockId?.get(row.stockId) ?? null
              const futureRows = futureByStockId
                ? [
                    <tr key={`${row.stockId}::future`} className="st-future-row" onClick={handleParentRowClick}>
                      <td className="st-expand-col"></td>
                      <td className="st-checkbox-col">{stockCheckbox}</td>
                      <td className="st-future-label">未來報酬</td>
                      <td></td>
                      {renderPositionCells(futureItem?.buyDate ?? null, futureItem)}
                    </tr>,
                  ]
                : []

              if (!isExpanded) return [parentRow, ...futureRows]

              // 展開中的子列依同一欄、同一方向排序，「—」同樣視為最小值、值相同依買進日由
              // 新到舊；還原預設排序（sortState === null）時就是 `groups` 自己已經有的
              // 由新到舊順序，不必另外排。This is independent of `sortedRowOrder`'s
              // top-level freeze — a child's own buyPrice/returnPercent/profit never
              // changes with a checkbox toggle, so re-deriving this order every render
              // can't move a child row underneath the user either.
              const childSortValue = (item: BacktestResultItem | null): number | null => {
                if (sortState!.column === 'buyPrice') return item?.buyPrice ?? null
                if (sortState!.column === 'returnPercent') return item?.returnPercent ?? null
                return item?.profit ?? null
              }
              const childOrderGroups = sortState
                ? [...groups].sort((a, b) => {
                    const aItem = backtestItemsByKey.get(itemKey(row.stockId, a.buyDate)) ?? null
                    const bItem = backtestItemsByKey.get(itemKey(row.stockId, b.buyDate)) ?? null
                    const cmp = compareBySortDirection(childSortValue(aItem), childSortValue(bItem), sortState.direction)
                    return cmp !== 0 ? cmp : a.buyDate < b.buyDate ? 1 : a.buyDate > b.buyDate ? -1 : 0
                  })
                : groups

              const childRows = childOrderGroups.map((group) => {
                const key = itemKey(row.stockId, group.buyDate)
                const childChecked = checkedItemKeys.has(key)
                const item = backtestItemsByKey.get(key) ?? null
                return (
                  <tr
                    key={key}
                    className={`sl-row st-child-row${childChecked ? '' : ' st-row-unchecked'}${copiedIds.has(row.stockId) ? ' st-row-copied' : ''}`}
                    onClick={backtestResult ? () => toggleItemChecked(row.stockId, group.buyDate) : undefined}
                  >
                    <td className="st-expand-col"></td>
                    {backtestResult ? (
                      <td className="st-checkbox-col">
                        <RowCheckbox
                          checked={childChecked}
                          onChange={() => toggleItemChecked(row.stockId, group.buyDate)}
                          ariaLabel={`納入 ${row.stockId} ${group.buyDate} 計算`}
                        />
                      </td>
                    ) : null}
                    <td className="st-child-indent">
                      <span className="st-code">{row.stockId}</span> {row.stockName}
                      <CopyCodeButton code={row.stockId} />
                      {backtestResult ? renderAddSimButton(row.stockId, group.buyDate) : null}
                    </td>
                    <td>
                      <div className="st-union-hits">{renderUnionHits(group.hits)}</div>
                    </td>
                    {backtestResult ? renderPositionCells(group.buyDate, item) : null}
                  </tr>
                )
              })

              return [parentRow, ...childRows, ...futureRows]
            })}
          </tbody>
        </table>
      )}
      {/* 總計浮動跟隨's "table scrolled fully past the top" sentinel — a zero-height marker
          right after the hit table's last row, read only via getBoundingClientRect() in the
          scroll/resize effect above; never rendered with any visible content of its own. */}
      <div ref={tableEndRef} className="st-table-end-sentinel" aria-hidden="true" />
      {renderScanNotes()}
    </div>
  )

  return (
    <div className="strategy-tab">
      {/* ---------- sync row ---------- */}
      <div className="st-sync-row">
        <div className="st-sync-info">
          <div className="st-last-sync">最後同步：{formatSyncTime(lastSyncedAt)}</div>
          <div className="st-stock-total">股票清單：共 {totalStockCount ?? '—'} 檔</div>
        </div>
        <div className="st-sync-actions">
          {/* Both are secondary buttons — 開始掃描 is the page's only primary button.
              Neither disables the other: no shared backend concurrency lock (see
              specs/backend/stock-universe-import.md 的「併發」), so the frontend must not
              invent a mutual-exclusion it doesn't need. */}
          <button
            type="button"
            className="sl-btn"
            disabled={universeImportStatus === 'running'}
            onClick={handleImportUniverseClick}
          >
            {universeImportStatus === 'running' ? '更新中…' : '更新股票清單'}
          </button>
          {syncErrorMessage ? <span className="st-inline-error">{syncErrorMessage}</span> : null}
          <button
            type="button"
            className="sl-btn"
            disabled={syncStatus === 'running'}
            onClick={handleSyncClick}
          >
            {syncStatus === 'running' ? '同步中…' : '同步日 K 至今日'}
          </button>
        </div>
      </div>
      {universeImportErrorMessage ? (
        <div className="st-universe-summary">
          <span className="st-inline-error">{universeImportErrorMessage}</span>
        </div>
      ) : universeImportSummary ? (
        <div className="st-universe-summary">
          <span className="st-universe-summary-text">
            股票清單已更新：共 {universeImportSummary.totalActiveCount} 檔（新增 {universeImportSummary.insertedCount}
            、更新 {universeImportSummary.updatedCount}）・產業別 {universeImportSummary.industryCount} 類，未分類{' '}
            {universeImportSummary.uncategorizedStockCount} 檔
          </span>
          {universeImportSummary.industrySourceStatus !== 'OK' ? (
            <span className="st-industry-warning">產業別未更新（來源暫時無法取得），股票清單已更新</span>
          ) : null}
        </div>
      ) : null}
      {syncStatus === 'running' && syncProgress ? (
        <div className="st-sync-progress">
          <div className="st-progress-bar">
            <div className="st-progress-fill" style={{ width: `${progressPercent(syncProgress)}%` }} />
          </div>
          <span className="st-progress-text">
            已完成 {completedCount(syncProgress)} / {syncProgress.total} 檔
          </span>
        </div>
      ) : null}
      {syncStatus === 'idle' && syncSummary ? (
        <div className="st-sync-summary">
          {syncMeta && syncMeta.targetCount > 0 && syncMeta.caughtUpCount === syncMeta.targetCount ? (
            <span className="st-caught-up-note">
              已是最新，無需更新（{syncMeta.targetCount} 檔{syncMeta.commonStocksOnly ? '上市普通股' : ''}）
            </span>
          ) : (
            <span>
              完成 {syncSummary.done} 檔{syncMeta?.commonStocksOnly ? '上市普通股' : ''}／失敗 {syncSummary.failed} 檔／略過{' '}
              {syncSummary.skipped} 檔
              {syncMeta && syncMeta.caughtUpCount > 0 ? (
                <span className="st-caught-up-note">，另 {syncMeta.caughtUpCount} 檔已是最新</span>
              ) : null}
            </span>
          )}
          {syncSummary.failed > 0 ? (
            <button type="button" className="st-note-toggle" onClick={() => setShowFailedList((v) => !v)}>
              查看失敗清單<span className="st-note-caret">{showFailedList ? ' ▲' : ' ▼'}</span>
            </button>
          ) : null}
          {showFailedList && syncSummary.failedItems.length > 0 ? (
            <ul className="st-failed-list">
              {syncSummary.failedItems.map((f) => (
                <li key={f.stockId}>
                  {f.stockId}：{f.lastError}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* ---------- condition area ---------- */}
      <div className="st-condition">
        <div className="st-strategy-head">
          <div className="st-section-label">策略</div>
          {/* 策略設定：隱藏與排序 — only once the catalogue is in (nothing to configure
              before that). Secondary buttons: 開始掃描 stays the page's only primary one. */}
          {catalogStatus === 'success' ? (
            <div className="st-strategy-head-actions">
              {settingsMode ? (
                <button type="button" className="sl-btn" disabled={!anyStrategyHidden} onClick={unhideAllStrategies}>
                  全部解除隱藏
                </button>
              ) : null}
              <button type="button" className="sl-btn" onClick={() => setSettingsMode((on) => !on)}>
                {settingsMode ? '完成' : '設定'}
              </button>
            </div>
          ) : null}
        </div>
        {catalogStatus === 'loading' ? (
          <div className="st-strategy-cards-loading">載入策略清單中…</div>
        ) : catalogStatus === 'error' ? (
          <div className="st-inline-error">策略清單載入失敗，請重新整理頁面</div>
        ) : settingsMode ? (
          <StrategyCardSettingsList
            items={orderedCatalog.map((s) => ({ code: s.code, name: s.name, hidden: hiddenStrategyCodes.has(s.code) }))}
            onMove={moveStrategyCard}
            onToggleHidden={toggleStrategyHidden}
          />
        ) : visibleCatalog.length === 0 ? (
          <div className="st-strategy-cards-empty">所有策略都已隱藏，請按「設定」解除隱藏</div>
        ) : (
          <div className="st-strategy-cards">
            {visibleCatalog.map((strategy) => {
              const selected = checkedStrategyCodes.includes(strategy.code)
              const paramsDriven = isParamsDriven(strategy)
              // Shared by BOTH card shapes — `params`/`paramGroups` decide what to render
              // independently of whether this card also has `presets`
              // (specs/frontend/strategy.md「params 同樣與卡片形狀無關」). Today only
              // RISING_SUPPORT (`confirmBars`) uses this from the presets-driven branch.
              const values = paramInputs[strategy.code] ?? {}
              const multiValues = multiSelectInputs[strategy.code] ?? {}

              const renderParamRow = (param: StrategyParam) => {
                const groupOn = isGroupOn(strategy, groupEnabled, param)
                const disabled = !selected || !groupOn

                // 複選參數（type: "multiSelect"）— one checkbox per `options` entry,
                // decided purely by `param.type`, never by `param.code`/`strategy.code`
                // (specs/frontend/strategy.md「複選參數」).
                if (param.type === 'multiSelect') {
                  const options = param.options ?? []
                  const selectedCodes = multiValues[param.code] ?? (Array.isArray(param.default) ? param.default : [])
                  const invalid = selected && groupOn && selectedCodes.length < (param.minSelected ?? 0)
                  return (
                    <div key={param.code} className="st-param-block">
                      <div className="st-multiselect-row">
                        <span className="st-param-label">{param.name}</span>
                        {options.map((option) => (
                          <label key={option.code} className="st-multiselect-option">
                            <input
                              type="checkbox"
                              disabled={disabled}
                              checked={selectedCodes.includes(option.code)}
                              onChange={() => toggleMultiSelectOption(strategy.code, param, option.code)}
                            />
                            {option.name}
                          </label>
                        ))}
                      </div>
                      {invalid ? <div className="st-inline-error">{paramErrorMessage(param)}</div> : null}
                    </div>
                  )
                }

                const value = values[param.code] ?? ''
                const invalid = selected && groupOn && isParamInputInvalid(value, param)
                return (
                  <div key={param.code} className="st-param-block">
                    <div className="st-param-input-row">
                      <label htmlFor={`st-param-${strategy.code}-${param.code}`} className="st-param-label">
                        {param.name}
                      </label>
                      <input
                        id={`st-param-${strategy.code}-${param.code}`}
                        type="number"
                        className="st-param-input"
                        disabled={disabled}
                        min={param.min}
                        max={param.max}
                        step={param.step}
                        value={value}
                        onChange={(e) => changeParamInput(strategy.code, param.code, e.target.value)}
                      />
                      {/* `unit` empty string (今為 KDJ 黃金交叉的 jThreshold) draws no
                          suffix box at all — not an empty one — per specs/frontend/
                          strategy.md「無後綴（unit 為空字串，不畫空白後綴框）」. */}
                      {param.unit ? <span className="st-param-suffix">{param.unit}</span> : null}
                    </div>
                    {param.unit === '日' ? <p className="st-param-hint">回看的交易日數，不含週末與休市日</p> : null}
                    {invalid ? <div className="st-inline-error">{paramErrorMessage(param)}</div> : null}
                  </div>
                )
              }

              if (paramsDriven) {
                const groups = strategy.paramGroups ?? []
                const params = strategy.params ?? []
                const ungrouped = params.filter((p) => !p.group)
                // 「窗口只有當天」hint applies to the one ungrouped day-count param, paired
                // with the one ungrouped amount param — e.g. 累積上漲's 天數/漲幅門檻,
                // 反彈's 下跌天數/跌幅門檻. Purely derived from this strategy's own
                // `params`, never from `code`. multiSelect params (e.g. 法人) never
                // participate — they have neither a day-count `unit` nor an amount to hint
                // about, and only ever appear alongside numeric params on the institutional
                // cards, which aren't in `ONE_DAY_WINDOW_HINT` anyway.
                const numericUngrouped = ungrouped.filter((p): p is StrategyNumberParam => p.type !== 'multiSelect')
                const dayParam = numericUngrouped.find((p) => p.unit === '日')
                const amountParam = numericUngrouped.find((p) => p !== dayParam)
                const dayValue = dayParam ? (values[dayParam.code] ?? '') : ''
                const amountValue = amountParam ? (values[amountParam.code] ?? '') : ''
                const dayInvalid = !!dayParam && selected && isParamInputInvalid(dayValue, dayParam)
                const amountInvalid = !!amountParam && selected && isParamInputInvalid(amountValue, amountParam)
                const oneDayHintText = dayParam && ONE_DAY_WINDOW_HINT[dayParam.code]
                const showOneDayHint =
                  selected &&
                  !!dayParam &&
                  !!amountParam &&
                  !dayInvalid &&
                  !amountInvalid &&
                  Number(dayValue) === 1 &&
                  Number(amountValue) > 0 &&
                  !!oneDayHintText

                // 「參數間的大小限制（lessThan）」— card-level message (not per-field), only
                // once this card is selected. `null` while the relationship holds or either
                // side is itself out of range (range error takes priority, shown per-field
                // by `renderParamRow` above).
                const lessThanMessage = selected ? lessThanViolationMessage(strategy, values) : null

                return (
                  <div
                    key={strategy.code}
                    className={`st-strategy-card${selected ? ' st-strategy-card-selected' : ''}`}
                  >
                    <label className="st-strategy-card-head">
                      <input type="checkbox" checked={selected} onChange={() => toggleStrategy(strategy.code)} />
                      <span className="st-strategy-name">{strategy.name}</span>
                    </label>
                    {ungrouped.map(renderParamRow)}
                    {groups.map((group) => {
                      const groupOn = groupEnabled[strategy.code]?.[group.code] ?? group.default
                      return (
                        <div key={group.code} className="st-param-group">
                          <label className="st-group-checkbox">
                            <input
                              type="checkbox"
                              disabled={!selected}
                              checked={groupOn}
                              onChange={() => toggleGroup(strategy, group.code)}
                            />
                            <span className="st-group-label">{group.name}</span>
                          </label>
                          {params.filter((p) => p.group === group.code).map(renderParamRow)}
                        </div>
                      )
                    })}
                    {showOneDayHint ? <div className="st-days-one-hint">{oneDayHintText}</div> : null}
                    {lessThanMessage ? <div className="st-inline-error">{lessThanMessage}</div> : null}
                    {paramServerError?.code === strategy.code ? (
                      <div className="st-inline-error">{paramServerError.message}</div>
                    ) : null}
                    <p className="st-strategy-desc">{strategy.description}</p>
                    {offParamGroups(strategy, groupEnabled).map((group) => (
                      <p key={group.code} className="st-group-off-note">
                        已取消「{group.name}」，本次不套用該條件
                      </p>
                    ))}
                  </div>
                )
              }

              const preset = selectedPresets[strategy.code] ?? 'STANDARD'
              const presetMeta = strategy.presets.find((p) => p.code === preset)
              const riseValue = risePercentInputs[strategy.code] ?? ''
              const riseInvalid = selected && isRisePercentInputInvalid(riseValue, SENSITIVITY_RISE_PERCENT_RANGE)
              return (
                <div
                  key={strategy.code}
                  className={`st-strategy-card${selected ? ' st-strategy-card-selected' : ''}`}
                >
                  <label className="st-strategy-card-head">
                    <input type="checkbox" checked={selected} onChange={() => toggleStrategy(strategy.code)} />
                    <span className="st-strategy-name">{strategy.name}</span>
                  </label>
                  <select
                    className="sl-select"
                    disabled={!selected}
                    value={preset}
                    onChange={(e) => changePreset(strategy.code, e.target.value as PresetCode)}
                  >
                    {strategy.presets.map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <div className="st-rise-input-row">
                    <label htmlFor={`st-rise-${strategy.code}`} className="st-rise-label">
                      漲幅門檻
                    </label>
                    <input
                      id={`st-rise-${strategy.code}`}
                      type="number"
                      className="st-rise-input"
                      disabled={!selected}
                      min={SENSITIVITY_RISE_PERCENT_RANGE.min}
                      max={SENSITIVITY_RISE_PERCENT_RANGE.max}
                      step="0.1"
                      value={riseValue}
                      onChange={(e) => changeRisePercentInput(strategy.code, e.target.value)}
                    />
                    <span className="st-rise-suffix">%</span>
                  </div>
                  {riseInvalid || invalidRisePercentStrategy === strategy.code ? (
                    <div className="st-inline-error">
                      漲幅門檻需介於 {SENSITIVITY_RISE_PERCENT_RANGE.min} ~ {SENSITIVITY_RISE_PERCENT_RANGE.max}
                    </div>
                  ) : null}
                  {/* presets 非空的卡片同樣可能帶未分組的 `params`（目前只有上漲支撐的
                      confirmBars）——畫法與 params 驅動的卡片共用同一個 `renderParamRow`，
                      完全不分策略、不判斷「有沒有 presets」（specs/frontend/strategy.md
                      「params 同樣與卡片形狀無關」）。底底高／箱型突破的 `params` 為空陣列，
                      這裡自然不多畫任何輸入。 */}
                  {(strategy.params ?? []).filter((p) => !p.group).map(renderParamRow)}
                  {/* 目前只有箱型突破的 volume 群組會落在這裡（presets 非空的卡片）——畫法
                      完全不分策略，依 paramGroups 逐筆畫出即可（specs/frontend/strategy.md
                      「選用參數群組...與卡片形狀無關」）。這一節的群組目前恆不轄任何
                      `params`（見「一個群組可以不轄任何 params」），因此只畫勾選框本身，
                      不需要另外畫一條「有輸入」的路徑。 */}
                  {(strategy.paramGroups ?? []).map((group) => {
                    const groupOn = groupEnabled[strategy.code]?.[group.code] ?? group.default
                    return (
                      <div key={group.code} className="st-param-group">
                        <label className="st-group-checkbox">
                          <input
                            type="checkbox"
                            disabled={!selected}
                            checked={groupOn}
                            onChange={() => toggleGroup(strategy, group.code)}
                          />
                          <span className="st-group-label">{group.name}</span>
                        </label>
                      </div>
                    )
                  })}
                  {paramServerError?.code === strategy.code ? (
                    <div className="st-inline-error">{paramServerError.message}</div>
                  ) : null}
                  <p className="st-strategy-desc">{presetMeta?.description}</p>
                  {offParamGroups(strategy, groupEnabled).map((group) => (
                    <p key={group.code} className="st-group-off-note">
                      已取消「{group.name}」，本次不套用該條件
                    </p>
                  ))}
                </div>
              )
            })}
          </div>
        )}

        <div className="st-section-label">股票範圍</div>
        <div className="st-scope">
          <label className="st-radio">
            <input type="radio" name="st-scope" checked={scope === 'ALL'} onChange={() => setScope('ALL')} />
            全市場
          </label>
          <label className="st-radio">
            <input
              type="radio"
              name="st-scope"
              checked={scope === 'SELECTED'}
              onChange={() => setScope('SELECTED')}
            />
            指定股票
          </label>
          <label className="st-radio">
            <input type="radio" name="st-scope" checked={scope === 'MONTHLY'} onChange={() => setScope('MONTHLY')} />
            月統計
          </label>
        </div>
        {scope === 'SELECTED' ? (
          <div className="st-stock-picker">
            {selectedStocks.length > 0 ? (
              <div className="st-stock-tags">
                {selectedStocks.map((s) => (
                  <span key={s.stockId} className="st-stock-tag">
                    {s.stockId} {s.stockName}
                    <button type="button" onClick={() => removeStock(s.stockId)} aria-label={`移除 ${s.stockId}`}>
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <input
              type="text"
              className="st-stock-search"
              placeholder="輸入代號或名稱搜尋加入"
              value={stockSearch}
              disabled={selectedStocks.length >= STOCK_ID_CAP}
              onChange={(e) => setStockSearch(e.target.value)}
            />
            {selectedStocks.length >= STOCK_ID_CAP ? <div className="st-inline-hint">最多 200 檔</div> : null}
            {stockSuggestions.length > 0 && stockSearch ? (
              <div className="st-suggestions">
                {stockSuggestions.map((s) => (
                  <div key={s.stockId} className="st-suggestion-item" onClick={() => addStock(s)}>
                    {s.stockId} {s.stockName}
                  </div>
                ))}
              </div>
            ) : null}
            {unknownIds && unknownIds.length > 0 ? (
              <div className="st-inline-error">以下代號不存在：{unknownIds.join('、')}，請移除後重新掃描</div>
            ) : null}
          </div>
        ) : null}

        {scope === 'MONTHLY' ? (
          // 月統計不選區間：整個區間列（兩個週選擇、三個快捷鈕、「實際區間」）不畫，原位置只留這一行。
          // 起、迄週仍在 `weekRange` 裡，切回其他範圍時原樣回來。
          <div className="st-range-hint st-month-hint">
            統計月份：{monthlyRevenueMonths(today()).map((m) => m.text).join('、')}
          </div>
        ) : (
          <>
          <div className="st-section-label">區間</div>
          <div className="st-date-range">
            <WeekSelector
              ariaLabel="起始週"
              monday={parseIsoDate(weekRange.startMonday)}
              onPrev={() => shiftWeek('start', -1)}
              onNext={() => shiftWeek('start', 1)}
            />
            <span className="st-date-sep">至</span>
            <WeekSelector
              ariaLabel="結束週"
              monday={parseIsoDate(weekRange.endMonday)}
              onPrev={() => shiftWeek('end', -1)}
              onNext={() => shiftWeek('end', 1)}
              nextDisabled={weekRange.endMonday >= currentWeekMonday}
            />
            <button
              type="button"
              className={`st-shortcut${activeShortcut === '1m' ? ' st-shortcut-active' : ''}`}
              onClick={() => applyShortcut('1m')}
            >
              近一個月
            </button>
            <button
              type="button"
              className={`st-shortcut${activeShortcut === '3m' ? ' st-shortcut-active' : ''}`}
              onClick={() => applyShortcut('3m')}
            >
              近三個月
            </button>
            <button
              type="button"
              className={`st-shortcut${activeShortcut === '6m' ? ' st-shortcut-active' : ''}`}
              onClick={() => applyShortcut('6m')}
            >
              近半年
            </button>
          </div>
          <div className="st-range-hint">
            實際區間 {scanStartDate} ~ {scanEndDate}
          </div>
          {dateInvalid || dateRangeServerError ? <div className="st-inline-error">起始週不可晚於結束週</div> : null}

          </>
        )}

        <div className="st-scan-row">
          <button type="button" className="sl-btn sl-btn-primary" disabled={!canScan} onClick={handleScanClick}>
            {scanStatus === 'scanning' ? '掃描中…' : '開始掃描'}
          </button>
          {/* 本頁沒有「回測」按鈕：掃描成功且命中至少一檔時自動送出回測，這裡只呈現其狀態。
              自動回測進行中（非重試）— 沒有訊息、沒有按鈕，只有這行次要文字色的提示，
              「開始掃描」本身仍可按（未 disabled）。 */}
          {backtestStatus === 'running' && !isRetryingBacktest ? <span className="st-backtest-hint">回測中…</span> : null}
          {/* 自動回測失敗，或「重試回測」進行中 — 錯誤訊息保留至重試有結果為止，其右緊接
              「重試回測」按鈕；重試進行中按鈕 disabled 並顯示「回測中…」。 */}
          {backtestStatus === 'error' || (backtestStatus === 'running' && isRetryingBacktest) ? (
            <>
              <span className="st-inline-error">{backtestErrorMessage}</span>
              <button type="button" className="sl-btn" disabled={backtestStatus === 'running'} onClick={handleRetryBacktest}>
                {backtestStatus === 'running' ? '回測中…' : '重試回測'}
              </button>
            </>
          ) : null}
          {monthlyRunning && monthlyRows ? (
            <>
              <span className="st-backtest-hint">
                統計中 {monthlyRows.filter((row) => row.status === 'done' || row.status === 'failed').length}／{monthlyRows.length}
              </span>
              <button type="button" className="sl-btn" onClick={stopMonthly}>
                停止統計
              </button>
            </>
          ) : null}
          {noStrategySelected ? <span className="st-inline-hint">請至少勾選一個策略</span> : null}
          {!noStrategySelected && noStockSelected ? (
            <span className="st-inline-hint">請至少選擇一檔股票</span>
          ) : null}
        </div>
      </div>

      {/* ---------- results area ---------- */}
      <div className="st-results">
        {monthlyRows ? (
          renderMonthlyTable(monthlyRows)
        ) : scanStatus === 'error' ? (
          <div className="st-results-error">
            <p>{scanErrorMessage}</p>
            <button type="button" className="sl-btn sl-btn-primary" onClick={handleRetry}>
              重試
            </button>
          </div>
        ) : !scanResult && scanStatus !== 'scanning' ? (
          <div className="st-results-placeholder">
            <p>選擇策略與區間後開始掃描</p>
          </div>
        ) : !scanResult ? (
          <div className="st-results-placeholder">
            <p>掃描中…</p>
          </div>
        ) : (
          <div className={scanStatus === 'scanning' ? 'st-results-list st-results-dimmed' : 'st-results-list'}>
            {renderMergedTable()}
          </div>
        )}
      </div>
    </div>
  )
}
