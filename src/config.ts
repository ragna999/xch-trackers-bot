import { z } from "zod";

const envSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().min(1),
  DISCORD_BOT_TOKEN: z.string().optional(),
  DISCORD_COMMAND_PREFIX: z.string().min(1).default("!"),
  DATABASE_PATH: z.string().default("./data/bot.sqlite"),
  DEXIE_API_BASE: z.string().url().default("https://api.dexie.space"),
  SPACESCAN_API_BASE: z.string().url().default("https://api.spacescan.io"),
  ADDRESS_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(1_800_000),
  SPACESCAN_BACKOFF_MS: z.coerce.number().int().positive().default(3_600_000),
  SPACESCAN_REQUEST_DELAY_MS: z.coerce.number().int().positive().default(2_000),
  ADDRESS_ALERT_LIMIT_PER_HOUR: z.coerce.number().int().positive().default(20),
  ADDRESS_ALERT_WINDOW_MS: z.coerce.number().int().positive().default(3_600_000),
  MARKET_ALERT_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),
  MARKET_ALERT_THRESHOLD: z.coerce.number().positive().default(0.05),
  MARKET_ALERT_COOLDOWN_MS: z.coerce.number().int().positive().default(3_600_000),
  BUY_ALERT_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  NFT_ALERT_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  XCH_USD_TICKER_ID: z.string().min(1).default("wUSDC.b_XCH"),
  XCH_USD_CACHE_MS: z.coerce.number().int().positive().default(300_000),
  MAX_BUY_ALERTS_PER_CHAT: z.coerce.number().int().positive().default(3),
  MAX_NFT_BUY_ALERTS_PER_CHAT: z.coerce.number().int().positive().default(2)
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${parsed.error.message}`);
  }
  return parsed.data;
}
