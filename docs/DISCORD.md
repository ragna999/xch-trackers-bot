# Discord Alerts

Discord support is currently an optional alert-focused MVP. Telegram still runs as the primary bot, and Discord can be enabled to manage and receive token buy and NFT buy alerts in server channels.

## Setup

Create a Discord application and bot in the Discord Developer Portal, then invite it to the target server.

Required bot settings:

- Enable Message Content Intent.
- Give the bot access to the alert channel.
- Required channel permissions: View Channel, Send Messages, Embed Links, Read Message History.

Set these values in `.env`:

```env
DISCORD_BOT_TOKEN=
DISCORD_COMMAND_PREFIX=!
```

`DISCORD_BOT_TOKEN` is optional. If it is empty, the Discord adapter is disabled and Telegram continues to run.

## Channel Behavior

Discord alerts are channel-specific.

The channel where an alert command is created becomes the alert destination channel. For example, if this command is sent in `#xch-alerts`:

```text
!alert_buy bepe_xch
```

then matching buy alerts are sent to `#xch-alerts`.

`!alerts` also only lists alerts for the current channel.

To move an alert to another channel, remove it in the old channel and create it again in the new channel.

## Commands

General commands:

```text
!ping
!help
!alerts
!status
!test_alert
```

Token buy alerts:

```text
!alert_buy <ticker_id>
!alert_buy <ticker_id> <min_amount>
!alert_buy <ticker_id> <min_amount> <emoji>
!alert_buy <ticker_id> <emoji>
!unalert_buy <ticker_id>
```

Examples:

```text
!alert_buy bepe_xch
!alert_buy bepe_xch 1000 rocket
!alert_buy bepe_xch rocket
!unalert_buy bepe_xch
```

NFT buy alerts:

```text
!alert_nft_buy <collection_id_or_name>
!alert_nft_buy <collection_id_or_name> <min_xch>
!unalert_nft_buy <collection_id_or_name>
```

Examples:

```text
!alert_nft_buy chia friends
!alert_nft_buy chia friends 1
!unalert_nft_buy chia friends
```

Alert setup and removal commands require the Discord Manage Channel permission in the channel where the command is used.

## Runtime Behavior

- Discord alert watches are stored in the same SQLite database as Telegram watches.
- Discord watches use the Discord channel ID as `chat_id`.
- Discord watches store `platform: "discord"` in `meta_json`.
- Existing Telegram watches do not have this metadata and continue to send through Telegram.
- When a token or NFT alert is created, recent matching events are marked as seen first. This prevents old history from being sent immediately.
- Token buy alerts poll through `BUY_ALERT_POLL_INTERVAL_MS`.
- NFT buy alerts poll through `NFT_ALERT_POLL_INTERVAL_MS`.
- Discord alert output uses embeds.
- NFT alert embeds include the preview image when Dexie provides one.

## Current Status

Working:

- Discord bot startup when `DISCORD_BOT_TOKEN` is set.
- Prefix command handling through Message Content Intent.
- `!ping`, `!help`, and `!alerts`.
- `!status` for channel diagnostics.
- `!test_alert` for manually verifying Discord embed delivery.
- Admin-only setup and removal using Manage Channel permission.
- Token buy alert delivery to Discord embeds.
- Discord alert delivery failure logging for missing access, missing permissions, missing channel, and rate limits.
- Telegram behavior remains unchanged.

Still to validate or improve:

- Real NFT buy alert delivery should be tested with a live NFT sale.
- There are no automated tests for the Discord adapter yet.
- Discord does not yet support market snapshot commands like price, recent trades, or trending.
- There is no retry queue for Discord send failures.
- `!status` does not yet show poll timing or last delivery status.
- Prefix commands require Message Content Intent. Slash commands would remove that requirement.

## Windows Runtime

This machine runs the production build through PM2:

```text
npm run build
pm2 start dist\index.js --name xch-bot-tracker --cwd .
pm2 save
```

Useful runtime commands:

```text
pm2 status
pm2 logs xch-bot-tracker
pm2 restart xch-bot-tracker
pm2 stop xch-bot-tracker
```

After Windows restarts, a Task Scheduler task can run `scripts\pm2-resurrect.cmd` when the bot operator logs in. That restores the saved PM2 process list.

## Useful Manual Checks

After starting the bot through PM2, test in the Discord alert channel:

```text
!ping
!help
!status
!test_alert
!alert_buy bepe_xch
!alerts
```

`!test_alert` should send one sample Token buy alert embed and one sample NFT buy alert embed immediately. After a new matching buy occurs, the bot should send a live Token buy alert embed within one or two poll intervals.

## Next Plan For Public Launch

Before offering the Discord bot publicly across multiple servers, harden the MVP into a production-ready Discord integration.

Recommended next work:

- Add slash commands for Discord setup and management. This removes reliance on Message Content Intent and makes the bot easier for new server admins to use.
- Add automated tests for command parsing, admin permission checks, watch metadata, Discord delivery routing, and duplicate-event prevention.
- Add better Discord send failure handling, including clear logs for missing channel access, missing Embed Links permission, deleted channels, and Discord rate limits.
- Extend `!status` with poll timing and last delivery status for the current channel.
- Validate real NFT buy alert delivery with live sales, including image embed behavior.
- Add server/channel ownership metadata so future migrations do not depend only on channel IDs in `chat_id`.
- Add a clear production deploy guide covering `.env`, persistent SQLite storage, process manager or container deployment, logs, restarts, and backup of `DATABASE_PATH`.
- Add public-facing privacy and security notes for Discord, including what server/channel/user data is stored and what is never requested.
- Add limits and abuse controls for public use, such as max alerts per server, per-command cooldowns, and optional server allowlist during early rollout.
- Add observability for public operation: startup logs, poller health logs, alert delivery counters, Dexie/API error counts, and Discord send error counts.
- Add a staged rollout checklist: private server test, friendly server beta, limited public invite, then broader launch.

Suggested launch gate:

- Token buy alert confirmed in Discord.
- NFT buy alert confirmed in Discord.
- `test_alert` command available.
- Slash commands available or Message Content Intent requirement clearly documented.
- Automated build and tests pass.
- Production deploy guide written.
- Privacy/security notes written.
- At least one week of stable private or beta operation without missed-alert patterns or duplicate-alert spam.
