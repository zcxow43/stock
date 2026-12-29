package com.stock.service.pattern;

import com.stock.domain.StockDailyPrice;
import com.stock.dto.HoldThenRiseDetailDto;
import com.stock.dto.ParamDto;
import com.stock.dto.ParamOptionDto;
import com.stock.dto.PresetDto;
import com.stock.dto.StrategyResultDto;
import com.stock.dto.StrategySelectionDto;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * HOLD_THEN_RISE — specs/backend/strategy-scan.md, "守穩再漲". On closes only:
 * <ol>
 *   <li>bar day B rises at least {@code risePercent}% over the previous close;</li>
 *   <li>B+1 and B+2 both close at or above the limit, which gives back at most
 *       {@code retracePercent}% of that one-day rise;</li>
 *   <li>U is the first day among B+3..B+7 closing above all of B, B+1 and B+2, with no close below
 *       the limit on the way — U is the signal day;</li>
 *   <li>the context before B (FLAT / DROP / OTHER) is one of the selected {@code contexts}.</li>
 * </ol>
 */
@Component
@Order(14)
public class HoldThenRiseDetector implements PatternDetector {

    public static final String CODE = "HOLD_THEN_RISE";

    private static final BigDecimal RISE_PERCENT_DEFAULT = new BigDecimal("5");
    private static final BigDecimal RISE_PERCENT_MAX = new BigDecimal("50");
    private static final BigDecimal RETRACE_PERCENT_DEFAULT = new BigDecimal("75");
    private static final BigDecimal RETRACE_PERCENT_MAX = new BigDecimal("100");
    private static final BigDecimal PERCENT_STEP = new BigDecimal("0.1");

    private static final String FLAT = "FLAT";
    private static final String DROP = "DROP";
    private static final String OTHER = "OTHER";
    /** Selectable contexts in canonical order (also the order of the wire arrays). */
    private static final List<String> CONTEXT_CODES = List.of(FLAT, DROP, OTHER);

    private static final int HOLD_DAYS = 2;
    private static final int MIN_CONFIRM_OFFSET = HOLD_DAYS + 1;
    private static final int MAX_CONFIRM_OFFSET = 7;
    private static final int FLAT_WINDOW = 10;
    private static final BigDecimal FLAT_MAX_PERCENT = new BigDecimal("8");
    private static final int DROP_WINDOW = 20;
    private static final BigDecimal DROP_MIN_PERCENT = new BigDecimal("7");

    private static final BigDecimal HUNDRED = BigDecimal.valueOf(100);
    private static final int DETAIL_SCALE = 2;

    @Override
    public String getCode() {
        return CODE;
    }

    @Override
    public String getName() {
        return "守穩再漲";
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
        return "單日收盤漲幅達門檻，其後 2 個交易日收盤的回檔皆未超過上限，再於 5 個交易日內首次收盤高於這三日，該日為訊號日";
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
    public List<String> getContextCodes() {
        return CONTEXT_CODES;
    }

    @Override
    public List<ParamDto> getParams() {
        return List.of(
                new ParamDto("risePercent", "漲幅門檻", "%", RISE_PERCENT_DEFAULT, BigDecimal.ZERO,
                        RISE_PERCENT_MAX, PERCENT_STEP),
                new ParamDto("retracePercent", "回檔上限", "%", RETRACE_PERCENT_DEFAULT, BigDecimal.ZERO,
                        RETRACE_PERCENT_MAX, PERCENT_STEP),
                new ParamDto("contexts", "前段走勢", "multiSelect",
                        List.of(new ParamOptionDto(FLAT, "平盤"), new ParamOptionDto(DROP, "下跌"),
                                new ParamOptionDto(OTHER, "其他")),
                        CONTEXT_CODES, 1));
    }

    private static BigDecimal resolveRisePercent(StrategySelectionDto selection) {
        return selection.getRisePercent() != null ? selection.getRisePercent() : RISE_PERCENT_DEFAULT;
    }

    private static BigDecimal resolveRetracePercent(StrategySelectionDto selection) {
        return selection.getRetracePercent() != null ? selection.getRetracePercent() : RETRACE_PERCENT_DEFAULT;
    }

    /** The selected contexts in canonical order; an omitted `contexts` means all three. */
    private static List<String> resolveContexts(StrategySelectionDto selection) {
        if (selection.getContexts() == null) {
            return CONTEXT_CODES;
        }
        List<String> selected = new ArrayList<>(CONTEXT_CODES);
        selected.retainAll(selection.getContexts());
        return selected;
    }

    @Override
    public int requiredLookbackTradingDays(StrategySelectionDto selection) {
        // A U on startDate may belong to a B 7 trading days earlier, whose context needs 20 more.
        return MAX_CONFIRM_OFFSET + DROP_WINDOW;
    }

    @Override
    public int requiredConfirmTradingDaysAfterEndDate(StrategySelectionDto selection) {
        // buyDate is the trading day after U — see specs/backend/strategy-scan.md, "進場日（buyDate）".
        return 1;
    }

    @Override
    public PatternDetectionOutcome detect(List<StockDailyPrice> bars, LocalDate startDate, LocalDate endDate,
                                           StrategySelectionDto selection) {
        BigDecimal risePercent = resolveRisePercent(selection);
        BigDecimal retracePercent = resolveRetracePercent(selection);
        List<String> contexts = resolveContexts(selection);
        boolean anyJudged = false;
        boolean anyUnresolvedMatch = false;

        // The earliest judgeable U is the one whose nearest B (U-3) has 20 closes before it.
        for (int u = DROP_WINDOW + MIN_CONFIRM_OFFSET; u < bars.size(); u++) {
            LocalDate tradeDate = bars.get(u).getTradeDate();
            if (tradeDate.isBefore(startDate)) {
                continue;
            }
            if (tradeDate.isAfter(endDate)) {
                break;
            }
            anyJudged = true;

            HoldThenRiseDetailDto detail = judge(bars, u, risePercent, retracePercent, contexts);
            if (detail == null) {
                continue;
            }
            LocalDate buyDate = nextTradingDate(bars, u);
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

    /** The detail of the latest B that confirms on day {@code u}, or {@code null} when none does. */
    private static HoldThenRiseDetailDto judge(List<StockDailyPrice> bars, int u, BigDecimal risePercent,
                                               BigDecimal retracePercent, List<String> contexts) {
        for (int b = u - MIN_CONFIRM_OFFSET; b >= Math.max(DROP_WINDOW, u - MAX_CONFIRM_OFFSET); b--) {
            BigDecimal barClose = close(bars, b);
            BigDecimal prevClose = close(bars, b - 1);
            BigDecimal rise = barClose.subtract(prevClose);
            // A zero previous close (abnormal zero-price row) has no defined rise.
            if (prevClose.signum() <= 0 || rise.signum() <= 0
                    || rise.multiply(HUNDRED).compareTo(risePercent.multiply(prevClose)) < 0) {
                continue;
            }
            BigDecimal limit = barClose.subtract(rise.multiply(retracePercent).divide(HUNDRED));
            // No close from B+1 up to U may be below the limit (U itself is above B's close).
            if (lowestClose(bars, b + 1, u).compareTo(limit) < 0) {
                continue;
            }
            BigDecimal top = highestClose(bars, b, b + MIN_CONFIRM_OFFSET);
            boolean confirmedEarlier = u > b + MIN_CONFIRM_OFFSET
                    && highestClose(bars, b + MIN_CONFIRM_OFFSET, u).compareTo(top) > 0;
            if (confirmedEarlier || close(bars, u).compareTo(top) <= 0) {
                continue;
            }
            String context = contextBefore(bars, b);
            if (!contexts.contains(context)) {
                continue;
            }
            BigDecimal lowestHold = lowestClose(bars, b + 1, b + MIN_CONFIRM_OFFSET);
            return new HoldThenRiseDetailDto(bars.get(b).getTradeDate(), scale(barClose), scale(prevClose),
                    percentOf(rise, prevClose), scale(lowestHold), percentOf(barClose.subtract(lowestHold), rise),
                    scale(close(bars, u)), context);
        }
        return null;
    }

    /** FLAT takes precedence over DROP; anything matching neither is OTHER. */
    private static String contextBefore(List<StockDailyPrice> bars, int b) {
        BigDecimal high = highestClose(bars, b - FLAT_WINDOW, b);
        BigDecimal low = lowestClose(bars, b - FLAT_WINDOW, b);
        if (high.subtract(low).multiply(HUNDRED).compareTo(FLAT_MAX_PERCENT.multiply(low)) <= 0) {
            return FLAT;
        }
        BigDecimal dropHigh = highestClose(bars, b - DROP_WINDOW, b);
        BigDecimal drop = dropHigh.subtract(close(bars, b - 1));
        return drop.multiply(HUNDRED).compareTo(DROP_MIN_PERCENT.multiply(dropHigh)) >= 0 ? DROP : OTHER;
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

    /** Highest close in {@code [from, to)}. */
    private static BigDecimal highestClose(List<StockDailyPrice> bars, int from, int to) {
        BigDecimal highest = close(bars, from);
        for (int k = from + 1; k < to; k++) {
            highest = highest.max(close(bars, k));
        }
        return highest;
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
        result.setContexts(resolveContexts(selection));
    }
}
