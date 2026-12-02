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
//   var      FREE_MESSAGES     optional, free trial messages per token per UTC day (default 3, "0" turns the trial off)
//   var      FREE_DAILY_USD    optional, most the trial may spend in total per UTC day, at Phala cost (default 0.5)
//   var      FREE_MODELS       optional, comma-separated models the trial may use (default: three cheap TEE models)
//   Tools: GET /v1/tools lists small paid tools (chain reads, a web reader); POST /v1/tools/<name> quotes, and runs with confirm.
//   var      FREE_MAX_TOKENS   optional, largest max_tokens a trial request may ask for (default 800)
//   var      HOLDER_DAILY_USD  optional, most free messages for HARNESS holders may spend per UTC day, at Phala cost (default 1)
//   cron     */5 * * * *       Cron Trigger for GPU Watch alerts (Settings → Triggers → Cron Triggers)
//   secret   RPC_URL           recommended, a private Robinhood Chain RPC URL (Alchemy, QuickNode, Chainstack); the public
//                              RPC rate-limits Cloudflare's shared addresses and stays as the fallback
//   secret   TG_TOKEN, var TG_BOT   optional, a Telegram bot token and its username, for GPU Watch alerts by Telegram
//
// Credit can be bought two ways, both read from Robinhood Chain, neither needs a key on the server:
//   1. a Harness pouch payment to PAYEE with memo sha256(token) (agents)
//   2. a USDG transferWithAuthorization (EIP-3009) to PAYEE whose nonce is sha256(token) (people, from a wallet)
const PHALA = "https://inference.phala.com/v1";
const RPC = "https://rpc.mainnet.chain.robinhood.com";
const RULES = "0x177929c0f8f5a598b3900f92687e88500c887498";
const PAID = "0xa5c2092ebb8f5b69dd491d1879bd438a7bbd2209b72a209d0527c0e8f917d88d";
const POUCH = "0x7a0ec980";
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const AUTH_USED = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5"; // AuthorizationUsed(address,bytes32)
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const FREE_MODELS = "z-ai/glm-5.3-flash,google/gemma-4-31b-it,openai/gpt-oss-120b";
const E2EE_HEADERS = ["x-e2ee-version", "x-client-pub-key", "x-model-pub-key", "x-e2ee-nonce", "x-e2ee-timestamp"];
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type," + E2EE_HEADERS.join(","), "access-control-expose-headers": "x-receipt-id,x-e2ee-applied,x-e2ee-version,x-e2ee-algo,x-harness-charged,x-harness-credit,x-harness-trial-left", "access-control-allow-methods": "GET,POST,DELETE,OPTIONS" };

const json = (o, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...CORS, ...h } });
const err = (status, code, message) => json({ error: { code, message } }, status);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256hex = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const micro = (usdg) => Math.round(Number(usdg) * 1e6);
// RPC: a private endpoint from the RPC_URL secret if set (e.g. Alchemy, QuickNode, Chainstack), else the public one.
// The public RPC rate-limits Cloudflare's shared addresses, so a rate-limited call also tries the other endpoint.
let RPC_URLS = [RPC];
const useRpc = (env) => { RPC_URLS = env.RPC_URL && /^https:\/\//.test(env.RPC_URL) ? [env.RPC_URL, RPC] : [RPC]; };
async function rpc(method, params) {
  for (let i = 0; ; i++) { // rate-limited: switch endpoint if there is another, wait and try again a few times
    const url = RPC_URLS[i % RPC_URLS.length];
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const j = r.status === 429 ? { error: { message: "rate limited", limited: true } } : await r.json().catch(() => ({ error: { message: "bad RPC reply", limited: true } }));
    if (!j.error) return j.result;
    if (i < 6 && (j.error.limited || /rate|limit|too many|capacity|exceeded/i.test(j.error.message || ""))) { if (RPC_URLS.length < 2 || i % 2) await new Promise((ok) => setTimeout(ok, 300 * 2 ** (i >> (RPC_URLS.length - 1)) + Math.random() * 300)); continue; }
    throw new Error(j.error.message);
  }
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
  let amount = 0, agent = null, owner = null;
  for (const l of rc.logs) {
    if (l.address.toLowerCase() !== RULES || !l.topics || l.topics.length < 3 || l.topics[0] !== PAID || String(l.topics[2]).toLowerCase().slice(2) !== payee) continue;
    const words = l.data.slice(2).match(/.{64}/g);
    if (("0x" + words[2]).toLowerCase() !== memo) continue; // memo binds this payment to the token
    amount += parseInt(words[0], 16);
    const p = await rpc("eth_call", [{ to: RULES, data: POUCH + l.topics[1].slice(2) }, "latest"]);
    agent = "0x" + p.slice(2 + 64 + 24, 2 + 128);
    owner = "0x" + p.slice(2 + 24, 2 + 64); // the pouch owner: the wallet whose USDG paid
  }
  // EIP-3009: AuthorizationUsed(authorizer, nonce = memo) followed by Transfer(authorizer → PAYEE) in the same transaction
  const logs = [...rc.logs].sort((x, y) => parseInt(x.logIndex, 16) - parseInt(y.logIndex, 16));
  for (let i = 0; i < logs.length; i++) {
    const l = logs[i];
    if (l.address.toLowerCase() !== USDG || !l.topics || l.topics[0] !== AUTH_USED || String(l.topics[2]).toLowerCase() !== memo) continue;
    const from = String(l.topics[1]).toLowerCase();
    const t = logs.slice(i + 1).find((x) => x.address.toLowerCase() === USDG && x.topics?.[0] === TRANSFER && String(x.topics[1]).toLowerCase() === from);
    if (!t || String(t.topics[2]).toLowerCase().slice(2) !== payee) continue;
    amount += parseInt(t.data.slice(2), 16);
    agent = "0x" + from.slice(26);
    owner = agent; // the wallet that signed the USDG authorization
  }
  if (!amount) return err(402, "no_matching_payment", "no payment to the gateway bound to sha256(token) in this transaction (pouch memo or USDG authorization nonce)");
  const a = await account(env, token);
  const credit = a.credit + amount; // USDG has 6 decimals: amount is already in micro-USDG
  const prevAcct = (await env.CREDITS.get("acct:" + a.id, "json")) || {};
  await env.CREDITS.put("acct:" + a.id, JSON.stringify({ ...prevAcct, credit, agent, owner: owner || prevAcct.owner || null }));
  await env.CREDITS.put("tx:" + tx.toLowerCase(), a.id);
  return json({ credited: amount / 1e6, credit: credit / 1e6, agent, tx });
}

// Free trial: a few messages a day per token and per IP, cheap models only, a short max_tokens, and a daily
// total at Phala cost. Only the plaintext routing fields (model, max_tokens) are read; content stays encrypted.
const day = () => new Date().toISOString().slice(0, 10);
const freeN = (env) => Number(env.FREE_MESSAGES ?? "3");
async function trialStatus(req, env, a) {
  const d = day(), ip = req.headers.get("cf-connecting-ip") || "unknown";
  const h = freeN(env) > 0 ? await holderStatus(env, a.id).catch(() => null) : null;
  const holder = h && h.free_per_day > 0 ? h : null; // holders: a bigger allowance per wallet, their own daily budget, no IP limit
  const usdKey = holder ? `trialusdh:${d}` : `trialusd:${d}`;
  const [n, nip, usd, nw] = await Promise.all([env.CREDITS.get(`trial:${d}:${a.id}`), env.CREDITS.get(`trialip:${d}:${ip}`), env.CREDITS.get(usdKey), holder ? env.CREDITS.get(`trialw:${d}:${holder.wallet}`) : null]);
  const max = holder ? holder.free_per_day : freeN(env), budget = holder ? Number(env.HOLDER_DAILY_USD ?? "1") : Number(env.FREE_DAILY_USD ?? "0.5");
  const used = holder ? Math.max(Number(n || 0), Number(nw || 0)) : Math.max(Number(n || 0), Math.floor(Number(nip || 0) / 3)); // an IP may carry 3 visitors' worth
  return { d, ip, n: Number(n || 0), nip: Number(nip || 0), nw: Number(nw || 0), wallet: holder?.wallet || null, holder: h, usdKey, usd: Number(usd || 0), left: max > 0 && Number(usd || 0) < budget ? Math.max(0, max - used) : 0, max, budget,
    models: String(env.FREE_MODELS || FREE_MODELS).split(",").map((x) => x.trim()).filter(Boolean), maxTokens: Number(env.FREE_MAX_TOKENS || "800") };
}
async function trialCheck(req, env, a, body) {
  const t = await trialStatus(req, env, a);
  const no = (code, msg) => ({ error: err(402, code, msg) });
  if (t.max <= 0) return no("no_credit", `credit is ${a.credit / 1e6} USDG; add credit to continue`);
  if (t.usd >= t.budget) return no("trial_closed", "today's free messages are used up for everyone; add credit to continue, or come back tomorrow (UTC)");
  if (t.left <= 0) return no("trial_used", `you used today's ${t.max} free messages; add credit to continue, or come back tomorrow (UTC)`);
  let b = {};
  try { b = JSON.parse(body); } catch {}
  if (!t.models.includes(b.model)) return no("trial_model", `free messages work with ${t.models.join(", ")}; other models need credit`);
  if (!Number.isInteger(b.max_tokens) || b.max_tokens > t.maxTokens) return { error: err(400, "trial_max_tokens", `free messages need max_tokens of ${t.maxTokens} or less`) };
  return { ...t, id: a.id };
}
async function trialSpend(env, t, cost) {
  const ttl = { expirationTtl: 60 * 60 * 48 };
  await Promise.all([
    env.CREDITS.put(`trial:${t.d}:${t.id}`, String(t.n + 1), ttl),
    env.CREDITS.put(`trialip:${t.d}:${t.ip}`, String(t.nip + 1), ttl),
    env.CREDITS.put(t.usdKey, String(t.usd + cost), ttl),
    t.wallet ? env.CREDITS.put(`trialw:${t.d}:${t.wallet}`, String(t.nw + 1), ttl) : null,
  ]);
}

async function chat(req, env) {
  const a = await account(env, bearer(req));
  if (!a) return err(401, "unauthorized", "send Authorization: Bearer <64-hex token>");
  if (req.headers.get("x-e2ee-version") !== "2") return err(400, "e2ee_required", "this gateway only forwards E2EE v2 requests, so it never sees plaintext");
  const body = await req.text();
  let trial = null;
  if (a.credit < micro(env.MIN_CREDIT || "0.01")) {
    trial = await trialCheck(req, env, a, body);
    if (trial.error) return trial.error;
  }
  const headers = { "content-type": "application/json", authorization: "Bearer " + env.PHALA_KEY };
  for (const h of E2EE_HEADERS) { const v = req.headers.get(h); if (v) headers[h] = v; }
  const up = await fetch(PHALA + "/chat/completions", { method: "POST", headers, body });
  const raw = await up.arrayBuffer();
  let cost = 0;
  if (up.ok) { try { cost = Number(JSON.parse(new TextDecoder().decode(raw)).usage?.cost || 0); } catch {} }
  let charged = 0, left = a.credit;
  if (trial) { if (up.ok) await trialSpend(env, trial, cost); }
  else {
    charged = Math.ceil(cost * Number(env.MARKUP || "1") * 1e6);
    left = Math.max(0, a.credit - charged);
    const prev = await env.CREDITS.get("acct:" + a.id, "json");
    await env.CREDITS.put("acct:" + a.id, JSON.stringify({ ...prev, credit: left }));
  }
  const rid = up.headers.get("x-receipt-id");
  if (rid) await env.CREDITS.put("rcpt:" + rid, a.id, { expirationTtl: 60 * 60 * 24 * 30 });
  const out = { ...CORS, "content-type": up.headers.get("content-type") || "application/json", "x-harness-charged": String(charged / 1e6), "x-harness-credit": String(left / 1e6) };
  if (trial) out["x-harness-trial-left"] = String(Math.max(0, trial.left - (up.ok ? 1 : 0)));
  for (const h of ["x-receipt-id", "x-e2ee-applied", "x-e2ee-version", "x-e2ee-algo"]) { const v = up.headers.get(h); if (v) out[h] = v; }
  return new Response(raw, { status: up.status, headers: out }); // exact upstream bytes, so the receipt hash still matches
}

async function receipt(req, env, id) {
  const a = await account(env, bearer(req));
  if (!a || (await env.CREDITS.get("rcpt:" + id)) !== a.id) return err(404, "not_found", "unknown receipt for this token");
  const up = await fetch(`${PHALA}/aci/receipts/${encodeURIComponent(id)}`, { headers: { authorization: "Bearer " + env.PHALA_KEY } });
  return new Response(await up.arrayBuffer(), { status: up.status, headers: { ...CORS, "content-type": "application/json" } });
}

// ---------- Tools: small paid tools for agents, charged from the same credit ----------
// Ask for a quote (free), then run with { confirm: true }. Credit is taken only when the tool returns a result.
// Wallets holding HARNESS pay less: the discount reads the HARNESS balance of the wallet whose USDG bought the
// credit (the pouch owner, or the wallet that signed the USDG authorization), read live at every quote.
const HARNESS = "0x5ee356737851731cb7f8c752a786b47c5dc507f1";
const DEAD = "0x000000000000000000000000000000000000dead";
const TIERS = [{ min: 10_000_000, off: 40 }, { min: 2_000_000, off: 20 }]; // whole HARNESS held → % off
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || "");
const pad = (a) => String(a).toLowerCase().replace(/^0x/, "").padStart(64, "0");
const callU = async (to, data) => BigInt((await rpc("eth_call", [{ to, data }, "latest"])) || "0x0");
const strOf = (h) => { const d = String(h || "0x").slice(2); if (d.length >= 128) { const n = parseInt(d.slice(64, 128), 16); return new TextDecoder().decode(Uint8Array.from((d.slice(128, 128 + n * 2).match(/.{2}/g) || []).map((x) => parseInt(x, 16)))); } return new TextDecoder().decode(Uint8Array.from((d.match(/.{2}/g) || []).map((x) => parseInt(x, 16)))).replace(/\0/g, ""); };
const units = (v, d) => { const s = v.toString().padStart(d + 1, "0"); const w = s.slice(0, s.length - d), f = s.slice(s.length - d).replace(/0+$/, ""); return f ? `${w}.${f}` : w; };
async function erc20(token) {
  const [n, s, d, t] = await Promise.all(["0x06fdde03", "0x95d89b41", "0x313ce567", "0x18160ddd"].map((x) => rpc("eth_call", [{ to: token, data: x }, "latest"]).catch(() => "0x")));
  if (!d || d === "0x") throw new Error("not an ERC-20 token on Robinhood Chain");
  return { name: strOf(n), symbol: strOf(s), decimals: parseInt(d, 16), supply: BigInt(t || "0x0") };
}
const TOOLS = {
  "gas-now": { price: "0.0005", about: "Latest block, its time and the gas price on Robinhood Chain.", args: {},
    run: async () => { const [b, g] = await Promise.all([rpc("eth_getBlockByNumber", ["latest", false]), rpc("eth_gasPrice", [])]); return { block: parseInt(b.number, 16), time_utc: new Date(parseInt(b.timestamp, 16) * 1000).toISOString(), gas_price_gwei: Number(BigInt(g)) / 1e9 }; } },
  "wallet-balances": { price: "0.001", about: "ETH, USDG and HARNESS held by an address, plus any token you name.", args: { address: "0x…", token: "optional 0x…" },
    run: async ({ address, token }) => {
      if (!isAddr(address)) throw new Error("address must be a 0x address");
      const [eth, usdg, har] = await Promise.all([rpc("eth_getBalance", [address, "latest"]), callU(USDG, "0x70a08231" + pad(address)), callU(HARNESS, "0x70a08231" + pad(address))]);
      const out = { address: address.toLowerCase(), ETH: units(BigInt(eth), 18), USDG: units(usdg, 6), HARNESS: units(har, 18) };
      if (isAddr(token)) { const m = await erc20(token); out[m.symbol || token] = units(await callU(token, "0x70a08231" + pad(address)), m.decimals); }
      return out;
    } },
  "token-snapshot": { price: "0.002", about: "A token's name, symbol, decimals, total supply and the share sitting at the dead address.", args: { token: "0x…" },
    run: async ({ token }) => {
      if (!isAddr(token)) throw new Error("token must be a 0x address");
      const m = await erc20(token); const dead = await callU(token, "0x70a08231" + pad(DEAD));
      return { token: token.toLowerCase(), name: m.name, symbol: m.symbol, decimals: m.decimals, total_supply: units(m.supply, m.decimals), at_dead_address: units(dead, m.decimals), burned_percent: m.supply ? Number((dead * 1000000n) / m.supply) / 10000 : 0 };
    } },
  "contract-check": { price: "0.002", about: "Is the contract's source verified on Sourcify? Match type, contract name and compiler.", args: { address: "0x…" },
    run: async ({ address }) => {
      if (!isAddr(address)) throw new Error("address must be a 0x address");
      const code = await rpc("eth_getCode", [address, "latest"]);
      if (!code || code === "0x") return { address: address.toLowerCase(), has_code: false, verified: false };
      const r = await fetch(`https://sourcify.dev/server/v2/contract/4663/${address}?fields=compilation`);
      if (r.status === 404) return { address: address.toLowerCase(), has_code: true, verified: false };
      const j = await r.json();
      return { address: address.toLowerCase(), has_code: true, verified: !!j.match, match: j.match || null, name: j.compilation?.name || null, compiler: j.compilation?.compilerVersion || null };
    } },
  "tx-explain": { price: "0.003", about: "What a transaction did: status, from, to, ETH value, gas, and every token transfer in plain numbers.", args: { hash: "0x… (66 chars)" },
    run: async ({ hash }) => {
      if (!/^0x[0-9a-fA-F]{64}$/.test(hash || "")) throw new Error("hash must be a 0x transaction hash");
      const [tx, rc] = await Promise.all([rpc("eth_getTransactionByHash", [hash]), rpc("eth_getTransactionReceipt", [hash])]);
      if (!tx || !rc) throw new Error("transaction not found on Robinhood Chain");
      const meta = new Map(); const transfers = [];
      for (const l of rc.logs) {
        if (l.topics?.[0] !== TRANSFER || l.topics.length !== 3) continue;
        const t = l.address.toLowerCase(); if (!meta.has(t)) meta.set(t, await erc20(t).catch(() => ({ symbol: "?", decimals: 0 })));
        const m = meta.get(t); transfers.push({ token: t, symbol: m.symbol, from: "0x" + l.topics[1].slice(26), to: "0x" + l.topics[2].slice(26), amount: units(BigInt(l.data), m.decimals) });
      }
      return { hash, status: rc.status === "0x1" ? "success" : "reverted", block: parseInt(rc.blockNumber, 16), from: tx.from, to: tx.to, eth_value: units(BigInt(tx.value), 18), gas_used: parseInt(rc.gasUsed, 16), transfers };
    } },
  "web-read": { price: "0.005", about: "Fetch a public https page and return its readable text (up to 20,000 characters).", args: { url: "https://…" },
    run: async ({ url }) => {
      let u; try { u = new URL(url); } catch { throw new Error("url must be a full https URL"); }
      if (u.protocol !== "https:" || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[)/.test(u.hostname) || u.hostname.endsWith(".local")) throw new Error("only public https URLs");
      const r = await fetch(u.toString(), { headers: { "user-agent": "harness-tools/1.0", accept: "text/html,text/plain,application/json" }, redirect: "follow" });
      if (!r.ok) throw new Error(`the page answered ${r.status}`);
      let t = (await r.text()).slice(0, 2_000_000);
      const title = (t.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1]?.trim() || null;
      t = t.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
      return { url: u.toString(), status: r.status, title, text: t.slice(0, 20000), truncated: t.length > 20000 };
    } },
};
async function discountFor(agent) {
  if (!isAddr(agent)) return { held: "0", off: 0, wallet: null };
  const held = (await callU(HARNESS, "0x70a08231" + pad(agent))) / 10n ** 18n;
  const tier = TIERS.find((t) => held >= BigInt(t.min));
  return { held: held.toString(), off: tier ? tier.off : 0, wallet: agent.toLowerCase() };
}
const priceMicro = (tool, off) => Math.max(1, Math.ceil((micro(tool.price) * (100 - off)) / 100));
function catalog() {
  return { tools: Object.entries(TOOLS).map(([name, t]) => ({ name, price_usdg: Number(t.price), about: t.about, args: t.args })), discounts: TIERS.map((t) => ({ hold_harness: t.min, percent_off: t.off })).reverse(),
    how: "POST /v1/tools/<name> with Authorization: Bearer <token> and the args as JSON. Without confirm you get a free quote; with { \"confirm\": true } the tool runs and the price is taken from credit only if it returns a result." };
}
async function runTool(req, env, name) {
  const tool = TOOLS[name];
  if (!tool) return err(404, "unknown_tool", `no tool named ${name}; GET /v1/tools lists them`);
  const a = await account(env, bearer(req));
  if (!a) return err(401, "unauthorized", "send Authorization: Bearer <64-hex token>");
  const body = await req.json().catch(() => ({}));
  const acct = (await env.CREDITS.get("acct:" + a.id, "json")) || {};
  const d = await discountFor(acct.owner || acct.agent);
  const price = priceMicro(tool, d.off);
  const quote = { tool: name, list_price_usdg: Number(tool.price), price_usdg: price / 1e6, discount: d, credit_usdg: a.credit / 1e6, enough_credit: a.credit >= price };
  if (body.confirm !== true) return json({ quote, next: "send the same request with \"confirm\": true to run it" });
  if (a.credit < price) return err(402, "no_credit", `this run costs ${price / 1e6} USDG and the credit is ${a.credit / 1e6}; add credit first`);
  let result;
  try { result = await tool.run(body.args || {}, env); }
  catch (e) { return json({ ok: false, tool: name, charged_usdg: 0, error: e.message, credit_usdg: a.credit / 1e6 }, 422); } // no result, no charge
  const fresh = (await env.CREDITS.get("acct:" + a.id, "json")) || {};
  const left = Math.max(0, (fresh.credit || 0) - price);
  await env.CREDITS.put("acct:" + a.id, JSON.stringify({ ...fresh, credit: left }));
  return json({ ok: true, tool: name, charged_usdg: price / 1e6, discount_percent: d.off, credit_usdg: left / 1e6, result }, 200, { "x-harness-charged": String(price / 1e6), "x-harness-credit": String(left / 1e6) });
}

// ---------- Compute: a live GPU price index from providers' public APIs ----------
// Harness rents no GPUs and takes no fee: it reads public price lists, normalizes them per GPU-hour, and links out.
// Sources: Vast.ai (live marketplace offers, verified hosts only), RunPod (catalog list prices; flat $0.50 placeholders
// skipped), Akash (network median). (Vultr was tried and dropped: its API refuses requests from Cloudflare Workers.)
const GPU_TTL = 300;
const gpuName = (s) => String(s || "").replace(/^NVIDIA[ _]/i, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
async function srcVast() {
  const q = encodeURIComponent(JSON.stringify({ rentable: { eq: true }, verified: { eq: true }, type: "on-demand", limit: 400, order: [["dph_total", "asc"]] }));
  const r = await fetch(`https://console.vast.ai/api/v0/bundles/?q=${q}`, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error("vast.ai answered " + r.status);
  return ((await r.json()).offers || []).filter((o) => o.num_gpus > 0 && o.dph_total > 0 && o.verification !== "deverified").map((o) => ({
    gpu: gpuName(o.gpu_name), vram_gb: Math.round((o.gpu_ram || 0) / 102.4) / 10, gpus: o.num_gpus, provider: "Vast.ai", kind: "live offer",
    region: String(o.geolocation || "").replace(/^,\s*/, "") || null, price_gpu_hr: +(o.dph_total / o.num_gpus).toFixed(4), price_total_hr: +o.dph_total.toFixed(4),
    reliability: o.reliability2 != null ? +(o.reliability2 * 100).toFixed(1) : null, link: "https://cloud.vast.ai/create/" }));
}
async function srcRunpod() {
  const r = await fetch("https://api.runpod.io/graphql", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "{ gpuTypes { id displayName memoryInGb communityPrice securePrice } }" }) });
  if (!r.ok) throw new Error("runpod answered " + r.status);
  const out = [];
  for (const g of (await r.json()).data?.gpuTypes || []) for (const [k, p] of [["Community Cloud", g.communityPrice], ["Secure Cloud", g.securePrice]]) {
    if (!(p > 0) || p === 0.5) continue; // RunPod lists a flat $0.50 on GPUs a tier doesn't offer; skip those

    out.push({ gpu: gpuName(g.displayName), vram_gb: g.memoryInGb, gpus: 1, provider: "RunPod", kind: "catalog price", region: k, price_gpu_hr: p, price_total_hr: p, reliability: null, link: "https://www.runpod.io/console/deploy" });
  }
  return out;
}
async function srcAkash() {
  const r = await fetch("https://console-api.akash.network/v1/gpu-prices");
  if (!r.ok) throw new Error("akash answered " + r.status);
  return ((await r.json()).models || []).filter((m) => m.price && m.price.med > 0).map((m) => ({
    gpu: m.model.toUpperCase().replace(/^RTX/, "RTX ").replace(/ADA$/, " Ada").replace(/TI$/, " Ti"), vram_gb: parseFloat(m.ram) || null, gpus: 1, provider: "Akash", kind: "network median",
    region: `Akash network (${m.availability?.available ?? "?"}/${m.availability?.total ?? "?"} free)`, price_gpu_hr: m.price.med, price_total_hr: m.price.med, price_min: m.price.min, reliability: null, link: "https://console.akash.network/" }));
}
async function gpuSnapshot(env, fresh = false) {
  if (!fresh) { const c = await env.CREDITS.get("gpu:snapshot", "json"); if (c && Date.now() - c.at < GPU_TTL * 1000) return c; }
  const names = ["Vast.ai", "RunPod", "Akash"], res = await Promise.allSettled([srcVast(), srcRunpod(), srcAkash()]);
  const rows = [], sources = {};
  res.forEach((r, i) => { sources[names[i]] = r.status === "fulfilled" ? { ok: true, rows: r.value.length } : { ok: false, error: String(r.reason?.message || r.reason) }; if (r.status === "fulfilled") rows.push(...r.value); });
  rows.sort((a, b) => a.price_gpu_hr - b.price_gpu_hr);
  const snap = { at: Date.now(), read_utc: new Date().toISOString(), sources, rows };
  if (rows.length) await env.CREDITS.put("gpu:snapshot", JSON.stringify(snap), { expirationTtl: 3600 });
  return snap;
}
function gpuFilter(rows, a = {}) {
  const q = String(a.gpu || "").toLowerCase().replace(/\s+/g, "");
  return rows.filter((r) => (!q || r.gpu.toLowerCase().replace(/\s+/g, "").includes(q)) && (!a.min_vram_gb || (r.vram_gb || 0) >= Number(a.min_vram_gb)) && (!a.max_price || r.price_gpu_hr <= Number(a.max_price)) && (!a.provider || r.provider.toLowerCase() === String(a.provider).toLowerCase()));
}
/** Rough VRAM needed to run a model for inference: weights × bytes per parameter, plus 20% for KV cache and activations. */
function gpuFit(rows, { params_b, precision = "fp16" }) {
  const p = Number(params_b); if (!(p > 0 && p < 5000)) throw new Error("params_b must be the model size in billions of parameters, e.g. 70");
  const bytes = { fp32: 4, fp16: 2, bf16: 2, fp8: 1, int8: 1, int4: 0.5 }[String(precision).toLowerCase()]; if (!bytes) throw new Error("precision must be fp32, fp16, bf16, fp8, int8 or int4");
  const need = Math.ceil(p * bytes * 1.2 * 10) / 10;
  const single = rows.filter((r) => r.gpus === 1 && r.vram_gb >= need).slice(0, 5);
  const multi = rows.filter((r) => r.vram_gb > 0).map((r) => { const n = Math.ceil(need / r.vram_gb); return { ...r, gpus_needed: n, est_total_hr: +(n * r.price_gpu_hr).toFixed(4) }; })
    .filter((r) => r.gpus_needed > 1 && r.gpus_needed <= 8).sort((a, b) => a.est_total_hr - b.est_total_hr).slice(0, 5);
  return { model_params_b: p, precision, vram_needed_gb: need, rule: "weights (params × bytes per param) + 20% for KV cache and activations; a rough guide for inference, not a guarantee", cheapest_single_gpu: single, cheapest_multi_gpu: multi };
}
TOOLS["gpu-prices"] = { price: "0.001", about: "Live GPU rental prices per GPU-hour across Vast.ai, RunPod and Akash, cheapest first. Filter by GPU, VRAM, price or provider.", args: { gpu: "optional, e.g. 4090", min_vram_gb: "optional", max_price: "optional, USD per GPU-hour", provider: "optional", limit: "optional, default 10" },
  run: async (a, env) => { const s = await gpuSnapshot(env); const m = gpuFilter(s.rows, a); return { read_utc: s.read_utc, matches: m.length, cheapest: m.slice(0, Math.min(50, Number(a.limit) || 10)), sources: s.sources }; } };
TOOLS["gpu-fit"] = { price: "0.002", about: "How much VRAM a model needs to run, and the cheapest GPUs that fit it right now, single or multi-GPU.", args: { params_b: "model size in billions, e.g. 70", precision: "fp16 (default), bf16, fp8, int8 or int4" },
  run: async (a, env) => { const s = await gpuSnapshot(env); return { read_utc: s.read_utc, ...gpuFit(s.rows, a) }; } };
async function gpuRoute(url, env) {
  const s = await gpuSnapshot(env); const a = Object.fromEntries(url.searchParams);
  const rows = gpuFilter(s.rows, a);
  return json({ read_utc: s.read_utc, cache_seconds: GPU_TTL, sources: s.sources, count: rows.length, rows: rows.slice(0, Math.min(1000, Number(a.limit) || 500)),
    note: "Prices come from each provider's public API, per GPU-hour, before storage and bandwidth. Harness rents no GPUs, takes no fee and has no referral links: rent on the provider's own site." });
}


// ---------- HARNESS holders: link a wallet once, get more free messages and GPU Watch ----------
// A key is linked to a wallet by one free signature (personal_sign) in the wallet. The gateway hashes the message
// with keccak256 here and recovers the signer with the ecrecover precompile through Robinhood Chain's RPC, so
// this Worker needs no crypto library and holds no key. Perks follow the wallet's HARNESS balance, read from the
// chain (cached 10 minutes). Nothing is locked or moved. Free messages are counted per wallet, so one wallet
// linked to many keys still gets one allowance.
const PERKS = [{ min: 10_000_000, free: 50, alerts: 10 }, { min: 2_000_000, free: 20, alerts: 3 }];
const LINK_TTL = 15 * 60; // a link signature is accepted for 15 minutes after it was made
const linkMessage = (id, wallet, issued) =>
  `Harness holder link\n\nThis links a Harness key to my wallet so Harness can read my HARNESS balance. It moves nothing and costs nothing.\n\nWallet: ${wallet.toLowerCase()}\nKey: ${id}\nIssued: ${issued}`;
// keccak256 (Ethereum's hash), small and dependency-free, for the personal_sign message hash
const KRC = [1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n, 0x808bn, 0x80000001n, 0x8000000080008081n, 0x8000000000008009n, 0x8an, 0x88n, 0x80008009n, 0x8000000an, 0x8000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n, 0x800an, 0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x80000001n, 0x8000000080008008n];
const KROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14], M64 = (1n << 64n) - 1n;
const rotl = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64);
function keccak256(bytes) {
  const rate = 136, len = bytes.length, padLen = rate - (len % rate), m = new Uint8Array(len + padLen);
  m.set(bytes); m[len] ^= 0x01; m[m.length - 1] ^= 0x80;
  const A = new Array(25).fill(0n);
  for (let off = 0; off < m.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) { let v = 0n; for (let b = 7; b >= 0; b--) v = (v << 8n) | BigInt(m[off + i * 8 + b]); A[i] ^= v; }
    for (let r = 0; r < 24; r++) {
      const C = [0, 1, 2, 3, 4].map((x) => A[x] ^ A[x + 5] ^ A[x + 10] ^ A[x + 15] ^ A[x + 20]);
      for (let x = 0; x < 5; x++) { const D = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1); for (let y = 0; y < 25; y += 5) A[x + y] ^= D; }
      const B = new Array(25);
      for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(A[x + 5 * y], KROT[x + 5 * y]);
      for (let x = 0; x < 5; x++) for (let y = 0; y < 25; y += 5) A[x + y] = B[x + y] ^ (~B[((x + 1) % 5) + y] & M64 & B[((x + 2) % 5) + y]);
      A[0] ^= KRC[r];
    }
  }
  let out = ""; for (let i = 0; i < 4; i++) for (let b = 0; b < 8; b++) out += Number((A[i] >> BigInt(8 * b)) & 0xffn).toString(16).padStart(2, "0");
  return "0x" + out;
}
async function recoverSigner(message, signature) {
  const sig = String(signature || "").replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{130}$/.test(sig)) throw new Error("signature must be 65 bytes of hex");
  const bytes = new TextEncoder().encode(message), pre = new TextEncoder().encode("\x19Ethereum Signed Message:\n" + bytes.length);
  const hash = keccak256(new Uint8Array([...pre, ...bytes]));
  let v = parseInt(sig.slice(128, 130), 16); if (v < 27) v += 27;
  const out = await rpc("eth_call", [{ to: "0x0000000000000000000000000000000000000001", data: hash + v.toString(16).padStart(64, "0") + sig.slice(0, 128) }, "latest"]);
  if (!out || out.length < 66 || /^0x0*$/.test(out)) throw new Error("the signature does not recover to a wallet");
  return "0x" + out.slice(-40).toLowerCase();
}
async function holderOf(env, wallet) {
  if (!isAddr(wallet)) return null;
  const w = wallet.toLowerCase(), k = "hold:" + w;
  let c = await env.CREDITS.get(k, "json");
  if (!c || Date.now() - c.at > 10 * 60 * 1000) {
    c = { held: ((await callU(HARNESS, "0x70a08231" + pad(w))) / 10n ** 18n).toString(), at: Date.now() };
    await env.CREDITS.put(k, JSON.stringify(c), { expirationTtl: 3600 });
  }
  const p = PERKS.find((t) => BigInt(c.held) >= BigInt(t.min));
  return { wallet: w, held: c.held, free_per_day: p ? p.free : 0, alerts: p ? p.alerts : 0, tier_min: p ? p.min : null, read_at: new Date(c.at).toISOString() };
}
const linkOf = (env, id) => env.CREDITS.get("link:" + id, "json");
async function holderStatus(env, id) { const l = await linkOf(env, id); return l ? holderOf(env, l.wallet) : null; }
async function holderLink(req, env) {
  const a = await account(env, bearer(req));
  if (!a) return err(401, "unauthorized", "send Authorization: Bearer <64-hex token>");
  const { wallet, issued, signature } = await req.json().catch(() => ({}));
  if (!isAddr(wallet)) return err(400, "bad_wallet", "wallet must be a 0x address");
  const t = Date.parse(issued || "");
  if (!(t > 0) || Date.now() - t > LINK_TTL * 1000 || t - Date.now() > 120 * 1000) return err(400, "stale", "sign a fresh message: it is accepted for 15 minutes");
  let signer;
  try { signer = await recoverSigner(linkMessage(a.id, wallet, issued), signature); } catch (e) { return err(400, "bad_signature", e.message); }
  if (signer !== wallet.toLowerCase()) return err(400, "wrong_signer", "the message was not signed by that wallet");
  await env.CREDITS.put("link:" + a.id, JSON.stringify({ wallet: signer, at: Date.now() }));
  return json({ linked: true, holder: await holderOf(env, signer), perks: PERKS.slice().reverse() });
}
async function holderUnlink(req, env) {
  const a = await account(env, bearer(req));
  if (!a) return err(401, "unauthorized", "send Authorization: Bearer <64-hex token>");
  await env.CREDITS.delete("link:" + a.id);
  return json({ linked: false });
}

// GPU Watch: holders set a price alert on the GPU index; a Cron Trigger (every 5 minutes) checks it and notifies
// by webhook (Discord and Slack webhooks get their own format) or Telegram. One alert notifies at most once per
// 6 hours unless the price drops another 5%. Alerts pause while the wallet holds less than the lowest tier.
const publicHttps = (s) => { try { const u = new URL(s); return u.protocol === "https:" && !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[)/.test(u.hostname) && !u.hostname.endsWith(".local") && u.hostname.includes("."); } catch { return false; } };
async function alertsRoute(req, env, url) {
  const a = await account(env, bearer(req));
  if (!a) return err(401, "unauthorized", "send Authorization: Bearer <64-hex token>");
  const key = "alerts:" + a.id, list = (await env.CREDITS.get(key, "json")) || [];
  const h = await holderStatus(env, a.id), m = url.pathname.match(/^\/v1\/gpu\/alerts\/([a-z0-9]+)(\/test)?$/);
  if (req.method === "GET") return json({ holder: h, alerts: list, telegram: !!(env.TG_TOKEN && env.TG_BOT) });
  if (req.method === "DELETE" && m) { const left = list.filter((x) => x.id !== m[1]); await env.CREDITS.put(key, JSON.stringify(left)); return json({ alerts: left }); }
  if (req.method === "POST" && m && m[2]) {
    const al = list.find((x) => x.id === m[1]); if (!al) return err(404, "not_found", "no such alert");
    const ok = await notify(env, al, `Harness GPU Watch: test message for your alert (${alertLabel(al)}). Real alerts look like this, with the offer and its price.`, null);
    return ok ? json({ sent: true }) : err(502, "not_delivered", al.deliver.type === "telegram" && !al.deliver.chat ? "open the Telegram link first, then press Start" : "the destination did not accept the message");
  }
  if (req.method !== "POST" || m) return err(405, "method", "use GET, POST, DELETE /v1/gpu/alerts/<id> or POST /v1/gpu/alerts/<id>/test");
  if (!h || !h.alerts) return err(403, "holders_only", `GPU Watch is for wallets holding ${PERKS.at(-1).min.toLocaleString("en-US")} HARNESS or more: link a wallet first (POST /v1/holder/link)`);
  if (list.length >= h.alerts) return err(403, "alert_limit", `this wallet's tier allows ${h.alerts} alerts; delete one first`);
  const b = await req.json().catch(() => ({}));
  const max = Number(b.max_price);
  if (!(max > 0 && max < 1000)) return err(400, "bad_price", "max_price is US dollars per GPU-hour, e.g. 0.35");
  let deliver;
  if (b.deliver === "telegram") {
    if (!(env.TG_TOKEN && env.TG_BOT)) return err(400, "no_telegram", "Telegram is not set up on this gateway; use a webhook");
    deliver = { type: "telegram", code: hex(crypto.getRandomValues(new Uint8Array(8))), chat: null };
  } else {
    if (!publicHttps(b.webhook)) return err(400, "bad_webhook", "webhook must be a public https URL (Discord and Slack webhooks work)");
    deliver = { type: "webhook", url: b.webhook };
  }
  const al = { id: hex(crypto.getRandomValues(new Uint8Array(5))), gpu: String(b.gpu || "").slice(0, 40), min_vram_gb: Number(b.min_vram_gb) || 0, provider: String(b.provider || "").slice(0, 20), max_price: max, deliver, created: new Date().toISOString(), last_sent: null, last_price: null, status: deliver.type === "telegram" ? "waiting for Telegram: open the link and press Start" : "watching" };
  list.push(al); await env.CREDITS.put(key, JSON.stringify(list));
  if (deliver.type === "telegram") await env.CREDITS.put("tgcode:" + deliver.code, JSON.stringify({ acct: a.id, alert: al.id }), { expirationTtl: 60 * 60 * 24 * 7 });
  return json({ alert: al, connect: deliver.type === "telegram" ? `https://t.me/${env.TG_BOT}?start=${deliver.code}` : null, alerts: list });
}
const money = (v) => "$" + (v < 1 ? v.toFixed(3) : v.toFixed(2));
const alertLabel = (al) => `${al.gpu || "any GPU"}${al.min_vram_gb ? `, ${al.min_vram_gb} GB+` : ""}${al.provider ? `, ${al.provider}` : ""}, at most ${money(al.max_price)}/GPU-hour`;
async function notify(env, al, text, offer) {
  try {
    if (al.deliver.type === "telegram") {
      if (!al.deliver.chat || !env.TG_TOKEN) return false;
      const r = await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: al.deliver.chat, text, disable_web_page_preview: true }) });
      return r.ok;
    }
    const u = al.deliver.url;
    const body = /discord(app)?\.com\/api\/webhooks\//.test(u) ? { content: text } : /hooks\.slack\.com\//.test(u) ? { text } : { type: "harness.gpu_watch", text, alert: { id: al.id, gpu: al.gpu, min_vram_gb: al.min_vram_gb, provider: al.provider, max_price: al.max_price }, offer };
    const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json", "user-agent": "harness-gpu-watch/1.0" }, body: JSON.stringify(body) });
    return r.ok;
  } catch { return false; }
}
async function telegramUpdates(env) { // reads /start <code> messages, so no Telegram webhook has to be set up
  if (!(env.TG_TOKEN && env.TG_BOT)) return;
  const off = Number((await env.CREDITS.get("tg:offset")) || 0);
  const j = await (await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/getUpdates?timeout=0&offset=${off}`)).json().catch(() => ({}));
  let next = off;
  for (const u of j.result || []) {
    next = Math.max(next, u.update_id + 1);
    const t = u.message?.text || "", code = (t.match(/^\/start\s+([0-9a-f]{16})$/) || [])[1];
    if (!code) continue;
    const ref = await env.CREDITS.get("tgcode:" + code, "json"); if (!ref) continue;
    const key = "alerts:" + ref.acct, list = (await env.CREDITS.get(key, "json")) || [];
    const al = list.find((x) => x.id === ref.alert); if (!al) continue;
    al.deliver.chat = u.message.chat.id; al.status = "watching";
    await env.CREDITS.put(key, JSON.stringify(list)); await env.CREDITS.delete("tgcode:" + code);
    await notify(env, al, `Harness GPU Watch is on: ${alertLabel(al)}. You'll get a message here when an offer matches.`, null);
  }
  if (next !== off) await env.CREDITS.put("tg:offset", String(next));
}
async function runAlerts(env) {
  await telegramUpdates(env).catch(() => {});
  const s = await gpuSnapshot(env);
  let cursor, sent = 0, checked = 0;
  do {
    const page = await env.CREDITS.list({ prefix: "alerts:", cursor });
    for (const { name } of page.keys) {
      const list = (await env.CREDITS.get(name, "json")) || []; if (!list.length) continue;
      const h = await holderStatus(env, name.slice(7));
      let changed = false;
      for (const al of list) {
        checked++;
        if (!h || !h.alerts) { if (!al.status.startsWith("paused")) { al.status = `paused: the linked wallet holds under ${PERKS.at(-1).min.toLocaleString("en-US")} HARNESS`; changed = true; } continue; }
        if (al.status.startsWith("paused")) { al.status = "watching"; changed = true; }
        if (al.deliver.type === "telegram" && !al.deliver.chat) continue;
        const best = gpuFilter(s.rows, { gpu: al.gpu, min_vram_gb: al.min_vram_gb, provider: al.provider, max_price: al.max_price })[0];
        if (!best) continue;
        const quiet = al.last_sent && Date.now() - Date.parse(al.last_sent) < 6 * 3600 * 1000 && !(best.price_gpu_hr < al.last_price * 0.95);
        if (quiet) continue;
        const text = `Harness GPU Watch: ${best.gpus > 1 ? best.gpus + "× " : ""}${best.gpu}${best.vram_gb ? ` (${best.vram_gb} GB)` : ""} on ${best.provider} is ${money(best.price_gpu_hr)}/GPU-hour, under your ${money(al.max_price)}. Read ${s.read_utc.slice(11, 16)} UTC. Rent on the provider's site: ${best.link}`;
        if (await notify(env, al, text, best)) { al.last_sent = new Date().toISOString(); al.last_price = best.price_gpu_hr; al.status = "watching"; sent++; changed = true; }
        else { al.status = "watching (last delivery failed)"; changed = true; }
      }
      if (changed) await env.CREDITS.put(name, JSON.stringify(list));
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return { checked, sent, read_utc: s.read_utc };
}

export default {
  async scheduled(event, env, ctx) { useRpc(env); ctx.waitUntil(runAlerts(env)); }, // Cron Trigger, e.g. every 5 minutes: GPU Watch
  async fetch(req, env) {
    useRpc(env);
    const url = new URL(req.url), p = url.pathname;
    try {
      if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
      if (req.method === "GET" && (p === "/" || p === "/v1")) return json({ name: "harness private ai gateway", payee: env.PAYEE, usdg: USDG, chain_id: 4663, markup: Number(env.MARKUP || "1"), upstream: PHALA, e2ee: "v2 required", holder_perks: PERKS.slice().reverse(), gpu_watch: { telegram_bot: env.TG_BOT || null }, docs: "https://github.com/harnessagent-dev/harness/blob/main/docs/private-ai.md" });
      if (req.method === "GET" && p === "/v1/models") return fetch(PHALA + "/models").then(async (r) => new Response(await r.arrayBuffer(), { status: r.status, headers: { ...CORS, "content-type": "application/json" } }));
      if (req.method === "GET" && p === "/v1/attestation") return fetch(`${PHALA}/aci/attestation?nonce=${encodeURIComponent(url.searchParams.get("nonce") || "")}`).then(async (r) => new Response(await r.arrayBuffer(), { status: r.status, headers: { ...CORS, "content-type": "application/json" } }));
      if (req.method === "GET" && p === "/v1/credit") {
        const a = await account(env, bearer(req));
        if (!a) return err(401, "unauthorized", "send Authorization: Bearer <token>");
        const t = await trialStatus(req, env, a);
        return json({ credit: a.credit / 1e6, trial: { left: t.left, per_day: t.max, models: t.models, max_tokens: t.maxTokens }, holder: t.holder || null });
      }
      if (req.method === "POST" && p === "/v1/credit") return credit(req, env);
      if (req.method === "POST" && p === "/v1/chat/completions") return chat(req, env);
      if (req.method === "GET" && p === "/v1/tools") return json(catalog());
      if (req.method === "GET" && p === "/v1/gpu") return gpuRoute(url, env);
      if (p === "/v1/gpu/alerts" || p.startsWith("/v1/gpu/alerts/")) return alertsRoute(req, env, url);
      if (req.method === "POST" && p === "/v1/holder/link") return holderLink(req, env);
      if (req.method === "POST" && p === "/v1/holder/unlink") return holderUnlink(req, env);
      if (req.method === "GET" && p === "/v1/holder") {
        const w = url.searchParams.get("wallet");
        return json({ holder: isAddr(w) ? await holderOf(env, w) : null, perks: PERKS.slice().reverse(), tool_discounts: TIERS.slice().reverse(), message: "POST /v1/holder/link with { wallet, issued, signature }: sign the text from GET /v1/holder/message?wallet=…&issued=… with personal_sign" });
      }
      if (req.method === "GET" && p === "/v1/holder/message") {
        const a = await account(env, bearer(req));
        if (!a) return err(401, "unauthorized", "send Authorization: Bearer <64-hex token>");
        const w = url.searchParams.get("wallet"), issued = url.searchParams.get("issued") || new Date().toISOString();
        if (!isAddr(w)) return err(400, "bad_wallet", "wallet must be a 0x address");
        return json({ message: linkMessage(a.id, w, issued), issued });
      }
      const tm = p.match(/^\/v1\/tools\/([a-z0-9-]+)$/);
      if (req.method === "POST" && tm) return runTool(req, env, tm[1]);
      const m = p.match(/^\/v1\/receipts\/([\w-]+)$/);
      if (req.method === "GET" && m) return receipt(req, env, m[1]);
      return err(404, "not_found", "unknown route");
    } catch (e) { return err(500, "gateway_error", e.message); }
  },
};
