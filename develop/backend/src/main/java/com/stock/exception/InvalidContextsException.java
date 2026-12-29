package com.stock.exception;

/**
 * A strategy's `contexts` is an empty array, contains a value other than `FLAT`/`DROP`/`OTHER`, or
 * has a duplicate — see specs/backend/strategy-scan.md, "驗證與錯誤".
 */
public class InvalidContextsException extends RuntimeException {

    private final String strategy;

    public InvalidContextsException(String strategy) {
        super("Invalid contexts for strategy: " + strategy);
        this.strategy = strategy;
    }

    public String getStrategy() {
        return strategy;
    }
}
