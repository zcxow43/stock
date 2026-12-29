package com.stock.dto;

import java.math.BigDecimal;
import java.time.LocalDate;

/**
 * `detail` of one HOLD_THEN_RISE hit — see specs/backend/strategy-scan.md, "守穩再漲". Prices and
 * percentages carry two decimals and are reference figures only; the judgment itself uses the
 * un-rounded values. `risePercent`/`retracePercent` are this hit's actual figures, not the
 * thresholds of the same name on the strategy's `results` entry.
 */
public class HoldThenRiseDetailDto {

    private final LocalDate barDate;
    private final BigDecimal barClose;
    private final BigDecimal prevClose;
    private final BigDecimal risePercent;
    private final BigDecimal lowestHoldClose;
    private final BigDecimal retracePercent;
    private final BigDecimal close;
    private final String context;

    public HoldThenRiseDetailDto(LocalDate barDate, BigDecimal barClose, BigDecimal prevClose,
                                 BigDecimal risePercent, BigDecimal lowestHoldClose, BigDecimal retracePercent,
                                 BigDecimal close, String context) {
        this.barDate = barDate;
        this.barClose = barClose;
        this.prevClose = prevClose;
        this.risePercent = risePercent;
        this.lowestHoldClose = lowestHoldClose;
        this.retracePercent = retracePercent;
        this.close = close;
        this.context = context;
    }

    public LocalDate getBarDate() {
        return barDate;
    }

    public BigDecimal getBarClose() {
        return barClose;
    }

    public BigDecimal getPrevClose() {
        return prevClose;
    }

    public BigDecimal getRisePercent() {
        return risePercent;
    }

    public BigDecimal getLowestHoldClose() {
        return lowestHoldClose;
    }

    public BigDecimal getRetracePercent() {
        return retracePercent;
    }

    public BigDecimal getClose() {
        return close;
    }

    public String getContext() {
        return context;
    }
}
