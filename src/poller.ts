import type { Telegraf, Context } from "telegraf";
import type { AppConfig } from "./config.js";
import type { DiscordAlertSink } from "./discord.js";
import { sendNftBuyAlert, sendTxAlert } from "./bot.js";
import { attachDexieOfferIds, DexieApiError, fetchDexieNftSales, fetchDexiePairSnapshot, fetchDexieTrades } from "./dexie.js";
import { fetchTokenTransactions, fetchXchTransactions, SpacescanApiError } from "./spacescan.js";
import type { AppDatabase } from "./db.js";
import { formatBuyAlertMessage, formatMarketAlertMessage, formatNftBuyAlertMessage, formatTxAlert, summarizeTwentyFourHours } from "./format.js";
import { logger } from "./logger.js";
import { parseJson } from "./utils.js";
import type { NftSaleSnapshot } from "./types.js";
import { getCachedXchUsd } from "./prices.js";

type Services = {
  db: AppDatabase;
  config: AppConfig;
  bot: Telegraf<Context>;
  discord?: DiscordAlertSink;
};

type AddressWatchState = {
  nextPollAfter: number;
  watchCreatedAt: number;
  alertWindowStartedAt?: number;
  alertCount?: number;
  alertLimitNoticeSent?: boolean;
  lastPollAt?: string;
  lastRateLimitAt?: string;
};

type MarketAlertState = {
  lastAlertAt?: number;
  lastAlertDirection?: "up" | "down" | "flat" | "n/a";
  lastObservedPrice?: number | null;
  lastCheckedAt?: string;
};

type BuyAlertMeta = {
  platform?: "discord" | "telegram";
  minAmount?: number;
  displayTickerId?: string;
  emoji?: string;
};

type BuyAlertState = {
  lastCheckedAt?: string;
};

type NftBuyAlertMeta = {
  platform?: "discord" | "telegram";
  minXch?: number;
  collectionDisplay?: string;
};

type NftBuyAlertState = {
  lastCheckedAt?: string;
};

function createGate() {
  let running = false;
  return async (task: () => Promise<void>) => {
    if (running) {
      return;
    }
    running = true;
    try {
      await task();
    } finally {
      running = false;
    }
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isIncomingAddressTx(address: string, tx: { direction?: string; to?: string }): boolean {
  if (tx.direction === "received") {
    return true;
  }
  return Boolean(tx.to && tx.to.trim().toLowerCase() === address.trim().toLowerCase());
}

function txTimeMs(tx: { time?: string }): number | undefined {
  if (!tx.time) {
    return undefined;
  }
  const parsed = Date.parse(tx.time);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function isAfterWatchCreated(tx: { time?: string }, watchCreatedAt: number, graceMs = 60_000): boolean {
  const timestamp = txTimeMs(tx);
  if (!timestamp) {
    return false;
  }
  return timestamp >= watchCreatedAt - graceMs;
}

function resetAlertWindowIfNeeded(state: AddressWatchState, now: number, windowMs: number): AddressWatchState {
  const windowStartedAt = state.alertWindowStartedAt ?? now;
  if (now - windowStartedAt >= windowMs) {
    return {
      ...state,
      alertWindowStartedAt: now,
      alertCount: 0,
      alertLimitNoticeSent: false
    };
  }
  return {
    ...state,
    alertWindowStartedAt: windowStartedAt,
    alertCount: state.alertCount ?? 0,
    alertLimitNoticeSent: state.alertLimitNoticeSent ?? false
  };
}

async function sendRateLimitedAddressAlert(
  services: Services,
  state: AddressWatchState,
  chatId: string,
  address: string,
  message: string
): Promise<AddressWatchState> {
  const now = Date.now();
  const windowMs = services.config.ADDRESS_ALERT_WINDOW_MS;
  const limit = services.config.ADDRESS_ALERT_LIMIT_PER_HOUR;
  const nextState = resetAlertWindowIfNeeded(state, now, windowMs);

  if ((nextState.alertCount ?? 0) < limit) {
    await sendTxAlert(services.bot, chatId, message);
    return {
      ...nextState,
      alertCount: (nextState.alertCount ?? 0) + 1
    };
  }

  if (!nextState.alertLimitNoticeSent) {
    const resumesAt = new Date((nextState.alertWindowStartedAt ?? now) + windowMs).toISOString();
    await sendTxAlert(
      services.bot,
      chatId,
      [
        `<b>Address alert limit reached</b>`,
        `Address: <code>${address}</code>`,
        `Limit: <code>${limit}</code> alerts per hour`,
        `Further alerts are muted until <code>${resumesAt}</code>.`
      ].join("\n")
    );
    return {
      ...nextState,
      alertLimitNoticeSent: true
    };
  }

  return nextState;
}

async function pollAddresses(services: Services): Promise<void> {
  const watches = services.db.listAllActiveWatches("address");
  for (const watch of watches) {
    try {
      let state = services.db.getWatchState<AddressWatchState>(watch.id, {
        nextPollAfter: 0,
        watchCreatedAt: Date.parse(watch.created_at)
      });
      if (typeof state.nextPollAfter === "number" && Date.now() < state.nextPollAfter) {
        continue;
      }
      const watchCreatedAt =
        typeof state.watchCreatedAt === "number" && Number.isFinite(state.watchCreatedAt)
          ? state.watchCreatedAt
          : Date.parse(watch.created_at);

      const xchTransactions = await fetchXchTransactions(fetch, services.config.SPACESCAN_API_BASE, watch.target);
      for (const tx of xchTransactions) {
        if (!isIncomingAddressTx(watch.target, tx)) {
          continue;
        }
        if (!isAfterWatchCreated(tx, watchCreatedAt)) {
          continue;
        }
        if (!services.db.hasSeenEvent(watch.id, "xch_tx", tx.id)) {
          services.db.markSeenEvent(watch.id, "xch_tx", tx.id);
          state = await sendRateLimitedAddressAlert(
            services,
            state,
            watch.chat_id,
            watch.target,
            formatTxAlert(`Incoming XCH ${watch.target}`, tx)
          );
        }
      }

      await sleep(services.config.SPACESCAN_REQUEST_DELAY_MS);
      const tokenTransactions = await fetchTokenTransactions(fetch, services.config.SPACESCAN_API_BASE, watch.target);
      for (const tx of tokenTransactions) {
        if (!isIncomingAddressTx(watch.target, tx)) {
          continue;
        }
        if (!isAfterWatchCreated(tx, watchCreatedAt)) {
          continue;
        }
        if (!services.db.hasSeenEvent(watch.id, "token_tx", tx.id)) {
          services.db.markSeenEvent(watch.id, "token_tx", tx.id);
          state = await sendRateLimitedAddressAlert(
            services,
            state,
            watch.chat_id,
            watch.target,
            formatTxAlert(`Incoming token ${watch.target}`, tx)
          );
        }
      }
      services.db.setWatchState(watch.id, {
        ...state,
        nextPollAfter: 0,
        lastPollAt: new Date().toISOString()
      });
    } catch (error) {
      if (error instanceof SpacescanApiError && error.status === 429) {
        const retryAfter = Date.now() + (error.retryAfterMs ?? services.config.SPACESCAN_BACKOFF_MS);
        services.db.setWatchState(watch.id, {
          nextPollAfter: retryAfter,
          lastRateLimitAt: new Date().toISOString()
        });
        logger.warn("Spacescan rate limited address polling", {
          chat_id: watch.chat_id,
          target: watch.target,
          next_poll_after: new Date(retryAfter).toISOString()
        });
        continue;
      }
      logger.warn("Address poll failed", {
        chat_id: watch.chat_id,
        target: watch.target,
        error: error instanceof Error ? error.message : String(error)
      });
    } finally {
      await sleep(services.config.SPACESCAN_REQUEST_DELAY_MS);
    }
  }
}

async function pollMarketAlerts(services: Services): Promise<void> {
  const watches = services.db.listAllActiveWatches("market_alert");
  for (const watch of watches) {
    try {
      const state = services.db.getWatchState<MarketAlertState>(watch.id, {});
      const snapshot = await fetchDexiePairSnapshot(fetch, services.config.DEXIE_API_BASE, watch.target);
      const summary = summarizeTwentyFourHours(snapshot.trades);
      const now = Date.now();
      const threshold = services.config.MARKET_ALERT_THRESHOLD;
      const cooldownMs = services.config.MARKET_ALERT_COOLDOWN_MS;
      const cooldownActive = typeof state.lastAlertAt === "number" && now - state.lastAlertAt < cooldownMs;
      const shouldAlert = summary.change !== undefined && Math.abs(summary.change) >= threshold && !cooldownActive;

      if (shouldAlert) {
        await sendTxAlert(
          services.bot,
          watch.chat_id,
          formatMarketAlertMessage(snapshot, threshold, cooldownMs)
        );
        services.db.setWatchState(watch.id, {
          ...state,
          lastAlertAt: now,
          lastAlertDirection: summary.direction,
          lastObservedPrice: snapshot.price ?? null,
          lastCheckedAt: new Date().toISOString()
        });
      } else {
        services.db.setWatchState(watch.id, {
          ...state,
          lastObservedPrice: snapshot.price ?? null,
          lastCheckedAt: new Date().toISOString()
        });
      }
    } catch (error) {
      logger.warn("Market alert poll failed", {
        chat_id: watch.chat_id,
        target: watch.target,
        error: error instanceof Error ? error.message : String(error),
        status: error instanceof DexieApiError ? error.status : undefined
      });
    }
  }
}

function isTokenBuyTrade(trade: { side?: string }): boolean {
  // Dexie historical trade type is offer-side oriented. For TOKEN_XCH pairs,
  // a user buying the token with XCH can appear as a "sell" trade.
  return trade.side?.toLowerCase() === "sell";
}

function tradeAmount(trade: { baseVolume?: number; amount?: number }): number | undefined {
  return trade.baseVolume ?? trade.amount;
}

function normalizeCollectionInput(input: string): string {
  return input.trim().toLowerCase();
}

function saleMatchesCollection(sale: NftSaleSnapshot, target: string): boolean {
  const normalized = normalizeCollectionInput(target);
  return [sale.collectionId, sale.collectionName]
    .filter((value): value is string => Boolean(value))
    .some((value) => normalizeCollectionInput(value) === normalized);
}

async function pollBuyAlerts(services: Services): Promise<void> {
  const watches = services.db.listAllActiveWatches("buy_alert");
  for (const watch of watches) {
    try {
      const state = services.db.getWatchState<BuyAlertState>(watch.id, {});
      const meta = parseJson<BuyAlertMeta>(watch.meta_json, {});
      let displayTickerId = meta.displayTickerId;
      if (!displayTickerId) {
        const snapshot = await fetchDexiePairSnapshot(fetch, services.config.DEXIE_API_BASE, watch.target).catch(() => undefined);
        if (snapshot) {
          const [fallbackBase, fallbackQuote = "XCH"] = snapshot.tickerId.split("_", 2);
          displayTickerId = `${snapshot.baseCode ?? fallbackBase}_${snapshot.targetCode ?? fallbackQuote}`;
        }
      }
      const fetchedTrades = await fetchDexieTrades(fetch, services.config.DEXIE_API_BASE, watch.target, 25);
      const trades = await attachDexieOfferIds(fetch, services.config.DEXIE_API_BASE, watch.target, fetchedTrades).catch(() => fetchedTrades);
      const ordered = trades.slice().sort((a, b) => (a.timestampMs ?? 0) - (b.timestampMs ?? 0));

      for (const trade of ordered) {
        const eventType = "token_buy_trade";
        const alreadySeen = services.db.hasSeenEvent(watch.id, eventType, trade.id);
        if (alreadySeen) {
          continue;
        }

        if (!isTokenBuyTrade(trade)) {
          services.db.markSeenEvent(watch.id, eventType, trade.id);
          continue;
        }

        const amount = tradeAmount(trade);
        if (typeof meta.minAmount === "number" && ((amount ?? 0) < meta.minAmount)) {
          services.db.markSeenEvent(watch.id, eventType, trade.id);
          continue;
        }

        const xchUsd = await getCachedXchUsd(fetch, services.config);
        if (meta.platform === "discord") {
          if (!services.discord) {
            logger.warn("Discord buy alert skipped; Discord bot is not available", {
              chat_id: watch.chat_id,
              target: watch.target,
              trade_id: trade.id
            });
            continue;
          }
          await services.discord.sendBuyAlert(watch.chat_id, {
            tickerId: watch.target,
            displayTickerId: displayTickerId ?? watch.target,
            trade,
            minAmount: meta.minAmount,
            emoji: meta.emoji,
            xchUsd
          });
        } else {
          await sendTxAlert(
            services.bot,
            watch.chat_id,
            formatBuyAlertMessage(watch.target, trade, meta.minAmount, displayTickerId, meta.emoji, xchUsd)
          );
        }
        logger.info("Buy alert sent", {
          chat_id: watch.chat_id,
          target: watch.target,
          display_ticker_id: displayTickerId,
          trade_id: trade.id,
          amount
        });
        services.db.markSeenEvent(watch.id, eventType, trade.id);
      }

      services.db.setWatchState(watch.id, {
        ...state,
        lastCheckedAt: new Date().toISOString()
      });
    } catch (error) {
      logger.warn("Buy alert poll failed", {
        chat_id: watch.chat_id,
        target: watch.target,
        error: error instanceof Error ? error.message : String(error),
        status: error instanceof DexieApiError ? error.status : undefined
      });
    }
  }
}

async function pollNftBuyAlerts(services: Services): Promise<void> {
  const watches = services.db.listAllActiveWatches("nft_buy_alert");
  if (watches.length === 0) {
    return;
  }

  const sales = await fetchDexieNftSales(fetch, services.config.DEXIE_API_BASE, 100).catch((error) => {
    logger.warn("NFT sales fetch failed", {
      error: error instanceof Error ? error.message : String(error),
      status: error instanceof DexieApiError ? error.status : undefined
    });
    return [];
  });
  if (sales.length === 0) {
    return;
  }
  const ordered = sales.slice().sort((a, b) => {
    const left = a.completedAt ? Date.parse(a.completedAt) : 0;
    const right = b.completedAt ? Date.parse(b.completedAt) : 0;
    return left - right;
  });

  for (const watch of watches) {
    try {
      const state = services.db.getWatchState<NftBuyAlertState>(watch.id, {});
      const meta = parseJson<NftBuyAlertMeta>(watch.meta_json, {});

      for (const sale of ordered) {
        const eventType = "nft_buy_offer";
        if (!saleMatchesCollection(sale, watch.target)) {
          continue;
        }
        if (services.db.hasSeenEvent(watch.id, eventType, sale.offerId)) {
          continue;
        }
        if (typeof meta.minXch === "number" && ((sale.priceXch ?? 0) < meta.minXch)) {
          services.db.markSeenEvent(watch.id, eventType, sale.offerId);
          continue;
        }

        const xchUsd = await getCachedXchUsd(fetch, services.config);
        if (meta.platform === "discord") {
          if (!services.discord) {
            logger.warn("Discord NFT buy alert skipped; Discord bot is not available", {
              chat_id: watch.chat_id,
              target: watch.target,
              offer_id: sale.offerId
            });
            continue;
          }
          await services.discord.sendNftBuyAlert(watch.chat_id, sale, xchUsd);
        } else {
          await sendNftBuyAlert(
            services.bot,
            watch.chat_id,
            sale,
            formatNftBuyAlertMessage(sale, xchUsd)
          );
        }
        services.db.markSeenEvent(watch.id, eventType, sale.offerId);
        logger.info("NFT buy alert sent", {
          chat_id: watch.chat_id,
          target: watch.target,
          collection: sale.collectionName,
          offer_id: sale.offerId,
          price_xch: sale.priceXch
        });
      }

      services.db.setWatchState(watch.id, {
        ...state,
        lastCheckedAt: new Date().toISOString()
      });
    } catch (error) {
      logger.warn("NFT buy alert poll failed", {
        chat_id: watch.chat_id,
        target: watch.target,
        error: error instanceof Error ? error.message : String(error),
        status: error instanceof DexieApiError ? error.status : undefined
      });
    }
  }
}

export function startPollers(services: Services): () => void {
  const stopHandles: Array<ReturnType<typeof setInterval>> = [];
  const schedule = (intervalMs: number, task: () => Promise<void>) => {
    const gate = createGate();
    void gate(task);
    const handle = setInterval(() => {
      void gate(task);
    }, intervalMs);
    stopHandles.push(handle);
  };

  schedule(Math.max(services.config.MARKET_ALERT_POLL_INTERVAL_MS, 300_000), async () => {
    await pollMarketAlerts(services);
  });
  schedule(Math.max(services.config.BUY_ALERT_POLL_INTERVAL_MS, 60_000), async () => {
    await pollBuyAlerts(services);
  });
  schedule(Math.max(services.config.NFT_ALERT_POLL_INTERVAL_MS, 60_000), async () => {
    await pollNftBuyAlerts(services);
  });

  return () => {
    for (const handle of stopHandles) {
      clearInterval(handle);
    }
  };
}
