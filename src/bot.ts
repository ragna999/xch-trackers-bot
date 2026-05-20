import { Telegraf, type Context } from "telegraf";
import type { AppConfig } from "./config.js";
import { attachDexieOfferIds, DexieApiError, fetchDexieNftSales, fetchDexiePairSnapshot, fetchDexieTrades, fetchDexieTrendingTickers, normalizeTickerInput } from "./dexie.js";
import { formatBalance, formatBuyAlertSetup, formatMarketAlertSetup, formatNftBuyAlertSetup, formatOrderbookDepth, formatPairReport, formatPairSnapshot, formatPriceMove, formatRecentTrades, formatTrendingReport, formatTxAlert } from "./format.js";
import { isGroupChat, isPrivateChat } from "./policies.js";
import type { AppDatabase } from "./db.js";
import { fetchXchBalance, SpacescanApiError } from "./spacescan.js";
import { escapeHtml, formatNumber, parseJson } from "./utils.js";
import { logger } from "./logger.js";
import type { NftSaleSnapshot, TrendingTimeframe } from "./types.js";

type BotServices = {
  db: AppDatabase;
  config: AppConfig;
};

const API_COMMAND_COOLDOWN_MS = 5_000;
const apiCommandCooldowns = new Map<string, number>();
const apiHeavyCommands = new Set([
  "price",
  "recent",
  "trending",
  "watch_pair",
  "watch_offer_asset",
  "balance",
  "alert_pair",
  "alert_buy",
  "alert_nft_buy"
]);

function getArg(ctx: Context): string {
  const text = ctx.message && "text" in ctx.message ? ctx.message.text : "";
  return text.split(/\s+/).slice(1).join(" ").trim();
}

function getCommandName(ctx: Context): string | undefined {
  const text = ctx.message && "text" in ctx.message ? ctx.message.text : "";
  const match = text.match(/^\/([a-zA-Z0-9_]+)(?:@\w+)?(?:\s|$)/);
  return match?.[1]?.toLowerCase();
}

function getArgs(ctx: Context): string[] {
  const text = ctx.message && "text" in ctx.message ? ctx.message.text : "";
  return text.split(/\s+/).slice(1).filter(Boolean);
}

async function replyHtml(ctx: Context, text: string): Promise<void> {
  await ctx.reply(text, {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true }
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    })
  ]);
}

async function requireGroupAdmin(ctx: Context): Promise<boolean> {
  if (!isGroupChat(ctx) || !ctx.from || !ctx.chat) {
    return true;
  }
  const member = await withTimeout(
    ctx.telegram.getChatMember(ctx.chat.id, ctx.from.id),
    10_000,
    "Telegram getChatMember"
  ).catch((error) => {
    logger.warn("Group admin check failed", {
      chat_id: ctx.chat?.id,
      user_id: ctx.from?.id,
      error: error instanceof Error ? error.message : String(error)
    });
    return undefined;
  });
  const allowed = member && (member.status === "creator" || member.status === "administrator");
  if (!allowed) {
    await replyHtml(ctx, "This command is restricted to group admins.");
  }
  return Boolean(allowed);
}

async function replyDexieError(ctx: Context, error: unknown, input: string): Promise<void> {
  if (error instanceof DexieApiError && error.status === 400) {
    await replyHtml(
      ctx,
      [
        `Dexie does not recognize <code>${escapeHtml(input)}</code>.`,
        "Try the full asset id, or check the pair on Dexie assets.",
        `Normalized ticker tried: <code>${escapeHtml(normalizeTickerInput(input))}</code>`
      ].join("\n")
    );
    return;
  }
  if (error instanceof DexieApiError) {
    await replyHtml(ctx, "Dexie data is temporarily unavailable. Please try again in a moment.");
    return;
  }
  throw error;
}

async function replySpacescanError(ctx: Context, error: unknown): Promise<void> {
  if (error instanceof SpacescanApiError && error.status === 429) {
    await replyHtml(ctx, "Spacescan is rate-limiting requests right now. Please try again in about 15 minutes.");
    return;
  }
  throw error;
}

function formatMarketAlertList(chatId: string, db: AppDatabase): string {
  const watches = db.listWatches(chatId);
  const marketAlerts = watches.filter((watch) => watch.kind === "market_alert");
  const buyAlerts = watches.filter((watch) => watch.kind === "buy_alert");
  const nftBuyAlerts = watches.filter((watch) => watch.kind === "nft_buy_alert");
  if (marketAlerts.length === 0 && buyAlerts.length === 0 && nftBuyAlerts.length === 0) {
    return [
      "<b>Active alerts</b>",
      "------------------------------",
      "No market alerts are set."
    ].join("\n");
  }
  const lines = [
    "<b>Active alerts</b>",
    "------------------------------"
  ];
  if (marketAlerts.length > 0) {
    lines.push(
      "<b>24h price move</b>",
      ...marketAlerts.map((watch) => `- Pair: <code>${escapeHtml(watch.target)}</code>`)
    );
  }
  if (buyAlerts.length > 0) {
    lines.push(
      "",
      "<b>Token buy trades</b>",
      ...buyAlerts.map((watch) => {
        const meta = parseJson<{ minAmount?: number; displayTickerId?: string; emoji?: string }>(watch.meta_json, {});
        const suffix = typeof meta.minAmount === "number" ? `, min <code>${escapeHtml(formatNumber(meta.minAmount, 4))}</code>` : "";
        const emoji = meta.emoji ? `, emoji ${escapeHtml(meta.emoji)}` : "";
        return `- Pair: <code>${escapeHtml(meta.displayTickerId ?? watch.target)}</code>${suffix}${emoji}`;
      })
    );
  }
  if (nftBuyAlerts.length > 0) {
    lines.push(
      "",
      "<b>NFT buy trades</b>",
      ...nftBuyAlerts.map((watch) => {
        const meta = parseJson<{ minXch?: number; collectionDisplay?: string }>(watch.meta_json, {});
        const suffix = typeof meta.minXch === "number" ? `, min <code>${escapeHtml(formatNumber(meta.minXch, 4))}</code> XCH` : "";
        return `- Collection: <code>${escapeHtml(meta.collectionDisplay ?? watch.target)}</code>${suffix}`;
      })
    );
  }
  return lines.join("\n");
}

function hasWatch(db: AppDatabase, chatId: string, kind: "buy_alert" | "nft_buy_alert", target: string): boolean {
  return db.listWatches(chatId).some((watch) => watch.kind === kind && watch.target === target);
}

function countWatches(db: AppDatabase, chatId: string, kind: "buy_alert" | "nft_buy_alert"): number {
  return db.listWatches(chatId).filter((watch) => watch.kind === kind).length;
}

function addressTrackingDisabledMessage(): string {
  return "Address tracking is temporarily disabled due to Spacescan API limits.";
}

async function handleWatchAddress(ctx: Context, services: BotServices): Promise<void> {
  await replyHtml(ctx, addressTrackingDisabledMessage());
}

async function handleUnwatchAddress(ctx: Context, db: AppDatabase): Promise<void> {
  await replyHtml(ctx, addressTrackingDisabledMessage());
}

async function handlePrice(ctx: Context, services: BotServices): Promise<void> {
  const tickerId = getArg(ctx);
  if (!tickerId) {
    await replyHtml(ctx, "Usage: <code>/price &lt;ticker_id&gt;</code>\nExample: <code>/price DBX_XCH</code>");
    return;
  }
  if (!isPrivateChat(ctx) && !isGroupChat(ctx)) {
    return;
  }
  try {
    const snapshot = await fetchDexiePairSnapshot(fetch, services.config.DEXIE_API_BASE, tickerId);
    await replyHtml(ctx, formatPairSnapshot(snapshot));
  } catch (error) {
    await replyDexieError(ctx, error, tickerId);
  }
}

async function handleRecent(ctx: Context, services: BotServices): Promise<void> {
  const tickerId = getArg(ctx);
  if (!tickerId) {
    await replyHtml(ctx, "Usage: <code>/recent &lt;ticker_id&gt;</code>\nExample: <code>/recent DBX_XCH</code>");
    return;
  }
  try {
    const normalizedTickerId = normalizeTickerInput(tickerId);
    const trades = await fetchDexieTrades(fetch, services.config.DEXIE_API_BASE, normalizedTickerId, 20);
    const enrichedTrades = await attachDexieOfferIds(fetch, services.config.DEXIE_API_BASE, normalizedTickerId, trades).catch(() => trades);
    await replyHtml(ctx, formatRecentTrades(enrichedTrades, normalizedTickerId));
  } catch (error) {
    await replyDexieError(ctx, error, tickerId);
  }
}

function parseTrendingTimeframe(input: string): TrendingTimeframe | undefined {
  const normalized = input.trim().toLowerCase();
  if (!normalized || normalized === "1d" || normalized === "24h") {
    return "1d";
  }
  if (normalized === "7d" || normalized === "1w") {
    return "7d";
  }
  if (normalized === "30d" || normalized === "1m") {
    return "30d";
  }
  return undefined;
}

async function handleTrending(ctx: Context, services: BotServices): Promise<void> {
  const input = getArg(ctx);
  const timeframe = parseTrendingTimeframe(input);
  if (!timeframe) {
    await replyHtml(ctx, "Usage: <code>/trending [1d|7d|30d]</code>\nExample: <code>/trending 1d</code>");
    return;
  }
  if (!isPrivateChat(ctx) && !isGroupChat(ctx)) {
    return;
  }
  try {
    const tickers = await fetchDexieTrendingTickers(fetch, services.config.DEXIE_API_BASE, timeframe);
    await replyHtml(ctx, formatTrendingReport(tickers, timeframe, 5));
  } catch (error) {
    await replyDexieError(ctx, error, "trending");
  }
}

async function handleBalance(ctx: Context, services: BotServices): Promise<void> {
  const address = getArg(ctx);
  if (!address) {
    await replyHtml(ctx, "Usage: <code>/balance &lt;xch_address&gt;</code>");
    return;
  }
  if (!isPrivateChat(ctx)) {
    await replyHtml(ctx, "Balance lookup is only available in DM.");
    return;
  }
  try {
    const balance = await fetchXchBalance(fetch, services.config.SPACESCAN_API_BASE, address);
    await replyHtml(ctx, formatBalance(address, balance));
  } catch (error) {
    await replySpacescanError(ctx, error);
  }
}

async function handleStatus(ctx: Context, db: AppDatabase): Promise<void> {
  await replyHtml(ctx, addressTrackingDisabledMessage());
}

async function handlePairReport(ctx: Context, services: BotServices): Promise<void> {
  const tickerId = getArg(ctx);
  if (!tickerId) {
    await replyHtml(ctx, "Usage: <code>/watch_pair &lt;ticker_id&gt;</code>\nExample: <code>/watch_pair DBX_XCH</code>");
    return;
  }
  if (!isPrivateChat(ctx) && !isGroupChat(ctx)) {
    return;
  }
  try {
    const snapshot = await fetchDexiePairSnapshot(fetch, services.config.DEXIE_API_BASE, tickerId);
    await replyHtml(ctx, formatPairReport(snapshot));
  } catch (error) {
    await replyDexieError(ctx, error, tickerId);
  }
}

async function handleOfferAssetDepth(ctx: Context, services: BotServices): Promise<void> {
  const asset = getArg(ctx);
  if (!asset) {
    await replyHtml(ctx, "Usage: <code>/watch_offer_asset &lt;asset&gt;</code>\nExample: <code>/watch_offer_asset DBX</code>");
    return;
  }
  if (!isPrivateChat(ctx) && !isGroupChat(ctx)) {
    return;
  }
  try {
    const snapshot = await fetchDexiePairSnapshot(fetch, services.config.DEXIE_API_BASE, asset);
    await replyHtml(ctx, formatOrderbookDepth(snapshot, 10));
  } catch (error) {
    await replyDexieError(ctx, error, asset);
  }
}

async function handleAlertPair(ctx: Context, services: BotServices): Promise<void> {
  const tickerId = getArg(ctx);
  if (!tickerId) {
    await replyHtml(ctx, "Usage: <code>/alert_pair &lt;ticker_id&gt;</code>\nExample: <code>/alert_pair DBX_XCH</code>");
    return;
  }
  if (!isPrivateChat(ctx) && !isGroupChat(ctx)) {
    return;
  }
  if (!await requireGroupAdmin(ctx)) {
    return;
  }
  try {
    const snapshot = await fetchDexiePairSnapshot(fetch, services.config.DEXIE_API_BASE, tickerId);
    const watch = services.db.ensureWatch({
      chatId: String(ctx.chat?.id),
      kind: "market_alert",
      target: snapshot.tickerId,
      meta: {
        threshold: services.config.MARKET_ALERT_THRESHOLD,
        cooldownMs: services.config.MARKET_ALERT_COOLDOWN_MS
      }
    });
    services.db.setWatchState(watch.id, {
      lastCheckedAt: new Date().toISOString(),
      lastObservedPrice: snapshot.price ?? null
    });
    await replyHtml(ctx, formatMarketAlertSetup(snapshot, services.config.MARKET_ALERT_THRESHOLD, services.config.MARKET_ALERT_COOLDOWN_MS));
  } catch (error) {
    await replyDexieError(ctx, error, tickerId);
  }
}

async function handleUnalertPair(ctx: Context, services: BotServices): Promise<void> {
  const tickerId = getArg(ctx);
  if (!tickerId) {
    await replyHtml(ctx, "Usage: <code>/unalert_pair &lt;ticker_id&gt;</code>\nExample: <code>/unalert_pair DBX_XCH</code>");
    return;
  }
  if (!isPrivateChat(ctx) && !isGroupChat(ctx)) {
    return;
  }
  if (!await requireGroupAdmin(ctx)) {
    return;
  }
  const normalizedTickerId = normalizeTickerInput(tickerId);
  const chatId = String(ctx.chat?.id);
  let removed = services.db.removeWatch(chatId, "market_alert", normalizedTickerId);
  if (!removed) {
    try {
      const snapshot = await fetchDexiePairSnapshot(fetch, services.config.DEXIE_API_BASE, tickerId);
      removed = services.db.removeWatch(chatId, "market_alert", snapshot.tickerId);
    } catch {
      // Keep the user-facing response below based on the normalized input.
    }
  }
  await replyHtml(ctx, removed ? `Market alert removed: <code>${escapeHtml(tickerId)}</code>` : `No market alert found for <code>${escapeHtml(tickerId)}</code>`);
}

async function handleAlertBuy(ctx: Context, services: BotServices): Promise<void> {
  const args = getArgs(ctx);
  const tickerId = args[0];
  const maybeMinAmount = args[1] !== undefined ? Number(args[1]) : undefined;
  const hasMinAmount = maybeMinAmount !== undefined && Number.isFinite(maybeMinAmount);
  const minAmount = hasMinAmount ? maybeMinAmount : undefined;
  const emoji = hasMinAmount ? args.slice(2).join(" ").trim() || undefined : args.slice(1).join(" ").trim() || undefined;
  if (!tickerId || (minAmount !== undefined && minAmount <= 0)) {
    await replyHtml(ctx, "Usage: <code>/alert_buy &lt;ticker_id&gt; [min_amount] [emoji]</code>\nExample: <code>/alert_buy DBX_XCH 1000 🚀</code>");
    return;
  }
  if (!isGroupChat(ctx)) {
    await replyHtml(ctx, "Buy alerts are only available in groups.");
    return;
  }
  logger.info("Received alert_buy command", {
    chat_id: ctx.chat?.id,
    user_id: ctx.from?.id,
    ticker_id: tickerId,
    min_amount: minAmount,
    emoji
  });
  await replyHtml(ctx, "Checking group permissions...");
  if (!await requireGroupAdmin(ctx)) {
    return;
  }
  try {
    logger.info("Setting buy alert", {
      chat_id: ctx.chat?.id,
      ticker_id: tickerId,
      min_amount: minAmount,
      emoji
    });
    await replyHtml(ctx, "Setting buy alert...");
    const snapshot = await fetchDexiePairSnapshot(fetch, services.config.DEXIE_API_BASE, tickerId);
    const displayTickerId = `${snapshot.baseCode ?? snapshot.tickerId.split("_", 2)[0]}_${snapshot.targetCode ?? snapshot.tickerId.split("_", 2)[1] ?? "XCH"}`;
    logger.info("Resolved buy alert pair", {
      chat_id: ctx.chat?.id,
      ticker_id: tickerId,
      resolved_ticker_id: snapshot.tickerId,
      display_ticker_id: displayTickerId
    });
    const chatId = String(ctx.chat?.id);
    const isUpdate = hasWatch(services.db, chatId, "buy_alert", snapshot.tickerId);
    if (!isUpdate && countWatches(services.db, chatId, "buy_alert") >= services.config.MAX_BUY_ALERTS_PER_CHAT) {
      await replyHtml(
        ctx,
        `This group already has <code>${services.config.MAX_BUY_ALERTS_PER_CHAT}</code> token buy alerts. Remove one with <code>/unalert_buy &lt;ticker_id&gt;</code> before adding another.`
      );
      return;
    }
    const watch = services.db.ensureWatch({
      chatId,
      kind: "buy_alert",
      target: snapshot.tickerId,
      meta: {
        minAmount,
        displayTickerId,
        emoji
      }
    });
    const recentTrades = await fetchDexieTrades(fetch, services.config.DEXIE_API_BASE, snapshot.tickerId, 25).catch(() => []);
    for (const trade of recentTrades) {
      services.db.markSeenEvent(watch.id, "token_buy_trade", trade.id);
    }
    services.db.setWatchState(watch.id, {
      lastCheckedAt: new Date().toISOString()
    });
    await replyHtml(ctx, formatBuyAlertSetup(snapshot, minAmount, emoji));
    logger.info("Buy alert set", {
      chat_id: ctx.chat?.id,
      ticker_id: snapshot.tickerId,
      display_ticker_id: displayTickerId,
      watch_id: watch.id
    });
  } catch (error) {
    logger.warn("Set buy alert failed", {
      chat_id: ctx.chat?.id,
      ticker_id: tickerId,
      error: error instanceof Error ? error.message : String(error),
      status: error instanceof DexieApiError ? error.status : undefined
    });
    await replyDexieError(ctx, error, tickerId);
  }
}

async function handleUnalertBuy(ctx: Context, services: BotServices): Promise<void> {
  const tickerId = getArg(ctx);
  if (!tickerId) {
    await replyHtml(ctx, "Usage: <code>/unalert_buy &lt;ticker_id&gt;</code>\nExample: <code>/unalert_buy DBX_XCH</code>");
    return;
  }
  if (!isGroupChat(ctx)) {
    await replyHtml(ctx, "Buy alerts are only available in groups.");
    return;
  }
  if (!await requireGroupAdmin(ctx)) {
    return;
  }
  const normalizedTickerId = normalizeTickerInput(tickerId);
  const chatId = String(ctx.chat?.id);
  let removed = services.db.removeWatch(chatId, "buy_alert", normalizedTickerId);
  if (!removed) {
    try {
      const snapshot = await fetchDexiePairSnapshot(fetch, services.config.DEXIE_API_BASE, tickerId);
      removed = services.db.removeWatch(chatId, "buy_alert", snapshot.tickerId);
    } catch {
      // Keep the user-facing response below based on the normalized input.
    }
  }
  await replyHtml(ctx, removed ? `Buy alert removed: <code>${escapeHtml(tickerId)}</code>` : `No buy alert found for <code>${escapeHtml(tickerId)}</code>`);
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

async function handleAlertNftBuy(ctx: Context, services: BotServices): Promise<void> {
  const args = getArgs(ctx);
  const maybeMinXch = args.length > 1 ? Number(args[args.length - 1]) : undefined;
  const hasMinXch = maybeMinXch !== undefined && Number.isFinite(maybeMinXch);
  const collection = (hasMinXch ? args.slice(0, -1) : args).join(" ").trim();
  const minXch = hasMinXch ? maybeMinXch : undefined;
  if (!collection || (minXch !== undefined && minXch <= 0)) {
    await replyHtml(ctx, "Usage: <code>/alert_nft_buy &lt;collection_id_or_name&gt; [min_xch]</code>\nExample: <code>/alert_nft_buy MarmaLadys 1</code>");
    return;
  }
  if (!isGroupChat(ctx)) {
    await replyHtml(ctx, "NFT buy alerts are only available in groups.");
    return;
  }
  if (!await requireGroupAdmin(ctx)) {
    return;
  }

  const target = normalizeCollectionInput(collection);
  const chatId = String(ctx.chat?.id);
  const isUpdate = hasWatch(services.db, chatId, "nft_buy_alert", target);
  if (!isUpdate && countWatches(services.db, chatId, "nft_buy_alert") >= services.config.MAX_NFT_BUY_ALERTS_PER_CHAT) {
    await replyHtml(
      ctx,
      `This group already has <code>${services.config.MAX_NFT_BUY_ALERTS_PER_CHAT}</code> NFT buy alerts. Remove one with <code>/unalert_nft_buy &lt;collection&gt;</code> before adding another.`
    );
    return;
  }
  const watch = services.db.ensureWatch({
    chatId,
    kind: "nft_buy_alert",
    target,
    meta: {
      minXch,
      collectionDisplay: collection
    }
  });

  const recentSales = await fetchDexieNftSales(fetch, services.config.DEXIE_API_BASE, 100).catch(() => []);
  const matchingSales = recentSales.filter((sale) => saleMatchesCollection(sale, target));
  for (const sale of matchingSales) {
    services.db.markSeenEvent(watch.id, "nft_buy_offer", sale.offerId);
  }
  const display = matchingSales[0]?.collectionName ?? collection;
  services.db.setWatchState(watch.id, {
    lastCheckedAt: new Date().toISOString()
  });
  await replyHtml(ctx, formatNftBuyAlertSetup(display, minXch));
}

async function handleUnalertNftBuy(ctx: Context, services: BotServices): Promise<void> {
  const collection = getArg(ctx);
  if (!collection) {
    await replyHtml(ctx, "Usage: <code>/unalert_nft_buy &lt;collection_id_or_name&gt;</code>\nExample: <code>/unalert_nft_buy MarmaLadys</code>");
    return;
  }
  if (!isGroupChat(ctx)) {
    await replyHtml(ctx, "NFT buy alerts are only available in groups.");
    return;
  }
  if (!await requireGroupAdmin(ctx)) {
    return;
  }
  const target = normalizeCollectionInput(collection);
  const removed = services.db.removeWatch(String(ctx.chat?.id), "nft_buy_alert", target);
  await replyHtml(ctx, removed ? `NFT buy alert removed: <code>${escapeHtml(collection)}</code>` : `No NFT buy alert found for <code>${escapeHtml(collection)}</code>`);
}

async function handleAlerts(ctx: Context, db: AppDatabase): Promise<void> {
  if (!isPrivateChat(ctx) && !isGroupChat(ctx)) {
    return;
  }
  await replyHtml(ctx, formatMarketAlertList(String(ctx.chat?.id), db));
}

function introMessage(): string {
  return [
    "<b>Chia Market and Wallet Tracker</b>",
    "------------------------------",
    "",
    "Monitor Chia market movement, Dexie trades, orderbook depth, and wallet activity from Telegram.",
    "",
    "<b>Main tools</b>",
    "- Trending markets: top volume and gainers for 1d, 7d, and 30d windows.",
    "- Market snapshots: price, bid/ask, 24h direction.",
    "- Trade views: recent trades and orderbook depth.",
    "- Alerts: price move alerts, group token buy alerts, and group NFT buy alerts.",
    "- Wallet DM: on-demand XCH balance lookup.",
    "",
    "Use /help for commands, usage, and examples."
  ].join("\n");
}

function privacyMessage(): string {
  return [
    "<b>Privacy</b>",
    "------------------------------",
    "This bot stores the minimum state needed to run alerts:",
    "- Telegram chat id and basic chat metadata.",
    "- Active alert settings.",
    "- Seen event ids so old trades are not sent again.",
    "",
    "The bot does not ask for seed phrases or private keys.",
    "Address tracking is temporarily disabled. /balance is an on-demand Spacescan lookup."
  ].join("\n");
}

function pingMessage(): string {
  return [
    "<b>Pong!</b>",
    "Still awake, still watching the candles."
  ].join("\n");
}

function helpMessage(): string {
  return [
    "<b>Commands</b>",
    "------------------------------",
    "",
    "<b>Market</b>",
    "<code>/ping</code>",
    "Check whether the bot is responding.",
    "",
    "<code>/price &lt;ticker_id&gt;</code>",
    "Current price, Dexie link, bid/ask, and 24h trade direction.",
    "Example: <code>/price DBX_XCH</code>",
    "",
    "<code>/recent &lt;ticker_id&gt;</code>",
    "Recent trades from Dexie.",
    "Example: <code>/recent DBX_XCH</code>",
    "",
    "<code>/trending [1d|7d|30d]</code>",
    "Top 5 markets by XCH volume and top 5 gainers.",
    "Example: <code>/trending 1d</code>",
    "",
    "<code>/watch_pair &lt;ticker_id&gt;</code>",
    "24h market report. Snapshot only, not a subscription.",
    "Example: <code>/watch_pair DBX_XCH</code>",
    "",
    "<code>/watch_offer_asset &lt;asset&gt;</code>",
    "Top bid/ask depth for an asset.",
    "Example: <code>/watch_offer_asset DBX</code>",
    "",
    "<code>/alert_pair &lt;ticker_id&gt;</code>",
    "5% 24h price-move alert with a 1 hour cooldown.",
    "Example: <code>/alert_pair DBX_XCH</code>",
    "",
    "<code>/unalert_pair &lt;ticker_id&gt;</code>",
    "Remove a market alert.",
    "Example: <code>/unalert_pair DBX_XCH</code>",
    "",
    "<code>/alerts</code>",
    "List active alerts for this chat.",
    "",
    "<code>/alert_buy &lt;ticker_id&gt; [min_amount] [emoji]</code>",
    "Group-only admin command. Alerts new buy trades for a pair. Optional min_amount filters small buys. Optional emoji scales by USD value, 1 emoji per $5.",
    "Example: <code>/alert_buy DBX_XCH 1000 🚀</code>",
    "",
    "<code>/unalert_buy &lt;ticker_id&gt;</code>",
    "Group-only admin command. Removes a buy trade alert.",
    "Example: <code>/unalert_buy DBX_XCH</code>",
    "",
    "<code>/alert_nft_buy &lt;collection_id_or_name&gt; [min_xch]</code>",
    "Group-only admin command. Alerts completed NFT buys for a collection.",
    "Example: <code>/alert_nft_buy MarmaLadys 1</code>",
    "",
    "<code>/unalert_nft_buy &lt;collection_id_or_name&gt;</code>",
    "Group-only admin command. Removes an NFT buy alert.",
    "Example: <code>/unalert_nft_buy MarmaLadys</code>",
    "",
    "<b>Wallet DM only</b>",
    "<code>/balance &lt;xch_address&gt;</code>",
    "Current XCH balance.",
    "",
    "<code>/privacy</code>",
    "Show what state the bot stores.",
    "",
    "Address tracking commands are temporarily disabled due to Spacescan API limits."
  ].join("\n");
}

export function createBot(services: BotServices): Telegraf<Context> {
  const bot = new Telegraf<Context>(services.config.TELEGRAM_BOT_TOKEN);

  bot.use(async (ctx, next) => {
    if (ctx.chat) {
      services.db.upsertChat({
        chatId: String(ctx.chat.id),
        chatType: ctx.chat.type,
        title: "title" in ctx.chat ? ctx.chat.title ?? null : null,
        username: "username" in ctx.chat ? ctx.chat.username ?? null : null
      });
    }
    const command = getCommandName(ctx);
    if (command && apiHeavyCommands.has(command) && ctx.chat) {
      const key = `${ctx.chat.id}:${command}`;
      const now = Date.now();
      const last = apiCommandCooldowns.get(key) ?? 0;
      const remainingMs = API_COMMAND_COOLDOWN_MS - (now - last);
      if (remainingMs > 0) {
        await replyHtml(ctx, `Please wait <code>${Math.ceil(remainingMs / 1000)}</code>s before using <code>/${escapeHtml(command)}</code> again.`);
        return;
      }
      apiCommandCooldowns.set(key, now);
    }
    await next();
  });

  bot.start(async (ctx) => {
    await replyHtml(ctx, introMessage());
  });

  bot.command("help", async (ctx) => {
    await replyHtml(ctx, helpMessage());
  });

  bot.command("ping", async (ctx) => {
    await replyHtml(ctx, pingMessage());
  });

  bot.command("privacy", async (ctx) => {
    await replyHtml(ctx, privacyMessage());
  });

  bot.command("status", async (ctx) => {
    await handleStatus(ctx, services.db);
  });

  bot.command("price", async (ctx) => {
    await handlePrice(ctx, services);
  });

  bot.command("recent", async (ctx) => {
    await handleRecent(ctx, services);
  });

  bot.command("trending", async (ctx) => {
    await handleTrending(ctx, services);
  });

  bot.command("balance", async (ctx) => {
    await handleBalance(ctx, services);
  });

  bot.command("watch_pair", async (ctx) => {
    await handlePairReport(ctx, services);
  });

  bot.command("watch_offer_asset", async (ctx) => {
    await handleOfferAssetDepth(ctx, services);
  });

  bot.command("alert_pair", async (ctx) => {
    await handleAlertPair(ctx, services);
  });

  bot.command("unalert_pair", async (ctx) => {
    await handleUnalertPair(ctx, services);
  });

  bot.command("alerts", async (ctx) => {
    await handleAlerts(ctx, services.db);
  });

  bot.command("alert_buy", async (ctx) => {
    await handleAlertBuy(ctx, services);
  });

  bot.command("unalert_buy", async (ctx) => {
    await handleUnalertBuy(ctx, services);
  });

  bot.command("alert_nft_buy", async (ctx) => {
    await handleAlertNftBuy(ctx, services);
  });

  bot.command("unalert_nft_buy", async (ctx) => {
    await handleUnalertNftBuy(ctx, services);
  });

  bot.command("watch_address", async (ctx) => {
    await handleWatchAddress(ctx, services);
  });

  bot.command("unwatch_address", async (ctx) => {
    await handleUnwatchAddress(ctx, services.db);
  });

  bot.catch((error, ctx) => {
    logger.error("Telegram handler error", {
      error: error instanceof Error ? error.message : String(error),
      chat_id: ctx.chat?.id,
      command: ctx.message && "text" in ctx.message ? ctx.message.text : undefined
    });
    if (ctx.chat && getCommandName(ctx)) {
      void replyHtml(ctx, "Something went wrong while processing that command. Please try again in a moment.").catch((replyError) => {
        logger.warn("Failed to send command error reply", {
          chat_id: ctx.chat?.id,
          error: replyError instanceof Error ? replyError.message : String(replyError)
        });
      });
    }
  });

  return bot;
}

export async function sendPriceAlert(bot: Telegraf<Context>, chatId: string, tickerId: string, previous: number | undefined, current: number | undefined): Promise<void> {
  await bot.telegram.sendMessage(chatId, formatPriceMove(tickerId, previous, current), {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true }
  });
}

export async function sendOfferAlert(bot: Telegraf<Context>, chatId: string, message: string): Promise<void> {
  await bot.telegram.sendMessage(chatId, message, {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true }
  });
}

export async function sendTxAlert(bot: Telegraf<Context>, chatId: string, message: string): Promise<void> {
  await bot.telegram.sendMessage(chatId, message, {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true }
  });
}

export async function sendNftBuyAlert(bot: Telegraf<Context>, chatId: string, sale: NftSaleSnapshot, message: string): Promise<void> {
  if (!sale.imageUrl) {
    await sendTxAlert(bot, chatId, message);
    return;
  }
  try {
    await bot.telegram.sendPhoto(chatId, sale.imageUrl, {
      caption: message,
      parse_mode: "HTML"
    });
  } catch (error) {
    logger.warn("NFT image alert failed, falling back to text", {
      chat_id: chatId,
      image_url: sale.imageUrl,
      error: error instanceof Error ? error.message : String(error)
    });
    await sendTxAlert(bot, chatId, message);
  }
}

export { handleBalance, handlePrice, handleRecent, handleStatus };
