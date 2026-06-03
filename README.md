# xch-bot-tracker

Telegram bot for Chia market and wallet tracking.

This project is tracking and alerts only. It does not ask for seed phrases or private keys, and it does not execute trades.

## Overview

The bot has two operating modes:

- Market commands are snapshots. They fetch current Dexie data when called and do not create background subscriptions.
- Wallet balance lookup is on-demand. Address tracking is temporarily disabled due to Spacescan API limits.

## Commands

`/start` shows a short introduction. `/help` shows all commands, usage, and examples.

DM only:

- `/balance <xch_address>` fetches current XCH balance from Spacescan.

DM and group:

- `/start` shows a short introduction.
- `/help` shows command usage and examples.
- `/ping` checks whether the bot is responding.
- `/privacy` shows what state the bot stores.
- `/price <ticker_id>` shows current market price, Dexie market link, best bid/ask, and 24h trade direction.
- `/recent <ticker_id>` shows recent Dexie trades.
- `/trending [1d|7d|30d]` shows top 5 markets by XCH volume and top 5 gainers. Aliases: `24h`, `1w`, `1m`.
- `/watch_pair <ticker_id>` shows a 24h market report. This is a snapshot command, not a subscription.
- `/watch_offer_asset <asset>` shows top bid/ask depth for an asset. This is a snapshot command, not a subscription.
- `/alert_pair <ticker_id>` creates a 5% 24h price-move alert with a 1 hour cooldown.
- `/unalert_pair <ticker_id>` removes a market alert.
- `/alert_buy <ticker_id> [min_amount] [emoji]` creates a group-only token buy trade alert. Group admins only.
- `/unalert_buy <ticker_id>` removes a group buy trade alert. Group admins only.
- `/alert_nft_buy <collection_id_or_name> [min_xch]` creates a group-only NFT buy alert. Group admins only.
- `/unalert_nft_buy <collection_id_or_name>` removes a group NFT buy alert. Group admins only.
- `/alerts` lists active alerts for the current chat.

Market snapshot commands do not create background watches. Market alerts are created only with `/alert_pair`, `/alert_buy`, and `/alert_nft_buy`.

## Market Data Semantics

Dexie is used for market data.

- `Price` is the current/realtime price from Dexie ticker data.
- `Best bid` and `Best ask` are current/realtime values from Dexie orderbook data.
- `24h trades` and `/watch_pair` 24h direction are calculated locally from Dexie historical trades over the last 24 hours.
- `/trending` uses Dexie ticker aggregate fields. `1d` uses daily volume/high/low fields, `7d` uses 7 day fields, and `30d` uses 30 day fields.
- The bot does not use Dexie's ticker `price_24h` field for up/down display because it can diverge from the historical-trade view users see in the bot.
- Market links use Dexie format, for example `https://dexie.space/offers/DBX/XCH`.
- `/alert_pair` uses the same 24h historical-trade calculation and triggers when the absolute move is at least `MARKET_ALERT_THRESHOLD`.
- Market alert cooldown is controlled by `MARKET_ALERT_COOLDOWN_MS`.
- API-heavy commands have a short per-chat cooldown to reduce accidental spam.

## Buy Alerts

Buy alerts are designed for group market monitoring.

- `/alert_buy` only works in groups or supergroups.
- Only group admins can create or remove buy alerts.
- The bot only polls pairs that were explicitly set with `/alert_buy`.
- `min_amount` is optional. Without it, every new token buy trade is eligible.
- `emoji` is optional. When set, the buy alert repeats that emoji based on USD value, 1 emoji per $5, capped at 20 repeats.
- Each chat can have up to `MAX_BUY_ALERTS_PER_CHAT` token buy alerts. Defaults to 3.
- When a buy alert is created, recent trades are marked as seen first so the bot does not send old history.
- Alerts are checked every 1 minute by default through `BUY_ALERT_POLL_INTERVAL_MS`.
- For Dexie `TOKEN_XCH` historical trades, token buys can appear internally as Dexie `sell` trades. The bot maps that internally and shows the user-facing alert type as `buy`.

NFT buy alerts are designed for group collection monitoring.

- `/alert_nft_buy` only works in groups or supergroups.
- Only group admins can create or remove NFT buy alerts.
- The first parameter can be a Dexie collection id or an exact collection name.
- `min_xch` is optional. Without it, every new completed NFT buy for that collection is eligible.
- Each chat can have up to `MAX_NFT_BUY_ALERTS_PER_CHAT` NFT buy alerts. Defaults to 2.
- When an NFT buy alert is created, recent matching offers are marked as seen first so the bot does not send old history.
- Alerts are checked every 1 minute by default through `NFT_ALERT_POLL_INTERVAL_MS`.
- NFT buy alerts include the NFT preview image when Dexie provides one. If Telegram cannot send the image, the bot falls back to a text alert.

## Discord Alerts

Discord support is optional, disabled by default, and focused on alert delivery. Telegram continues to run as before.

Set these values in `.env`:

```env
DISCORD_BOT_TOKEN=
DISCORD_COMMAND_PREFIX=!
```

Leave `DISCORD_BOT_TOKEN` empty to keep the bot Telegram-only.

The Discord bot requires Message Content Intent because commands use a prefix. Invite it with permissions to view channels, send messages, embed links, and read message history.

Discord commands:

```text
!ping
!help
!status
!test_alert
!alert_buy bepe_xch
!alert_buy bepe_xch 1000 rocket
!alert_nft_buy chia friends 1
!alerts
!unalert_buy bepe_xch
!unalert_nft_buy chia friends
```

Alert setup and removal require the Discord `Manage Channel` permission. Alerts are sent to the channel where the command is created.

See `docs/DISCORD.md` for detailed setup notes, command behavior, and current maturity status.

Examples:

```text
/alert_buy DBX_XCH
/alert_buy DBX_XCH 1000 rocket
/alert_nft_buy MarmaLadys 1
/alerts
/unalert_nft_buy MarmaLadys
/unalert_buy DBX_XCH
```

Alert output includes:

- Pair ticker, for example `DBX_XCH`.
- Dexie market link.
- Token amount.
- XCH value when Dexie provides it.
- Price in XCH per token.
- Offer ID linked to the Dexie offer page.
- USD value is shown when the cached XCH/USD reference price is available.

Example:

```text
/help
/price DBX_XCH
/trending 1d
/watch_pair DBX_XCH
/watch_offer_asset DBX
/recent DBX_XCH
/alert_pair DBX_XCH
/alert_buy DBX_XCH 1000 rocket
/alerts
/unalert_buy DBX_XCH
/unalert_pair DBX_XCH
```

## Address Tracking

Address tracking is temporarily disabled due to Spacescan API limits. The bot does not start the address polling scheduler.

Spacescan is still used for on-demand `/balance <xch_address>` lookups in DM.

Relevant environment variables:

- `ADDRESS_POLL_INTERVAL_MS`: how often the bot checks Spacescan for tracked addresses. Defaults to 30 minutes.
- `SPACESCAN_BACKOFF_MS`: how long to pause address polling after a Spacescan `429`. Defaults to 60 minutes.
- `SPACESCAN_REQUEST_DELAY_MS`: delay between Spacescan requests during address polling. Defaults to 2 seconds.
- `ADDRESS_ALERT_LIMIT_PER_HOUR`: max Telegram alerts per tracked address per rolling hour. Defaults to 20.
- `ADDRESS_ALERT_WINDOW_MS`: rate-limit window duration. Defaults to 1 hour.
- `MARKET_ALERT_POLL_INTERVAL_MS`: how often the bot checks active market alerts. Defaults to 5 minutes.
- `MARKET_ALERT_THRESHOLD`: default absolute 24h move threshold. Defaults to 0.05.
- `MARKET_ALERT_COOLDOWN_MS`: cooldown after a market alert fires. Defaults to 1 hour.
- `BUY_ALERT_POLL_INTERVAL_MS`: how often the bot checks group buy trade alerts. Defaults to 1 minute.
- `NFT_ALERT_POLL_INTERVAL_MS`: how often the bot checks group NFT buy trade alerts. Defaults to 1 minute.
- `XCH_USD_TICKER_ID`: Dexie stable pair used as the XCH/USD reference. Defaults to `wUSDC.b_XCH`.
- `XCH_USD_CACHE_MS`: how long to cache the XCH/USD reference price. Defaults to 5 minutes.
- `MAX_BUY_ALERTS_PER_CHAT`: max token buy alerts per chat. Defaults to 3.
- `MAX_NFT_BUY_ALERTS_PER_CHAT`: max NFT buy alerts per chat. Defaults to 2.

## Setup

1. Create a Telegram bot with [@BotFather](https://t.me/BotFather).
2. Copy the bot token.
3. Clone this repository:

```text
git clone https://github.com/ragna999/xch-trackers-bot.git
cd xch-trackers-bot
```

4. Install dependencies:

```text
npm install
```

5. Create your local environment file:

```text
copy .env.example .env
```

On macOS/Linux:

```text
cp .env.example .env
```

6. Edit `.env` and set:

```env
TELEGRAM_BOT_TOKEN=your-bot-token-here
```

7. Start the bot:

```text
npm run dev
```

For production-style local run:

```text
npm run build
npm start
```

### Running with PM2 on Windows

PM2 keeps the bot running in the background and restarts it if it crashes.

```text
npm install -g pm2
npm run build
pm2 start dist\index.js --name xch-bot-tracker --cwd .
pm2 save
pm2 status
```

Useful PM2 commands:

```text
pm2 logs xch-bot-tracker
pm2 restart xch-bot-tracker
pm2 stop xch-bot-tracker
```

To restore the saved PM2 process list after Windows login, create a Task Scheduler task that runs:

```text
cmd.exe /c scripts\pm2-resurrect.cmd
```

The task can use an `At log on` trigger for the Windows user that runs the bot.

## BotFather Commands

To make commands appear in the Telegram `/` menu, open [@BotFather](https://t.me/BotFather), choose your bot, then use `Edit Bot` -> `Edit Commands`.

Paste:

```text
start - Intro bot
help - Show commands
ping - Check bot status
privacy - Show privacy info
price - Show market price
recent - Show recent trades
trending - Show trending markets
watch_pair - Show 24h market report
watch_offer_asset - Show orderbook depth
alert_pair - Set price move alert
unalert_pair - Remove price move alert
alert_buy - Set token buy alert
unalert_buy - Remove token buy alert
alert_nft_buy - Set NFT buy alert
unalert_nft_buy - Remove NFT buy alert
alerts - List active alerts
balance - Show wallet balance
```

Example `.env`:

```env
TELEGRAM_BOT_TOKEN=replace-me
DATABASE_PATH=./data/bot.sqlite
DEXIE_API_BASE=https://api.dexie.space
SPACESCAN_API_BASE=https://api.spacescan.io
ADDRESS_POLL_INTERVAL_MS=1800000
SPACESCAN_BACKOFF_MS=3600000
SPACESCAN_REQUEST_DELAY_MS=2000
ADDRESS_ALERT_LIMIT_PER_HOUR=20
ADDRESS_ALERT_WINDOW_MS=3600000
MARKET_ALERT_POLL_INTERVAL_MS=300000
MARKET_ALERT_THRESHOLD=0.05
MARKET_ALERT_COOLDOWN_MS=3600000
BUY_ALERT_POLL_INTERVAL_MS=60000
NFT_ALERT_POLL_INTERVAL_MS=60000
XCH_USD_TICKER_ID=wUSDC.b_XCH
XCH_USD_CACHE_MS=300000
MAX_BUY_ALERTS_PER_CHAT=3
MAX_NFT_BUY_ALERTS_PER_CHAT=2
```

## Runtime Notes

- The app uses SQLite via `DATABASE_PATH`.
- Telegram and API secrets should be provided through environment variables.
- The bot stores chat ids, alert settings, and seen event ids needed to avoid duplicate alerts.
- Market snapshot commands do not run on a scheduler.
- Market alerts, buy trade alerts, and NFT buy trade alerts use background polling. Address tracking polling is disabled.
- Logs are written to stdout/stderr as JSON.

## Security

- Never commit `.env`, runtime databases, logs, chat exports, seed phrases, or private keys.
- The bot does not need wallet custody or wallet secrets.
- See `SECURITY.md` for the security policy.

## License

MIT. See `LICENSE`.

## Deploy

The app is container-friendly and stores state in SQLite via `DATABASE_PATH`.
For VPS migration, keep `DATABASE_PATH` on a persistent disk or mounted volume.
