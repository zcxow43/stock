package com.stock.service.pattern;

import com.stock.domain.StockDailyPrice;
import com.stock.dto.ParamDto;
import com.stock.dto.PresetDto;
import com.stock.dto.StrategyResultDto;
import com.stock.dto.StrategySelectionDto;
import com.stock.dto.SurgeBaseBreakoutDetailDto;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.util.Collections;
import java.util.List;

/**
 * SURGE_BASE_BREAKOUT — specs/backend/strategy-scan.md, "急漲整理突破". On closes only, trading day D
 * is a hit when
 * <ol>
 *   <li>D closes above P, the highest close of the 15 trading days before D (the latest one on a tie);</li>
 *   <li>3 to 14 trading days lie strictly between P and D;</li>
 *   <li>P is at least {@code risePercent}% above the lowest close of the 10 trading days before P;</li>
 *   <li>the lowest close between P and D gives back at most {@code retracePercent}% of that rise;</li>
 *   <li>D's MA5 > MA20 > MA60 and D's MA20 is above the MA20 five trading days earlier.</li>
 * </ol>
 */
@Component
@Order(14)
public class SurgeBaseBreakoutDetector implements PatternDetector {

    public static final String CODE = "SURGE_BASE_BREAKOUT";

    private static final BigDecimal RISE_PERCENT_DEFAULT = new BigDecimal("15");
    private static final BigDecimal RISE_PERCENT_MAX = new BigDecimal("50");
    private static final BigDecimal RETRACE_PERCENT_DEFAULT = new BigDecimal("67");
    private static final BigDecimal RETRACE_PERCENT_MAX = new BigDecimal("100");
    private static final BigDecimal PERCENT_STEP = new BigDecimal("0.1");

    private static final int PRIOR_HIGH_WINDOW = 15;
    private static final int MIN_CONSOLIDATION_DAYS = 3;
    private static final int BASE_WINDOW = 10;
    private static final int MA20_RISE_GAP = 5;
    private static final int MA_SHORT = 5;
    private static final int MA_MID = 20;
    private static final int MA_LONG = 60;

    private static final BigDecimal HUNDRED = BigDecimal.valueOf(100);
    private static final int DETAIL_SCALE = 2;

    @Override
    public String getCode() {
        return CODE;
    }

    @Override
    public String getName() {
        return "急漲整理突破";
    }

    @Override
    public boolean usesPresets() {
        return false;
    }

    @Override
    public boolean supportsPreset(String presetCode) {
        return false;
    }

    @Override
    public List<PresetDto> getPresets() {
        return Collections.emptyList();
    }

    @Override
    public String getDescription() {
        return "前高較其前 10 個交易日最低收盤漲幅達門檻，其後整理 3～14 個交易日、回檔未超過上限，當日收盤高於前高且 MA5 > MA20 > MA60、MA20 上升";
    }

    @Override
    public BigDecimal getRisePercentMax() {
        return RISE_PERCENT_MAX;
    }

    @Override
    public boolean acceptsRetracePercent() {
        return true;
    }

    @Override
    public List<ParamDto> getParams() {
        return List.of(
                new ParamDto("risePercent", "漲幅門檻", "%", RISE_PERCENT_DEFAULT, BigDecimal.ZERO,
                        RISE_PERCENT_MAX, PERCENT_STEP),
                new ParamDto("retracePercent", "回檔上限", "%", RETRACE_PERCENT_DEFAULT, BigDecimal.ZERO,
                        RETRACE_PERCENT_MAX, PERCENT_STEP));
    }

    private static BigDecimal resolveRisePercent(StrategySelectionDto selection) {
        return selection.getRisePercent() != null ? selection.getRisePercent() : RISE_PERCENT_DEFAULT;
    }

    private static BigDecimal resolveRetracePercent(StrategySelectionDto selection) {
        return selection.getRetracePercent() != null ? selection.getRetracePercent() : RETRACE_PERCENT_DEFAULT;
    }

    @Override
    public int requiredLookbackTradingDays(StrategySelectionDto selection) {
        return MA_LONG - 1;
    }

    @Override
    public int requiredConfirmTradingDaysAfterEndDate(StrategySelectionDto selection) {
        // buyDate is the trading day after D — see specs/backend/strategy-scan.md, "進場日（buyDate）".
        return 1;
    }

    @Override
    public PatternDetectionOutcome detect(List<StockDailyPrice> bars, LocalDate startDate, LocalDate endDate,
                                           StrategySelectionDto selection) {
        BigDecimal risePercent = resolveRisePercent(selection);
        BigDecimal retracePercent = resolveRetracePercent(selection);
        boolean anyJudged = false;
        boolean anyUnresolvedMatch = false;

        for (int i = MA_LONG - 1; i < bars.size(); i++) {
            LocalDate tradeDate = bars.get(i).getTradeDate();
            if (tradeDate.isBefore(startDate)) {
                continue;
            }
            if (tradeDate.isAfter(endDate)) {
                break;
            }
            anyJudged = true;

            SurgeBaseBreakoutDetailDto detail = judge(bars, i, risePercent, retracePercent);
            if (detail == null) {
                continue;
            }
            LocalDate buyDate = nextTradingDate(bars, i);
            if (buyDate == null) {
                anyUnresolvedMatch = true;
                continue;
            }
            // The first hit in the range is the one reported (spec: 收斂).
            return PatternDetectionOutcome.hit(tradeDate, buyDate, detail);
        }

        if (!anyJudged) {
            return PatternDetectionOutcome.insufficientData();
        }
        return PatternDetectionOutcome.noMatch(anyUnresolvedMatch);
    }

    /** The hit's detail when day {@code d} satisfies all five conditions, otherwise {@code null}. */
    private static SurgeBaseBreakoutDetailDto judge(List<StockDailyPrice> bars, int d, BigDecimal risePercent,
                                                     BigDecimal retracePercent) {
        // 1. prior high P: highest close of the 15 days before D, the latest one on a tie.
        int p = d - 1;
        for (int k = d - 2; k >= d - PRIOR_HIGH_WINDOW; k--) {
            if (close(bars, k).compareTo(close(bars, p)) > 0) {
                p = k;
            }
        }
        BigDecimal dClose = close(bars, d);
        BigDecimal high = close(bars, p);
        // 2. the 15-day window itself caps the days in between at 14.
        int consolidationDays = d - p - 1;
        if (dClose.compareTo(high) <= 0 || consolidationDays < MIN_CONSOLIDATION_DAYS) {
            return null;
        }

        // 3. surge into P. A zero base (abnormal zero-price row) has no defined rise, and without a
        // positive rise there is nothing for the retrace to be a share of.
        BigDecimal base = lowestClose(bars, p - BASE_WINDOW, p);
        BigDecimal rise = high.subtract(base);
        if (base.signum() <= 0 || rise.signum() <= 0
                || rise.multiply(HUNDRED).compareTo(risePercent.multiply(base)) < 0) {
            return null;
        }

        // 4. support held.
        BigDecimal low = lowestClose(bars, p + 1, d);
        BigDecimal retrace = high.subtract(low);
        if (retrace.multiply(HUNDRED).compareTo(retracePercent.multiply(rise)) > 0) {
            return null;
        }

        // 5. moving averages.
        BigDecimal ma5 = MovingAverage.simple(bars, d, MA_SHORT);
        BigDecimal ma20 = MovingAverage.simple(bars, d, MA_MID);
        BigDecimal ma60 = MovingAverage.simple(bars, d, MA_LONG);
        BigDecimal ma20Before = MovingAverage.simple(bars, d - MA20_RISE_GAP, MA_MID);
        if (ma5.compareTo(ma20) <= 0 || ma20.compareTo(ma60) <= 0 || ma20.compareTo(ma20Before) <= 0) {
            return null;
        }

        return new SurgeBaseBreakoutDetailDto(scale(dClose), bars.get(p).getTradeDate(), scale(high), scale(base),
                scale(low), consolidationDays, percentOf(rise, base), percentOf(retrace, rise), scale(ma5),
                scale(ma20), scale(ma60), scale(ma20Before));
    }

    private static BigDecimal close(List<StockDailyPrice> bars, int index) {
        return bars.get(index).getClosePrice();
    }

    /** Lowest close in {@code [from, to)}. */
    private static BigDecimal lowestClose(List<StockDailyPrice> bars, int from, int to) {
        BigDecimal lowest = close(bars, from);
        for (int k = from + 1; k < to; k++) {
            lowest = lowest.min(close(bars, k));
        }
        return lowest;
    }

    /** {@code part / whole * 100} — detail only, never used for the judgment. */
    private static BigDecimal percentOf(BigDecimal part, BigDecimal whole) {
        return part.multiply(HUNDRED).divide(whole, DETAIL_SCALE, RoundingMode.HALF_UP);
    }

    private static BigDecimal scale(BigDecimal value) {
        return value.setScale(DETAIL_SCALE, RoundingMode.HALF_UP);
    }

    @Override
    public void populateResultParams(StrategySelectionDto selection, StrategyResultDto result) {
        result.setRisePercent(resolveRisePercent(selection));
        result.setRetracePercent(resolveRetracePercent(selection));
    }
}
