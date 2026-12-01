// Harness Chat: the free trial, credit bought with a USDG authorization (EIP-3009), and the browser crypto
// bundle (harness/chat.min.js) talking to the gateway Worker and the real Phala enclave.
import http from "node:http";
import { pad, numberToHex } from "viem";
import worker from "../gateway/worker.js";

const RPC = "https://rpc.mainnet.chain.robinhood.com", USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const AUTH_USED = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5", TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const PAYEE = "0x000000000000000000000000000000000000a1a1", USER = "0x00000000000000000000000000000000000000c3";
let pass = 0, fail = 0;
const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };

// same source as harness/chat.min.js (chat/core.js), bundled as a module so it runs in this realm
const HC = await import(new URL("./chat-core.mjs", import.meta.url));
const token = HC.newToken(), other = HC.newToken();
const memo = async (t) => "0x" + (await HC.sha256(t));
const authLogs = async (t, to, amount, from = USER) => [
  { logIndex: "0x1", address: USDG, topics: [AUTH_USED, pad(from), await memo(t)], data: "0x" },
  { logIndex: "0x2", address: USDG, topics: [TRANSFER, pad(from), pad(to)], data: pad(numberToHex(amount)) },
];
const TX = { good: "0x" + "a1".repeat(32), wrongNonce: "0x" + "a2".repeat(32), otherPayee: "0x" + "a3".repeat(32), plainTransfer: "0x" + "a4".repeat(32) };
const receipts = {
  [TX.good]: { status: "0x1", logs: await authLogs(token, PAYEE, 250000n) },
  [TX.wrongNonce]: { status: "0x1", logs: await authLogs(other, PAYEE, 250000n) },
  [TX.otherPayee]: { status: "0x1", logs: await authLogs(token, "0x00000000000000000000000000000000000000b2", 250000n) },
  [TX.plainTransfer]: { status: "0x1", logs: [(await authLogs(token, PAYEE, 1n))[1]] },
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url) === RPC) { const b = JSON.parse(init.body); if (b.method === "eth_getTransactionReceipt") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: receipts[b.params[0]] || null })); }
  return realFetch(url, init);
};
const kv = new Map();
const env = { PHALA_KEY: process.env.PHALA_KEY || "injected-by-proxy", PAYEE, MARKUP: "1.2", FREE_MESSAGES: "2",
  CREDITS: { get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => kv.set(k, v) } };
let ip = "198.51.100.7";
const server = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await worker.fetch(new Request("http://gw" + req.url, { method: req.method, headers: { ...req.headers, "cf-connecting-ip": ip }, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const G = `http://127.0.0.1:${server.address().port}`;
const getJ = async (p, init) => { const r = await fetch(G + p, init); return { status: r.status, j: await r.json().catch(() => ({})) }; };

const att = (await getJ(`/v1/attestation?nonce=${HC.newToken()}`)).j;
const servicePub = att.attestation.workload_keyset.e2ee_public_keys.find((k) => k.algo === "x25519-aes-256-gcm-hkdf-sha256").public_key;
async function send(tok, body) {
  const s = await HC.seal(body, servicePub);
  const r = await fetch(G + "/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + tok, ...s.headers }, body: JSON.stringify(s.body) });
  const raw = new Uint8Array(await r.arrayBuffer());
  if (!r.ok) return { status: r.status, error: JSON.parse(new TextDecoder().decode(raw)).error };
  const res = JSON.parse(new TextDecoder().decode(raw));
  const msg = (await s.open(res)).choices[0].message;
  const rid = r.headers.get("x-receipt-id");
  const receipt = (await getJ(`/v1/receipts/${rid}`, { headers: { authorization: "Bearer " + tok } })).j;
  const audit = await HC.checkReceipt({ receipt, attestation: att, requestBody: body, responseBytes: raw });
  return { status: r.status, msg, audit, trialLeft: r.headers.get("x-harness-trial-left"), charged: r.headers.get("x-harness-charged"), credit: r.headers.get("x-harness-credit"), sawCiphertext: s.body.messages[0].content };
}
const ask = (model, text, max_tokens = 400) => ({ model, max_tokens, messages: [{ role: "user", content: text }] });

console.log("· free trial");
const st = (await getJ("/v1/credit", { headers: { authorization: "Bearer " + token } })).j;
ok("a new token starts with free messages", st.credit === 0 && st.trial.left === 2, JSON.stringify(st.trial));
const a1 = await send(token, ask("z-ai/glm-5.3-flash", "Reply with the single word: harness"));
ok("trial message answered, decrypted in the browser code", a1.status === 200 && /harness/i.test(a1.msg.content || ""), JSON.stringify((a1.msg.content || a1.error?.message || "").slice(0, 60)));
ok("all receipt checks pass in the browser code", a1.audit?.verified, JSON.stringify(a1.audit?.checks));
ok("trial is not charged and says what is left", a1.charged === "0" && a1.trialLeft === "1", `charged ${a1.charged}, left ${a1.trialLeft}`);
ok("what the gateway saw was ciphertext", /^[0-9a-f]{120,}$/.test(a1.sawCiphertext) && !a1.sawCiphertext.includes("harness"));
const bigModel = await send(token, ask("moonshotai/kimi-k3", "hi"));
ok("trial refuses an expensive model", bigModel.status === 402 && bigModel.error.code === "trial_model");
const longAsk = await send(token, ask("z-ai/glm-5.3-flash", "hi", 4000));
ok("trial refuses a long max_tokens", longAsk.status === 400 && longAsk.error.code === "trial_max_tokens");
const a2 = await send(token, ask("google/gemma-4-31b-it", "Reply with the single word: two", 50));
ok("second trial message works", a2.status === 200, (a2.msg?.content || a2.error?.message || "").slice(0, 40));
const a3 = await send(token, ask("google/gemma-4-31b-it", "hi", 50));
ok("third message is refused: trial used", a3.status === 402 && a3.error.code === "trial_used");
const fresh = HC.newToken();
const ipLimit = (await getJ("/v1/credit", { headers: { authorization: "Bearer " + fresh } })).j.trial.left;
ok("a new token from the same IP still has free messages (an IP carries 3 visitors)", ipLimit === 2);
kv.set(`trialusd:${new Date().toISOString().slice(0, 10)}`, "0.5");
const closed = await send(fresh, ask("google/gemma-4-31b-it", "hi", 50));
ok("trial closes for everyone when the daily budget is spent", closed.status === 402 && closed.error.code === "trial_closed");

console.log("· credit from a USDG authorization (EIP-3009)");
const claim = (tx, t = token) => getJ("/v1/credit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tx, token: t }) });
const c1 = await claim(TX.good);
ok("authorization with nonce sha256(token) to the payee is credited", c1.status === 200 && c1.j.credited === 0.25 && c1.j.agent === USER, JSON.stringify(c1.j));
ok("the same transaction cannot be credited twice", (await claim(TX.good)).status === 409);
ok("an authorization whose nonce is another token's is refused", (await claim(TX.wrongNonce)).status === 402);
ok("an authorization to another address is refused", (await claim(TX.otherPayee)).status === 402);
ok("a plain transfer without the authorization is refused", (await claim(TX.plainTransfer)).status === 402);

console.log("· paid message with that credit");
const p1 = await send(token, { model: "qwen/qwen3.8-27b", max_tokens: 600, messages: [{ role: "user", content: "Reply with the single word: paid" }] });
ok("paid message on a model the trial does not allow", p1.status === 200 && p1.audit.verified, `${(p1.msg?.content || p1.error?.message || "").slice(0, 40)} · charged ${p1.charged} · credit ${p1.credit}`);
ok("it is billed from the credit", Number(p1.charged) > 0 && Math.abs(Number(p1.credit) - (0.25 - Number(p1.charged))) < 1e-9);

server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
