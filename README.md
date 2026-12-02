# Harness

[![Harness on HEY Research Lab](https://heyresearch.xyz/api/badge/harness-5ee356)](https://heyresearch.xyz/project/harness-5ee356?utm_source=badge&utm_medium=readme)

Spending rules for AI agents on Robinhood Chain.

An owner opens a **pouch** for an agent key: a daily budget, a cap per payment, a list of payees it may pay, and an **ask line** above which it has to ask. The owner's USDG never leaves their wallet until a payment passes every rule. Then HarnessRules pulls exactly that amount, straight to the payee.

- Site: https://harnessagent.tech
- App: https://harnessagent.tech/app.html
- X: https://x.com/harnessagent_
- Docs: [docs/](docs/)
- API description (OpenAPI 3.1): [docs/openapi.json](docs/openapi.json), also at https://harnessagent.tech/openapi.json

## Live contract

| | |
|---|---|
| Network | Robinhood Chain (4663) |
| HarnessRules | [`0x177929C0f8F5a598B3900f92687E88500C887498`](https://robinhoodchain.blockscout.com/address/0x177929C0f8F5a598B3900f92687E88500C887498) |
| Source | [verified on Sourcify](https://repo.sourcify.dev/4663/0x177929C0f8F5a598B3900f92687E88500C887498) |
| Pays in | USDG `0x5fc5360d0400a0fd4f2af552add042d716f1d168` |
| Hard cap | 100 USDG per pouch per day |
| Admin, fee, upgrade | none |
| HARNESS token | [`0x5ee356737851731cb7f8c752a786b47c5dc507f1`](https://ponsfamily.com/launchpad/0x5ee356737851731cb7f8c752a786b47c5dc507f1) (Pons). Utility comes with the next contract version |

**Status: early, not audited.** Start small. See [docs/security.md](docs/security.md) for what it does and does not protect against.

## How a payment goes

```
agent ──pay(pouch, payee, amount, memo)──▶ HarnessRules
                                              │ paused?            → PouchPaused
                                              │ payee on the list? → NotPayee
                                              │ ≤ per payment?     → OverPerPayment
                                              │ fits today?        → OverDaily
                                              │ ≤ ask line?        → AboveApprovalLine (use request)
                                              ▼
                       owner wallet ──USDG transferFrom──▶ payee
```

Amounts above the ask line go through `request`. They reserve that much of today's budget and wait until the owner calls `approve` or `drop`.

## Private AI

An agent can ask AI models privately: the prompt is end-to-end encrypted to a model running in a TEE, the answer comes back encrypted, and the gateway in between cannot read either. It is paid from the pouch, and every answer has a signed receipt the agent checks. Details: [docs/private-ai.md](docs/private-ai.md).

People can use the same enclave models at [harnessagent.tech/chat](https://harnessagent.tech/chat/): encrypted in the browser, a receipt checked for every answer, a few free messages a day, then pay per message in USDG with no account. Details: [docs/chat.md](docs/chat.md).

Developers can use the official OpenAI client: add `fetch: harnessFetch()` from `harness/openai` and every request is encrypted on their machine. Details: [docs/api.md](docs/api.md).

Agents can also run small paid tools through the gateway (chain reads, a web reader, GPU prices), charged only when a tool returns a result; HARNESS holders pay less. Details: [docs/tools.md](docs/tools.md).

Anyone can compare live GPU rental prices across Vast.ai, RunPod and Akash at [harnessagent.tech/gpu-market](https://harnessagent.tech/gpu-market/), and ask an agent in an enclave which GPU fits their model. Harness rents no GPUs. Details: [docs/gpu.md](docs/gpu.md).

HARNESS holders link a wallet with one free signature and get more: 20 to 50 free messages a day and GPU Watch price alerts. Nothing is locked or moved. Details: [docs/holders.md](docs/holders.md).

```js
import { createPrivateAI } from "harness/private";
const ai = createPrivateAI({ gateway: "https://harness-ai.team-541.workers.dev", token: process.env.HARNESS_AI_TOKEN });
const r = await ai.ask({ model: "qwen/qwen3.8-27b", messages: [{ role: "user", content: "hi" }] });
// r.answer, r.verified
```

## Pay-per-call (x402) and MCP

Agents can also pay APIs that charge per call with x402. The agent keeps a small USDG float, and the pouch refills it inside its rules; the SDK only pays hosts you allow, up to a price you set. Details and the honest trade-off: [docs/x402.md](docs/x402.md).

```js
import { createHarness } from "harness/sdk";
const agent = createHarness({ key: process.env.HARNESS_AGENT_KEY, pouch: 3, allowHosts: ["api.example.com"], maxPerCall: "0.05" });
const res = await agent.fetch("https://api.example.com/v1/answer");
```

Or give Claude, Cursor or any MCP client the same tools, with no code: [docs/mcp.md](docs/mcp.md).

```bash
npx -y github:harnessagent-dev/harness mcp
```

## Repository

```
contracts/HarnessRules.sol       the contract, as deployed
scripts/build.mjs                compiles with the exact deployment settings
scripts/verify-deployment.mjs    proves the code on chain is this source
sdk/harness.mjs                  the SDK: pay, request, status, and fetch that pays x402
sdk/private.mjs                  private AI: ask, top up, credit, receipt checks
sdk/e2ee.mjs                     E2EE v2 (X25519, AES-256-GCM) to the attested enclave key
gateway/worker.js                the private AI gateway, a one-file Cloudflare Worker
bin/harness.mjs                  `harness status`, `harness mcp` and `harness token`
test/simulate.mjs                72 checks against real USDG, via eth_simulateV1
test/sdk.mjs                     pay-per-call end to end: a local x402 API, real USDG, the deployed contract
test/mcp.mjs                     the MCP server, spoken to like a client
test/e2ee.mjs                    E2EE v2 against the official test vectors
test/private.mjs                 the gateway and a real encrypted call to the enclave (needs a Phala key)
examples/agent.mjs               a minimal agent that pays through a pouch
deployments/robinhood-chain.json addresses, block, constructor args
docs/                            how it works, contract reference, agent guide, security, mainnet test
```

## Run it yourself

Node 20 or newer.

```bash
npm install
npm test          # contract (72), pay-per-call (14), MCP (8) and E2EE (10) checks
npm run verify    # MATCH: the deployed code is exactly this source
```

Nothing here sends a transaction or needs a key. The contract tests deploy a fresh copy inside each simulation; the SDK test replays its transactions on the deployed contract with `eth_simulateV1`. Both use the WETH/USDG pool, which holds USDG, as the simulated owner.

## Use it from an agent

```bash
AGENT_KEY=0x... POUCH_ID=0 PAYEE=0x... AMOUNT=0.3 node examples/agent.mjs
AGENT_KEY=0x... POUCH_ID=0 PAYEE=0x... AMOUNT=12 MODE=request node examples/agent.mjs
```

The agent simulates first. A payment the rules refuse is never signed, and the script prints which rule refused it. More in [docs/agent.md](docs/agent.md).

## Docs

- [How it works](docs/how-it-works.md)
- [Contract reference](docs/contract.md)
- [Agent guide](docs/agent.md)
- [Pay-per-call (x402)](docs/x402.md)
- [MCP server](docs/mcp.md)
- [Private AI](docs/private-ai.md)
- [Chat](docs/chat.md)
- [Tools for agents](docs/tools.md)
- [OpenAI-compatible API](docs/api.md) · [OpenAPI description](docs/openapi.json)
- [Security and limits](docs/security.md)
- [Mainnet test, 30 Nov 2026](docs/mainnet-test.md)

## License

MIT
