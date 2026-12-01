# Private AI

An agent asks an AI model a question. The prompt is encrypted on the agent's machine to a model that runs inside a TEE (a hardware enclave), and the answer comes back encrypted to the agent. Nothing in between can read either one, including the Harness gateway that forwards them. It is paid from a Harness pouch, inside its rules, and every answer comes with a signed receipt the agent checks.

```js
import { createPrivateAI } from "harness/private";
const ai = createPrivateAI({ gateway: "https://harness-ai.team-541.workers.dev", token: process.env.HARNESS_AI_TOKEN });
const r = await ai.ask({ model: "qwen/qwen3.8-27b", messages: [{ role: "user", content: "Summarise this contract…" }] });
r.answer;    // decrypted on the agent's machine
r.verified;  // receipt signature, request and response hashes, verified TEE upstream
```

## How it works

```
agent ── E2EE v2 ciphertext ──▶ Harness gateway ── ciphertext ──▶ Phala confidential AI (TEE)
  ▲                              (adds API key,                     decrypts inside the enclave,
  │                               bills credit,                     runs the model, encrypts the
  └──── encrypted answer ◀─────── cannot read) ◀──── answer ◀────── answer, signs a receipt
```

1. **Attestation.** The agent fetches the enclave's attestation report with a fresh nonce and takes the X25519 key from the attested keyset.
2. **Encryption.** Every message's content is encrypted with E2EE v2 (`x25519-aes-256-gcm-hkdf-sha256`, AAD bound to the model, field, nonce and time), as defined by the [Private AI Gateway spec](https://github.com/Dstack-TEE/private-ai-gateway/blob/main/spec/e2ee-v2.md). `npm test` checks the implementation against the spec's official test vectors.
3. **Forwarding.** The gateway is a Cloudflare Worker. It refuses anything that is not E2EE, adds the Phala API key, and returns the upstream bytes unchanged.
4. **Receipt.** The agent fetches the signed receipt and checks: the keyset digest matches the attestation, the ed25519 signature is valid over the JCS receipt, the request hash equals the plaintext it sent, the response hash equals the bytes it received, and the upstream was verified as a TEE.

## Paying for it

Credit is bought with an ordinary Harness pouch payment to the gateway's payee address, with `sha256(token)` as the payment memo. The gateway reads that payment from Robinhood Chain and credits the token. It holds no wallet and no private key.

```bash
npx -y github:harnessagent-dev/harness token     # makes HARNESS_AI_TOKEN; keep it secret
```

```js
await ai.topUp(harness, "0.5");   // pouch pays the gateway 0.5 USDG, then claims the credit
await ai.credit();                // credit left, in USDG
```

The gateway's payee must be on the pouch's payee list, so the pouch rules (daily budget, cap per payment, pause) still bound what the agent can spend on AI. Each call is charged Phala's reported cost times the gateway's markup.

## From Claude or Cursor (MCP)

Add two variables to the MCP server from [mcp.md](mcp.md):

```json
"HARNESS_AI_GATEWAY": "https://harness-ai.team-541.workers.dev",
"HARNESS_AI_TOKEN": "<64 hex from `harness token`>"
```

Tools: `harness_ask`, `harness_ai_topup`, `harness_ai_credit`.

## What is and is not proven

| claim | who guarantees it |
|---|---|
| the gateway and the network see only ciphertext | E2EE v2, checked by the agent (`checks.requestHash`, AEAD tags) |
| the answer is the exact bytes the enclave sent | signed receipt (`checks.receiptSignature`, `checks.responseHash`) |
| the model ran in a verified TEE | Phala's attested gateway (`checks.upstreamVerified`) |
| the enclave hardware quote is genuine | not checked by this SDK; use Phala's `@phala/aci-verifier` for full Intel TDX quote verification and TLS pinning |
| the credit payment happened and stayed inside the pouch rules | HarnessRules on Robinhood Chain |

The gateway can see metadata (which token called, when, which model, how many tokens) and it holds the credit balance. Run your own copy of [`gateway/worker.js`](../gateway/worker.js) if you would rather not trust ours with that.

## Run your own gateway

One file, no dependencies. In Cloudflare: create a Worker, paste `gateway/worker.js`, bind a KV namespace as `CREDITS`, add a secret `PHALA_KEY` (a Phala Private AI key; give it a budget limit), and variables `PAYEE` (address that receives credit payments) and `MARKUP` (e.g. `1.2`). The free trial for the chat has its own variables, see [chat.md](chat.md).

## Tested

- `node test/e2ee.mjs`: official E2EE v2 vectors and a round trip (10 checks).
- `node test/private.mjs`: the gateway Worker against the real Phala enclave: credit from a pouch payment, replay and wrong-memo refusals, an encrypted call, every receipt check, billing, and what the gateway refuses (15 checks). Needs a Phala key.
