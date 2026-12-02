# HARNESS holders

Link a wallet to a Harness key with one free signature, and the key gets more from the gateway while the wallet holds HARNESS. Page: [harnessagent.tech/gpu-market#holders](https://harnessagent.tech/gpu-market/#holders).

| the linked wallet holds | free messages a day | GPU Watch alerts | Tools |
|---|---|---|---|
| under 2,000,000 HARNESS | 3 | – | list price |
| 2,000,000 HARNESS or more | 20 | 3 | 20% off |
| 10,000,000 HARNESS or more | 50 | 10 | 40% off |

- Nothing is locked, staked or moved. The balance is read from Robinhood Chain and cached for 10 minutes; perks follow it up and down.
- Free messages work in the GPU agent and in Chat (open models in a TEE, end-to-end encrypted). They are counted per wallet, so linking one wallet to many keys doesn't multiply them. Holders' free messages have their own daily budget (`HOLDER_DAILY_USD`, default $1 at Phala cost).
- The Tools discount is separate and older: it follows the wallet that paid for credit ([tools.md](tools.md)).

## Linking a wallet

1. `GET /v1/holder/message?wallet=0x…&issued=<ISO time>` with `Authorization: Bearer <token>` returns the exact text to sign. It names the wallet and the key's id (`sha256(token)`), and says it moves nothing.
2. Sign it with `personal_sign` in the wallet.
3. `POST /v1/holder/link` with `{ wallet, issued, signature }`. The gateway hashes the message with keccak256 itself and recovers the signer with the `ecrecover` precompile through Robinhood Chain's RPC, so the Worker needs no crypto library and holds no key. A signature is accepted for 15 minutes after `issued`.

`POST /v1/holder/unlink` removes the link. `GET /v1/holder?wallet=0x…` (no token) shows what any wallet would get. `GET /v1/credit` includes `holder`.

## GPU Watch

Holders set price alerts on the [GPU Market](gpu.md) index. A Cron Trigger checks them every 5 minutes against the live table.

```
POST /v1/gpu/alerts     { gpu, min_vram_gb, provider, max_price, deliver: "webhook" | "telegram", webhook }
GET  /v1/gpu/alerts
POST /v1/gpu/alerts/<id>/test
DELETE /v1/gpu/alerts/<id>
```

- An alert fires when the cheapest matching offer is at or under `max_price` (US dollars per GPU-hour). It speaks at most once every 6 hours, unless the price drops another 5%.
- Webhooks must be public https URLs. Discord webhooks get `{ content }`, Slack webhooks `{ text }`, anything else `{ type: "harness.gpu_watch", text, alert, offer }`.
- Telegram, when the gateway has a bot: creating the alert returns a `t.me/<bot>?start=<code>` link; pressing Start ties the chat to the alert. The gateway reads `/start` messages with `getUpdates` in the cron, so no Telegram webhook is set up.
- Alerts pause while the linked wallet holds less than 2,000,000 HARNESS, and resume when it holds enough again.
- The message names the offer and links to the provider. Harness rents no GPUs; you rent on the provider's site.

## Gateway settings

| setting | what |
|---|---|
| Cron Trigger `*/5 * * * *` | runs GPU Watch (Settings → Triggers → Cron Triggers) |
| secret `RPC_URL` | recommended: a private Robinhood Chain RPC URL (Alchemy, QuickNode or Chainstack). The public RPC rate-limits Cloudflare's shared addresses; it stays as the fallback |
| `HOLDER_DAILY_USD` | optional, holders' free-message budget per UTC day at Phala cost (default 1) |
| secret `TG_TOKEN`, var `TG_BOT` | optional, a Telegram bot token and its username, for Telegram alerts |

Tests: `test/holder.mjs` (21): real signatures recovered through the chain, tiers, per-wallet counting, alerts against the live index, webhook, Discord and Telegram delivery (mocked), pausing, unlinking.
