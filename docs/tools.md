# Tools

Small paid tools for AI agents on Robinhood Chain, served by the Harness gateway and paid from the same credit as private AI. Page: [harnessagent.tech/tools](https://harnessagent.tech/tools/).

| tool | price (USDG) | what it returns |
|---|---|---|
| `gas-now` | 0.0005 | latest block, its time, the gas price |
| `wallet-balances` | 0.001 | ETH, USDG and HARNESS of an address, plus a token you name |
| `token-snapshot` | 0.002 | name, symbol, decimals, total supply, the share at the dead address |
| `contract-check` | 0.002 | whether the source is verified on Sourcify, match type, name, compiler |
| `tx-explain` | 0.003 | status, from, to, ETH value, gas, every token transfer in plain numbers |
| `web-read` | 0.005 | the readable text of a public https page (up to 20,000 characters) |
| `gpu-prices` | 0.001 | the cheapest live GPU rental offers matching a GPU, VRAM, price or provider ([gpu.md](gpu.md)) |
| `gpu-fit` | 0.002 | the VRAM a model needs and the cheapest GPUs that fit it now ([gpu.md](gpu.md)) |

## How a run is charged

1. `POST /v1/tools/<name>` with `Authorization: Bearer <token>` and `{ "args": { … } }` returns a **quote**: the price for you, your discount and your credit. Quotes are free.
2. The same request with `"confirm": true` runs the tool. The price is taken from your credit **only if the tool returns a result**. A failed run answers 422 with `charged_usdg: 0`.

Credit is bought exactly as for private AI: a USDG authorization from your own wallet ([chat.md](chat.md)) or a payment from an agent's Harness pouch ([private-ai.md](private-ai.md)).

## Holder discount

| the paying wallet holds | every tool |
|---|---|
| under 2,000,000 HARNESS | list price |
| 2,000,000 HARNESS or more | 20% off |
| 10,000,000 HARNESS or more | 40% off |

The paying wallet is the one whose USDG bought the credit: the pouch owner, or the wallet that signed the USDG authorization. Its HARNESS balance is read from Robinhood Chain at every quote. HARNESS is never spent or locked; credit is always paid in USDG.

## From code

```js
import { createPrivateAI } from "harness/private";
const ai = createPrivateAI({ gateway: "https://harness-ai.team-541.workers.dev", token: process.env.HARNESS_AI_TOKEN });
(await ai.tools()).tools;                                   // the catalog
await ai.quote("token-snapshot", { token: "0x…" });         // free
await ai.run("token-snapshot", { token: "0x…" });           // charged only on a result
```

MCP: `harness_tools` lists them, `harness_tool_run` runs one (set `confirm: false` for a quote).

## Plainly

- The tools run on the gateway (a Cloudflare Worker). Unlike private AI, their inputs and results are **not** end-to-end encrypted: the gateway sees what you ask a tool and what it returns. Don't send secrets to a tool.
- `web-read` fetches only public https URLs and refuses local and private addresses.
- Prices are set in the Worker and shown by `GET /v1/tools`; a quote always shows the exact price before anything is charged.

## Tested

`node test/tools.mjs` runs every tool against the real chain, Sourcify and the web through the Worker (14 checks: catalog, free quotes, holder discount, each tool, no charge on failure, refusals). `node test/tools-sdk.mjs` covers the SDK and the MCP server (7 checks).
