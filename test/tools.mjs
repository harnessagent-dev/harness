// Harness tools: the gateway Worker locally, real Robinhood Chain, Sourcify and the web. Credit is seeded
// directly in the in-memory KV (the credit paths are covered by test/chat.mjs and test/private.mjs).
import worker from "../gateway/worker.js";
let pass = 0, fail = 0; const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };
const kv = new Map(); const env = { PAYEE: "0x000000000000000000000000000000000000a1a1", CREDITS: { get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => kv.set(k, v) } };
const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const tok = (n) => n.repeat(64).slice(0, 64);
const call = async (method, path, token, body) => { const r = await worker.fetch(new Request("http://gw" + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined }), env); return { status: r.status, j: await r.json() }; };
const A = tok("a"), B = tok("b"), C = tok("c");
kv.set("acct:" + (await sha(A)), JSON.stringify({ credit: 50000, agent: "0x00000000000000000000000000000000000000c3" })); // 0.05 USDG, holds no HARNESS
kv.set("acct:" + (await sha(B)), JSON.stringify({ credit: 50000, agent: "0x000000000000000000000000000000000000dead" })); // the dead address holds >10M HARNESS
kv.set("acct:" + (await sha(C)), JSON.stringify({ credit: 1000, agent: null })); // 0.001 USDG

console.log("· catalog and quotes");
const cat = await call("GET", "/v1/tools");
ok("catalog lists the tools with prices and discount tiers", cat.j.tools.length === 6 && cat.j.discounts.length === 2, cat.j.tools.map((t) => `${t.name} ${t.price_usdg}`).join(", "));
const q = await call("POST", "/v1/tools/token-snapshot", A, { args: { token: "0x5ee356737851731cb7f8c752a786b47c5dc507f1" } });
ok("a request without confirm is a free quote", q.status === 200 && q.j.quote.price_usdg === 0.002 && kv.get("acct:" + (await sha(A))).includes("50000"));
const qb = await call("POST", "/v1/tools/token-snapshot", B, {});
ok("a wallet holding ≥10M HARNESS is quoted 40% off", qb.j.quote.discount.off === 40 && qb.j.quote.price_usdg === 0.0012, `holds ${qb.j.quote.discount.held} HARNESS`);

console.log("· runs");
const r1 = await call("POST", "/v1/tools/token-snapshot", A, { confirm: true, args: { token: "0x5ee356737851731cb7f8c752a786b47c5dc507f1" } });
ok("token-snapshot on HARNESS", r1.j.ok && r1.j.result.symbol === "HARNESS" && r1.j.charged_usdg === 0.002 && r1.j.credit_usdg === 0.048, `${r1.j.result?.burned_percent}% at dead`);
const r2 = await call("POST", "/v1/tools/wallet-balances", A, { confirm: true, args: { address: "0x909b40f74A80d2d8000D54d5641212a6b0331F92" } });
ok("wallet-balances", r2.j.ok && "ETH" in r2.j.result && "HARNESS" in r2.j.result, JSON.stringify(r2.j.result));
const r3 = await call("POST", "/v1/tools/contract-check", A, { confirm: true, args: { address: "0x177929C0f8F5a598B3900f92687E88500C887498" } });
ok("contract-check finds HarnessRules verified", r3.j.ok && r3.j.result.verified && /HarnessRules/.test(r3.j.result.name || ""), `${r3.j.result?.match} · ${r3.j.result?.name}`);
const r4 = await call("POST", "/v1/tools/tx-explain", A, { confirm: true, args: { hash: "0xae434a356ea17d3ce0790c61829607d0a60dd604bdb9db2d496ff87581eb1840" } });
ok("tx-explain reads a real HARNESS burn", r4.j.ok && r4.j.result.transfers.some((t) => t.symbol === "HARNESS" && t.to.endsWith("dead")), JSON.stringify(r4.j.result?.transfers?.[0]));
const r5 = await call("POST", "/v1/tools/web-read", A, { confirm: true, args: { url: "https://raw.githubusercontent.com/harnessagent-dev/harness/main/LICENSE" } });
ok("web-read returns readable text", r5.j.ok && /MIT License/.test(r5.j.result.text), r5.j.result?.text.slice(0, 40));
const r6 = await call("POST", "/v1/tools/gas-now", B, { confirm: true });
ok("gas-now, charged at the holder price", r6.j.ok && r6.j.charged_usdg === 0.0003 && r6.j.result.block > 0, `${r6.j.charged_usdg} USDG · block ${r6.j.result?.block}`);

console.log("· no result, no charge");
const before = JSON.parse(kv.get("acct:" + (await sha(A)))).credit;
const f1 = await call("POST", "/v1/tools/tx-explain", A, { confirm: true, args: { hash: "0x" + "00".repeat(32) } });
ok("a failed run charges nothing", f1.status === 422 && f1.j.charged_usdg === 0 && JSON.parse(kv.get("acct:" + (await sha(A)))).credit === before, f1.j.error);
const f2 = await call("POST", "/v1/tools/web-read", A, { confirm: true, args: { url: "http://169.254.169.254/latest" } });
ok("web-read refuses non-https and private hosts, free", f2.status === 422 && f2.j.charged_usdg === 0, f2.j.error);
const f3 = await call("POST", "/v1/tools/web-read", C, { confirm: true, args: { url: "https://example.org" } });
ok("not enough credit is refused before running", f3.status === 402);
ok("no token is refused", (await call("POST", "/v1/tools/gas-now", null, { confirm: true })).status === 401);
ok("unknown tool is a 404", (await call("POST", "/v1/tools/nope", A, {})).status === 404);
console.log(`\nHarness tools · ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
