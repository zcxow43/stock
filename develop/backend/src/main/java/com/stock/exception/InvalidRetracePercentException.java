package com.stock.exception;

/**
 * SURGE_BASE_BREAKOUT's `retracePercent` falls outside [0, 100], or carries more than one decimal
 * digit — see specs/backend/strategy-scan.md, "急漲整理突破" and 驗證與錯誤.
 */
public class InvalidRetracePercentException extends RuntimeException {

    private final String strategy;

    public InvalidRetracePercentException(String strategy) {
        super("Invalid retracePercent for strategy: " + strategy);
        this.strategy = strategy;
    }

    public String getStrategy() {
        return strategy;
    }
}
