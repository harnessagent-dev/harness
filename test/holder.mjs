// HARNESS holders: wallet link by signature (recovered through Robinhood Chain's RPC), more free messages,
// GPU Watch alerts with the Cron Trigger. Real signatures and the real chain; the wallet's HARNESS balance is
// placed in the gateway's 10-minute cache, since no test wallet holds 2M HARNESS. Webhooks and Telegram are mocked.
import worker from "../gateway/worker.js";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
let pass = 0, fail = 0; const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };
const kv = new Map();
const env = { PAYEE: "0x000000000000000000000000000000000000a1a1", TG_TOKEN: "test-token", TG_BOT: "harness_gpu_watch_bot", CREDITS: {
  get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => kv.set(k, v), delete: async (k) => kv.delete(k),
  list: async ({ prefix }) => ({ keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }) } };
// webhooks and Telegram are mocked; everything else (RPC, providers) is real
const hooks = [], tg = { updates: [], sent: [] }, realFetch = globalThis.fetch;
globalThis.fetch = async (u, init) => {
  const s = String(u?.url || u);
  if (s.startsWith("https://hooks.example.com/") || s.startsWith("https://discord.com/api/webhooks/")) { hooks.push({ url: s, body: JSON.parse(init.body) }); return new Response("ok"); }
  if (s.startsWith("https://api.telegram.org/")) {
    if (s.includes("/getUpdates")) return Response.json({ ok: true, result: tg.updates.splice(0) });
    if (s.includes("/sendMessage")) { tg.sent.push(JSON.parse(init.body)); return Response.json({ ok: true }); }
  }
  return realFetch(u, init);
};
const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const tok = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
const call = async (m, path, body, token) => { const r = await worker.fetch(new Request("http://gw" + path, { method: m, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined }), env); return { status: r.status, j: await r.json() }; };
async function link(token, acct, signer = acct, issued = new Date().toISOString()) {
  const m = await call("GET", `/v1/holder/message?wallet=${acct.address}&issued=${encodeURIComponent(issued)}`, null, token);
  const signature = await signer.signMessage({ message: m.j.message });
  return call("POST", "/v1/holder/link", { wallet: acct.address, issued, signature }, token);
}
const seed = (addr, held) => kv.set("hold:" + addr.toLowerCase(), JSON.stringify({ held: String(held), at: Date.now() }));

console.log("· link a wallet");
const A = privateKeyToAccount(generatePrivateKey()), B = privateKeyToAccount(generatePrivateKey());
const t1 = tok(), t2 = tok(), t3 = tok();
seed(A.address, 3_000_000);
const l1 = await link(t1, A);
ok("a wallet links with one signature, recovered through the chain", l1.status === 200 && l1.j.holder.wallet === A.address.toLowerCase(), `${l1.j.holder?.held} HARNESS → ${l1.j.holder?.free_per_day} free a day, ${l1.j.holder?.alerts} alerts`);
ok("a signature from another wallet is refused", (await link(t2, A, B)).j.error?.code === "wrong_signer");
ok("an old signature is refused", (await link(t2, A, A, new Date(Date.now() - 20 * 60 * 1000).toISOString())).j.error?.code === "stale");
const forged = await call("POST", "/v1/holder/link", { wallet: A.address, issued: new Date().toISOString(), signature: "0x" + "11".repeat(65) }, t2);
ok("a made-up signature is refused", forged.status === 400, forged.j.error?.code);

console.log("· free messages");
const c1 = await call("GET", "/v1/credit", null, t1);
ok("a 2M holder gets 20 free messages a day", c1.j.trial.per_day === 20 && c1.j.trial.left === 20 && c1.j.holder.free_per_day === 20);
const c3 = await call("GET", "/v1/credit", null, t3);
ok("an unlinked key keeps the normal 3", c3.j.trial.per_day === 3 && c3.j.holder === null);
await link(t2, A); kv.set(`trialw:${new Date().toISOString().slice(0, 10)}:${A.address.toLowerCase()}`, "7");
const c2 = await call("GET", "/v1/credit", null, t2);
ok("the allowance is per wallet: a second key on the same wallet shares it", c2.j.trial.left === 13 && (await call("GET", "/v1/credit", null, t1)).j.trial.left === 13, `13 of 20 left on both keys`);
seed(A.address, 12_000_000);
ok("10M and up gets 50", (await call("GET", "/v1/credit", null, t1)).j.trial.per_day === 50);
seed(A.address, 3_000_000);
const real = await call("GET", "/v1/holder?wallet=0x909b40f74A80d2d8000D54d5641212a6b0331F92");
ok("anyone can check a wallet's perks, read live from the chain", real.status === 200 && real.j.holder && real.j.perks.length === 2, `dev wallet holds ${real.j.holder?.held} HARNESS → ${real.j.holder?.free_per_day} free a day`);

console.log("· GPU Watch");
const noLink = await call("POST", "/v1/gpu/alerts", { max_price: 0.5, webhook: "https://hooks.example.com/x" }, t3);
ok("alerts are for linked holders only", noLink.status === 403 && noLink.j.error.code === "holders_only");
ok("a private webhook is refused", (await call("POST", "/v1/gpu/alerts", { max_price: 0.5, webhook: "https://127.0.0.1/x" }, t1)).j.error?.code === "bad_webhook");
const w1 = await call("POST", "/v1/gpu/alerts", { gpu: "4090", max_price: 5, webhook: "https://hooks.example.com/a" }, t1);
const w2 = await call("POST", "/v1/gpu/alerts", { min_vram_gb: 80, max_price: 0.01, webhook: "https://discord.com/api/webhooks/1/abc" }, t1);
const w3 = await call("POST", "/v1/gpu/alerts", { gpu: "A100", max_price: 9, deliver: "telegram" }, t1);
ok("a holder sets alerts: webhook, Discord, Telegram", w1.status === 200 && w2.status === 200 && w3.status === 200 && /^https:\/\/t\.me\/harness_gpu_watch_bot\?start=[0-9a-f]{16}$/.test(w3.j.connect), w3.j.connect);
ok("the tier's alert limit holds (3 at 2M)", (await call("POST", "/v1/gpu/alerts", { max_price: 1, webhook: "https://hooks.example.com/b" }, t1)).j.error?.code === "alert_limit");
tg.updates.push({ update_id: 41, message: { text: "/start " + w3.j.connect.split("=")[1], chat: { id: 777 } } });
const r1 = await runCron();
const after = (await call("GET", "/v1/gpu/alerts", null, t1)).j.alerts;
ok("the cron checks the live index and notifies a match", hooks.some((h) => h.url.endsWith("/a") && /RTX 4090/.test(h.body.text) && h.body.offer?.price_gpu_hr <= 5), hooks.find((h) => h.url.endsWith("/a"))?.body.text.slice(0, 110));
ok("Discord gets its own format, and no alert fires above its price", !hooks.some((h) => h.url.includes("discord")));
ok("Telegram: /start links the chat, then alerts arrive there", tg.sent.some((m) => m.chat_id === 777 && /is on/.test(m.text)) && tg.sent.some((m) => m.chat_id === 777 && /A100/.test(m.text)) && after.find((a) => a.id === w3.j.alert.id).deliver.chat === 777);
const n = hooks.length; await runCron();
ok("the same alert stays quiet for 6 hours", hooks.length === n);
const test = await call("POST", `/v1/gpu/alerts/${w2.j.alert.id}/test`, null, t1);
ok("a test message reaches Discord as { content }", test.j.sent && typeof hooks.at(-1).body.content === "string");
seed(A.address, 100);
await runCron();
ok("alerts pause when the wallet drops under 2M", (await call("GET", "/v1/gpu/alerts", null, t1)).j.alerts.every((a) => a.status.startsWith("paused")));
seed(A.address, 3_000_000);
const del = await call("DELETE", `/v1/gpu/alerts/${w1.j.alert.id}`, null, t1);
ok("an alert can be deleted", del.j.alerts.length === 2);
ok("unlinking drops back to 3 free messages", (await call("POST", "/v1/holder/unlink", null, t2)).j.linked === false && (await call("GET", "/v1/credit", null, t2)).j.trial.per_day === 3);
console.log(`\nHarness holders · ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);

async function runCron() { const w = []; await worker.scheduled({}, env, { waitUntil: (p) => w.push(p) }); await Promise.all(w); }
