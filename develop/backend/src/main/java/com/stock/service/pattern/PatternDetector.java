package com.stock.service.pattern;

import com.stock.domain.StockDailyPrice;
import com.stock.dto.ParamDto;
import com.stock.dto.ParamGroupDto;
import com.stock.dto.PresetDto;
import com.stock.dto.StrategyResultDto;
import com.stock.dto.StrategySelectionDto;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.util.Collections;
import java.util.List;

/**
 * One pattern (BOX_BREAKOUT / HIGHER_LOWS / RISING_SUPPORT / REBOUND / CUMULATIVE_RISE). Each
 * implementation owns its own STRICT/STANDARD/LOOSE parameter table and the catalogue description
 * text for each preset — see specs/backend/strategy-scan.md, "型態定義". Presets change thresholds
 * only, never the algorithm.
 *
 * <p>{@link #detect} and {@link #requiredLookbackTradingDays} take the whole request-side
 * {@link StrategySelectionDto} as a single parameter object, rather than a growing list of
 * individually-overridable arguments — REBOUND alone needs five independent inputs
 * (requireRise/dropDays/dropPercent/riseDays/risePercent), so a per-field overload per detector
 * would sprawl. Each implementation simply reads whichever of the selection's fields are relevant
 * to it.
 */
public interface PatternDetector {

    BigDecimal PERCENT_DIVISOR = BigDecimal.valueOf(100);
    int RATIO_SCALE = 10;

    /** Wire code, e.g. "BOX_BREAKOUT". */
    String getCode();

    /** Human-readable name for the catalogue, e.g. "箱型突破". */
    String getName();

    /** Whether presetCode names one of this detector's three sensitivity presets. */
    boolean supportsPreset(String presetCode);

    /** The three presets (code/name/description) for GET /api/strategies. */
    List<PresetDto> getPresets();

    /**
     * Whether this detector is selected via one of three sensitivity presets (STRICT/STANDARD/
     * LOOSE) — true for BOX_BREAKOUT/HIGHER_LOWS/RISING_SUPPORT. False for detectors that instead
     * take fully-specified numeric parameters directly (CUMULATIVE_RISE's `days`/`risePercent`,
     * REBOUND's `requireRise`/`dropDays`/`dropPercent`/`riseDays`/`risePercent`) — see
     * specs/backend/strategy-scan.md, "presets 與 params 的關係". Drives whether a scan request for
     * this strategy must carry `preset` (true) or must not carry `preset` at all (false).
     */
    default boolean usesPresets() {
        return true;
    }

    /**
     * Strategy-level description shown on the catalogue card for detectors where
     * {@link #usesPresets()} is false (there is no per-preset description to fall back on) — see
     * specs/backend/strategy-scan.md, "presets 與 params 的關係". Null for preset-driven detectors.
     */
    default String getDescription() {
        return null;
    }

    /**
     * The directly-typable parameters (code/name/unit/default/min/max/step/group) shown on the
     * catalogue card for detectors where {@link #usesPresets()} is false. Empty for preset-driven
     * detectors.
     */
    default List<ParamDto> getParams() {
        return Collections.emptyList();
    }

    /**
     * Optional, whole-group-togglable subsets of {@link #getParams()} (currently only REBOUND's
     * "rise" group) — see specs/backend/strategy-scan.md, "選用參數群組". Null (omitted on the wire,
     * per {@link com.stock.dto.StrategyDto}'s {@code @JsonInclude(NON_NULL)}) for every other
     * detector — unlike {@link #getPresets()}, an empty `paramGroups` is not itself meaningful, so
     * there is no reason to send `"paramGroups": []` for strategies that never have any.
     */
    default List<ParamGroupDto> getParamGroups() {
        return null;
    }

    /**
     * Whether this detector accepts the request's `days` field — true only for CUMULATIVE_RISE.
     * Distinct from {@link #usesPresets()}==false: REBOUND is also preset-less but does not accept
     * `days` (it has its own `dropDays`/`riseDays` instead) — see specs/backend/strategy-scan.md,
     * "对 REBOUND 帶了 days → 400 DAYS_NOT_APPLICABLE".
     */
    default boolean acceptsDaysField() {
        return false;
    }

    /**
     * Inclusive lower/upper bounds and default for the `days` parameter, and the value actually
     * used when a scan omits `days` — meaningful only when {@link #acceptsDaysField()} is true.
     * Exposed here (rather than referenced as constants on the concrete class) so the generic scan
     * pipeline (StrategyScanService) can validate/default `days` without depending on which
     * concrete detector it is talking to.
     */
    default int getDaysMin() {
        return 0;
    }

    default int getDaysMax() {
        return 0;
    }

    default int getDaysDefault() {
        return 0;
    }

    /**
     * Whether this detector accepts REBOUND's own params (`requireRise`/`dropDays`/`dropPercent`/
     * `riseDays`) — true only for REBOUND. Every other strategy must reject them with
     * PARAM_NOT_APPLICABLE — see specs/backend/strategy-scan.md, "反彈改為跌段＋選用漲段的雙段參數、移除靈敏度".
     */
    default boolean acceptsReboundParams() {
        return false;
    }

    /**
     * Inclusive upper bound for the request's `risePercent` override (the lower bound is always 0
     * for every strategy) — see specs/backend/strategy-scan.md, "risePercent 的上限逐型態認定，不是全系統一個值".
     * Defaults to {@code 50} (REBOUND/CUMULATIVE_RISE, which measure a cumulative move across many
     * trading days). BOX_BREAKOUT/HIGHER_LOWS/RISING_SUPPORT override this to {@code 20}: what
     * `risePercent` measures for them — a breakout's excess over the box top, one swing low's rise
     * over the previous, or (for RISING_SUPPORT) a *single day's* gain — cannot meaningfully exceed
     * that without the request being structurally unable to ever match (Taiwan's daily price-limit
     * alone caps a single day's move at 10%).
     */
    default BigDecimal getRisePercentMax() {
        return new BigDecimal("50");
    }

    /**
     * Whether this detector accepts the request's `risePercent` override — true for every price
     * pattern (BOX_BREAKOUT/HIGHER_LOWS/RISING_SUPPORT/REBOUND/CUMULATIVE_RISE). The three
     * institutional patterns (see {@link InstitutionalPatternDetector}) override this to {@code
     * false}: they judge buy/sell shares and volume, never a price rise, so a `risePercent` sent to
     * them is rejected with PARAM_NOT_APPLICABLE rather than silently ignored — see
     * specs/backend/strategy-scan.md, "對三個法人籌碼型態帶了 risePercent".
     */
    default boolean acceptsRisePercent() {
        return true;
    }

    /** Whether this detector accepts the request's `investors` field — true only for the three
     *  institutional patterns. */
    default boolean acceptsInvestors() {
        return false;
    }

    /** Whether this detector accepts the request's `windowDays` field — true only for
     *  INSTITUTIONAL_NET_RATIO and INSTITUTIONAL_STRENGTH_RANK. */
    default boolean acceptsWindowDays() {
        return false;
    }

    /** Whether this detector accepts the request's `ratioPercent` field — true only for
     *  INSTITUTIONAL_NET_RATIO. */
    default boolean acceptsRatioPercent() {
        return false;
    }

    /** Whether this detector accepts the request's `buyDays` field — true only for
     *  INSTITUTIONAL_CONSECUTIVE_BUY. */
    default boolean acceptsBuyDays() {
        return false;
    }

    /** Whether this detector accepts the request's `topN` field — true only for
     *  INSTITUTIONAL_STRENGTH_RANK. */
    default boolean acceptsTopN() {
        return false;
    }

    /** Whether this detector accepts the request's `fastPeriod` field — true only for
     *  MACD_GOLDEN_CROSS. */
    default boolean acceptsFastPeriod() {
        return false;
    }

    /** Whether this detector accepts the request's `slowPeriod` field — true only for
     *  MACD_GOLDEN_CROSS. */
    default boolean acceptsSlowPeriod() {
        return false;
    }

    /** Whether this detector accepts the request's `jThreshold` field — true only for
     *  KDJ_GOLDEN_CROSS. */
    default boolean acceptsJThreshold() {
        return false;
    }

    /** Whether this detector accepts the request's `increasePercent` field — true only for
     *  VOLUME_SURGE. */
    default boolean acceptsIncreasePercent() {
        return false;
    }

    /** Inclusive bounds/default for `increasePercent` — meaningful only when
     *  {@link #acceptsIncreasePercent()} is true; see specs/backend/strategy-scan.md, "量多". */
    default BigDecimal getIncreasePercentMin() {
        return BigDecimal.ZERO;
    }

    default BigDecimal getIncreasePercentMax() {
        return BigDecimal.ZERO;
    }

    default BigDecimal getIncreasePercentDefault() {
        return BigDecimal.ZERO;
    }

    /** Whether this detector accepts the request's `retracePercent` field — true only for
     *  HOLD_THEN_RISE. */
    default boolean acceptsRetracePercent() {
        return false;
    }

    /**
     * The selectable codes of the request's `contexts` multiSelect, in canonical order — empty (the
     * default) for every detector that does not accept `contexts`, non-empty only for
     * HOLD_THEN_RISE. Same double role as {@link #getMaPeriodCodes()}.
     */
    default List<String> getContextCodes() {
        return Collections.emptyList();
    }

    /** Whether this detector accepts the request's `contexts` field — true only for HOLD_THEN_RISE. */
    default boolean acceptsContexts() {
        return !getContextCodes().isEmpty();
    }

    /** Whether this detector accepts the request's `squeezeDays` and `squeezePercent` fields — true
     *  only for MA_SQUEEZE_BREAKOUT. */
    default boolean acceptsSqueezeParams() {
        return false;
    }

    /** Inclusive bounds for `squeezeDays`/`squeezePercent` — meaningful only when
     *  {@link #acceptsSqueezeParams()} is true; see specs/backend/strategy-scan.md, "均線糾結突破". */
    default int getSqueezeDaysMin() {
        return 0;
    }

    default int getSqueezeDaysMax() {
        return 0;
    }

    default BigDecimal getSqueezePercentMin() {
        return BigDecimal.ZERO;
    }

    default BigDecimal getSqueezePercentMax() {
        return BigDecimal.ZERO;
    }

    /**
     * The selectable line codes of the request's `maPeriods` multiSelect, in canonical order —
     * empty (the default) for every detector that does not accept `maPeriods`, non-empty only for
     * MA_BREAKOUT. Doubles as the accept flag ({@link #acceptsMaPeriods()}) and as the allowed-value
     * set the generic scan validation checks against, so nothing there needs to know a strategy code.
     */
    default List<String> getMaPeriodCodes() {
        return Collections.emptyList();
    }

    /** Whether this detector accepts the request's `maPeriods` field — true only for MA_BREAKOUT. */
    default boolean acceptsMaPeriods() {
        return !getMaPeriodCodes().isEmpty();
    }

    /**
     * Whether this detector accepts the request's `requireVolume` field — true only for
     * BOX_BREAKOUT. Orthogonal to its preset: every one of the three sensitivities can be combined
     * with volume on or off, so this is not a fourth preset and never changes `volumeMultiple`
     * itself — see specs/backend/strategy-scan.md, "量能條件可整個關掉".
     */
    default boolean acceptsRequireVolume() {
        return false;
    }

    /**
     * Whether this detector accepts the request's `confirmBars` field — true only for
     * RISING_SUPPORT. Orthogonal to its preset for the same reason `requireVolume` is orthogonal to
     * BOX_BREAKOUT's — see specs/backend/strategy-scan.md, "上漲支撐的確認長度可選（confirmBars）".
     */
    default boolean acceptsConfirmBars() {
        return false;
    }

    /** Inclusive bounds/default for `confirmBars` — meaningful only when {@link #acceptsConfirmBars()}
     *  is true; see specs/backend/strategy-scan.md, "上漲支撐". */
    default int getConfirmBarsMin() {
        return 0;
    }

    default int getConfirmBarsMax() {
        return 0;
    }

    default int getConfirmBarsDefault() {
        return 0;
    }

    /** Inclusive bounds/default for `fastPeriod` — meaningful only when {@link #acceptsFastPeriod()}
     *  is true; see specs/backend/strategy-scan.md, "MACD 黃金交叉". */
    default int getFastPeriodMin() {
        return 0;
    }

    default int getFastPeriodMax() {
        return 0;
    }

    default int getFastPeriodDefault() {
        return 0;
    }

    /** Inclusive bounds/default for `slowPeriod` — meaningful only when {@link #acceptsSlowPeriod()}
     *  is true; see specs/backend/strategy-scan.md, "MACD 黃金交叉". */
    default int getSlowPeriodMin() {
        return 0;
    }

    default int getSlowPeriodMax() {
        return 0;
    }

    default int getSlowPeriodDefault() {
        return 0;
    }

    /** Inclusive bounds/default for `jThreshold` — meaningful only when {@link #acceptsJThreshold()}
     *  is true; see specs/backend/strategy-scan.md, "KDJ 黃金交叉". */
    default BigDecimal getJThresholdMin() {
        return BigDecimal.ZERO;
    }

    default BigDecimal getJThresholdMax() {
        return BigDecimal.ZERO;
    }

    default BigDecimal getJThresholdDefault() {
        return BigDecimal.ZERO;
    }

    /**
     * Trading days of history required strictly before the scan's startDate for this selection —
     * drives how far back the batched lookback pre-fetch must reach (specs/backend/strategy-scan.md,
     * "區間與資料前置需求"). REBOUND/CUMULATIVE_RISE return lookback − 1, since their own window
     * already counts D (or T) itself as one of the `lookback` bars; REBOUND additionally adds
     * `riseDays` when `requireRise` is true, since its trough may legitimately fall before
     * startDate.
     */
    int requiredLookbackTradingDays(StrategySelectionDto selection);

    /**
     * Trading days of data required strictly *after* the scan's endDate for this selection — 0 (the
     * default) when the pattern needs nothing beyond endDate. Drives whether the batched price read
     * also fetches a small window after endDate. Every pattern's `buyDate` is the next trading day
     * after its own confirmation-completion day (specs/backend/strategy-scan.md, "進場日（buyDate）"),
     * so every detector needs at least 1 trading day beyond endDate to resolve `buyDate` for a hit
     * whose confirmation-completion day lands exactly on endDate; RISING_SUPPORT needs
     * `confirmBars + 1` (its own confirmation window plus the entry day after it) — see
     * "上漲支撐的確認資料取自 endDate 之後". Takes the whole selection (not just the preset code) because
     * RISING_SUPPORT's `confirmBars` is a request-level field, orthogonal to preset.
     */
    default int requiredConfirmTradingDaysAfterEndDate(StrategySelectionDto selection) {
        return 0;
    }

    /**
     * Detects this pattern for a single stock. `bars` is one stock's full OHLCV series, ascending by
     * trade_date, containing the lookback bars strictly before startDate, every bar within
     * [startDate, endDate], and — only for patterns that declare a non-zero
     * {@link #requiredConfirmTradingDaysAfterEndDate} — up to that many trading days after endDate.
     * Adjacent list entries are adjacent *trading* days; calendar gaps from suspensions are never
     * interpolated.
     *
     * @param selection the request's per-strategy selection, already validated. Each
     *                   implementation reads whichever of its own fields it needs (preset,
     *                   risePercent override, days, or REBOUND's requireRise/dropDays/dropPercent/
     *                   riseDays) and ignores the rest.
     */
    PatternDetectionOutcome detect(List<StockDailyPrice> bars, LocalDate startDate, LocalDate endDate,
                                    StrategySelectionDto selection);

    /**
     * The next trading day's date after {@code bars.get(confirmationIndex)} — i.e. `buyDate`, per
     * specs/backend/strategy-scan.md, "進場日（buyDate）": "下一個交易日" is always the adjacent list entry,
     * never {@code date.plusDays(1)}, so a suspension gap is skipped automatically. Returns
     * {@code null} when no such trading day exists yet (the confirmation-completion day is the last
     * bar available), the caller's signal that this particular hit is unresolved and must not be
     * reported until a later scan.
     */
    default LocalDate nextTradingDate(List<StockDailyPrice> bars, int confirmationIndex) {
        int nextIndex = confirmationIndex + 1;
        return nextIndex < bars.size() ? bars.get(nextIndex).getTradeDate() : null;
    }

    /**
     * Populates the scan response's per-strategy header fields (`preset`, or `days`, or REBOUND's
     * `requireRise`/`dropDays`/`dropPercent`/`riseDays`/`risePercent`) with the values actually used
     * — defaulted when the request omitted them — see specs/backend/strategy-scan.md, "results 依
     * strategies 送入的順序回傳". Default implementation covers every preset-driven detector; only
     * {@link CumulativeRiseDetector} and {@link ReboundDetector} override it.
     */
    default void populateResultParams(StrategySelectionDto selection, StrategyResultDto result) {
        result.setPreset(selection.getPreset());
    }

    /**
     * Converts a whole-percent override (e.g. {@code 2.5} meaning 2.5%) into the ratio form
     * (e.g. {@code 0.025}) every detector's threshold math is written in, or returns the preset's
     * own ratio unchanged when no override was given. Shared here — rather than duplicated per
     * detector — because every implementation performs exactly this substitution and nothing else
     * with the override value.
     */
    default BigDecimal resolveRatio(BigDecimal risePercentOverride, BigDecimal presetRatio) {
        if (risePercentOverride == null) {
            return presetRatio;
        }
        return risePercentOverride.divide(PERCENT_DIVISOR, RATIO_SCALE, RoundingMode.HALF_UP);
    }
}
