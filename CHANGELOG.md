# Changelog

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
