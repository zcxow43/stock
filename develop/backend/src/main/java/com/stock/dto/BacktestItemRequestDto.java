package com.stock.dto;

import java.time.LocalDate;

/**
 * One line of POST /api/strategies/backtest's `items` request array — a stock plus the buy date
 * it is to be backtested from. `buyDate` is the entry day reported by strategy-scan on each hit
 * (see specs/backend/strategy-scan.md's `items[].buyDate`) and is sent back here verbatim; this
 * endpoint neither knows nor accepts a strategy code or signal date (specs/backend/
 * strategy-backtest.md, "買進日由請求指定，本端點不推算").
 *
 * <p>`buyOnOrAfter` is the alternative to `buyDate` (exactly one of the two): the buy day is then the
 * stock's first day on or after it with a positive open. Kept as the raw string so a malformed value
 * can be echoed back in INVALID_BUY_ON_OR_AFTER, as POST /api/simulated-trades does.
 */
public class BacktestItemRequestDto {

    private String stockId;
    private LocalDate buyDate;
    private String buyOnOrAfter;

    public BacktestItemRequestDto() {
    }

    public String getStockId() {
        return stockId;
    }

    public void setStockId(String stockId) {
        this.stockId = stockId;
    }

    public LocalDate getBuyDate() {
        return buyDate;
    }

    public void setBuyDate(LocalDate buyDate) {
        this.buyDate = buyDate;
    }

    public String getBuyOnOrAfter() {
        return buyOnOrAfter;
    }

    public void setBuyOnOrAfter(String buyOnOrAfter) {
        this.buyOnOrAfter = buyOnOrAfter;
    }
}
