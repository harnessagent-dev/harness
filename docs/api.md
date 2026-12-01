# OpenAI-compatible API

The Harness gateway speaks the OpenAI chat completions API, with one rule: requests must be end-to-end encrypted. `harnessFetch()` does that for the official OpenAI client, so your code stays the same.

```bash
npm install openai github:harnessagent-dev/harness
npx -y github:harnessagent-dev/harness token      # your key: 64 hex, keep it secret
```

```js
import OpenAI from "openai";
import { harnessFetch } from "harness/openai";

const client = new OpenAI({
  baseURL: "https://harness-ai.team-541.workers.dev/v1",
  apiKey: process.env.HARNESS_AI_TOKEN,
  fetch: harnessFetch(),
});

const r = await client.chat.completions.create({
  model: "z-ai/glm-5.3-flash",
  max_tokens: 400,
  messages: [{ role: "user", content: "Summarise this contract in 3 lines: …" }],
});
r.choices[0].message.content; // decrypted on your machine
r.harness.verified;           // all six receipt checks passed
```

## What harnessFetch does

For `POST …/chat/completions` only (everything else passes through):

1. Fetches the enclave's attestation with a fresh nonce (cached until the keyset is about to expire) and takes its X25519 key.
2. Encrypts every message's content with E2EE v2 and adds the E2EE headers.
3. Decrypts the answer, refusing one that came back without E2EE.
4. Fetches the signed receipt and runs the checks from [private-ai.md](private-ai.md), then adds them to the response as `harness`.

| option | default | |
|---|---|---|
| `verify` | `true` | check each receipt and add `harness` to the response |
| `requireVerified` | `false` | throw when a receipt check fails |
| `attestationFrom` | Phala's public endpoint | where to fetch the attestation |
| `fetch` | `globalThis.fetch` | the underlying fetch |

`r.harness`: `verified`, `checks`, `receiptId`, `charged` (USDG), `credit` (USDG left), `trialLeft` (free messages left, when the call was free).

## Keys and credit

A key is any 64 hex characters; `harness token` makes a random one. Credit belongs to the key:

- a few free messages a day on cheaper models (see [chat.md](chat.md) for the limits)
- buy credit in [Chat](https://harnessagent.tech/chat/): press **Use**, paste your key, **Add credit** (a USDG authorization from your own wallet)
- or from an agent's Harness pouch: `harness_ai_topup` / `ai.topUp()` ([private-ai.md](private-ai.md))

## Endpoints

| route | |
|---|---|
| `POST /v1/chat/completions` | E2EE v2 only; plaintext is refused with 400 |
| `GET /v1/models` | models and Phala's prices per token (charged × markup) |
| `GET /v1/attestation?nonce=` | the enclave's attestation report |
| `GET /v1/credit` | credit and free messages left for the key |
| `POST /v1/credit` | claim a payment: `{ tx, token }` |
| `GET /v1/receipts/:id` | the signed receipt of one of your calls |

Errors use the OpenAI shape (`{ error: { code, message } }`), so the client raises them as `APIError`s with the status: 401 bad key, 402 no credit or free messages used, 400 not encrypted.

## Not yet

- streaming: `stream: true` is refused by `harnessFetch` before anything is sent
- Python, images and audio

## Pages

- [harnessagent.tech/api](https://harnessagent.tech/api/): this, short
- [harnessagent.tech/models](https://harnessagent.tech/models/): every model with live prices
- [harnessagent.tech/status](https://harnessagent.tech/status/): gateway, attestation, keyset digest, models, free tier and Robinhood Chain, checked from your browser

## Tested

`npm run test:openai` uses the official `openai` package against the gateway Worker and the real enclave: models list, a decrypted answer with every receipt check passing, ciphertext on the wire for every message, gateway refusals as API errors, streaming refused, and a plain client without `harnessFetch` refused (8 checks).
