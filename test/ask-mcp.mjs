// harness_ask through the MCP server, against a local copy of the gateway Worker and the real Phala enclave.
import http from "node:http";
import { spawn } from "node:child_process";
import worker from "../gateway/worker.js";
import { newToken } from "../sdk/private.mjs";
import { generatePrivateKey } from "viem/accounts";

const token = newToken(), kv = new Map();
const { createHash } = await import("node:crypto");
kv.set("acct:" + createHash("sha256").update(token).digest("hex"), JSON.stringify({ credit: 20000 })); // 0.02 USDG, as if a pouch payment were credited
const env = { PHALA_KEY: process.env.PHALA_KEY || "injected-by-proxy", PAYEE: "0x000000000000000000000000000000000000a1a1", MARKUP: "1.2", CREDITS: { get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => kv.set(k, v) } };
const server = http.createServer(async (req, res) => { const ch = []; for await (const c of req) ch.push(c); const r = await worker.fetch(new Request("http://gw" + req.url, { method: req.method, headers: req.headers, body: ch.length ? Buffer.concat(ch) : undefined }), env); res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const p = spawn(process.execPath, [new URL("../bin/harness.mjs", import.meta.url).pathname, "mcp"], { env: { ...process.env, HARNESS_AGENT_KEY: generatePrivateKey(), HARNESS_POUCH: "0", HARNESS_AI_GATEWAY: `http://127.0.0.1:${server.address().port}`, HARNESS_AI_TOKEN: token }, stdio: ["pipe", "pipe", "inherit"] });
let buf = ""; const w = new Map(); let n = 0;
p.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); w.get(m.id)?.(m); } });
const rpc = (method, params) => new Promise((r) => { const id = ++n; w.set(id, r); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
const c0 = await rpc("tools/call", { name: "harness_ai_credit", arguments: {} });
console.log(c0.result.content[0].text);
const a = await rpc("tools/call", { name: "harness_ask", arguments: { prompt: "In one short sentence: what is a TEE?", model: "z-ai/glm-5.3-flash", max_tokens: 600 } });
console.log("isError:", !!a.result.isError); console.log(a.result.content[0].text);
p.kill(); server.close();
const ok = !a.result.isError && /verified \(TEE upstream/.test(a.result.content[0].text);
console.log(ok ? "harness_ask via MCP · PASS" : "harness_ask via MCP · FAIL"); process.exit(ok ? 0 : 1);
