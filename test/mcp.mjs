// Talks to `harness mcp` over stdio like an MCP client would, against the live pouch #0 on Robinhood Chain.
// Read-only: the key is a fresh random one, so every write is refused before signing.
import { spawn } from "node:child_process";
import { generatePrivateKey } from "viem/accounts";

let pass = 0, fail = 0;
const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };
const p = spawn(process.execPath, [new URL("../bin/harness.mjs", import.meta.url).pathname, "mcp"], {
  env: { ...process.env, HARNESS_AGENT_KEY: generatePrivateKey(), HARNESS_POUCH: "0", HARNESS_ALLOW_HOSTS: "api.example.com" }, stdio: ["pipe", "pipe", "pipe"],
});
let buf = ""; const waiters = new Map(); let n = 0;
p.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiters.get(m.id)?.(m); } });
const rpc = (method, params) => new Promise((r) => { const id = ++n; waiters.set(id, r); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
const text = (m) => m.result?.content?.[0]?.text || "";

const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
ok("initialize answers with server info and tools capability", init.result?.serverInfo?.name === "harness" && !!init.result?.capabilities?.tools);
p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
const list = await rpc("tools/list", {});
ok("tools/list has the eight Harness tools", ["harness_status", "harness_pay", "harness_request", "harness_fetch", "harness_receipts", "harness_ask", "harness_ai_topup", "harness_ai_credit"].every((t) => list.result.tools.some((x) => x.name === t)));
const st = await rpc("tools/call", { name: "harness_status", arguments: {} });
ok("harness_status reads live pouch #0", /pouch #0 · (PAUSED|active) · .* USDG left today/.test(text(st)), text(st));
const pay = await rpc("tools/call", { name: "harness_pay", arguments: { to: "0x996173528350b9E71688bb92Be43E759f704573B", amount: "0.1" } });
ok("harness_pay with a key that is not the agent is refused, nothing signed", pay.result.isError && /NotAgent|PouchPaused/.test(text(pay)), text(pay).slice(0, 110));
const f = await rpc("tools/call", { name: "harness_fetch", arguments: { url: "https://raw.githubusercontent.com/harnessagent-dev/harness/main/LICENSE" } });
ok("harness_fetch of a free page just returns it", !f.result.isError && text(f).startsWith("HTTP 200"), text(f).split("\n")[0]);
const rc = await rpc("tools/call", { name: "harness_receipts", arguments: { limit: 5 } });
ok("harness_receipts lists pouch #0 payments from chain", /Paid\s+0\.8 USDG/.test(text(rc)) && /request #0/.test(text(rc)), text(rc).split("\n")[0]);
const ask = await rpc("tools/call", { name: "harness_ask", arguments: { prompt: "hi" } });
ok("harness_ask without gateway settings explains what to set", ask.result.isError && /HARNESS_AI_GATEWAY/.test(text(ask)));
const bad = await rpc("nope", {});
ok("unknown method returns a JSON-RPC error", bad.error?.code === -32601);
p.kill();
console.log(`Harness MCP · ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
