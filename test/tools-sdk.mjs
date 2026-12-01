// The SDK and the MCP server against the tools route (Worker local, real chain).
import http from "node:http"; import { spawn } from "node:child_process";
import worker from "../gateway/worker.js"; import { createPrivateAI } from "../sdk/private.mjs";
let pass = 0, fail = 0; const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };
const kv = new Map(); const env = { PAYEE: "0x000000000000000000000000000000000000a1a1", CREDITS: { get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => kv.set(k, v) } };
const token = "d".repeat(64); const id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
kv.set("acct:" + id, JSON.stringify({ credit: 20000, agent: null, owner: null }));
const srv = http.createServer(async (req, res) => { const ch = []; for await (const c of req) ch.push(c); const r = await worker.fetch(new Request("http://gw" + req.url, { method: req.method, headers: req.headers, body: ch.length ? Buffer.concat(ch) : undefined }), env); res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); });
await new Promise((r) => srv.listen(0, "127.0.0.1", r)); const G = `http://127.0.0.1:${srv.address().port}`;
const ai = createPrivateAI({ gateway: G, token });
ok("sdk: tools()", (await ai.tools()).tools.length === 6);
ok("sdk: quote() is free", (await ai.quote("gas-now")).price_usdg === 0.0005 && JSON.parse(kv.get("acct:" + id)).credit === 20000);
const r = await ai.run("gas-now"); ok("sdk: run() charges on success", r.ok && r.charged_usdg === 0.0005 && r.credit_usdg === 0.0195);
ok("sdk: a failed run throws and charges nothing", /nothing charged/.test(await ai.run("tx-explain", { hash: "0x" + "00".repeat(32) }).then(() => "", (e) => e.message)) && JSON.parse(kv.get("acct:" + id)).credit === 19500);
// MCP
const child = spawn(process.execPath, ["bin/harness.mjs", "mcp"], { env: { ...process.env, HARNESS_AGENT_KEY: "0x" + "11".repeat(32), HARNESS_POUCH: "0", HARNESS_AI_GATEWAY: G, HARNESS_AI_TOKEN: token }, stdio: ["pipe", "pipe", "ignore"] });
let buf = ""; const waiting = new Map(); child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); } });
let n = 0; const rq = (method, params) => new Promise((res) => { const id = ++n; waiting.set(id, res); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
await rq("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } });
const list = await rq("tools/list", {}); ok("mcp: tools listed", list.result.tools.some((t) => t.name === "harness_tool_run") && list.result.tools.some((t) => t.name === "harness_tools"));
const c1 = await rq("tools/call", { name: "harness_tools", arguments: {} }); ok("mcp: harness_tools shows prices", /tx-explain · 0.003 USDG/.test(c1.result.content[0].text));
const c2 = await rq("tools/call", { name: "harness_tool_run", arguments: { name: "token-snapshot", args: { token: "0x95dd0f4943ab2c9304004f87efcfab325c360da3" } } });
ok("mcp: harness_tool_run runs and reports the charge", /charged 0.002 USDG/.test(c2.result.content[0].text) && /ATLAS/.test(c2.result.content[0].text), c2.result.content[0].text.split("\n")[0]);
child.kill(); srv.close(); console.log(`\nHarness tools (sdk + mcp) · ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
