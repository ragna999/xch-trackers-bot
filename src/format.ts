import { escapeHtml, formatNumber, formatPercent } from "./utils.js";
import type { NftSaleSnapshot, PairSnapshot, TradeSnapshot, TrendingTickerSnapshot, TrendingTimeframe, XchBalanceSnapshot, XchTransactionSnapshot } from "./types.js";

function splitTickerId(tickerId: string): { base?: string; quote?: string } {
  const [base, quote] = tickerId.split("_", 2);
  return {
    base: base || undefined,
    quote: quote || undefined
  };
}

function formatPriceUnit(tickerId: string): string {
  const { base, quote } = splitTickerId(tickerId);
  if (!base || !quote) {
    return "";
  }
  return ` ${quote} per ${base}`;
}

export function baseLabel(snapshot: PairSnapshot): string {
  return snapshot.baseCode ?? splitTickerId(snapshot.tickerId).base ?? snapshot.base ?? "base";
}

export function quoteLabel(snapshot: PairSnapshot): string {
  return snapshot.targetCode ?? splitTickerId(snapshot.tickerId).quote ?? snapshot.quote ?? "quote";
}

function formatSnapshotPriceUnit(snapshot: PairSnapshot): string {
  return ` ${quoteLabel(snapshot)} per ${baseLabel(snapshot)}`;
}

function divider(): string {
  return "------------------------------";
}

function title(text: string): string {
  return `<b>${escapeHtml(text)}</b>`;
}

function field(label: string, value: string): string {
  return `<b>${escapeHtml(label)}:</b> ${value}`;
}

function code(value: string | number): string {
  return `<code>${escapeHtml(String(value))}</code>`;
}

function optionalField(label: string, value: string | undefined): string | undefined {
  return value === undefined ? undefined : field(label, value);
}

function formatUsd(value: number | undefined): string | undefined {
  if (value === undefined || !Number.isFinite(value)) {
    return undefined;
  }
  return `$${formatNumber(value, value >= 1 ? 2 : 4)}`;
}

export function dexieMarketUrl(snapshot: PairSnapshot): string {
  return `https://dexie.space/offers/${encodeURIComponent(baseLabel(snapshot))}/${encodeURIComponent(quoteLabel(snapshot))}`;
}

export function formatPairSnapshot(snapshot: PairSnapshot): string {
  const summary = summarizeTwentyFourHours(snapshot.trades);
  const bestBid = snapshot.orderbook?.bids[0];
  const bestAsk = snapshot.orderbook?.asks[0];
  const lines = [
    title(`${snapshot.baseCode ?? snapshot.tickerId} market snapshot`),
    divider(),
    snapshot.baseName ? field("Asset", code(snapshot.baseName)) : undefined,
    field("Pair", code(`${baseLabel(snapshot)}/${quoteLabel(snapshot)}`)),
    field("Market", `<a href="${escapeHtml(dexieMarketUrl(snapshot))}">Open on Dexie</a>`),
    "",
    title("Price"),
    field("Current", `${code(formatNumber(snapshot.price, 8))}${escapeHtml(formatSnapshotPriceUnit(snapshot))}`),
    summary.change !== undefined
      ? field("24h trades", `${code(summary.direction)} (${escapeHtml(formatPercent(summary.change))})`)
      : field("24h trades", code("n/a")),
    "",
    title("Orderbook"),
    field(
      "Best bid",
      bestBid ? `${code(formatNumber(bestBid.price, 8))} / ${code(formatNumber(bestBid.amount, 4))}` : code("n/a")
    ),
    field(
      "Best ask",
      bestAsk ? `${code(formatNumber(bestAsk.price, 8))} / ${code(formatNumber(bestAsk.amount, 4))}` : code("n/a")
    )
  ].filter((line): line is string => line !== undefined);
  return lines.join("\n");
}

export function summarizeTwentyFourHours(trades: TradeSnapshot[]): {
  buyCount: number;
  sellCount: number;
  baseVolume: number;
  targetVolume: number;
  change?: number;
  direction: "up" | "down" | "flat" | "n/a";
  latestTime?: string;
} {
  const now = Date.now();
  const twentyFourHoursAgo = now - 24 * 60 * 60 * 1000;
  const recent = trades.filter((trade) => !trade.timestampMs || trade.timestampMs >= twentyFourHoursAgo);
  const scoped = recent;
  const buyCount = scoped.filter((trade) => trade.side?.toLowerCase() === "buy").length;
  const sellCount = scoped.filter((trade) => trade.side?.toLowerCase() === "sell").length;
  const baseVolume = scoped.reduce((sum, trade) => sum + (trade.baseVolume ?? trade.amount ?? 0), 0);
  const targetVolume = scoped.reduce((sum, trade) => sum + (trade.targetVolume ?? 0), 0);
  const ordered = scoped
    .filter((trade) => typeof trade.price === "number")
    .sort((a, b) => (a.timestampMs ?? 0) - (b.timestampMs ?? 0));
  const first = ordered[0]?.price;
  const last = ordered[ordered.length - 1]?.price;
  const change = first && last ? (last - first) / first : undefined;
  const direction = change === undefined ? "n/a" : Math.abs(change) < 0.0001 ? "flat" : change > 0 ? "up" : "down";
  const latestTime = scoped
    .slice()
    .sort((a, b) => (b.timestampMs ?? 0) - (a.timestampMs ?? 0))[0]?.time;

  return { buyCount, sellCount, baseVolume, targetVolume, change, direction, latestTime };
}

export function formatMarketAlertSetup(snapshot: PairSnapshot, threshold: number, cooldownMs: number): string {
  const summary = summarizeTwentyFourHours(snapshot.trades);
  return [
    title("Market alert set"),
    divider(),
    field("Pair", code(snapshot.baseCode ?? snapshot.tickerId)),
    field("Market", `<a href="${escapeHtml(dexieMarketUrl(snapshot))}">Dexie ${escapeHtml(baseLabel(snapshot))}/${escapeHtml(quoteLabel(snapshot))}</a>`),
    field("Current price", `${code(formatNumber(snapshot.price, 8))}${escapeHtml(formatSnapshotPriceUnit(snapshot))}`),
    summary.change !== undefined
      ? field("Current 24h move", `${code(summary.direction)} (${escapeHtml(formatPercent(summary.change))})`)
      : field("Current 24h move", code("n/a")),
    "",
    title("Rules"),
    field("Threshold", code(formatPercent(threshold))),
    field("Cooldown", code(`${Math.round(cooldownMs / 60_000)} minutes`))
  ].join("\n");
}

export function formatBuyAlertSetup(snapshot: PairSnapshot, minAmount?: number, emoji?: string): string {
  return [
    title("Buy alert set"),
    divider(),
    field("Pair", code(snapshot.baseCode ?? snapshot.tickerId)),
    field("Market", `<a href="${escapeHtml(dexieMarketUrl(snapshot))}">Dexie ${escapeHtml(baseLabel(snapshot))}/${escapeHtml(quoteLabel(snapshot))}</a>`),
    minAmount !== undefined
      ? field("Minimum buy amount", `${code(formatNumber(minAmount, 4))} ${escapeHtml(baseLabel(snapshot))}`)
      : field("Minimum buy amount", code("none")),
    emoji ? field("Emoji", escapeHtml(emoji)) : field("Emoji", code("none"))
  ].join("\n");
}

export function formatMarketAlertMessage(snapshot: PairSnapshot, threshold: number, cooldownMs: number): string {
  const summary = summarizeTwentyFourHours(snapshot.trades);
  const resumesAt = new Date(Date.now() + cooldownMs).toISOString();
  return [
    title("Market price alert"),
    divider(),
    field("Pair", code(snapshot.baseCode ?? snapshot.tickerId)),
    field("Market", `<a href="${escapeHtml(dexieMarketUrl(snapshot))}">Dexie ${escapeHtml(baseLabel(snapshot))}/${escapeHtml(quoteLabel(snapshot))}</a>`),
    field("Price", `${code(formatNumber(snapshot.price, 8))}${escapeHtml(formatSnapshotPriceUnit(snapshot))}`),
    summary.change !== undefined
      ? field("24h trades", `${code(summary.direction)} (${escapeHtml(formatPercent(summary.change))})`)
      : field("24h trades", code("n/a")),
    field("Threshold", code(formatPercent(threshold))),
    field("Cooldown until", code(resumesAt))
  ].join("\n");
}

const BUY_ALERT_EMOJI_USD_STEP = 5;

function repeatEmoji(emoji: string | undefined, usdValue: number | undefined): string | undefined {
  if (!emoji) {
    return undefined;
  }
  const count = usdValue !== undefined && usdValue > 0
    ? Math.max(1, Math.min(20, Math.floor(usdValue / BUY_ALERT_EMOJI_USD_STEP)))
    : 1;
  return emoji.repeat(count);
}

export function formatBuyAlertMessage(
  tickerId: string,
  trade: TradeSnapshot,
  minAmount?: number,
  displayTickerId = tickerId,
  emoji?: string,
  xchUsd?: number
): string {
  const [base = "base", quote = "quote"] = displayTickerId.split("_", 2);
  const amount = trade.baseVolume ?? trade.amount;
  const usdValue = formatUsd(trade.targetVolume !== undefined && xchUsd !== undefined ? trade.targetVolume * xchUsd : undefined);
  const emojiLine = repeatEmoji(emoji, trade.targetVolume !== undefined && xchUsd !== undefined ? trade.targetVolume * xchUsd : undefined);
  return [
    title("Token buy alert"),
    divider(),
    emojiLine,
    field("Pair", code(displayTickerId)),
    field("Market", `<a href="${escapeHtml(`https://dexie.space/offers/${encodeURIComponent(base)}/${encodeURIComponent(quote)}`)}">Dexie ${escapeHtml(base)}/${escapeHtml(quote)}</a>`),
    "",
    title("Trade"),
    optionalField("Amount", amount !== undefined ? `${code(formatNumber(amount, 4))} ${escapeHtml(base)}` : undefined),
    optionalField("Value", trade.targetVolume !== undefined ? `${code(formatNumber(trade.targetVolume, 4))} ${escapeHtml(quote)}${usdValue ? ` (${escapeHtml(usdValue)})` : ""}` : undefined),
    optionalField("Price", trade.price !== undefined ? `${code(formatNumber(trade.price, 8))} ${escapeHtml(quote)} per ${escapeHtml(base)}` : undefined),
    trade.offerId
      ? field("Offer ID", `<a href="${escapeHtml(`https://dexie.space/offers/${encodeURIComponent(trade.offerId)}`)}">${escapeHtml(trade.offerId)}</a>`)
      : field("Trade hash", code(trade.id))
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

export function formatNftBuyAlertSetup(collection: string, minXch?: number): string {
  return [
    title("NFT buy alert set"),
    divider(),
    field("Collection", code(collection)),
    minXch !== undefined ? field("Minimum price", `${code(formatNumber(minXch, 4))} XCH`) : field("Minimum price", code("none"))
  ].join("\n");
}

export function formatNftBuyAlertMessage(sale: NftSaleSnapshot, xchUsd?: number): string {
  const usdPrice = formatUsd(sale.priceXch !== undefined && xchUsd !== undefined ? sale.priceXch * xchUsd : undefined);
  return [
    title("NFT buy alert"),
    divider(),
    optionalField("Collection", sale.collectionName ? code(sale.collectionName) : undefined),
    optionalField("NFT", sale.nftName ? code(sale.nftName) : undefined),
    optionalField("Price", sale.priceXch !== undefined ? `${code(formatNumber(sale.priceXch, 4))} XCH${usdPrice ? ` (${escapeHtml(usdPrice)})` : ""}` : undefined),
    field("Offer ID", `<a href="${escapeHtml(`https://dexie.space/offers/${encodeURIComponent(sale.offerId)}`)}">${escapeHtml(sale.offerId)}</a>`)
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

export function formatPairReport(snapshot: PairSnapshot): string {
  const summary = summarizeTwentyFourHours(snapshot.trades);
  return [
    formatPairSnapshot(snapshot),
    "",
    title("Recent 24h"),
    field("Buys", code(summary.buyCount)),
    field("Sells", code(summary.sellCount)),
    field("Volume", `${code(formatNumber(summary.baseVolume, 4))} ${escapeHtml(baseLabel(snapshot))}`),
    field("Quote volume", `${code(formatNumber(summary.targetVolume, 4))} ${escapeHtml(quoteLabel(snapshot))}`),
    field("Direction", `${code(summary.direction)}${summary.change !== undefined ? ` (${escapeHtml(formatPercent(summary.change))})` : ""}`),
    summary.latestTime ? field("Latest trade", code(summary.latestTime)) : undefined
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

export function formatOrderbookDepth(snapshot: PairSnapshot, levels = 10): string {
  if (!snapshot.orderbook || (snapshot.orderbook.bids.length === 0 && snapshot.orderbook.asks.length === 0)) {
    return [
      title(`${snapshot.baseCode ?? snapshot.tickerId} orderbook`),
      divider(),
      "No XCH orderbook found for this asset."
    ].join("\n");
  }
  const bidLines = snapshot.orderbook.bids.slice(0, levels).map((level, index) => {
    return `${index + 1}. <code>${escapeHtml(formatNumber(level.price, 8))}</code> ${escapeHtml(quoteLabel(snapshot))} / <code>${escapeHtml(formatNumber(level.amount, 4))}</code> ${escapeHtml(baseLabel(snapshot))}`;
  });
  const askLines = snapshot.orderbook.asks.slice(0, levels).map((level, index) => {
    return `${index + 1}. <code>${escapeHtml(formatNumber(level.price, 8))}</code> ${escapeHtml(quoteLabel(snapshot))} / <code>${escapeHtml(formatNumber(level.amount, 4))}</code> ${escapeHtml(baseLabel(snapshot))}`;
  });
  return [
    title(`${snapshot.baseCode ?? snapshot.tickerId} orderbook`),
    divider(),
    field("Market", `<a href="${escapeHtml(dexieMarketUrl(snapshot))}">Dexie ${escapeHtml(baseLabel(snapshot))}/${escapeHtml(quoteLabel(snapshot))}</a>`),
    field("Price", `${code(formatNumber(snapshot.price, 8))}${escapeHtml(formatSnapshotPriceUnit(snapshot))}`),
    "",
    title("Top bids"),
    bidLines.length > 0 ? bidLines.join("\n") : "No bids",
    "",
    title("Top asks"),
    askLines.length > 0 ? askLines.join("\n") : "No asks"
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

export function formatRecentTrades(trades: TradeSnapshot[], tickerId: string): string {
  if (trades.length === 0) {
    return [title(`${tickerId} recent trades`), divider(), "No recent trades found."].join("\n");
  }
  const body = trades.slice(0, 5).map((trade) => {
    const amount = trade.baseVolume !== undefined ? formatNumber(trade.baseVolume, 4) : trade.amount !== undefined ? formatNumber(trade.amount, 4) : "n/a";
    const quote = splitTickerId(tickerId).quote ?? "quote";
    const target = trade.targetVolume !== undefined ? ` (${escapeHtml(formatNumber(trade.targetVolume, 4))} ${escapeHtml(quote)})` : "";
    const price = trade.price !== undefined ? formatNumber(trade.price, 8) : "n/a";
    return [
      `${indexLabel(trade.side ?? "trade")} ${code(amount)}${target} @ ${code(price)}${escapeHtml(formatPriceUnit(tickerId))}`,
      trade.time ? `  Time: ${code(trade.time)}` : undefined,
      trade.offerId
        ? `  Offer ID: <a href="${escapeHtml(`https://dexie.space/offers/${encodeURIComponent(trade.offerId)}`)}">${escapeHtml(trade.offerId)}</a>`
        : `  Trade hash: ${code(trade.id)}`
    ]
      .filter((line): line is string => line !== undefined)
      .join("\n");
  });
  return [title(`${tickerId} recent trades`), divider(), body.join("\n\n")].join("\n");
}

function trendingPairLabel(ticker: TrendingTickerSnapshot): string {
  const split = splitTickerId(ticker.tickerId);
  return `${ticker.baseCode ?? split.base ?? "base"}/${ticker.targetCode ?? split.quote ?? "quote"}`;
}

function trendingMarketUrl(ticker: TrendingTickerSnapshot): string {
  const [base = ticker.baseCode ?? "base", quote = ticker.targetCode ?? "XCH"] = trendingPairLabel(ticker).split("/", 2);
  return `https://dexie.space/offers/${encodeURIComponent(base)}/${encodeURIComponent(quote)}`;
}

function formatTrendingRows(
  rows: TrendingTickerSnapshot[],
  metricLabel: string,
  metric: (ticker: TrendingTickerSnapshot) => string
): string {
  if (rows.length === 0) {
    return "No data";
  }
  return rows.map((ticker, index) => {
    const label = trendingPairLabel(ticker);
    const quote = ticker.targetCode ?? splitTickerId(ticker.tickerId).quote ?? "XCH";
    const price = ticker.price !== undefined ? `${code(formatNumber(ticker.price, 8))} ${escapeHtml(quote)}` : code("n/a");
    return [
      `${index + 1}. <a href="${escapeHtml(trendingMarketUrl(ticker))}">${escapeHtml(label)}</a>`,
      `   ${escapeHtml(metricLabel)}: ${metric(ticker)} | Price: ${price}`
    ]
      .filter((line): line is string => line !== undefined)
      .join("\n");
  }).join("\n\n");
}

export function formatTrendingReport(tickers: TrendingTickerSnapshot[], timeframe: TrendingTimeframe, limit = 5): string {
  const liquid = tickers.filter((ticker) => ticker.targetVolume > 0 || ticker.baseVolume > 0);
  const byTargetVolume = liquid
    .slice()
    .sort((a, b) => b.targetVolume - a.targetVolume)
    .slice(0, limit);
  const gainers = liquid
    .filter((ticker) => ticker.gainFromLow !== undefined)
    .slice()
    .sort((a, b) => (b.gainFromLow ?? 0) - (a.gainFromLow ?? 0))
    .slice(0, limit);

  return [
    title("Trending markets"),
    divider(),
    `${field("Window", code(timeframe))} | ${field("Source", code("Dexie"))}`,
    "",
    title(`Top ${limit} Volume Leaders`),
    formatTrendingRows(
      byTargetVolume,
      "Volume",
      (ticker) => `${code(formatNumber(ticker.targetVolume, 4))} ${escapeHtml(ticker.targetCode ?? "XCH")}`
    ),
    "",
    title(`Top ${limit} Gainers`),
    formatTrendingRows(
      gainers,
      "Gain",
      (ticker) => code(formatPercent(ticker.gainFromLow ?? 0))
    )
  ].join("\n");
}

export function formatBalance(address: string, balance: XchBalanceSnapshot): string {
  return [
    title("Wallet balance"),
    divider(),
    field("Address", code(address)),
    field("XCH", code(formatNumber(balance.xch, 12))),
    field("Mojo", code(formatNumber(balance.mojo, 0)))
  ].join("\n");
}

export function formatTxAlert(title: string, tx: XchTransactionSnapshot): string {
  return [
    `<b>${escapeHtml(title)}</b>`,
    divider(),
    field("Tx", code(tx.id)),
    tx.direction ? field("Direction", code(tx.direction)) : undefined,
    tx.amountXch !== undefined ? field("Amount", code(formatNumber(tx.amountXch, 12))) : undefined,
    tx.assetId ? field("Asset ID", code(tx.assetId)) : undefined,
    tx.tokenId ? field("Token ID", code(tx.tokenId)) : undefined,
    tx.from ? field("From", code(tx.from)) : undefined,
    tx.to ? field("To", code(tx.to)) : undefined,
    tx.time ? field("Time", code(tx.time)) : undefined
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

export function formatPriceMove(tickerId: string, previous: number | undefined, current: number | undefined): string {
  const delta = previous && current ? (current - previous) / previous : undefined;
  return [
    title(`${tickerId} price update`),
    divider(),
    field("Previous", `${code(formatNumber(previous, 8))}${escapeHtml(formatPriceUnit(tickerId))}`),
    field("Current", `${code(formatNumber(current, 8))}${escapeHtml(formatPriceUnit(tickerId))}`),
    delta !== undefined ? field("Move", code(formatPercent(delta))) : undefined
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

export function formatTradeAlert(tickerId: string, trade: { id: string; side?: string; price?: number; amount?: number; time?: string }): string {
  return [
    title(`${tickerId} trade alert`),
    divider(),
    field("Trade", code(trade.id)),
    trade.side ? field("Side", code(trade.side)) : undefined,
    trade.amount !== undefined ? field("Amount", code(formatNumber(trade.amount, 6))) : undefined,
    trade.price !== undefined ? field("Price", `${code(formatNumber(trade.price, 8))}${escapeHtml(formatPriceUnit(tickerId))}`) : undefined,
    trade.time ? field("Time", code(trade.time)) : undefined
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

function indexLabel(value: string): string {
  return `<b>${escapeHtml(value.toUpperCase())}</b>`;
}
