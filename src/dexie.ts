import { formatNumber } from "./utils.js";
import type { DexieOfferSnapshot, NftSaleSnapshot, OrderBookSnapshot, PairSnapshot, TradeSnapshot, TrendingTickerSnapshot, TrendingTimeframe } from "./types.js";

type FetchLike = typeof fetch;

export class DexieApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown
  ) {
    super(message);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return isObject(value) ? value : undefined;
}

function firstDefined<T>(...values: Array<T | undefined>): T | undefined {
  return values.find((value) => value !== undefined);
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function extractId(value: Record<string, unknown>, fallbackPrefix: string, index: number): string {
  const candidate = firstDefined(
    value.id,
    value.offer_id,
    value.trade_id,
    value.order_id,
    value.hash,
    value.coin_id,
    value.ticker_id
  );
  if (typeof candidate === "string" && candidate.trim()) {
    return candidate.trim();
  }
  return `${fallbackPrefix}-${index}`;
}

function extractStatus(value: Record<string, unknown>): string {
  const candidate = firstDefined(value.status, value.state, value.offer_status);
  if (typeof candidate === "string") {
    return candidate;
  }
  if (typeof candidate === "number") {
    return String(candidate);
  }
  return "unknown";
}

function findNftAsset(assets: unknown): Record<string, unknown> | undefined {
  return asArray(assets).filter(isObject).find((item) => item.is_nft === true);
}

function findXchAsset(assets: unknown): Record<string, unknown> | undefined {
  return asArray(assets).filter(isObject).find((item) => {
    const id = typeof item.id === "string" ? item.id.toLowerCase() : undefined;
    const code = typeof item.code === "string" ? item.code.toLowerCase() : undefined;
    return id === "xch" || code === "xch";
  });
}

function normalizeNftSale(item: Record<string, unknown>): NftSaleSnapshot | undefined {
  const nft = findNftAsset(item.offered) ?? findNftAsset(item.requested);
  if (!nft) {
    return undefined;
  }
  const xch = findXchAsset(item.offered) ?? findXchAsset(item.requested);
  const collection = asObject(nft.collection);
  const preview = asObject(nft.preview);
  const tradeId = typeof item.trade_id === "string" ? item.trade_id : undefined;
  const offerId = typeof item.id === "string" ? item.id : tradeId;
  if (!offerId) {
    return undefined;
  }
  return {
    offerId,
    tradeId,
    nftId: typeof nft.id === "string" ? nft.id : undefined,
    nftName: typeof nft.name === "string" ? nft.name : undefined,
    imageUrl:
      typeof preview?.medium === "string"
        ? preview.medium
        : typeof preview?.tiny === "string"
          ? preview.tiny
          : undefined,
    collectionId: typeof collection?.id === "string" ? collection.id : undefined,
    collectionName: typeof collection?.name === "string" ? collection.name : undefined,
    priceXch: toNumber(xch?.amount) ?? toNumber(item.price),
    completedAt: typeof item.date_completed === "string" ? item.date_completed : undefined,
    raw: item
  };
}

function normalizeLevels(value: unknown): { bids: Array<{ price: number; amount: number }>; asks: Array<{ price: number; amount: number }> } {
  const root = asObject(value);
  const obj = asObject(root?.orderbook) ?? root;
  if (!obj) {
    return { bids: [], asks: [] };
  }
  const parse = (input: unknown): Array<{ price: number; amount: number }> =>
    asArray(input)
      .map((item) => {
        if (Array.isArray(item)) {
          return { price: toNumber(item[0]) ?? 0, amount: toNumber(item[1]) ?? 0 };
        }
        const record = asObject(item);
        if (!record) {
          return undefined;
        }
        return {
          price: toNumber(firstDefined(record.price, record.rate, record.p)) ?? 0,
          amount: toNumber(firstDefined(record.amount, record.qty, record.volume, record.size)) ?? 0
        };
      })
      .filter((item): item is { price: number; amount: number } => Boolean(item));
  return {
    bids: parse(firstDefined(obj.bids, obj.buy_orders, obj.buy, obj.bid_levels)),
    asks: parse(firstDefined(obj.asks, obj.sell_orders, obj.sell, obj.ask_levels))
  };
}

function normalizeTrades(payload: unknown): TradeSnapshot[] {
  const candidateArrays = [
    payload,
    asObject(payload)?.trades,
    asObject(payload)?.historical_trades,
    asObject(payload)?.items,
    asObject(payload)?.data,
    asObject(payload)?.results
  ];
  const items = candidateArrays.flatMap((candidate) => asArray(candidate)).filter(isObject);
  return items.map((item, index) => ({
    id: extractId(item, "trade", index),
    side: typeof item.side === "string" ? item.side : typeof item.type === "string" ? item.type : undefined,
    price: toNumber(firstDefined(item.price, item.rate, item.execution_price)),
    amount: toNumber(firstDefined(item.amount, item.size, item.volume, item.qty, item.base_volume)),
    baseVolume: toNumber(item.base_volume),
    targetVolume: toNumber(item.target_volume),
    time:
      typeof item.time === "string"
        ? item.time
        : typeof item.timestamp === "string"
          ? item.timestamp
          : typeof item.trade_timestamp === "number"
            ? new Date(item.trade_timestamp).toISOString()
            : undefined,
    timestampMs: toNumber(item.trade_timestamp),
    raw: item
  }));
}

function assetAmount(assets: unknown, matcher: (asset: Record<string, unknown>) => boolean): number | undefined {
  const asset = asArray(assets).filter(isObject).find(matcher);
  return asset ? toNumber(asset.amount) : undefined;
}

function xchAmount(offer: Record<string, unknown>): number | undefined {
  return assetAmount([...(asArray(offer.offered)), ...(asArray(offer.requested))], (asset) => {
    const id = typeof asset.id === "string" ? asset.id.toLowerCase() : undefined;
    const code = typeof asset.code === "string" ? asset.code.toLowerCase() : undefined;
    return id === "xch" || code === "xch";
  });
}

function tokenAmount(offer: Record<string, unknown>, token: string): number | undefined {
  const normalized = token.toLowerCase();
  return assetAmount([...(asArray(offer.offered)), ...(asArray(offer.requested))], (asset) => {
    const id = typeof asset.id === "string" ? asset.id.toLowerCase() : undefined;
    const code = typeof asset.code === "string" ? asset.code.toLowerCase() : undefined;
    return id === normalized || code === normalized;
  });
}

function almostEqual(left: number | undefined, right: number | undefined): boolean {
  if (left === undefined || right === undefined) {
    return false;
  }
  const tolerance = Math.max(0.000000001, Math.abs(left) * 0.000001);
  return Math.abs(left - right) <= tolerance;
}

function offerCompletedAtMs(offer: Record<string, unknown>): number | undefined {
  if (typeof offer.date_completed !== "string") {
    return undefined;
  }
  const parsed = Date.parse(offer.date_completed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function findMatchingOfferId(trade: TradeSnapshot, offers: Record<string, unknown>[], token: string): string | undefined {
  const candidates = offers
    .map((offer) => {
      const completedAtMs = offerCompletedAtMs(offer);
      const timeDelta = completedAtMs !== undefined && trade.timestampMs !== undefined ? Math.abs(completedAtMs - trade.timestampMs) : Number.POSITIVE_INFINITY;
      return {
        offer,
        timeDelta,
        tokenAmount: tokenAmount(offer, token),
        xchAmount: xchAmount(offer)
      };
    })
    .filter((candidate) =>
      candidate.timeDelta <= 10 * 60 * 1000 &&
      almostEqual(candidate.tokenAmount, trade.baseVolume ?? trade.amount) &&
      almostEqual(candidate.xchAmount, trade.targetVolume)
    )
    .sort((a, b) => a.timeDelta - b.timeDelta);
  const id = candidates[0]?.offer.id;
  return typeof id === "string" ? id : undefined;
}

export async function attachDexieOfferIds(
  fetchImpl: FetchLike,
  baseUrl: string,
  tickerId: string,
  trades: TradeSnapshot[]
): Promise<TradeSnapshot[]> {
  const [token] = normalizeTickerInput(tickerId).split("_", 2);
  if (!token || trades.length === 0) {
    return trades;
  }
  const url = new URL(`${baseUrl}/v1/offers`);
  url.searchParams.set("offered_or_requested", token);
  url.searchParams.append("status", "4");
  url.searchParams.set("compact", "true");
  url.searchParams.set("page_size", "100");
  url.searchParams.set("sort", "date_completed");
  const response = await fetchImpl(url);
  const payload = await readJsonResponse(response);
  if (!response.ok) {
    throw new DexieApiError(dexieErrorMessage(payload, `Dexie offers request failed: ${response.status}`), response.status, payload);
  }
  const offers = asArray(asObject(payload)?.offers ?? asObject(payload)?.items ?? asObject(payload)?.data ?? payload).filter(isObject);
  return trades.map((trade) => ({
    ...trade,
    offerId: findMatchingOfferId(trade, offers, token)
  }));
}

function normalizeTicker(payload: unknown): Record<string, unknown> | undefined {
  const obj = asObject(payload);
  if (!obj) {
    return undefined;
  }
  if (isObject(obj.ticker)) {
    return obj.ticker;
  }
  const candidates = [obj.data, obj.result, obj.item, obj.tickers];
  for (const candidate of candidates) {
    if (Array.isArray(candidate) && candidate.length > 0 && isObject(candidate[0])) {
      return candidate[0];
    }
    if (isObject(candidate)) {
      return candidate;
    }
  }
  return obj;
}

function parsePrice(ticker: Record<string, unknown>): number | undefined {
  return toNumber(
    firstDefined(
      ticker.last_price,
      ticker.price,
      ticker.close,
      ticker.current_price,
      ticker.current_avg_price,
      ticker.market_price,
      ticker.average_price,
      ticker.current_average_price
    )
  );
}

function parseBaseQuote(ticker: Record<string, unknown>): { base?: string; quote?: string } {
  const tickerId = typeof ticker.ticker_id === "string" ? ticker.ticker_id : undefined;
  if (tickerId?.includes("_")) {
    const [base, quote] = tickerId.split("_", 2);
    return { base, quote };
  }
  return {
    base: typeof ticker.base === "string" ? ticker.base : typeof ticker.base_currency === "string" ? ticker.base_currency : undefined,
    quote: typeof ticker.target === "string" ? ticker.target : typeof ticker.target_currency === "string" ? ticker.target_currency : undefined
  };
}

function parseTickerMetadata(ticker: Record<string, unknown>): Pick<PairSnapshot, "baseCode" | "targetCode" | "baseName" | "targetName"> {
  return {
    baseCode: typeof ticker.base_code === "string" ? ticker.base_code : undefined,
    targetCode: typeof ticker.target_code === "string" ? ticker.target_code : undefined,
    baseName: typeof ticker.base_name === "string" ? ticker.base_name : undefined,
    targetName: typeof ticker.target_name === "string" ? ticker.target_name : undefined
  };
}

function parsePrice24h(ticker: Record<string, unknown>): number | undefined {
  return toNumber(ticker.price_24h);
}

function volumeFields(timeframe: TrendingTimeframe): { base: string; target: string; high: string; low: string } {
  if (timeframe === "7d") {
    return { base: "base_volume_7d", target: "target_volume_7d", high: "high_7d", low: "low_7d" };
  }
  if (timeframe === "30d") {
    return { base: "base_volume_30d", target: "target_volume_30d", high: "high_30d", low: "low_30d" };
  }
  return { base: "base_volume", target: "target_volume", high: "high", low: "low" };
}

function normalizeTrendingTickers(payload: unknown, timeframe: TrendingTimeframe): TrendingTickerSnapshot[] {
  const obj = asObject(payload);
  const fields = volumeFields(timeframe);
  const items = asArray(obj?.tickers ?? obj?.data ?? obj?.results ?? payload).filter(isObject);
  return items.map((item) => {
    const price = parsePrice(item);
    const low = toNumber(item[fields.low]);
    const high = toNumber(item[fields.high]);
    return {
      tickerId: typeof item.ticker_id === "string" ? item.ticker_id : extractId(item, "ticker", 0),
      baseCode: typeof item.base_code === "string" ? item.base_code : undefined,
      targetCode: typeof item.target_code === "string" ? item.target_code : undefined,
      baseName: typeof item.base_name === "string" ? item.base_name : undefined,
      targetName: typeof item.target_name === "string" ? item.target_name : undefined,
      price,
      bid: toNumber(item.bid),
      ask: toNumber(item.ask),
      baseVolume: toNumber(item[fields.base]) ?? 0,
      targetVolume: toNumber(item[fields.target]) ?? 0,
      high,
      low,
      gainFromLow: price !== undefined && low && low > 0 ? (price - low) / low : undefined,
      dropFromHigh: price !== undefined && high && high > 0 ? (price - high) / high : undefined,
      raw: item
    };
  });
}

async function readJsonResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function dexieErrorMessage(payload: unknown, fallback: string): string {
  const obj = asObject(payload);
  const message = obj?.error_message ?? obj?.message ?? obj?.error;
  return typeof message === "string" ? message : fallback;
}

export function normalizeTickerInput(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return trimmed;
  }
  if (/^[a-fA-F0-9]{64}$/.test(trimmed)) {
    return `${trimmed.toLowerCase()}_xch`;
  }
  if (trimmed.includes("_")) {
    const [base, quote] = trimmed.split("_", 2);
    const normalizedBase = /^[a-fA-F0-9]{64}$/.test(base) ? base.toLowerCase() : base.toUpperCase();
    const normalizedQuote = /^[a-fA-F0-9]{64}$/.test(quote) ? quote.toLowerCase() : quote.toUpperCase();
    return `${normalizedBase}_${normalizedQuote}`;
  }
  return `${trimmed}_XCH`.toUpperCase();
}

export async function fetchDexieTicker(fetchImpl: FetchLike, baseUrl: string, tickerId: string): Promise<Record<string, unknown>> {
  const response = await fetchImpl(`${baseUrl}/v3/prices/tickers?ticker_id=${encodeURIComponent(tickerId)}`);
  const payload = await readJsonResponse(response);
  if (!response.ok) {
    throw new DexieApiError(dexieErrorMessage(payload, `Dexie ticker request failed: ${response.status}`), response.status, payload);
  }
  const ticker = normalizeTicker(payload);
  if (!ticker) {
    throw new DexieApiError("Dexie ticker response did not include ticker data", response.status, payload);
  }
  return ticker;
}

export async function fetchDexieTrendingTickers(
  fetchImpl: FetchLike,
  baseUrl: string,
  timeframe: TrendingTimeframe
): Promise<TrendingTickerSnapshot[]> {
  const response = await fetchImpl(`${baseUrl}/v3/prices/tickers`);
  const payload = await readJsonResponse(response);
  if (!response.ok) {
    throw new DexieApiError(dexieErrorMessage(payload, `Dexie tickers request failed: ${response.status}`), response.status, payload);
  }
  return normalizeTrendingTickers(payload, timeframe);
}

export async function fetchDexieOrderbook(fetchImpl: FetchLike, baseUrl: string, tickerId: string, depth = 20): Promise<OrderBookSnapshot> {
  const response = await fetchImpl(`${baseUrl}/v3/prices/orderbook?ticker_id=${encodeURIComponent(tickerId)}&depth=${depth}`);
  const payload = await readJsonResponse(response);
  if (!response.ok) {
    throw new DexieApiError(dexieErrorMessage(payload, `Dexie orderbook request failed: ${response.status}`), response.status, payload);
  }
  return normalizeLevels(payload);
}

export type FetchTradesOptions = {
  limit?: number;
  startTimeMs?: number;
  endTimeMs?: number;
};

export async function fetchDexieTrades(
  fetchImpl: FetchLike,
  baseUrl: string,
  tickerId: string,
  options: number | FetchTradesOptions = 20
): Promise<TradeSnapshot[]> {
  const parsedOptions: FetchTradesOptions = typeof options === "number" ? { limit: options } : options;
  const url = new URL(`${baseUrl}/v3/prices/historical_trades`);
  url.searchParams.set("ticker_id", tickerId);
  url.searchParams.set("limit", String(parsedOptions.limit ?? 20));
  if (parsedOptions.startTimeMs !== undefined) {
    url.searchParams.set("start_time", String(parsedOptions.startTimeMs));
  }
  if (parsedOptions.endTimeMs !== undefined) {
    url.searchParams.set("end_time", String(parsedOptions.endTimeMs));
  }
  const response = await fetchImpl(url);
  const payload = await readJsonResponse(response);
  if (!response.ok) {
    throw new DexieApiError(dexieErrorMessage(payload, `Dexie trades request failed: ${response.status}`), response.status, payload);
  }
  return normalizeTrades(payload);
}

export async function fetchDexiePairSnapshot(fetchImpl: FetchLike, baseUrl: string, tickerId: string): Promise<PairSnapshot> {
  const normalizedTickerId = normalizeTickerInput(tickerId);
  const ticker = await fetchDexieTicker(fetchImpl, baseUrl, normalizedTickerId);
  const canonicalTickerId = typeof ticker.ticker_id === "string" ? ticker.ticker_id : normalizedTickerId;
  const orderbook = await fetchDexieOrderbook(fetchImpl, baseUrl, canonicalTickerId, 20).catch(() => undefined);
  const trades = await fetchDexieTrades(fetchImpl, baseUrl, canonicalTickerId, {
    limit: 0,
    startTimeMs: Date.now() - 24 * 60 * 60 * 1000
  }).catch(() => []);

  return {
    tickerId: canonicalTickerId,
    price: parsePrice(ticker),
    price24h: parsePrice24h(ticker),
    ...parseBaseQuote(ticker ?? {}),
    ...parseTickerMetadata(ticker ?? {}),
    orderbook,
    trades,
    rawTicker: ticker
  };
}

export async function fetchDexieOfferSnapshots(
  fetchImpl: FetchLike,
  baseUrl: string,
  target: string,
  status: 0 | 4
): Promise<DexieOfferSnapshot[]> {
  const url = new URL(`${baseUrl}/v1/offers`);
  url.searchParams.set("offered_or_requested", target);
  url.searchParams.append("status", String(status));
  url.searchParams.set("compact", "true");
  url.searchParams.set("page_size", "20");
  if (status === 4) {
    url.searchParams.set("sort", "date_completed");
  } else {
    url.searchParams.set("sort", "date_found");
  }
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`Dexie offers request failed: ${response.status}`);
  }
  const payload = await response.json();
  const items = asArray(asObject(payload)?.offers ?? asObject(payload)?.items ?? asObject(payload)?.data ?? payload).filter(isObject);
  return items.map((item, index) => ({
    id: extractId(item, `offer-${status}`, index),
    status: extractStatus(item),
    raw: item
  }));
}

export async function fetchDexieNftSales(fetchImpl: FetchLike, baseUrl: string, pageSize = 50): Promise<NftSaleSnapshot[]> {
  const url = new URL(`${baseUrl}/v1/offers`);
  url.searchParams.append("status", "4");
  url.searchParams.set("page_size", String(pageSize));
  url.searchParams.set("sort", "date_completed");
  const response = await fetchImpl(url);
  const payload = await readJsonResponse(response);
  if (!response.ok) {
    throw new DexieApiError(dexieErrorMessage(payload, `Dexie NFT sales request failed: ${response.status}`), response.status, payload);
  }
  const items = asArray(asObject(payload)?.offers ?? asObject(payload)?.items ?? asObject(payload)?.data ?? payload).filter(isObject);
  return items
    .map(normalizeNftSale)
    .filter((sale): sale is NftSaleSnapshot => sale !== undefined);
}

export function formatOrderbook(orderbook: OrderBookSnapshot | undefined): string {
  if (!orderbook) {
    return "Orderbook: n/a";
  }
  const bestBid = orderbook.bids[0];
  const bestAsk = orderbook.asks[0];
  return [
    `Best bid: ${bestBid ? `${formatNumber(bestBid.price, 8)} / ${formatNumber(bestBid.amount, 4)}` : "n/a"}`,
    `Best ask: ${bestAsk ? `${formatNumber(bestAsk.price, 8)} / ${formatNumber(bestAsk.amount, 4)}` : "n/a"}`
  ].join("\n");
}
