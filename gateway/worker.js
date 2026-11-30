// Harness private AI gateway, a Cloudflare Worker (one file, no dependencies, no wallet).
//
// What it does
//   - Forwards end-to-end encrypted chat requests to Phala's confidential AI endpoint (models run in a TEE).
//     Prompts and answers are encrypted to the attested enclave key, so this Worker forwards ciphertext it
//     cannot read. It only adds the Phala API key.
//   - Bills each call from a prepaid credit. Credit is bought with an ordinary Harness pouch payment to PAYEE
//     whose memo is sha256(token): the Worker only reads Robinhood Chain to confirm it. No key on the server.
//
// Settings (Cloudflare dashboard → Worker → Settings)
//   secret   PHALA_KEY   Phala Private AI API key
//   KV       CREDITS     a KV namespace bound to this name
//   var      PAYEE       address that receives credit payments (it must be on the agent's pouch payee list)
//   var      MARKUP      optional, e.g. "1.2" to charge 20% over Phala's cost (default 1)
//   var      MIN_CREDIT  optional, minimum credit in USDG to start a call (default 0.01)
const PHALA = "https://inference.phala.com/v1";
const RPC = "https://rpc.mainnet.chain.robinhood.com";
const RULES = "0x177929c0f8f5a598b3900f92687e88500c887498";
const PAID = "0xa5c2092ebb8f5b69dd491d1879bd438a7bbd2209b72a209d0527c0e8f917d88d";
const POUCH = "0x7a0ec980";
const E2EE_HEADERS = ["x-e2ee-version", "x-client-pub-key", "x-model-pub-key", "x-e2ee-nonce", "x-e2ee-timestamp"];
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type," + E2EE_HEADERS.join(","), "access-control-expose-headers": "x-receipt-id,x-e2ee-applied,x-e2ee-version,x-e2ee-algo,x-harness-charged,x-harness-credit", "access-control-allow-methods": "GET,POST,OPTIONS" };

const json = (o, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...CORS, ...h } });
const err = (status, code, message) => json({ error: { code, message } }, status);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256hex = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const micro = (usdg) => Math.round(Number(usdg) * 1e6);
async function rpc(method, params) {
  const j = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
const bearer = (req) => (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
async function account(env, token) {
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const id = await sha256hex(token);
  const v = await env.CREDITS.get("acct:" + id, "json");
  return { id, credit: v?.credit || 0 };
}

async function credit(req, env) {
  const { tx, token } = await req.json().catch(() => ({}));
  if (!/^0x[0-9a-f]{64}$/i.test(tx || "") || !/^[0-9a-f]{64}$/.test(token || "")) return err(400, "bad_request", "send { tx, token }: a 0x… transaction hash and the 64-hex token whose sha256 was the memo");
  if (await env.CREDITS.get("tx:" + tx.toLowerCase())) return err(409, "already_credited", "this payment was already credited");
  const rc = await rpc("eth_getTransactionReceipt", [tx]);
  if (!rc || rc.status !== "0x1") return err(404, "not_found", "transaction not found or not successful on Robinhood Chain");
  const memo = "0x" + (await sha256hex(token));
  const payee = String(env.PAYEE || "").toLowerCase().replace(/^0x/, "").padStart(64, "0");
  let amount = 0, agent = null;
  for (const l of rc.logs) {
    if (l.address.toLowerCase() !== RULES || !l.topics || l.topics.length < 3 || l.topics[0] !== PAID || String(l.topics[2]).toLowerCase().slice(2) !== payee) continue;
    const words = l.data.slice(2).match(/.{64}/g);
    if (("0x" + words[2]).toLowerCase() !== memo) continue; // memo binds this payment to the token
    amount += parseInt(words[0], 16);
    const p = await rpc("eth_call", [{ to: RULES, data: POUCH + l.topics[1].slice(2) }, "latest"]);
    agent = "0x" + p.slice(2 + 64 + 24, 2 + 128);
  }
  if (!amount) return err(402, "no_matching_payment", "no Harness payment to the gateway with memo sha256(token) in this transaction");
  const a = await account(env, token);
  const credit = a.credit + amount; // USDG has 6 decimals: amount is already in micro-USDG
  await env.CREDITS.put("acct:" + a.id, JSON.stringify({ credit, agent }));
  await env.CREDITS.put("tx:" + tx.toLowerCase(), a.id);
  return json({ credited: amount / 1e6, credit: credit / 1e6, agent, tx });
}

async function chat(req, env) {
  const a = await account(env, bearer(req));
  if (!a) return err(401, "unauthorized", "send Authorization: Bearer <64-hex token>");
  if (a.credit < micro(env.MIN_CREDIT || "0.01")) return err(402, "no_credit", `credit is ${a.credit / 1e6} USDG; top it up with a pouch payment to the gateway`);
  if (req.headers.get("x-e2ee-version") !== "2") return err(400, "e2ee_required", "this gateway only forwards E2EE v2 requests, so it never sees plaintext");
  const headers = { "content-type": "application/json", authorization: "Bearer " + env.PHALA_KEY };
  for (const h of E2EE_HEADERS) { const v = req.headers.get(h); if (v) headers[h] = v; }
  const body = await req.text();
  const up = await fetch(PHALA + "/chat/completions", { method: "POST", headers, body });
  const raw = await up.arrayBuffer();
  let cost = 0;
  if (up.ok) { try { cost = Number(JSON.parse(new TextDecoder().decode(raw)).usage?.cost || 0); } catch {} }
  const charged = Math.ceil(cost * Number(env.MARKUP || "1") * 1e6);
  const left = Math.max(0, a.credit - charged);
  const prev = await env.CREDITS.get("acct:" + a.id, "json");
  await env.CREDITS.put("acct:" + a.id, JSON.stringify({ ...prev, credit: left }));
  const rid = up.headers.get("x-receipt-id");
  if (rid) await env.CREDITS.put("rcpt:" + rid, a.id, { expirationTtl: 60 * 60 * 24 * 30 });
  const out = { ...CORS, "content-type": up.headers.get("content-type") || "application/json", "x-harness-charged": String(charged / 1e6), "x-harness-credit": String(left / 1e6) };
  for (const h of ["x-receipt-id", "x-e2ee-applied", "x-e2ee-version", "x-e2ee-algo"]) { const v = up.headers.get(h); if (v) out[h] = v; }
  return new Response(raw, { status: up.status, headers: out }); // exact upstream bytes, so the receipt hash still matches
}

async function receipt(req, env, id) {
  const a = await account(env, bearer(req));
  if (!a || (await env.CREDITS.get("rcpt:" + id)) !== a.id) return err(404, "not_found", "unknown receipt for this token");
  const up = await fetch(`${PHALA}/aci/receipts/${encodeURIComponent(id)}`, { headers: { authorization: "Bearer " + env.PHALA_KEY } });
  return new Response(await up.arrayBuffer(), { status: up.status, headers: { ...CORS, "content-type": "application/json" } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    try {
      if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
      if (req.method === "GET" && (p === "/" || p === "/v1")) return json({ name: "harness private ai gateway", payee: env.PAYEE, markup: Number(env.MARKUP || "1"), upstream: PHALA, e2ee: "v2 required", docs: "https://github.com/harnessagent-dev/harness/blob/main/docs/private-ai.md" });
      if (req.method === "GET" && p === "/v1/models") return fetch(PHALA + "/models").then(async (r) => new Response(await r.arrayBuffer(), { status: r.status, headers: { ...CORS, "content-type": "application/json" } }));
      if (req.method === "GET" && p === "/v1/attestation") return fetch(`${PHALA}/aci/attestation?nonce=${encodeURIComponent(url.searchParams.get("nonce") || "")}`).then(async (r) => new Response(await r.arrayBuffer(), { status: r.status, headers: { ...CORS, "content-type": "application/json" } }));
      if (req.method === "GET" && p === "/v1/credit") { const a = await account(env, bearer(req)); return a ? json({ credit: a.credit / 1e6 }) : err(401, "unauthorized", "send Authorization: Bearer <token>"); }
      if (req.method === "POST" && p === "/v1/credit") return credit(req, env);
      if (req.method === "POST" && p === "/v1/chat/completions") return chat(req, env);
      const m = p.match(/^\/v1\/receipts\/([\w-]+)$/);
      if (req.method === "GET" && m) return receipt(req, env, m[1]);
      return err(404, "not_found", "unknown route");
    } catch (e) { return err(500, "gateway_error", e.message); }
  },
};
