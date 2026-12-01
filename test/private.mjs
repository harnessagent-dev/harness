// Private AI end to end: the gateway Worker runs locally (same code as on Cloudflare) and forwards to the
// real Phala confidential AI endpoint. The Robinhood Chain receipt for the credit payment is built from the
// HarnessRules ABI (the exact log a pouch payment emits), so no USDG is spent. Needs a Phala key:
// set PHALA_KEY, or run where a proxy injects it for inference.phala.com.
import http from "node:http";
import { encodeEventTopics, encodeAbiParameters, pad } from "viem";
import worker from "../gateway/worker.js";
import { createPrivateAI, newToken, tokenMemo } from "../sdk/private.mjs";
import { HARNESS_ABI } from "../sdk/abi.mjs";

const RPC = "https://rpc.mainnet.chain.robinhood.com", RULES = "0x177929C0f8F5a598B3900f92687E88500C887498";
const PAYEE = "0x000000000000000000000000000000000000a1a1", AGENT = "0x45A55403e5eFD69fED9B1C4FADD7025E4d3D778d";
let pass = 0, fail = 0;
const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };

// fake chain answers for the two credit transactions; everything else goes out for real
const token = newToken(), other = newToken();
const paidLog = (to, amount, memo) => {
  const ev = HARNESS_ABI.find((e) => e.type === "event" && e.name === "Paid");
  return { address: RULES.toLowerCase(), topics: [encodeEventTopics({ abi: HARNESS_ABI, eventName: "Paid" })[0], pad("0x0"), pad(to.toLowerCase())], data: encodeAbiParameters(ev.inputs.filter((i) => !i.indexed), [amount, 2n ** 256n - 1n, memo]) };
};
const TX = { good: "0x" + "11".repeat(32), wrongMemo: "0x" + "22".repeat(32), otherPayee: "0x" + "33".repeat(32) };
const receipts = {
  [TX.good]: { status: "0x1", logs: [paidLog(PAYEE, 50000n, tokenMemo(token))] },                       // 0.05 USDG
  [TX.wrongMemo]: { status: "0x1", logs: [paidLog(PAYEE, 50000n, tokenMemo(other))] },
  [TX.otherPayee]: { status: "0x1", logs: [paidLog("0x00000000000000000000000000000000000000b2", 50000n, tokenMemo(token))] },
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url) === RPC) {
    const b = JSON.parse(init.body);
    if (b.method === "eth_getTransactionReceipt") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: receipts[b.params[0]] || null }));
    if (b.method === "eth_call") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x" + pad("0x909b40f74a80d2d8000d54d5641212a6b0331f92").slice(2) + pad(AGENT.toLowerCase()).slice(2) + "00".repeat(32 * 6) }));
  }
  return realFetch(url, init);
};

// the Worker, with an in-memory KV
const kv = new Map();
const env = { PHALA_KEY: process.env.PHALA_KEY || "injected-by-proxy", PAYEE, MARKUP: "1.2", FREE_MESSAGES: "0", CREDITS: { get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => kv.set(k, v) } };
const server = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await worker.fetch(new Request("http://gw" + req.url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const gateway = `http://127.0.0.1:${server.address().port}`;
const ai = createPrivateAI({ gateway, token });

console.log("· credit from a pouch payment");
const c = await ai.claim(TX.good);
ok("payment with memo sha256(token) is credited", c.credited === 0.05 && c.agent.toLowerCase() === AGENT.toLowerCase(), JSON.stringify(c));
const dup = await ai.claim(TX.good).then(() => "credited twice", (e) => e.message);
ok("the same payment cannot be credited twice", /already/.test(dup));
const wm = await ai.claim(TX.wrongMemo).then(() => "credited", (e) => e.message);
ok("a payment whose memo is another token's is refused", /no payment to the gateway/.test(wm));
const op = await ai.claim(TX.otherPayee).then(() => "credited", (e) => e.message);
ok("a payment to another payee is refused", /no payment to the gateway/.test(op));

console.log("· a private call, end to end encrypted, to the real enclave");
const r = await ai.ask({ model: "z-ai/glm-5.3-flash", messages: [{ role: "user", content: "Reply with exactly one word: harness" }], max_tokens: 400 });
ok("answer decrypted by the agent", /harness/i.test(r.answer || ""), JSON.stringify(r.answer));
ok("receipt: keyset digest matches the attestation", r.checks.keysetDigest);
ok("receipt: ed25519 signature valid", r.checks.receiptSignature);
ok("receipt: request hash equals our plaintext body", r.checks.requestHash);
ok("receipt: response hash equals the bytes we received", r.checks.responseHash);
ok("receipt: model served by a verified TEE upstream", r.checks.upstreamVerified);
ok("charged Phala's cost ×1.2 from the credit", r.charged > 0 && Math.abs(r.credit - (0.05 - r.charged)) < 1e-6, `charged ${r.charged} USDG · credit left ${r.credit}`);

console.log("· what the gateway refuses");
const noTok = await realFetch(gateway + "/v1/chat/completions", { method: "POST", body: "{}" });
ok("no token → 401", noTok.status === 401);
const plain = await realFetch(gateway + "/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ model: "z-ai/glm-5.3-flash", messages: [{ role: "user", content: "hi" }] }) });
ok("plaintext (non-E2EE) request → 400, never forwarded", plain.status === 400);
const steal = await realFetch(`${gateway}/v1/receipts/${r.receiptId}`, { headers: { authorization: "Bearer " + other } });
ok("another token cannot read this receipt → 404", steal.status === 404);
const broke = createPrivateAI({ gateway, token: other });
const nc = await broke.ask({ model: "z-ai/glm-5.3-flash", messages: [{ role: "user", content: "hi" }] }).then(() => "answered", (e) => e.message);
ok("a token with no credit → 402", /402/.test(nc));

server.close();
console.log(`Harness private AI · ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
