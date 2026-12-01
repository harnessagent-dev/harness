# Harness Chat

[harnessagent.tech/chat](https://harnessagent.tech/chat/) is a private chat with open AI models that run inside a hardware enclave (Intel TDX, through Phala confidential AI). It uses the same gateway as [Private AI](private-ai.md), from a browser tab, with no account.

## What happens when you send a message

1. **Attestation.** The page fetches the enclave's attestation report with a fresh nonce and takes the X25519 key from the attested keyset.
2. **Encryption in the tab.** Each message is encrypted with E2EE v2 (`x25519-aes-256-gcm-hkdf-sha256`) before it leaves the browser. The code is [`chat/core.js`](../chat/core.js) (noble curves for X25519 and ed25519, WebCrypto for HKDF and AES-GCM).
3. **Forwarding.** The gateway adds the Phala API key and forwards ciphertext. It refuses plaintext.
4. **Receipt, checked in the page.** Under every answer, the six checks:

| check | meaning |
|---|---|
| keysetDigest | the receipt was signed with a key from the attested enclave keyset |
| keysetNotExpired | that keyset is still valid |
| receiptSignature | the ed25519 signature over the receipt is valid |
| requestHash | the enclave received exactly the request this tab sent |
| responseHash | this tab received exactly the bytes the enclave sent |
| upstreamVerified | the model ran in a verified TEE |

The conversation is kept only in the tab's memory. Refresh, or press New chat, and it is gone.

## Paying, without an account

The page makes a random **chat key** and keeps it in the browser. Credit belongs to that key.

- **Free messages.** A few messages a day per key (and per IP), on cheap models with short answers, up to a daily total. All four limits are Worker variables, and the trial can be turned off.
- **Credit.** You sign a USDG `transferWithAuthorization` (EIP-3009) in your own wallet: exactly the amount you pick, to the gateway's payee, valid for an hour. Its `nonce` is `sha256(chat key)`. The page simulates the transaction, you send it, and the gateway reads the `AuthorizationUsed` and `Transfer` logs from Robinhood Chain to credit the key. No approval is ever given, and the gateway holds no wallet and no key.

Someone who watches the chain sees the nonce, but cannot claim the credit: claiming needs the chat key itself, and only its hash is public.

Each message is charged Phala's reported cost times the gateway's markup, shown under the answer.

## What is and is not private

| who | sees |
|---|---|
| the network, our gateway, Cloudflare | ciphertext; which chat key called, when, which model, token counts, and your IP |
| the enclave | your messages, while it answers them |
| Robinhood Chain | your wallet paid the gateway an amount, and the hash of a chat key |

Your wallet address and your chat key are linked on chain when you buy credit. If you want them unlinked, chat on free messages only, or pay from a wallet you don't use for anything else.

The enclave's hardware quote is not verified in the page; use Phala's `@phala/aci-verifier` for full Intel TDX quote verification.

## Gateway settings for the chat

| variable | default | meaning |
|---|---|---|
| `FREE_MESSAGES` | `3` | free messages per key per UTC day; `0` turns the trial off |
| `FREE_DAILY_USD` | `0.5` | most the trial may spend in total per UTC day, at Phala cost |
| `FREE_MODELS` | `z-ai/glm-5.3-flash,google/gemma-4-31b-it,openai/gpt-oss-120b` | models the trial may use |
| `FREE_MAX_TOKENS` | `800` | largest `max_tokens` a trial request may ask for |

The trial reads only the plaintext routing fields of a request (`model`, `max_tokens`). Message content stays encrypted.

## Tested

`npm run test:chat` runs the gateway Worker locally against the real enclave and drives it with the same code the page uses: a trial message decrypted and all six receipt checks passing, the trial's refusals (expensive model, long answer, used up, daily total), credit from an EIP-3009 authorization and its refusals (replay, another key's nonce, another payee, a plain transfer), and a paid message billed from that credit (18 checks).

`chat/core.js` is also checked against the Node SDK in both directions and against the spec's test vector.
