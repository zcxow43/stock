package com.stock.exception;

import com.stock.dto.ErrorResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

@RestControllerAdvice
public class GlobalExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    @ExceptionHandler(InvalidDateRangeException.class)
    public ResponseEntity<ErrorResponse> handleInvalidDateRange(InvalidDateRangeException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_DATE_RANGE"));
    }

    @ExceptionHandler(UnknownStockIdException.class)
    public ResponseEntity<ErrorResponse> handleUnknownStockId(UnknownStockIdException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(new ErrorResponse("UNKNOWN_STOCK_ID", e.getUnknownIds()));
    }

    @ExceptionHandler(InvalidSyncModeException.class)
    public ResponseEntity<ErrorResponse> handleInvalidSyncMode(InvalidSyncModeException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_SYNC_MODE"));
    }

    @ExceptionHandler(JobAlreadyRunningException.class)
    public ResponseEntity<ErrorResponse> handleJobAlreadyRunning(JobAlreadyRunningException e) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(new ErrorResponse("JOB_ALREADY_RUNNING"));
    }

    @ExceptionHandler(InvalidPaginationException.class)
    public ResponseEntity<ErrorResponse> handleInvalidPagination(InvalidPaginationException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_PAGINATION"));
    }

    @ExceptionHandler(PageSizeExceededException.class)
    public ResponseEntity<ErrorResponse> handlePageSizeExceeded(PageSizeExceededException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.pageSizeExceeded(e.getLimit()));
    }

    @ExceptionHandler(InvalidMarketException.class)
    public ResponseEntity<ErrorResponse> handleInvalidMarket(InvalidMarketException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_MARKET"));
    }

    @ExceptionHandler(InvalidSortFieldException.class)
    public ResponseEntity<ErrorResponse> handleInvalidSortField(InvalidSortFieldException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidSortField(e.getAllowed()));
    }

    @ExceptionHandler(StockNotFoundException.class)
    public ResponseEntity<ErrorResponse> handleStockNotFound(StockNotFoundException e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(ErrorResponse.stockNotFound(e.getStockId()));
    }

    @ExceptionHandler(StockAlreadyExistsException.class)
    public ResponseEntity<ErrorResponse> handleStockAlreadyExists(StockAlreadyExistsException e) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(new ErrorResponse("STOCK_ALREADY_EXISTS"));
    }

    @ExceptionHandler(InvalidStockPayloadException.class)
    public ResponseEntity<ErrorResponse> handleInvalidStockPayload(InvalidStockPayloadException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidStockPayload(e.getFields()));
    }

    @ExceptionHandler(MissingTradeDateException.class)
    public ResponseEntity<ErrorResponse> handleMissingTradeDate(MissingTradeDateException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("MISSING_TRADE_DATE"));
    }

    @ExceptionHandler(InvalidDateFormatException.class)
    public ResponseEntity<ErrorResponse> handleInvalidDateFormat(InvalidDateFormatException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_DATE_FORMAT"));
    }

    @ExceptionHandler(FutureTradeDateException.class)
    public ResponseEntity<ErrorResponse> handleFutureTradeDate(FutureTradeDateException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("FUTURE_TRADE_DATE"));
    }

    @ExceptionHandler(InvalidIntervalException.class)
    public ResponseEntity<ErrorResponse> handleInvalidInterval(InvalidIntervalException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidInterval(InvalidIntervalException.ALLOWED));
    }

    @ExceptionHandler(TooManyStockIdsException.class)
    public ResponseEntity<ErrorResponse> handleTooManyStockIds(TooManyStockIdsException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.tooManyStockIds(e.getLimit()));
    }

    @ExceptionHandler(SeriesNotAllowedForAllScopeException.class)
    public ResponseEntity<ErrorResponse> handleSeriesNotAllowedForAllScope(SeriesNotAllowedForAllScopeException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("SERIES_NOT_ALLOWED_FOR_ALL_SCOPE"));
    }

    @ExceptionHandler(NoStrategySelectedException.class)
    public ResponseEntity<ErrorResponse> handleNoStrategySelected(NoStrategySelectedException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("NO_STRATEGY_SELECTED"));
    }

    @ExceptionHandler(UnknownStrategyException.class)
    public ResponseEntity<ErrorResponse> handleUnknownStrategy(UnknownStrategyException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.unknownStrategy(e.getUnknown()));
    }

    @ExceptionHandler(DuplicateStrategyException.class)
    public ResponseEntity<ErrorResponse> handleDuplicateStrategy(DuplicateStrategyException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.duplicateStrategy(e.getDuplicated()));
    }

    @ExceptionHandler(TooManyStocksException.class)
    public ResponseEntity<ErrorResponse> handleTooManyStocks(TooManyStocksException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.tooManyStocks());
    }

    @ExceptionHandler(InvalidRisePercentException.class)
    public ResponseEntity<ErrorResponse> handleInvalidRisePercent(InvalidRisePercentException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidRisePercent(e.getStrategy()));
    }

    @ExceptionHandler(PresetNotApplicableException.class)
    public ResponseEntity<ErrorResponse> handlePresetNotApplicable(PresetNotApplicableException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.presetNotApplicable(e.getStrategy()));
    }

    @ExceptionHandler(DaysNotApplicableException.class)
    public ResponseEntity<ErrorResponse> handleDaysNotApplicable(DaysNotApplicableException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.daysNotApplicable(e.getStrategy()));
    }

    @ExceptionHandler(InvalidStrategyDaysException.class)
    public ResponseEntity<ErrorResponse> handleInvalidStrategyDays(InvalidStrategyDaysException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidStrategyDays(e.getStrategy()));
    }

    @ExceptionHandler(ParamNotApplicableException.class)
    public ResponseEntity<ErrorResponse> handleParamNotApplicable(ParamNotApplicableException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(ErrorResponse.paramNotApplicable(e.getStrategy(), e.getParam()));
    }

    @ExceptionHandler(InvalidDropDaysException.class)
    public ResponseEntity<ErrorResponse> handleInvalidDropDays(InvalidDropDaysException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidDropDays(e.getStrategy()));
    }

    @ExceptionHandler(InvalidRiseDaysException.class)
    public ResponseEntity<ErrorResponse> handleInvalidRiseDays(InvalidRiseDaysException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidRiseDays(e.getStrategy()));
    }

    @ExceptionHandler(InvalidDropPercentException.class)
    public ResponseEntity<ErrorResponse> handleInvalidDropPercent(InvalidDropPercentException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidDropPercent(e.getStrategy()));
    }

    @ExceptionHandler(InvalidInvestorsException.class)
    public ResponseEntity<ErrorResponse> handleInvalidInvestors(InvalidInvestorsException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidInvestors(e.getStrategy()));
    }

    @ExceptionHandler(InvalidMaPeriodsException.class)
    public ResponseEntity<ErrorResponse> handleInvalidMaPeriods(InvalidMaPeriodsException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidMaPeriods(e.getStrategy()));
    }

    @ExceptionHandler(InvalidWindowDaysException.class)
    public ResponseEntity<ErrorResponse> handleInvalidWindowDays(InvalidWindowDaysException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidWindowDays(e.getStrategy()));
    }

    @ExceptionHandler(InvalidRatioPercentException.class)
    public ResponseEntity<ErrorResponse> handleInvalidRatioPercent(InvalidRatioPercentException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidRatioPercent(e.getStrategy()));
    }

    @ExceptionHandler(InvalidBuyDaysException.class)
    public ResponseEntity<ErrorResponse> handleInvalidBuyDays(InvalidBuyDaysException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidBuyDays(e.getStrategy()));
    }

    @ExceptionHandler(InvalidTopNException.class)
    public ResponseEntity<ErrorResponse> handleInvalidTopN(InvalidTopNException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidTopN(e.getStrategy()));
    }

    @ExceptionHandler(InvalidFastPeriodException.class)
    public ResponseEntity<ErrorResponse> handleInvalidFastPeriod(InvalidFastPeriodException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidFastPeriod(e.getStrategy()));
    }

    @ExceptionHandler(InvalidSlowPeriodException.class)
    public ResponseEntity<ErrorResponse> handleInvalidSlowPeriod(InvalidSlowPeriodException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidSlowPeriod(e.getStrategy()));
    }

    @ExceptionHandler(InvalidMacdPeriodsException.class)
    public ResponseEntity<ErrorResponse> handleInvalidMacdPeriods(InvalidMacdPeriodsException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidMacdPeriods(e.getStrategy()));
    }

    @ExceptionHandler(InvalidJThresholdException.class)
    public ResponseEntity<ErrorResponse> handleInvalidJThreshold(InvalidJThresholdException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidJThreshold(e.getStrategy()));
    }

    @ExceptionHandler(InvalidContextsException.class)
    public ResponseEntity<ErrorResponse> handleInvalidContexts(InvalidContextsException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidContexts(e.getStrategy()));
    }

    @ExceptionHandler(InvalidRetracePercentException.class)
    public ResponseEntity<ErrorResponse> handleInvalidRetracePercent(InvalidRetracePercentException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidRetracePercent(e.getStrategy()));
    }

    @ExceptionHandler(InvalidSqueezeDaysException.class)
    public ResponseEntity<ErrorResponse> handleInvalidSqueezeDays(InvalidSqueezeDaysException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidSqueezeDays(e.getStrategy()));
    }

    @ExceptionHandler(InvalidSqueezePercentException.class)
    public ResponseEntity<ErrorResponse> handleInvalidSqueezePercent(InvalidSqueezePercentException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidSqueezePercent(e.getStrategy()));
    }

    @ExceptionHandler(InvalidIncreasePercentException.class)
    public ResponseEntity<ErrorResponse> handleInvalidIncreasePercent(InvalidIncreasePercentException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidIncreasePercent(e.getStrategy()));
    }

    @ExceptionHandler(InvalidConfirmBarsException.class)
    public ResponseEntity<ErrorResponse> handleInvalidConfirmBars(InvalidConfirmBarsException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidConfirmBars(e.getStrategy()));
    }

    @ExceptionHandler(NoBacktestItemsException.class)
    public ResponseEntity<ErrorResponse> handleNoBacktestItems(NoBacktestItemsException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("NO_BACKTEST_ITEMS"));
    }

    @ExceptionHandler(DuplicateBacktestItemException.class)
    public ResponseEntity<ErrorResponse> handleDuplicateBacktestItem(DuplicateBacktestItemException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(ErrorResponse.duplicateBacktestItem(e.getDuplicatedItems()));
    }

    @ExceptionHandler(InvalidBuyDateException.class)
    public ResponseEntity<ErrorResponse> handleInvalidBuyDate(InvalidBuyDateException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidBuyDate(e.getStockId()));
    }

    @ExceptionHandler(InvalidStockIdException.class)
    public ResponseEntity<ErrorResponse> handleInvalidStockId(InvalidStockIdException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_STOCK_ID"));
    }

    @ExceptionHandler(NoPriceBeforeTodayException.class)
    public ResponseEntity<ErrorResponse> handleNoPriceBeforeToday(NoPriceBeforeTodayException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.noPriceBeforeToday(e.getStockId()));
    }

    @ExceptionHandler(DuplicateSimulatedTradeException.class)
    public ResponseEntity<ErrorResponse> handleDuplicateSimulatedTrade(DuplicateSimulatedTradeException e) {
        return ResponseEntity.status(HttpStatus.CONFLICT)
                .body(ErrorResponse.duplicateSimulatedTrade(e.getStockId(), e.getBuyDate()));
    }

    @ExceptionHandler(SimulatedTradeNotFoundException.class)
    public ResponseEntity<ErrorResponse> handleSimulatedTradeNotFound(SimulatedTradeNotFoundException e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(ErrorResponse.simulatedTradeNotFound(e.getId()));
    }

    @ExceptionHandler(InvalidSimulatedTradeBuyDateException.class)
    public ResponseEntity<ErrorResponse> handleInvalidSimulatedTradeBuyDate(InvalidSimulatedTradeBuyDateException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(ErrorResponse.invalidSimulatedTradeBuyDate(e.getBuyDate()));
    }

    @ExceptionHandler(InvalidPriceBasisException.class)
    public ResponseEntity<ErrorResponse> handleInvalidPriceBasis(InvalidPriceBasisException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidPriceBasis());
    }

    @ExceptionHandler(InvalidSettleDateException.class)
    public ResponseEntity<ErrorResponse> handleInvalidSettleDate(InvalidSettleDateException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidSettleDate(e.getSettleDate()));
    }

    @ExceptionHandler(InvalidBuyOnOrAfterException.class)
    public ResponseEntity<ErrorResponse> handleInvalidBuyOnOrAfter(InvalidBuyOnOrAfterException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidBuyOnOrAfter(e.getBuyOnOrAfter()));
    }

    @ExceptionHandler(NoPriceOnOrAfterException.class)
    public ResponseEntity<ErrorResponse> handleNoPriceOnOrAfter(NoPriceOnOrAfterException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(ErrorResponse.noPriceOnOrAfter(e.getStockId(), e.getBuyOnOrAfter()));
    }

    @ExceptionHandler(NoPriceOnBuyDateException.class)
    public ResponseEntity<ErrorResponse> handleNoPriceOnBuyDate(NoPriceOnBuyDateException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(ErrorResponse.noPriceOnBuyDate(e.getStockId(), e.getBuyDate()));
    }

    @ExceptionHandler(RealTradeNotFoundException.class)
    public ResponseEntity<ErrorResponse> handleRealTradeNotFound(RealTradeNotFoundException e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(ErrorResponse.realTradeNotFound(e.getId()));
    }

    @ExceptionHandler(InvalidBuyPriceException.class)
    public ResponseEntity<ErrorResponse> handleInvalidBuyPrice(InvalidBuyPriceException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidBuyPrice(e.getBuyPrice()));
    }

    @ExceptionHandler(InvalidTargetSellPriceException.class)
    public ResponseEntity<ErrorResponse> handleInvalidTargetSellPrice(InvalidTargetSellPriceException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(ErrorResponse.invalidTargetSellPrice(e.getTargetSellPrice()));
    }

    @ExceptionHandler(InvalidSharesException.class)
    public ResponseEntity<ErrorResponse> handleInvalidShares(InvalidSharesException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse.invalidShares(e.getShares()));
    }

    @ExceptionHandler(MalformedTradeFileException.class)
    public ResponseEntity<ErrorResponse> handleMalformedTradeFile(MalformedTradeFileException e) {
        log.error("data/real-trades.csv is malformed: {}", e.getMessage());
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(new ErrorResponse("MALFORMED_TRADE_FILE"));
    }

    @ExceptionHandler(InvalidMetricException.class)
    public ResponseEntity<ErrorResponse> handleInvalidMetric(InvalidMetricException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_METRIC"));
    }

    @ExceptionHandler(InvalidModeException.class)
    public ResponseEntity<ErrorResponse> handleInvalidMode(InvalidModeException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_MODE"));
    }

    @ExceptionHandler(InvalidDaysException.class)
    public ResponseEntity<ErrorResponse> handleInvalidDays(InvalidDaysException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_DAYS"));
    }

    @ExceptionHandler(InvalidMinGainException.class)
    public ResponseEntity<ErrorResponse> handleInvalidMinGain(InvalidMinGainException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_MIN_GAIN"));
    }

    @ExceptionHandler(InvalidSortException.class)
    public ResponseEntity<ErrorResponse> handleInvalidSort(InvalidSortException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_SORT"));
    }

    @ExceptionHandler(UpstreamEmptyException.class)
    public ResponseEntity<ErrorResponse> handleUpstreamEmpty(UpstreamEmptyException e) {
        log.warn("Upstream returned no usable data: {}", e.getMessage());
        return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(new ErrorResponse("UPSTREAM_EMPTY"));
    }

    @ExceptionHandler(UpstreamUnavailableException.class)
    public ResponseEntity<ErrorResponse> handleUpstreamUnavailable(UpstreamUnavailableException e) {
        log.warn("Upstream could not be reached: {}", e.getMessage(), e);
        return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(new ErrorResponse("UPSTREAM_UNAVAILABLE"));
    }

    @ExceptionHandler(UpstreamMalformedException.class)
    public ResponseEntity<ErrorResponse> handleUpstreamMalformed(UpstreamMalformedException e) {
        log.warn("Upstream response could not be parsed: {}", e.getMessage(), e);
        return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(new ErrorResponse("UPSTREAM_MALFORMED"));
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ErrorResponse> handleValidation(MethodArgumentNotValidException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("VALIDATION_ERROR"));
    }

    // A request body Jackson cannot parse into the target DTO — e.g. a non-boolean value sent for
    // requireVolume, which is deserialized with StrictBooleanDeserializer specifically so this case
    // is a 400 rather than being lenently coerced (specs/backend/strategy-scan.md, "requireVolume
    // 帶非布林值...不得被寬鬆解讀為 false"). Without this handler the exception falls through to the generic
    // Exception handler below and surfaces as a misleading 500.
    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<ErrorResponse> handleMessageNotReadable(HttpMessageNotReadableException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new ErrorResponse("INVALID_REQUEST_BODY"));
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<ErrorResponse> handleUnexpected(Exception e) {
        log.error("Unexpected error", e);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(new ErrorResponse("INTERNAL_ERROR"));
    }
}
