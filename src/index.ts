import "dotenv/config";
import { loadConfig } from "./config.js";
import { AppDatabase } from "./db.js";
import { createBot } from "./bot.js";
import { createDiscordBot } from "./discord.js";
import { startPollers } from "./poller.js";
import { logger } from "./logger.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const db = await AppDatabase.open(config.DATABASE_PATH);
  const bot = createBot({ db, config });
  const discord = createDiscordBot({ db, config });
  await discord?.launch();
  const stopPollers = startPollers({ db, config, bot, discord });

  process.once("SIGINT", async () => {
    logger.info("Shutting down");
    stopPollers();
    await discord?.stop();
    await bot.stop();
    await db.close();
    process.exit(0);
  });

  process.once("SIGTERM", async () => {
    logger.info("Shutting down");
    stopPollers();
    await discord?.stop();
    await bot.stop();
    await db.close();
    process.exit(0);
  });

  await bot.launch();
  logger.info("Bot started");
}

main().catch((error) => {
  logger.error("Fatal startup error", {
    error: error instanceof Error ? error.message : String(error)
  });
  process.exit(1);
});
