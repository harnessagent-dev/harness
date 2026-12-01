// Private AI for Harness agents: models in a TEE (Phala confidential AI), prompts end-to-end encrypted,
// paid from a Harness pouch through a gateway that cannot read the traffic.
//
//   import { createHarness } from "harness/sdk";
//   import { createPrivateAI, newToken } from "harness/private";
//   const ai = createPrivateAI({ gateway: "https://<your-worker>.workers.dev", token: process.env.HARNESS_AI_TOKEN });
//   await ai.topUp(harness, "1");                 // pouch pays the gateway 1 USDG, memo = sha256(token)
//   const r = await ai.ask({ model: "qwen/qwen3.8-27b", messages: [{ role: "user", content: "hi" }] });
//   r.answer; r.verified; r.checks;               // decrypted answer and what was proven
import { createHash, createPublicKey, verify, randomBytes } from "node:crypto";
import { sealChat } from "./e2ee.mjs";

const PHALA = "https://inference.phala.com/v1";
const X25519 = "x25519-aes-256-gcm-hkdf-sha256";
const ED25519_SPKI = Buffer.from("302a300506032b6570032100", "hex");

export const newToken = () => randomBytes(32).toString("hex");
export const tokenMemo = (token) => "0x" + createHash("sha256").update(token).digest("hex");
const sha = (b) => "sha256:" + createHash("sha256").update(b).digest("hex");
/** RFC 8785 JCS for JSON values made of objects, arrays, strings, booleans, null and safe integers. */
export const jcs = (v) => (v === null || typeof v !== "object" ? JSON.stringify(v) : Array.isArray(v) ? "[" + v.map(jcs).join(",") + "]" : "{" + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ":" + jcs(v[k])).join(",") + "}");

/** Check a receipt against an attestation: keyset digest, ed25519 signature, request/response hashes, verified upstream. */
export function checkReceipt({ receipt, attestation, requestBody, responseBytes }) {
  const ks = attestation.attestation.workload_keyset;
  const ev = (t) => receipt.event_log.find((e) => e.type === t) || {};
  const key = ks.receipt_signing_keys.find((k) => k.key_id === receipt.key_id);
  const { signature, ...unsigned } = receipt;
  let sigOk = false;
  if (key && key.algo === "ed25519") {
    try { sigOk = verify(null, Buffer.from(jcs(unsigned)), createPublicKey({ key: Buffer.concat([ED25519_SPKI, Buffer.from(key.public_key, "hex")]), format: "der", type: "spki" }), Buffer.from(String(signature).replace(/^0x/, ""), "hex")); } catch { sigOk = false; }
  }
  const up = ev("upstream.verified");
  const checks = {
    keysetDigest: sha(jcs(ks)) === attestation.workload_keyset_digest && receipt.workload_keyset_digest === attestation.workload_keyset_digest,
    keysetNotExpired: Number(ks.not_after) > Date.now() / 1000,
    receiptSignature: sigOk,
    requestHash: ev("request.received").body_hash === sha(JSON.stringify(requestBody)),
    responseHash: ev("response.returned").body_hash === sha(responseBytes),
    upstreamVerified: up.result === "verified" && up.required === true,
  };
  return { checks, verified: Object.values(checks).every(Boolean), session: up.session_id || null };
}

export function createPrivateAI({ gateway, token, attestationFrom = PHALA } = {}) {
  if (!gateway) throw new Error("createPrivateAI: pass the gateway URL");
  const g = gateway.replace(/\/$/, "");
  const auth = () => { if (!/^[0-9a-f]{64}$/.test(token || "")) throw new Error("set a 64-hex token (newToken()) and keep it secret"); return { authorization: "Bearer " + token }; };
  const getJson = async (url, init) => { const r = await fetch(url, init); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`); return j; };

  async function attestation() {
    const a = await getJson(`${attestationFrom}/aci/attestation?nonce=${randomBytes(32).toString("hex")}`);
    if (a.api_version !== "aci/1" || !(a.service_capabilities?.supported_e2ee_versions || []).includes("2")) throw new Error("gateway attestation does not offer E2EE v2");
    return a;
  }
  /** Pay the gateway from a Harness pouch (memo binds the payment to this token), then claim the credit. */
  async function topUp(harness, amount) {
    const info = await getJson(g + "/v1");
    const paid = await harness.pay(info.payee, amount, tokenMemo(token));
    const c = await getJson(g + "/v1/credit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tx: paid.tx, token }) });
    return { ...c, payTx: paid.tx };
  }
  const credit = async () => (await getJson(g + "/v1/credit", { headers: auth() })).credit;
  const claim = (tx) => getJson(g + "/v1/credit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tx, token }) });

  /** Ask a model privately. Returns the decrypted answer and the checks that passed. */
  async function ask(body) {
    const att = await attestation();
    const key = att.attestation.workload_keyset.e2ee_public_keys.find((k) => k.algo === X25519);
    if (!key) throw new Error("no X25519 E2EE key in the attested keyset");
    const s = sealChat(body, key.public_key);
    const r = await fetch(g + "/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", ...auth(), ...s.headers }, body: JSON.stringify(s.body) });
    const raw = Buffer.from(await r.arrayBuffer());
    if (!r.ok) { let m = raw.toString().slice(0, 300); try { m = JSON.parse(raw).error?.message || m; } catch {} throw new Error(`gateway ${r.status}: ${m}`); }
    if (r.headers.get("x-e2ee-applied") !== "true") throw new Error("the answer came back without E2EE; refusing to trust it");
    const res = JSON.parse(raw);
    const message = s.open(res).choices?.[0]?.message || {};
    const rid = r.headers.get("x-receipt-id");
    const receipt = rid ? await getJson(`${g}/v1/receipts/${rid}`, { headers: auth() }) : null;
    const audit = receipt ? checkReceipt({ receipt, attestation: att, requestBody: body, responseBytes: raw }) : { checks: { receipt: false }, verified: false, session: null };
    return {
      answer: message.content ?? null, reasoning: message.reasoning_content ?? message.reasoning ?? null, model: body.model,
      usage: res.usage, charged: Number(r.headers.get("x-harness-charged") || 0), credit: Number(r.headers.get("x-harness-credit") || 0),
      receiptId: rid, verified: audit.verified, checks: audit.checks, session: audit.session,
    };
  }
  /** Paid tools on the gateway. tools() lists them; quote() is free; run() is charged only when the tool returns a result. */
  const tools = () => getJson(g + "/v1/tools");
  const quote = async (name, args = {}) => (await getJson(`${g}/v1/tools/${name}`, { method: "POST", headers: { "content-type": "application/json", ...auth() }, body: JSON.stringify({ args }) })).quote;
  async function run(name, args = {}) {
    const r = await fetch(`${g}/v1/tools/${name}`, { method: "POST", headers: { "content-type": "application/json", ...auth() }, body: JSON.stringify({ args, confirm: true }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 422) throw new Error(`${name} failed, nothing charged: ${j.error}`);
    if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
    return j;
  }
  return { ask, topUp, claim, credit, attestation, tools, quote, run };
}
