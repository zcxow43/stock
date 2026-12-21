package com.stock.service;

import com.stock.domain.StockDailyPrice;
import com.stock.dto.BacktestDuplicateItemDto;
import com.stock.dto.BacktestItemRequestDto;
import com.stock.dto.BacktestRequestDto;
import com.stock.dto.BacktestResponseDto;
import com.stock.dto.BacktestResultItemDto;
import com.stock.exception.DuplicateBacktestItemException;
import com.stock.exception.InvalidBuyDateException;
import com.stock.exception.InvalidBuyOnOrAfterException;
import com.stock.exception.NoBacktestItemsException;
import com.stock.exception.TooManyStocksException;
import com.stock.exception.UnknownStockIdException;
import com.stock.mapper.StockDailyPriceMapper;
import com.stock.mapper.StockMapper;
import com.stock.util.TradingCostCalculator;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * POST /api/strategies/backtest — read-only, stateless recomputation of "buy-day open in,
 * highest open out" per stock over stock_daily_price. Writes nothing and persists no result (see
 * specs/backend/strategy-backtest.md, Overview): every call recomputes from scratch.
 *
 * <p>The buy date (`buyDate`) is supplied by the caller (strategy-scan's reported entry day —
 * confirmation-complete D+2 for RISING_SUPPORT, the signal date itself for every other pattern;
 * see specs/backend/strategy-scan.md) and is never recomputed or guessed here (specs/backend/
 * strategy-backtest.md, "買進日由請求指定，本端點不推算"). This endpoint does not accept or depend on
 * any strategy code or signal date. An item may instead carry `buyOnOrAfter`: its buy day is then
 * looked up from the stock's own prices ("以某日（含）以後的第一個交易日買進") and every later rule is
 * the same.
 */
@Service
public class StrategyBacktestService {

    /**
     * Absurd-payload guard only, deliberately NOT strategy-scan's stockIds cap
     * (specs/backend/strategy-backtest.md, "上限為什麼不是 200"): that 200 bounds a list the user
     * types, while this bounds a hit list the market sizes — a full-market scan legitimately
     * returns 500+ items, and the frontend must send all of them. This counts ITEMS
     * (`(stockId, buyDate)` pairs), not distinct stocks: one stock can contribute several
     * buy dates within a scan window (see "一筆＝一個買進日"), so the bound sits at
     * "stock-count × plausible buy days per stock", not at the stock count itself. Do not
     * re-alias this to MAX_STOCK_IDS: the two move for different reasons.
     */
    public static final int MAX_ITEMS = 20000;
    /** 1 張 = 1000 股 (specs/backend/strategy-backtest.md, "部位"). Same value TradingCostCalculator
     *  uses; kept as its own named constant here since this endpoint's position-size rule is
     *  independent of the shared cost model even though the number happens to coincide. */
    public static final int LOT_SIZE = TradingCostCalculator.LOT_SIZE;

    private static final ZoneId TAIPEI = ZoneId.of("Asia/Taipei");
    private static final int YUAN_SCALE = 0;

    private final StockMapper stockMapper;
    private final StockDailyPriceMapper priceMapper;

    public StrategyBacktestService(StockMapper stockMapper, StockDailyPriceMapper priceMapper) {
        this.stockMapper = stockMapper;
        this.priceMapper = priceMapper;
    }

    public BacktestResponseDto backtest(BacktestRequestDto request) {
        List<BacktestItemRequestDto> items = request == null ? null : request.getItems();
        List<BuyAnchor> anchors = validate(items);

        // The sell window's last day: the scan range's endDate the caller sent, or today when it
        // is omitted or later than today (specs/backend/strategy-backtest.md, "賣出窗口的迄日").
        // Every price row read below is bounded to <= asOfDate, and that one bound is the whole
        // rule: no sell pick can be later than it, a buy day that is the stock's last row on or
        // before it has an empty window (the fallback), and a buy day after it has no row at all
        // (unbacktestable, like any other item with no buy-day row).
        LocalDate today = LocalDate.now(TAIPEI);
        LocalDate endDate = request.getEndDate();
        LocalDate asOfDate = endDate == null || endDate.isAfter(today) ? today : endDate;
        LocalDate minBuyDate = anchors.stream()
                .map(anchor -> anchor.date)
                .min(Comparator.naturalOrder())
                .orElse(asOfDate);

        // Distinct stock ids only: the same stockId can now legitimately appear in multiple items
        // (each with its own buyDate — "一筆＝一個買進日"), but the series each of those items
        // reads from is keyed by stockId alone, so there is no reason to query for the same id
        // more than once.
        List<String> stockIds = new ArrayList<>(items.size());
        Set<String> seenStockIds = new HashSet<>();
        for (BacktestItemRequestDto item : items) {
            if (seenStockIds.add(item.getStockId())) {
                stockIds.add(item.getStockId());
            }
        }
        // Single batched range query covering every item's own (buyDate, asOfDate] window at
        // once — one round trip regardless of how many stocks are in the list (specs/backend/
        // strategy-backtest.md, "效能"). Each stock's own buyDate/asOfDate boundaries are then
        // applied in memory per item below.
        Map<String, List<StockDailyPrice>> seriesByStock = loadSeries(stockIds, minBuyDate, asOfDate);
        List<LocalDate> buyDates = resolveBuyDates(items, anchors, seriesByStock);

        BigDecimal totalCost = BigDecimal.ZERO;
        BigDecimal totalProfit = BigDecimal.ZERO;
        int backtestedCount = 0;
        List<BacktestResultItemDto> resultItems = new ArrayList<>(items.size());

        for (int i = 0; i < items.size(); i++) {
            BacktestItemRequestDto item = items.get(i);
            LocalDate buyDate = buyDates.get(i);
            List<StockDailyPrice> rows = seriesByStock.getOrDefault(item.getStockId(), Collections.emptyList());

            BacktestResultItemDto resultItem = new BacktestResultItemDto();
            resultItem.setStockId(item.getStockId());
            resultItem.setBuyDate(buyDate);

            BigDecimal buyPrice = findBuyPrice(rows, buyDate);
            resultItem.setBuyPrice(buyPrice);

            // A null buyPrice (no buy day resolved, no row that day, a 0 open, or a
            // buy day after asOfDate) is the only
            // way an item ends up unbacktestable: every item that could be bought gets a full result.
            if (buyPrice != null) {
                BigDecimal buyFee = TradingCostCalculator.fee(buyPrice, LOT_SIZE);
                BigDecimal cost = TradingCostCalculator.cost(buyPrice, LOT_SIZE, buyFee);
                resultItem.setBuyFee(buyFee);
                resultItem.setCost(cost);

                SellPick pick = findSellPick(rows, buyDate);
                if (pick == null) {
                    // Empty sell window (the buy day is the stock's last traded day on or before
                    // asOfDate): sell at that day's open, which is the buy day itself — sellDate == buyDate,
                    // sellPrice == buyPrice. A fallback for an empty window only, never a floor
                    // under a real pick (specs/backend/strategy-backtest.md, "窗口為空時的退路").
                    pick = new SellPick(buyDate, buyPrice);
                }
                BigDecimal sellFee = TradingCostCalculator.fee(pick.openPrice, LOT_SIZE);
                BigDecimal sellTax = TradingCostCalculator.tax(pick.openPrice, LOT_SIZE);
                BigDecimal profit = TradingCostCalculator.profit(pick.openPrice, LOT_SIZE, sellFee, sellTax, cost);
                BigDecimal returnPercent = TradingCostCalculator.returnPercent(profit, cost);
                resultItem.setSellDate(pick.tradeDate);
                resultItem.setSellPrice(pick.openPrice);
                resultItem.setSellFee(sellFee);
                resultItem.setSellTax(sellTax);
                resultItem.setReturnPercent(returnPercent);
                resultItem.setProfit(profit);

                totalCost = totalCost.add(cost);
                totalProfit = totalProfit.add(profit);
                backtestedCount++;
            }
            resultItems.add(resultItem);
        }

        BacktestResponseDto response = new BacktestResponseDto();
        response.setAsOfDate(asOfDate);
        response.setLotSize(LOT_SIZE);
        response.setFeeRatePercent(TradingCostCalculator.FEE_RATE_PERCENT);
        response.setTaxRatePercent(TradingCostCalculator.TAX_RATE_PERCENT);
        response.setTotalCost(totalCost.setScale(YUAN_SCALE, RoundingMode.HALF_UP));
        response.setTotalProfit(totalProfit.setScale(YUAN_SCALE, RoundingMode.HALF_UP));
        response.setTotalReturnPercent(
                backtestedCount == 0 ? null : TradingCostCalculator.returnPercent(totalProfit, totalCost));
        response.setBacktestedCount(backtestedCount);
        response.setItems(resultItems);
        return response;
    }

    /** Rejects a bad request; otherwise returns each item's parsed buy anchor, in request order. */
    private List<BuyAnchor> validate(List<BacktestItemRequestDto> items) {
        if (items == null || items.isEmpty()) {
            throw new NoBacktestItemsException();
        }
        if (items.size() > MAX_ITEMS) {
            throw new TooManyStocksException(MAX_ITEMS);
        }

        List<String> ids = new ArrayList<>(items.size());
        for (BacktestItemRequestDto item : items) {
            ids.add(item.getStockId());
        }

        // Existence-only check (no stock name/market needed here) — reuses the same purpose-built
        // helper the write-side endpoints use, and (per its own contract) does not filter is_active,
        // matching this endpoint's "delisted stocks may be named explicitly" rule.
        List<String> distinctIds = new ArrayList<>(new LinkedHashSet<>(ids));
        Set<String> existingIds = new HashSet<>(stockMapper.findExistingStockIds(distinctIds));
        List<String> unknownIds = new ArrayList<>();
        for (String id : distinctIds) {
            if (!existingIds.contains(id)) {
                unknownIds.add(id);
            }
        }
        if (!unknownIds.isEmpty()) {
            throw new UnknownStockIdException(unknownIds);
        }

        List<BacktestDuplicateItemDto> duplicatedItems = findDuplicateItems(items);
        if (!duplicatedItems.isEmpty()) {
            throw new DuplicateBacktestItemException(duplicatedItems);
        }

        LocalDate today = LocalDate.now(TAIPEI);
        List<BuyAnchor> anchors = new ArrayList<>(items.size());
        for (BacktestItemRequestDto item : items) {
            if (hasBuyOnOrAfter(item)) {
                anchors.add(new BuyAnchor(parseBuyOnOrAfter(item), true));
                continue;
            }
            // A missing buyDate is treated the same as one after today: both are dates the caller
            // could not honestly have bought on.
            if (item.getBuyDate() == null || item.getBuyDate().isAfter(today)) {
                throw new InvalidBuyDateException(item.getStockId());
            }
            anchors.add(new BuyAnchor(item.getBuyDate(), false));
        }

        return anchors;
    }

    /** Blank counts as not sent, the same reading POST /api/simulated-trades gives it. */
    private boolean hasBuyOnOrAfter(BacktestItemRequestDto item) {
        return item.getBuyOnOrAfter() != null && !item.getBuyOnOrAfter().trim().isEmpty();
    }

    private LocalDate parseBuyOnOrAfter(BacktestItemRequestDto item) {
        String raw = item.getBuyOnOrAfter();
        if (item.getBuyDate() != null) {
            throw new InvalidBuyOnOrAfterException(raw);
        }
        try {
            return LocalDate.parse(raw.trim());
        } catch (DateTimeParseException e) {
            throw new InvalidBuyOnOrAfterException(raw);
        }
    }

    /**
     * Each item's buy day, in request order: a `buyDate` as sent, a `buyOnOrAfter` as the stock's first
     * loaded day on or after it with a positive open, or null when there is none. Only here can two
     * items turn out to share one (stockId, buy day), so the "一筆＝一個買進日" rule is checked again on
     * the resolved days.
     */
    private List<LocalDate> resolveBuyDates(List<BacktestItemRequestDto> items, List<BuyAnchor> anchors,
                                            Map<String, List<StockDailyPrice>> seriesByStock) {
        List<LocalDate> buyDates = new ArrayList<>(items.size());
        Set<String> seen = new HashSet<>();
        Map<String, BacktestDuplicateItemDto> duplicated = new LinkedHashMap<>();
        for (int i = 0; i < items.size(); i++) {
            String stockId = items.get(i).getStockId();
            BuyAnchor anchor = anchors.get(i);
            LocalDate buyDate = anchor.onOrAfter
                    ? findFirstTradedDay(seriesByStock.getOrDefault(stockId, Collections.emptyList()), anchor.date)
                    : anchor.date;
            buyDates.add(buyDate);
            String key = stockId + "|" + buyDate;
            if (buyDate != null && !seen.add(key)) {
                duplicated.putIfAbsent(key, new BacktestDuplicateItemDto(stockId, buyDate));
            }
        }
        if (!duplicated.isEmpty()) {
            throw new DuplicateBacktestItemException(new ArrayList<>(duplicated.values()));
        }
        return buyDates;
    }

    /** `rows` is ascending by trade_date and already bounded to <= asOfDate. */
    private LocalDate findFirstTradedDay(List<StockDailyPrice> rows, LocalDate onOrAfter) {
        for (StockDailyPrice row : rows) {
            if (!row.getTradeDate().isBefore(onOrAfter) && isTradedPrice(row.getOpenPrice())) {
                return row.getTradeDate();
            }
        }
        return null;
    }

    /**
     * The uniqueness key is the `(stockId, buyDate)` PAIR, not `stockId` alone
     * (specs/backend/strategy-backtest.md, "一筆＝一個買進日") — the same stock may legitimately
     * appear more than once as long as each occurrence has a different buy date. Hash-based
     * rather than a nested scan: at the raised MAX_ITEMS a linear scan per element is quadratic
     * over a list that is now legitimately market-sized. LinkedHashMap keeps the reported items in
     * request order and reports each offending combination once even if it repeats 3+ times. Items
     * sent with `buyOnOrAfter` have no buy day yet; resolveBuyDates checks those.
     */
    private List<BacktestDuplicateItemDto> findDuplicateItems(List<BacktestItemRequestDto> items) {
        Set<String> seen = new HashSet<>();
        Map<String, BacktestDuplicateItemDto> duplicated = new LinkedHashMap<>();
        for (BacktestItemRequestDto item : items) {
            if (hasBuyOnOrAfter(item)) {
                continue;
            }
            String key = item.getStockId() + "|" + item.getBuyDate();
            if (!seen.add(key)) {
                duplicated.putIfAbsent(key, new BacktestDuplicateItemDto(item.getStockId(), item.getBuyDate()));
            }
        }
        return new ArrayList<>(duplicated.values());
    }

    private Map<String, List<StockDailyPrice>> loadSeries(List<String> stockIds, LocalDate minBuyDate,
                                                            LocalDate asOfDate) {
        Map<String, List<StockDailyPrice>> seriesByStock = new HashMap<>();
        List<StockDailyPrice> rows = priceMapper.findByStockIdsAndDateRange(stockIds, minBuyDate, asOfDate);
        for (StockDailyPrice row : rows) {
            seriesByStock.computeIfAbsent(row.getStockId(), k -> new ArrayList<>()).add(row);
        }
        return seriesByStock;
    }

    /**
     * The buy day's own OPEN price, or null when that stock has no row for that exact trade date
     * (specs/backend/strategy-backtest.md, "無法回測的標的" case 1; also case 3, a buy day after the
     * window's last day, because `rows` never reaches past asOfDate) or when that row's open is not
     * positive (case 2 — a 0 means the stock did not trade that day, not that it was worth 0; see
     * "價格為 0 的日子不是行情"). The check and the returned price are both the OPEN column — the
     * close price is irrelevant here even when it is itself 0 or non-zero (specs/backend/
     * strategy-backtest.md, "買進價改為買進日開盤價"). Returning null for the 0 case is what keeps
     * computeReturnPercent from dividing by zero.
     */
    private BigDecimal findBuyPrice(List<StockDailyPrice> rows, LocalDate buyDate) {
        for (StockDailyPrice row : rows) {
            if (row.getTradeDate().equals(buyDate)) {
                return isTradedPrice(row.getOpenPrice()) ? row.getOpenPrice() : null;
            }
        }
        return null;
    }

    /** A price only counts as a real quote when it is present and strictly positive — a 0 is how a
     *  no-trade day is recorded (specs/backend/strategy-backtest.md, "價格為 0 的日子不是行情"). */
    private boolean isTradedPrice(BigDecimal price) {
        return price != null && price.compareTo(BigDecimal.ZERO) > 0;
    }

    /**
     * The highest open price strictly after buyDate (rows are already bounded to <= asOfDate by
     * the batched query), and the earliest trade date it occurs on. `rows` is ascending by
     * trade_date, so only updating on a strictly-greater open keeps the first (earliest) occurrence
     * of a tied maximum — specs/backend/strategy-backtest.md, "同值取最早". Returns null when no
     * trading day with a real (positive) open exists after buyDate — the empty window the caller
     * resolves with "窗口為空時的退路".
     */
    private SellPick findSellPick(List<StockDailyPrice> rows, LocalDate buyDate) {
        BigDecimal maxOpen = null;
        LocalDate maxDate = null;
        for (StockDailyPrice row : rows) {
            if (!row.getTradeDate().isAfter(buyDate)) {
                continue;
            }
            BigDecimal open = row.getOpenPrice();
            // A 0 open is a no-trade day, not a sellable price — never a sell candidate.
            if (!isTradedPrice(open)) {
                continue;
            }
            if (maxOpen == null || open.compareTo(maxOpen) > 0) {
                maxOpen = open;
                maxDate = row.getTradeDate();
            }
        }
        return maxOpen == null ? null : new SellPick(maxDate, maxOpen);
    }

    /** Where an item's buy day comes from: `date` itself, or the first traded day on or after it. */
    private static final class BuyAnchor {
        private final LocalDate date;
        private final boolean onOrAfter;

        private BuyAnchor(LocalDate date, boolean onOrAfter) {
            this.date = date;
            this.onOrAfter = onOrAfter;
        }
    }

    private static final class SellPick {
        private final LocalDate tradeDate;
        private final BigDecimal openPrice;

        private SellPick(LocalDate tradeDate, BigDecimal openPrice) {
            this.tradeDate = tradeDate;
            this.openPrice = openPrice;
        }
    }
}
