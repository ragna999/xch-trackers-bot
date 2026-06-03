import {
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  PermissionFlagsBits,
  type Message
} from "discord.js";
import type { AppConfig } from "./config.js";
import type { AppDatabase } from "./db.js";
import {
  DexieApiError,
  fetchDexieNftSales,
  fetchDexiePairSnapshot,
  fetchDexieTrades,
  normalizeTickerInput
} from "./dexie.js";
import { dexieMarketUrl } from "./format.js";
import { logger } from "./logger.js";
import type { NftSaleSnapshot, TradeSnapshot, WatchRecord } from "./types.js";
import { formatNumber, parseJson } from "./utils.js";

type DiscordServices = {
  db: AppDatabase;
  config: AppConfig;
};

type BuyAlertMeta = {
  platform?: "discord" | "telegram";
  minAmount?: number;
  displayTickerId?: string;
  emoji?: string;
};

type NftBuyAlertMeta = {
  platform?: "discord" | "telegram";
  minXch?: number;
  collectionDisplay?: string;
};

type DiscordErrorLike = {
  code?: number | string;
  status?: number;
  message?: string;
};

export type DiscordAlertSink = {
  sendBuyAlert(channelId: string, params: {
    tickerId: string;
    displayTickerId: string;
    trade: TradeSnapshot;
    minAmount?: number;
    emoji?: string;
    xchUsd?: number;
  }): Promise<void>;
  sendNftBuyAlert(channelId: string, sale: NftSaleSnapshot, xchUsd?: number): Promise<void>;
};

function normalizeCollectionInput(input: string): string {
  return input.trim().toLowerCase();
}

function saleMatchesCollection(sale: NftSaleSnapshot, target: string): boolean {
  const normalized = normalizeCollectionInput(target);
  return [sale.collectionId, sale.collectionName]
    .filter((value): value is string => Boolean(value))
    .some((value) => normalizeCollectionInput(value) === normalized);
}

function splitTickerId(tickerId: string): { base: string; quote: string } {
  const [base = "base", quote = "XCH"] = tickerId.split("_", 2);
  return { base, quote };
}

function discordMarketUrl(displayTickerId: string): string {
  const { base, quote } = splitTickerId(displayTickerId);
  return `https://dexie.space/offers/${encodeURIComponent(base)}/${encodeURIComponent(quote)}`;
}

function offerUrl(offerId: string): string {
  return `https://dexie.space/offers/${encodeURIComponent(offerId)}`;
}

function usdValue(xchValue: number | undefined, xchUsd: number | undefined): string | undefined {
  if (xchValue === undefined || xchUsd === undefined) {
    return undefined;
  }
  return `$${formatNumber(xchValue * xchUsd, xchValue * xchUsd >= 1 ? 2 : 4)}`;
}

const BUY_ALERT_EMOJI_USD_STEP = 5;

function repeatEmoji(emoji: string | undefined, xchValue: number | undefined, xchUsd: number | undefined): string | undefined {
  if (!emoji) {
    return undefined;
  }
  const value = xchValue !== undefined && xchUsd !== undefined ? xchValue * xchUsd : undefined;
  const count = value !== undefined && value > 0
    ? Math.max(1, Math.min(20, Math.floor(value / BUY_ALERT_EMOJI_USD_STEP)))
    : 1;
  return emoji.repeat(count);
}

function formatMaybeNumber(value: number | undefined, digits: number): string {
  return value === undefined ? "n/a" : formatNumber(value, digits);
}

function buyAlertEmbed(params: {
  tickerId: string;
  displayTickerId: string;
  trade: TradeSnapshot;
  minAmount?: number;
  emoji?: string;
  xchUsd?: number;
}): EmbedBuilder {
  const { base, quote } = splitTickerId(params.displayTickerId);
  const amount = params.trade.baseVolume ?? params.trade.amount;
  const value = params.trade.targetVolume;
  const usd = usdValue(value, params.xchUsd);
  const emojiLine = repeatEmoji(params.emoji, value, params.xchUsd);
  const embed = new EmbedBuilder()
    .setTitle("Token buy alert")
    .setURL(discordMarketUrl(params.displayTickerId))
    .setColor(0x2ecc71)
    .addFields(
      { name: "Pair", value: params.displayTickerId, inline: true },
      { name: "Amount", value: `${formatMaybeNumber(amount, 4)} ${base}`, inline: true },
      { name: "Value", value: value === undefined ? "n/a" : `${formatNumber(value, 4)} ${quote}${usd ? ` (${usd})` : ""}`, inline: true },
      { name: "Price", value: params.trade.price === undefined ? "n/a" : `${formatNumber(params.trade.price, 8)} ${quote} per ${base}`, inline: true }
    );
  if (emojiLine) {
    embed.setDescription(emojiLine);
  }
  if (params.minAmount !== undefined) {
    embed.addFields({ name: "Minimum", value: `${formatNumber(params.minAmount, 4)} ${base}`, inline: true });
  }
  if (params.trade.offerId) {
    embed.addFields({ name: "Offer", value: `[${params.trade.offerId}](${offerUrl(params.trade.offerId)})`, inline: false });
  } else {
    embed.addFields({ name: "Trade", value: params.trade.id, inline: false });
  }
  return embed;
}

function nftAlertEmbed(sale: NftSaleSnapshot, xchUsd?: number): EmbedBuilder {
  const usd = usdValue(sale.priceXch, xchUsd);
  const embed = new EmbedBuilder()
    .setTitle("NFT buy alert")
    .setURL(offerUrl(sale.offerId))
    .setColor(0x9b59b6)
    .addFields(
      { name: "Collection", value: sale.collectionName ?? "n/a", inline: true },
      { name: "NFT", value: sale.nftName ?? "n/a", inline: true },
      { name: "Price", value: sale.priceXch === undefined ? "n/a" : `${formatNumber(sale.priceXch, 4)} XCH${usd ? ` (${usd})` : ""}`, inline: true },
      { name: "Offer", value: `[${sale.offerId}](${offerUrl(sale.offerId)})`, inline: false }
    );
  if (sale.imageUrl) {
    embed.setImage(sale.imageUrl);
  }
  return embed;
}

function isDiscordWatch(watch: WatchRecord): boolean {
  const meta = parseJson<{ platform?: string }>(watch.meta_json, {});
  return meta.platform === "discord";
}

function formatAlerts(watches: WatchRecord[]): string {
  const active = watches.filter(isDiscordWatch);
  const buyAlerts = active.filter((watch) => watch.kind === "buy_alert");
  const nftAlerts = active.filter((watch) => watch.kind === "nft_buy_alert");
  if (buyAlerts.length === 0 && nftAlerts.length === 0) {
    return "No Discord alerts are set in this channel.";
  }
  const lines = ["Active Discord alerts"];
  for (const watch of buyAlerts) {
    const meta = parseJson<BuyAlertMeta>(watch.meta_json, {});
    const suffix = typeof meta.minAmount === "number" ? `, min ${formatNumber(meta.minAmount, 4)}` : "";
    const emoji = meta.emoji ? `, emoji ${meta.emoji}` : "";
    lines.push(`- Token buy: ${meta.displayTickerId ?? watch.target}${suffix}${emoji}`);
  }
  for (const watch of nftAlerts) {
    const meta = parseJson<NftBuyAlertMeta>(watch.meta_json, {});
    const suffix = typeof meta.minXch === "number" ? `, min ${formatNumber(meta.minXch, 4)} XCH` : "";
    lines.push(`- NFT buy: ${meta.collectionDisplay ?? watch.target}${suffix}`);
  }
  return lines.join("\n");
}

function helpMessage(prefix: string): string {
  return [
    "XCH Discord alert commands",
    "",
    `${prefix}ping - Check whether the bot is responding.`,
    `${prefix}alerts - List active alerts in this channel.`,
    `${prefix}status - Show Discord bot status for this channel.`,
    `${prefix}test_alert - Send sample token and NFT alert embeds to this channel.`,
    `${prefix}alert_buy <ticker_id> [min_amount] [emoji] - Set a token buy alert in this channel.`,
    `${prefix}unalert_buy <ticker_id> - Remove a token buy alert from this channel.`,
    `${prefix}alert_nft_buy <collection_id_or_name> [min_xch] - Set an NFT buy alert in this channel.`,
    `${prefix}unalert_nft_buy <collection_id_or_name> - Remove an NFT buy alert from this channel.`,
    "",
    "Examples:",
    `${prefix}alert_buy bepe_xch`,
    `${prefix}alert_buy bepe_xch 1000 rocket`,
    `${prefix}alert_nft_buy chia friends 1`,
    "",
    "Alert setup and removal require Manage Channel permission."
  ].join("\n");
}

function parseArgs(content: string, prefix: string): { command: string; args: string[] } | undefined {
  if (!content.startsWith(prefix)) {
    return undefined;
  }
  const body = content.slice(prefix.length).trim();
  if (!body) {
    return undefined;
  }
  const [command, ...args] = body.split(/\s+/);
  return { command: command.toLowerCase(), args };
}

async function reply(message: Message, content: string): Promise<void> {
  await message.reply({ content, allowedMentions: { repliedUser: false } });
}

async function requireManageChannel(message: Message): Promise<boolean> {
  if (!message.inGuild()) {
    await reply(message, "Alert commands only work in Discord server channels.");
    return false;
  }
  const channelPermissions = (message.channel as {
    permissionsFor?: (member: unknown) => { has(permission: bigint): boolean } | null;
  }).permissionsFor?.(message.member);
  const allowed = channelPermissions?.has(PermissionFlagsBits.ManageChannels) ??
    message.member?.permissions.has(PermissionFlagsBits.ManageChannels);
  if (!allowed) {
    await reply(message, "This command requires the Manage Channel permission.");
    return false;
  }
  return true;
}

function channelIdFor(message: Message): string | undefined {
  if (message.channel.type === ChannelType.GuildText || message.channel.type === ChannelType.GuildAnnouncement) {
    return message.channel.id;
  }
  return message.inGuild() ? message.channel.id : undefined;
}

type SendableChannel = {
  send(options: { embeds: EmbedBuilder[] }): Promise<unknown>;
};

function canSend(channel: unknown): channel is SendableChannel {
  return Boolean(channel && typeof (channel as { send?: unknown }).send === "function");
}

function errorInfo(error: unknown): DiscordErrorLike {
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    return {
      code: typeof record.code === "number" || typeof record.code === "string" ? record.code : undefined,
      status: typeof record.status === "number" ? record.status : undefined,
      message: typeof record.message === "string" ? record.message : undefined
    };
  }
  return {
    message: String(error)
  };
}

function describeDiscordSendFailure(error: unknown): string {
  const { code, status } = errorInfo(error);
  if (code === 10003) {
    return "unknown_channel";
  }
  if (code === 50001) {
    return "missing_access";
  }
  if (code === 50013) {
    return "missing_permissions";
  }
  if (status === 429) {
    return "rate_limited";
  }
  return "send_failed";
}

function sampleTokenTrade(): TradeSnapshot {
  return {
    id: "discord-test-token-buy",
    offerId: "discord-test-offer",
    side: "sell",
    price: 0.00012345,
    amount: 2500,
    baseVolume: 2500,
    targetVolume: 0.308625,
    time: new Date().toISOString(),
    timestampMs: Date.now(),
    raw: {}
  };
}

function sampleNftSale(): NftSaleSnapshot {
  return {
    offerId: "discord-test-nft-offer",
    nftName: "Test NFT",
    collectionName: "Test Collection",
    priceXch: 1.25,
    completedAt: new Date().toISOString(),
    raw: {}
  };
}

function permissionStatus(message: Message, permission: bigint): string {
  if (!message.inGuild()) {
    return "n/a";
  }
  const channelPermissions = (message.channel as {
    permissionsFor?: (member: unknown) => { has(permission: bigint): boolean } | null;
  }).permissionsFor?.(message.guild?.members.me);
  const allowed = channelPermissions?.has(permission) ??
    message.guild?.members.me?.permissions.has(permission);
  return allowed ? "yes" : "no";
}

export class DiscordBotService implements DiscordAlertSink {
  private readonly client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent
    ]
  });

  constructor(private readonly services: DiscordServices) {
    this.client.once(Events.ClientReady, (client) => {
      logger.info("Discord bot started", {
        user: client.user.tag
      });
    });

    this.client.on(Events.MessageCreate, (message) => {
      void this.handleMessage(message).catch((error) => {
        logger.warn("Discord command failed", {
          channel_id: message.channel.id,
          error: error instanceof Error ? error.message : String(error)
        });
        void reply(message, "Something went wrong while processing that command.").catch(() => undefined);
      });
    });
  }

  async launch(): Promise<void> {
    if (!this.services.config.DISCORD_BOT_TOKEN) {
      return;
    }
    await this.client.login(this.services.config.DISCORD_BOT_TOKEN);
  }

  async stop(): Promise<void> {
    this.client.destroy();
  }

  async sendBuyAlert(channelId: string, params: {
    tickerId: string;
    displayTickerId: string;
    trade: TradeSnapshot;
    minAmount?: number;
    emoji?: string;
    xchUsd?: number;
  }): Promise<void> {
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (!canSend(channel)) {
        throw new Error(`Discord channel ${channelId} is not text based`);
      }
      await channel.send({ embeds: [buyAlertEmbed(params)] });
    } catch (error) {
      this.logSendFailure("buy_alert", channelId, error, {
        ticker_id: params.tickerId,
        display_ticker_id: params.displayTickerId,
        trade_id: params.trade.id
      });
      throw error;
    }
  }

  async sendNftBuyAlert(channelId: string, sale: NftSaleSnapshot, xchUsd?: number): Promise<void> {
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (!canSend(channel)) {
        throw new Error(`Discord channel ${channelId} is not text based`);
      }
      await channel.send({ embeds: [nftAlertEmbed(sale, xchUsd)] });
    } catch (error) {
      this.logSendFailure("nft_buy_alert", channelId, error, {
        offer_id: sale.offerId,
        collection: sale.collectionName
      });
      throw error;
    }
  }

  private logSendFailure(kind: string, channelId: string, error: unknown, meta: Record<string, unknown> = {}): void {
    const info = errorInfo(error);
    logger.warn("Discord alert delivery failed", {
      reason: describeDiscordSendFailure(error),
      channel_id: channelId,
      kind,
      error: info.message ?? String(error),
      code: info.code,
      status: info.status,
      ...meta
    });
  }

  private async handleMessage(message: Message): Promise<void> {
    if (message.author.bot) {
      return;
    }
    const parsed = parseArgs(message.content, this.services.config.DISCORD_COMMAND_PREFIX);
    if (!parsed) {
      return;
    }

    if (parsed.command === "ping") {
      await reply(message, "Pong.");
      return;
    }
    if (parsed.command === "help") {
      await reply(message, helpMessage(this.services.config.DISCORD_COMMAND_PREFIX));
      return;
    }
    if (parsed.command === "alerts") {
      const channelId = channelIdFor(message);
      if (!channelId) {
        await reply(message, "Alerts are only available in server channels.");
        return;
      }
      await reply(message, formatAlerts(this.services.db.listWatches(channelId)));
      return;
    }
    if (parsed.command === "status") {
      await this.handleStatus(message);
      return;
    }
    if (parsed.command === "test_alert") {
      await this.handleTestAlert(message);
      return;
    }
    if (parsed.command === "alert_buy") {
      await this.handleAlertBuy(message, parsed.args);
      return;
    }
    if (parsed.command === "unalert_buy") {
      await this.handleUnalertBuy(message, parsed.args);
      return;
    }
    if (parsed.command === "alert_nft_buy") {
      await this.handleAlertNftBuy(message, parsed.args);
      return;
    }
    if (parsed.command === "unalert_nft_buy") {
      await this.handleUnalertNftBuy(message, parsed.args);
    }
  }

  private async handleStatus(message: Message): Promise<void> {
    if (!await requireManageChannel(message)) {
      return;
    }
    const channelId = channelIdFor(message);
    if (!channelId) {
      await reply(message, "Status is only available in server channels.");
      return;
    }
    const active = this.services.db.listWatches(channelId).filter(isDiscordWatch);
    const buyCount = active.filter((watch) => watch.kind === "buy_alert").length;
    const nftCount = active.filter((watch) => watch.kind === "nft_buy_alert").length;
    await reply(message, [
      "Discord bot status",
      `Channel: <#${channelId}>`,
      `Bot user: ${this.client.user?.tag ?? "not ready"}`,
      `Prefix: ${this.services.config.DISCORD_COMMAND_PREFIX}`,
      `Token buy alerts: ${buyCount}/${this.services.config.MAX_BUY_ALERTS_PER_CHAT}`,
      `NFT buy alerts: ${nftCount}/${this.services.config.MAX_NFT_BUY_ALERTS_PER_CHAT}`,
      `View Channel: ${permissionStatus(message, PermissionFlagsBits.ViewChannel)}`,
      `Send Messages: ${permissionStatus(message, PermissionFlagsBits.SendMessages)}`,
      `Embed Links: ${permissionStatus(message, PermissionFlagsBits.EmbedLinks)}`,
      `Read Message History: ${permissionStatus(message, PermissionFlagsBits.ReadMessageHistory)}`
    ].join("\n"));
  }

  private async handleTestAlert(message: Message): Promise<void> {
    if (!await requireManageChannel(message)) {
      return;
    }
    const channelId = channelIdFor(message);
    if (!channelId) {
      await reply(message, "Test alerts are only available in server channels.");
      return;
    }
    const channel = await this.client.channels.fetch(channelId);
    if (!canSend(channel)) {
      await reply(message, "I cannot send alerts to this channel.");
      return;
    }
    await channel.send({
      embeds: [
        buyAlertEmbed({
          tickerId: "DBX_XCH",
          displayTickerId: "DBX_XCH",
          trade: sampleTokenTrade(),
          minAmount: 1000,
          emoji: "rocket",
          xchUsd: 30
        }),
        nftAlertEmbed(sampleNftSale(), 30)
      ]
    });
    await reply(message, "Test Discord alerts sent to this channel.");
  }

  private async handleAlertBuy(message: Message, args: string[]): Promise<void> {
    if (!await requireManageChannel(message)) {
      return;
    }
    const tickerId = args[0];
    const maybeMinAmount = args[1] !== undefined ? Number(args[1]) : undefined;
    const hasMinAmount = maybeMinAmount !== undefined && Number.isFinite(maybeMinAmount);
    const minAmount = hasMinAmount ? maybeMinAmount : undefined;
    const emoji = hasMinAmount ? args.slice(2).join(" ").trim() || undefined : args.slice(1).join(" ").trim() || undefined;
    const channelId = channelIdFor(message);
    if (!tickerId || !channelId || (minAmount !== undefined && minAmount <= 0)) {
      await reply(message, "Usage: `!alert_buy <ticker_id> [min_amount] [emoji]`");
      return;
    }

    try {
      const snapshot = await fetchDexiePairSnapshot(fetch, this.services.config.DEXIE_API_BASE, tickerId);
      const displayTickerId = `${snapshot.baseCode ?? snapshot.tickerId.split("_", 2)[0]}_${snapshot.targetCode ?? snapshot.tickerId.split("_", 2)[1] ?? "XCH"}`;
      const current = this.services.db.listWatches(channelId).filter((watch) => watch.kind === "buy_alert" && isDiscordWatch(watch));
      const isUpdate = current.some((watch) => watch.target === snapshot.tickerId);
      if (!isUpdate && current.length >= this.services.config.MAX_BUY_ALERTS_PER_CHAT) {
        await reply(message, `This channel already has ${this.services.config.MAX_BUY_ALERTS_PER_CHAT} token buy alerts. Remove one with \`!unalert_buy <ticker_id>\`.`);
        return;
      }
      const watch = this.services.db.ensureWatch({
        chatId: channelId,
        kind: "buy_alert",
        target: snapshot.tickerId,
        meta: {
          platform: "discord",
          minAmount,
          displayTickerId,
          emoji
        }
      });
      const recentTrades = await fetchDexieTrades(fetch, this.services.config.DEXIE_API_BASE, snapshot.tickerId, 25).catch(() => []);
      for (const trade of recentTrades) {
        this.services.db.markSeenEvent(watch.id, "token_buy_trade", trade.id);
      }
      this.services.db.setWatchState(watch.id, {
        lastCheckedAt: new Date().toISOString()
      });
      const market = dexieMarketUrl(snapshot);
      await reply(message, `Buy alert set for ${displayTickerId}: ${market}`);
    } catch (error) {
      await this.replyDexieError(message, error, tickerId);
    }
  }

  private async handleUnalertBuy(message: Message, args: string[]): Promise<void> {
    if (!await requireManageChannel(message)) {
      return;
    }
    const tickerId = args[0];
    const channelId = channelIdFor(message);
    if (!tickerId || !channelId) {
      await reply(message, "Usage: `!unalert_buy <ticker_id>`");
      return;
    }
    const normalizedTickerId = normalizeTickerInput(tickerId);
    let removed = this.services.db.removeWatch(channelId, "buy_alert", normalizedTickerId);
    if (!removed) {
      try {
        const snapshot = await fetchDexiePairSnapshot(fetch, this.services.config.DEXIE_API_BASE, tickerId);
        removed = this.services.db.removeWatch(channelId, "buy_alert", snapshot.tickerId);
      } catch {
        // Keep the response based on removal state.
      }
    }
    await reply(message, removed ? `Buy alert removed: ${tickerId}` : `No buy alert found for ${tickerId}`);
  }

  private async handleAlertNftBuy(message: Message, args: string[]): Promise<void> {
    if (!await requireManageChannel(message)) {
      return;
    }
    const maybeMinXch = args.length > 1 ? Number(args[args.length - 1]) : undefined;
    const hasMinXch = maybeMinXch !== undefined && Number.isFinite(maybeMinXch);
    const collection = (hasMinXch ? args.slice(0, -1) : args).join(" ").trim();
    const minXch = hasMinXch ? maybeMinXch : undefined;
    const channelId = channelIdFor(message);
    if (!collection || !channelId || (minXch !== undefined && minXch <= 0)) {
      await reply(message, "Usage: `!alert_nft_buy <collection_id_or_name> [min_xch]`");
      return;
    }

    const target = normalizeCollectionInput(collection);
    const current = this.services.db.listWatches(channelId).filter((watch) => watch.kind === "nft_buy_alert" && isDiscordWatch(watch));
    const isUpdate = current.some((watch) => watch.target === target);
    if (!isUpdate && current.length >= this.services.config.MAX_NFT_BUY_ALERTS_PER_CHAT) {
      await reply(message, `This channel already has ${this.services.config.MAX_NFT_BUY_ALERTS_PER_CHAT} NFT buy alerts. Remove one with \`!unalert_nft_buy <collection>\`.`);
      return;
    }
    const watch = this.services.db.ensureWatch({
      chatId: channelId,
      kind: "nft_buy_alert",
      target,
      meta: {
        platform: "discord",
        minXch,
        collectionDisplay: collection
      }
    });

    const recentSales = await fetchDexieNftSales(fetch, this.services.config.DEXIE_API_BASE, 100).catch(() => []);
    const matchingSales = recentSales.filter((sale) => saleMatchesCollection(sale, target));
    for (const sale of matchingSales) {
      this.services.db.markSeenEvent(watch.id, "nft_buy_offer", sale.offerId);
    }
    this.services.db.setWatchState(watch.id, {
      lastCheckedAt: new Date().toISOString()
    });
    await reply(message, `NFT buy alert set for ${matchingSales[0]?.collectionName ?? collection}.`);
  }

  private async handleUnalertNftBuy(message: Message, args: string[]): Promise<void> {
    if (!await requireManageChannel(message)) {
      return;
    }
    const collection = args.join(" ").trim();
    const channelId = channelIdFor(message);
    if (!collection || !channelId) {
      await reply(message, "Usage: `!unalert_nft_buy <collection_id_or_name>`");
      return;
    }
    const removed = this.services.db.removeWatch(channelId, "nft_buy_alert", normalizeCollectionInput(collection));
    await reply(message, removed ? `NFT buy alert removed: ${collection}` : `No NFT buy alert found for ${collection}`);
  }

  private async replyDexieError(message: Message, error: unknown, input: string): Promise<void> {
    if (error instanceof DexieApiError && error.status === 400) {
      await reply(message, [
        `Dexie does not recognize ${input}.`,
        "Try the full asset id, or check the pair on Dexie assets.",
        `Normalized ticker tried: ${normalizeTickerInput(input)}`
      ].join("\n"));
      return;
    }
    if (error instanceof DexieApiError) {
      await reply(message, "Dexie data is temporarily unavailable. Please try again in a moment.");
      return;
    }
    throw error;
  }
}

export function createDiscordBot(services: DiscordServices): DiscordBotService | undefined {
  if (!services.config.DISCORD_BOT_TOKEN) {
    logger.info("Discord bot disabled; DISCORD_BOT_TOKEN is not set");
    return undefined;
  }
  return new DiscordBotService(services);
}
