# Changelog

## 0.8.0 · 2026-12-02

HARNESS holders. Same contract, same gateway (redeploy the Worker and add a Cron Trigger).

- Link a wallet to a Harness key with one free signature. The gateway hashes the message itself (keccak256) and recovers the signer with Robinhood Chain's `ecrecover` precompile, so the Worker still has no crypto library and no key. Gateway: an optional `RPC_URL` secret for a private Robinhood Chain RPC (the public RPC rate-limits Cloudflare's shared addresses and stays as the fallback); rate-limited calls switch endpoint and retry longer. Nothing is locked or moved.
- Free messages for holders: 20 a day at 2M HARNESS, 50 at 10M (3 without), in the GPU agent and in Chat, counted per wallet, with their own daily budget.
- GPU Watch: holders set price alerts on the GPU index (3 alerts at 2M, 10 at 10M). A Cron Trigger checks the live table every 5 minutes and notifies by webhook (Discord and Slack formats), or by Telegram when the gateway has a bot. At most once per 6 hours per alert unless the price drops 5% more; alerts pause while the wallet holds under 2M.
- Site: "Hold HARNESS, get more" and GPU Watch on [harnessagent.tech/gpu-market](https://harnessagent.tech/gpu-market/#holders).
- Docs: [Holders](docs/holders.md). Tests: holders and GPU Watch (21).

## 0.7.0 · 2026-12-02

Harness GPU Market. Same contract, same gateway (redeploy the Worker).

- [harnessagent.tech/gpu-market](https://harnessagent.tech/gpu-market/): live GPU rental prices from Vast.ai, RunPod and Akash on one table, per GPU-hour, read from their public APIs and cached 5 minutes. Filters, and a calculator for the VRAM a model needs. Harness rents no GPUs, takes no fee and has no referral links.
- The GPU agent: ask in any language what you want to run and your budget. An open model in an Intel TDX enclave picks from the live table, end-to-end encrypted, with the enclave receipt checked in the page. Picks are offer ids; prices shown come from the table, ids not in it or with too little VRAM are removed in code, and code shows the cheapest offer that fits next to the model's picks. Uses the Chat key: free questions a day, then Chat credit.
- Gateway: free `GET /v1/gpu` with filters; two paid tools, `gpu-prices` (0.001 USDG) and `gpu-fit` (0.002 USDG), with the HARNESS holder discount.
- Gateway: Robinhood Chain RPC calls retry when the public RPC rate-limits.
- Site: link previews (Open Graph and X cards) with an image for every page, canonical URLs, a sitemap and robots.txt, a favicon.
- Docs: [GPU Market](docs/gpu.md). Tests: the GPU index against the live providers (11), the GPU agent (12).

## 0.6.0 · 2026-12-01

Tools. Same contract, same gateway (redeploy the Worker).

- Six small paid tools for agents on the gateway: `gas-now`, `wallet-balances`, `token-snapshot`, `contract-check`, `tx-explain`, `web-read`. A quote is free; a run is charged from credit only when the tool returns a result.
- Holder discount: 20% off at 2M HARNESS, 40% off at 10M, read live from the wallet whose USDG bought the credit.
- SDK: `ai.tools()`, `ai.quote()`, `ai.run()`. MCP: `harness_tools`, `harness_tool_run`.
- Credit now records the paying wallet (pouch owner or USDG signer) next to the agent.
- Site: [Tools](https://harnessagent.tech/tools/). Docs: [Tools](docs/tools.md).
- Tests: tools against the real chain, Sourcify and the web (14), SDK and MCP (7).

## 0.5.0 · 2026-12-01

OpenAI-compatible API. Same contract, same gateway, nothing redeployed.

- `harness/openai`: `harnessFetch()` for the official OpenAI client. Messages are encrypted on your machine, answers decrypted there, and each receipt is checked and returned as `r.harness`. Plain clients are still refused by the gateway, so a missing fetch can't leak a prompt.
- Site: [API](https://harnessagent.tech/api/), [Models](https://harnessagent.tech/models/) (live list and prices) and [Status](https://harnessagent.tech/status/) (eight checks run from your browser).
- Tests: the official OpenAI client against the gateway and the real enclave (8).
- Docs: [API](docs/api.md).

## 0.4.0 · 2026-12-01

Harness Chat. Same contract, nothing redeployed.

- [harnessagent.tech/chat](https://harnessagent.tech/chat/): private chat with open models that run in a TEE. Messages are encrypted in the browser to the attested enclave key, the gateway forwards ciphertext, and every answer's signed receipt is checked in the page (six checks, shown under each answer). Nothing is stored; the conversation lives only in the tab.
- No account. A random chat key in the browser holds the credit. Credit is bought with a USDG `transferWithAuthorization` (EIP-3009) signed in the visitor's own wallet, exact amount, no approval, whose nonce is `sha256(chat key)`, so only that key can claim it. The visitor sends the transaction; the gateway still holds no key.
- Gateway: a free trial (messages per day per key and per IP, cheap models, short answers, a daily total), all set by Worker variables; `GET /v1/credit` reports it.
- `chat/core.js`: the browser E2EE and receipt checks, bundled to `chat/chat.min.js`, tested against the Node SDK and the spec vectors.
- Tests: chat gateway and the browser code against the real enclave (18).
- Docs: [Chat](docs/chat.md).

## 0.3.0 · 2026-12-01

Private AI. Same contract, nothing redeployed.

- `harness/private`: ask AI models that run in a TEE (Phala confidential AI). Prompts are end-to-end encrypted to the attested enclave key and answers come back encrypted; every answer's signed receipt is checked (keyset digest, ed25519 signature, request and response hashes, verified TEE upstream).
- `harness/e2ee`: E2EE v2 (`x25519-aes-256-gcm-hkdf-sha256`), checked against the spec's official test vectors.
- `gateway/worker.js`: a one-file Cloudflare Worker that forwards only encrypted traffic and bills a credit bought with a Harness pouch payment (memo = sha256 of the agent's token). No wallet, no private key on the server.
- MCP: `harness_ask`, `harness_ai_topup`, `harness_ai_credit`. CLI: `harness token`.
- Tests: E2EE (10), gateway and a real encrypted call to the enclave (15), MCP (8).
- Docs: [Private AI](docs/private-ai.md).

## 0.2.0 · 2026-12-01

Pay-per-call and MCP. Same contract, nothing redeployed.

- SDK (`sdk/harness.mjs`): `pay`, `request`, `status`, and `fetch` that pays x402 (v1 and v2, `exact`, USDG on Robinhood Chain) from a small float the pouch refills inside its rules. `allowHosts` and `maxPerCall` are enforced by the SDK.
- MCP server (`harness mcp`): `harness_status`, `harness_pay`, `harness_request`, `harness_fetch`, `harness_receipts`, configured from the environment.
- CLI: `harness status`.
- Tests: SDK end to end against real USDG and the deployed HarnessRules through `eth_simulateV1` (14 checks), MCP server spoken to as a client (7 checks).
- Docs: [x402](docs/x402.md), [MCP](docs/mcp.md).

## 0.1.0 · 2026-11-30

First release.

- HarnessRules deployed on Robinhood Chain at `0x177929C0f8F5a598B3900f92687E88500C887498` (block 126544172) and verified on Sourcify.
- Pouches: daily budget, cap per payment, payee list, ask line, pause, agent key replacement and revocation.
- Approval queue: `request`, `approve`, `drop`, with budget reserved while a request waits.
- Hard cap of 100 USDG per pouch per day until an external audit.
- Simulation suite: 72 checks against real USDG via `eth_simulateV1`.
- `verify-deployment` script that proves the deployed code matches this source.
- Example agent with simulate-before-sign.
- Mainnet test with real USDG, recorded in [docs/mainnet-test.md](docs/mainnet-test.md).
