package com.stock.dto;

import java.math.BigDecimal;
import java.time.LocalDate;

/**
 * `detail` of one SURGE_BASE_BREAKOUT hit — see specs/backend/strategy-scan.md, "急漲整理突破".
 * Prices, averages and percentages carry two decimals and are reference figures only; the judgment
 * itself uses the un-rounded values.
 */
public class SurgeBaseBreakoutDetailDto {

    private final BigDecimal close;
    private final LocalDate priorHighDate;
    private final BigDecimal priorHighClose;
    private final BigDecimal baseClose;
    private final BigDecimal lowClose;
    private final int consolidationDays;
    private final BigDecimal risePercent;
    private final BigDecimal retracePercent;
    private final BigDecimal ma5;
    private final BigDecimal ma20;
    private final BigDecimal ma60;
    private final BigDecimal ma20FiveDaysAgo;

    public SurgeBaseBreakoutDetailDto(BigDecimal close, LocalDate priorHighDate, BigDecimal priorHighClose,
                                      BigDecimal baseClose, BigDecimal lowClose, int consolidationDays,
                                      BigDecimal risePercent, BigDecimal retracePercent, BigDecimal ma5,
                                      BigDecimal ma20, BigDecimal ma60, BigDecimal ma20FiveDaysAgo) {
        this.close = close;
        this.priorHighDate = priorHighDate;
        this.priorHighClose = priorHighClose;
        this.baseClose = baseClose;
        this.lowClose = lowClose;
        this.consolidationDays = consolidationDays;
        this.risePercent = risePercent;
        this.retracePercent = retracePercent;
        this.ma5 = ma5;
        this.ma20 = ma20;
        this.ma60 = ma60;
        this.ma20FiveDaysAgo = ma20FiveDaysAgo;
    }

    public BigDecimal getClose() {
        return close;
    }

    public LocalDate getPriorHighDate() {
        return priorHighDate;
    }

    public BigDecimal getPriorHighClose() {
        return priorHighClose;
    }

    public BigDecimal getBaseClose() {
        return baseClose;
    }

    public BigDecimal getLowClose() {
        return lowClose;
    }

    public int getConsolidationDays() {
        return consolidationDays;
    }

    public BigDecimal getRisePercent() {
        return risePercent;
    }

    public BigDecimal getRetracePercent() {
        return retracePercent;
    }

    public BigDecimal getMa5() {
        return ma5;
    }

    public BigDecimal getMa20() {
        return ma20;
    }

    public BigDecimal getMa60() {
        return ma60;
    }

    public BigDecimal getMa20FiveDaysAgo() {
        return ma20FiveDaysAgo;
    }
}
