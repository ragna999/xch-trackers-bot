import type { AppConfig } from "./config.js";
import { fetchDexieTicker } from "./dexie.js";
import { logger } from "./logger.js";

type PriceCache = {
  xchUsd?: number;
  fetchedAt: number;
};

const cache: PriceCache = {
  fetchedAt: 0
};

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

function parseTickerPrice(ticker: Record<string, unknown>): number | undefined {
  return toNumber(
    ticker.last_price ??
      ticker.price ??
      ticker.current_price ??
      ticker.current_avg_price ??
      ticker.average_price
  );
}

export async function getCachedXchUsd(fetchImpl: typeof fetch, config: AppConfig): Promise<number | undefined> {
  const now = Date.now();
  if (cache.xchUsd !== undefined && now - cache.fetchedAt < config.XCH_USD_CACHE_MS) {
    return cache.xchUsd;
  }

  try {
    const ticker = await fetchDexieTicker(fetchImpl, config.DEXIE_API_BASE, config.XCH_USD_TICKER_ID);
    const stableInXch = parseTickerPrice(ticker);
    if (!stableInXch || stableInXch <= 0) {
      return cache.xchUsd;
    }
    cache.xchUsd = 1 / stableInXch;
    cache.fetchedAt = now;
    return cache.xchUsd;
  } catch (error) {
    logger.warn("XCH/USD price lookup failed", {
      ticker_id: config.XCH_USD_TICKER_ID,
      error: error instanceof Error ? error.message : String(error)
    });
    return cache.xchUsd;
  }
}
