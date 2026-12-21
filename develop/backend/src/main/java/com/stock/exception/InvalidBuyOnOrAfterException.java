package com.stock.exception;

/**
 * `buyOnOrAfter` is malformed or sent together with `buyDate`, in POST /api/simulated-trades or an
 * item of POST /api/strategies/backtest - see specs/backend/simulated-trade.md and
 * specs/backend/strategy-backtest.md. Carries the raw, as-submitted string.
 */
public class InvalidBuyOnOrAfterException extends RuntimeException {

    private final String buyOnOrAfter;

    public InvalidBuyOnOrAfterException(String buyOnOrAfter) {
        super("Invalid buyOnOrAfter: " + buyOnOrAfter);
        this.buyOnOrAfter = buyOnOrAfter;
    }

    public String getBuyOnOrAfter() {
        return buyOnOrAfter;
    }
}
