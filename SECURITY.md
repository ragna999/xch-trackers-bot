# Security Policy

## Secrets

Do not commit Telegram bot tokens, API keys, wallet secrets, seed phrases, private keys, runtime databases, or chat logs.

Use `.env.example` as the template for local configuration and keep real values in `.env`.

## Wallet Safety

This bot is for tracking and alerts only. It does not require seed phrases, private keys, or wallet custody. Do not add any feature that asks users to paste wallet secrets into Telegram.

## Reporting Issues

If you find a security issue, do not post private tokens, chat ids, database files, or other sensitive material publicly. Open a minimal report that describes the issue and the affected code path.
