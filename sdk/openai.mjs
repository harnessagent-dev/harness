// Use the Harness private AI gateway from any OpenAI client, end to end encrypted.
//
//   import OpenAI from "openai";
//   import { harnessFetch } from "harness/openai";
//   const client = new OpenAI({ baseURL: "https://harness-ai.team-541.workers.dev/v1", apiKey: process.env.HARNESS_AI_TOKEN, fetch: harnessFetch() });
//   const r = await client.chat.completions.create({ model: "z-ai/glm-5.3-flash", max_tokens: 400, messages: [{ role: "user", content: "hi" }] });
//   r.choices[0].message.content;   // decrypted here
//   r.harness.verified;             // the signed receipt checked here
//
// The fetch encrypts every message to the attested enclave key before the request leaves this machine and
// decrypts the answer when it comes back, so the gateway forwards ciphertext. Other routes pass through.
import { randomBytes } from "node:crypto";
import { sealChat } from "./e2ee.mjs";
import { checkReceipt } from "./private.mjs";

const PHALA = "https://inference.phala.com/v1";
const X25519 = "x25519-aes-256-gcm-hkdf-sha256";

/**
 * A fetch for OpenAI-compatible clients. Options:
 *   verify       check each answer's signed receipt and add `harness` to the response (default true)
 *   requireVerified  throw if a receipt check fails (default false)
 *   attestationFrom  where to fetch the attestation (default: Phala's public endpoint)
 *   fetch        the underlying fetch (default: globalThis.fetch)
 */
export function harnessFetch({ verify = true, requireVerified = false, attestationFrom = PHALA, fetch: base = globalThis.fetch } = {}) {
  let att = null;
  async function attestation() {
    if (att && Number(att.attestation.workload_keyset.not_after) > Date.now() / 1000 + 60) return att;
    const r = await base(`${attestationFrom}/aci/attestation?nonce=${randomBytes(32).toString("hex")}`);
    const a = await r.json();
    if (a.api_version !== "aci/1" || !(a.service_capabilities?.supported_e2ee_versions || []).includes("2")) throw new Error("harness: attestation does not offer E2EE v2");
    return (att = a);
  }
  return async function fetchE2EE(input, init = {}) {
    const url = typeof input === "string" ? input : input.url ?? String(input);
    const method = (init.method || input.method || "GET").toUpperCase();
    if (method !== "POST" || !/\/chat\/completions\/?$/.test(new URL(url).pathname)) return base(input, init);
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body));
    if (body.stream) return new Response(JSON.stringify({ error: { code: "stream_unsupported", message: "harness: streaming is not supported over E2EE yet; call without stream: true" } }), { status: 400, headers: { "content-type": "application/json" } });
    const a = await attestation();
    const key = a.attestation.workload_keyset.e2ee_public_keys.find((k) => k.algo === X25519);
    if (!key) throw new Error("harness: no X25519 key in the attested keyset");
    const sealed = sealChat(body, key.public_key);
    const headers = new Headers(init.headers || {});
    for (const [k, v] of Object.entries(sealed.headers)) headers.set(k, v);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    const res = await base(url, { ...init, headers, body: JSON.stringify(sealed.body) });
    const raw = Buffer.from(await res.arrayBuffer());
    const outHeaders = new Headers(res.headers);
    outHeaders.delete("content-length"); outHeaders.delete("content-encoding");
    if (!res.ok) return new Response(raw, { status: res.status, statusText: res.statusText, headers: outHeaders });
    if (res.headers.get("x-e2ee-applied") !== "true") throw new Error("harness: the answer came back without E2EE; refusing it");
    const opened = sealed.open(JSON.parse(raw));
    const rid = res.headers.get("x-receipt-id");
    const harness = { receiptId: rid, charged: Number(res.headers.get("x-harness-charged") || 0), credit: Number(res.headers.get("x-harness-credit") || 0), trialLeft: res.headers.get("x-harness-trial-left") === null ? null : Number(res.headers.get("x-harness-trial-left")), verified: null, checks: null };
    if (verify && rid) {
      const auth = headers.get("authorization");
      const rr = await base(new URL(`receipts/${encodeURIComponent(rid)}`, url.replace(/chat\/completions\/?$/, "")).toString(), { headers: auth ? { authorization: auth } : {} });
      if (rr.ok) Object.assign(harness, checkReceipt({ receipt: await rr.json(), attestation: a, requestBody: body, responseBytes: raw }));
    }
    if (requireVerified && harness.verified !== true) throw new Error("harness: receipt check failed " + JSON.stringify(harness.checks));
    outHeaders.set("content-type", "application/json");
    return new Response(JSON.stringify({ ...opened, harness }), { status: res.status, statusText: res.statusText, headers: outHeaders });
  };
}
