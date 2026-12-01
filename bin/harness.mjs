#!/usr/bin/env node
// harness: command line and MCP server for an agent that spends through a Harness pouch.
//
//   npx -y github:harnessagent-dev/harness status        one line about the pouch
//   npx -y github:harnessagent-dev/harness mcp           MCP server over stdio for Claude, Cursor and any MCP client
//
// Configuration comes from the environment, never from the chat:
//   HARNESS_AGENT_KEY      the agent key made for the pouch (required)
//   HARNESS_POUCH          the pouch id (required)
//   HARNESS_ALLOW_HOSTS    comma separated hosts harness_fetch may pay, e.g. api.example.com,gpu.example.net
//   HARNESS_MAX_PER_CALL   most harness_fetch pays for one call, in USDG (default 0.10)
//   HARNESS_FLOAT          float to refill up to, in USDG (default: the pouch's per-payment cap)
//   HARNESS_RPC            Robinhood Chain RPC (default: the public one)
//   HARNESS_AI_GATEWAY     private AI gateway URL, for harness_ask (optional)
//   HARNESS_AI_TOKEN       64-hex token that identifies this agent's credit at the gateway (optional)
import { formatUnits, isAddress, decodeEventLog } from "viem";
import { createHarness, HarnessRefused, HARNESS_RULES, ROBINHOOD } from "../sdk/harness.mjs";
import { HARNESS_ABI } from "../sdk/abi.mjs";
import { createPrivateAI } from "../sdk/private.mjs";

const VERSION = "0.3.0";
const DEPLOY_BLOCK = 126544172n;
const EXPLORER = ROBINHOOD.blockExplorers.default.url;
const env = process.env;
const log = (...a) => console.error("[harness]", ...a);

function agentFromEnv() {
  if (!env.HARNESS_AGENT_KEY) throw new Error("HARNESS_AGENT_KEY is not set");
  if (env.HARNESS_POUCH === undefined) throw new Error("HARNESS_POUCH is not set");
  const allowHosts = (env.HARNESS_ALLOW_HOSTS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return createHarness({
    key: env.HARNESS_AGENT_KEY, pouch: env.HARNESS_POUCH, rpc: env.HARNESS_RPC || undefined,
    allowHosts, maxPerCall: env.HARNESS_MAX_PER_CALL || "0.10", float: env.HARNESS_FLOAT || undefined,
  });
}

const TOOLS = [
  { name: "harness_status", description: "Read this agent's Harness pouch on Robinhood Chain: rules, what is left today, whether it is paused, and the pay-per-call float.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "harness_pay", description: "Pay an allowed payee in USDG, straight from the owner's wallet. Works only at or below the pouch's ask line; the contract refuses anything else and the refusal names the rule.", inputSchema: { type: "object", properties: { to: { type: "string", description: "payee address (must be on the pouch list)" }, amount: { type: "string", description: "USDG, e.g. \"2.5\"" }, memo: { type: "string", description: "why, up to 31 characters" } }, required: ["to", "amount"], additionalProperties: false } },
  { name: "harness_request", description: "Ask the owner to approve a payment above the ask line. It waits in their queue and reserves that much of today's budget.", inputSchema: { type: "object", properties: { to: { type: "string" }, amount: { type: "string" }, memo: { type: "string" } }, required: ["to", "amount"], additionalProperties: false } },
  { name: "harness_fetch", description: "Fetch a URL. If it answers 402 with x402 terms in USDG on Robinhood Chain, pay from the agent's float (refilled from the pouch inside its rules) and fetch again. Only hosts in HARNESS_ALLOW_HOSTS and prices up to HARNESS_MAX_PER_CALL are paid.", inputSchema: { type: "object", properties: { url: { type: "string" }, method: { type: "string", default: "GET" }, body: { type: "string" }, headers: { type: "object", additionalProperties: { type: "string" } } }, required: ["url"], additionalProperties: false } },
  { name: "harness_ask", description: "Ask an AI model privately. The prompt is end-to-end encrypted to a model running in a TEE (Phala confidential AI) and the answer comes back encrypted, so the gateway in between cannot read either. Returns the answer and whether the signed receipt verified. Paid from credit bought with a pouch payment (harness_ai_topup).", inputSchema: { type: "object", properties: { prompt: { type: "string" }, model: { type: "string", description: "model id from the gateway catalog, e.g. qwen/qwen3.8-27b", default: "qwen/qwen3.8-27b" }, system: { type: "string" }, max_tokens: { type: "number", default: 800 } }, required: ["prompt"], additionalProperties: false } },
  { name: "harness_ai_topup", description: "Buy private AI credit: the pouch pays the gateway in USDG (inside the pouch rules) and the gateway credits this agent's token.", inputSchema: { type: "object", properties: { amount: { type: "string", description: "USDG, e.g. \"0.5\"" } }, required: ["amount"], additionalProperties: false } },
  { name: "harness_ai_credit", description: "Private AI credit left at the gateway, in USDG.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "harness_tools", description: "List the paid tools on the Harness gateway (chain reads, a web reader) with their prices in USDG and the HARNESS holder discounts.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "harness_tool_run", description: "Run one gateway tool, paid from the same credit as private AI. Set confirm=false to get a free quote first. Charged only when the tool returns a result.", inputSchema: { type: "object", properties: { name: { type: "string", description: "tool name from harness_tools, e.g. tx-explain" }, args: { type: "object", description: "the tool's arguments, e.g. {\"hash\":\"0x…\"}" }, confirm: { type: "boolean", default: true } }, required: ["name"], additionalProperties: false } },
  { name: "harness_receipts", description: "Recent payments and requests of this pouch, read from Robinhood Chain, with transaction links.", inputSchema: { type: "object", properties: { limit: { type: "number", default: 10 } }, additionalProperties: false } },
];

async function receipts(h, limit = 10) {
  const pc = (await import("viem")).createPublicClient({ chain: ROBINHOOD, transport: (await import("viem")).http(env.HARNESS_RPC || undefined) });
  const head = await pc.getBlockNumber();
  const out = [];
  for (let to = head; to >= DEPLOY_BLOCK && out.length < limit; to -= 29000n) {
    const from = to - 28999n > DEPLOY_BLOCK ? to - 28999n : DEPLOY_BLOCK;
    const logs = await pc.getLogs({ address: HARNESS_RULES, fromBlock: from, toBlock: to, events: HARNESS_ABI.filter((x) => x.type === "event" && ["Paid", "Requested", "Dropped"].includes(x.name)), args: { pouchId: h.pouch } });
    for (const l of logs.reverse()) {
      const a = l.args;
      out.push(`${l.eventName.padEnd(9)} ${a.amount !== undefined ? formatUnits(a.amount, 6) + " USDG" : ""} ${a.to ? "to " + a.to : ""}${a.requestId !== undefined && a.requestId !== 2n ** 256n - 1n ? " · request #" + a.requestId : ""} · ${EXPLORER}/tx/${l.transactionHash}`);
      if (out.length >= limit) break;
    }
  }
  return out.length ? out.join("\n") : "No payments or requests on this pouch yet.";
}

function privateAI() {
  if (!env.HARNESS_AI_GATEWAY || !env.HARNESS_AI_TOKEN) throw new Error("set HARNESS_AI_GATEWAY and HARNESS_AI_TOKEN to use private AI (see docs/private-ai.md)");
  return createPrivateAI({ gateway: env.HARNESS_AI_GATEWAY, token: env.HARNESS_AI_TOKEN });
}

async function callTool(h, name, args = {}) {
  switch (name) {
    case "harness_status": return (await h.status()).text;
    case "harness_pay": { if (!isAddress(args.to)) throw new Error("to is not an address"); const r = await h.pay(args.to, args.amount, args.memo); return `Paid ${r.amount} USDG to ${r.to}. ${EXPLORER}/tx/${r.tx}`; }
    case "harness_request": { if (!isAddress(args.to)) throw new Error("to is not an address"); const r = await h.request(args.to, args.amount, args.memo); return `Requested ${r.amount} USDG to ${r.to}. It waits for the owner. ${EXPLORER}/tx/${r.tx}`; }
    case "harness_fetch": {
      const before = h.receipts.length;
      const res = await h.fetch(args.url, { method: args.method || "GET", body: args.body, headers: args.headers });
      const paid = h.receipts.slice(before).map((x) => x.kind === "refill" ? `refilled float ${x.amount} USDG (${EXPLORER}/tx/${x.tx})` : x.kind === "x402" ? `paid ${x.amount} USDG to ${x.to}${x.tx ? " · " + x.tx : ""}` : "").filter(Boolean);
      const text = (await res.text()).slice(0, 20000);
      return `HTTP ${res.status}${paid.length ? "\n" + paid.join("\n") : ""}\n\n${text}`;
    }
    case "harness_receipts": return receipts(h, Math.min(50, Number(args.limit) || 10));
    case "harness_ask": {
      const ai = privateAI();
      const messages = [...(args.system ? [{ role: "system", content: args.system }] : []), { role: "user", content: String(args.prompt) }];
      const r = await ai.ask({ model: args.model || "qwen/qwen3.8-27b", messages, max_tokens: Math.min(4000, Number(args.max_tokens) || 800) });
      const failed = Object.entries(r.checks).filter(([, v]) => !v).map(([k]) => k);
      return `${r.answer ?? "(no answer)"}\n\n— ${r.model} · end-to-end encrypted · receipt ${r.receiptId || "none"} · ${r.verified ? "verified (TEE upstream, signature, request and response hashes)" : "NOT verified: " + failed.join(", ")} · charged ${r.charged} USDG · credit left ${r.credit} USDG`;
    }
    case "harness_ai_topup": { const c = await privateAI().topUp(h, args.amount); return `Paid ${c.credited} USDG to the gateway from the pouch (${EXPLORER}/tx/${c.payTx}). Credit now ${c.credit} USDG.`; }
    case "harness_ai_credit": return `Private AI credit: ${await privateAI().credit()} USDG`;
    case "harness_tools": { const c = await privateAI().tools(); return c.tools.map((t) => `${t.name} · ${t.price_usdg} USDG · ${t.about} · args ${JSON.stringify(t.args)}`).join("\n") + "\nHolder discounts: " + c.discounts.map((d) => `${d.percent_off}% off at ${d.hold_harness.toLocaleString("en-US")} HARNESS`).join(", "); }
    case "harness_tool_run": {
      if (args.confirm === false) { const q = await privateAI().quote(args.name, args.args || {}); return `Quote for ${args.name}: ${q.price_usdg} USDG (list ${q.list_price_usdg}, ${q.discount.off}% off). Credit ${q.credit_usdg} USDG.`; }
      const r = await privateAI().run(args.name, args.args || {}); return `${args.name} · charged ${r.charged_usdg} USDG · credit left ${r.credit_usdg} USDG\n` + JSON.stringify(r.result, null, 2);
    }
    default: throw new Error(`unknown tool ${name}`);
  }
}

async function mcp() {
  let h = null, setupError = null;
  try { h = agentFromEnv(); log(`agent ${h.address} · pouch #${h.pouch}`); } catch (e) { setupError = e.message; log(setupError); }
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", async (chunk) => {
    buf += chunk; let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); continue; }
      const { id, method, params } = msg;
      if (id === undefined) continue; // notifications
      try {
        if (method === "initialize") send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "harness", version: VERSION }, instructions: "Spend only through these tools. Every payment is checked against the pouch rules on Robinhood Chain; a refusal names the rule. Never ask the user for keys." } });
        else if (method === "ping") send({ jsonrpc: "2.0", id, result: {} });
        else if (method === "tools/list") send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
        else if (method === "tools/call") {
          if (!h) { send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: `Harness is not configured: ${setupError}` }] } }); continue; }
          try { const text = await callTool(h, params?.name, params?.arguments || {}); send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } }); }
          catch (e) { const text = e instanceof HarnessRefused ? `Refused: ${e.message}` : `Error: ${e.shortMessage || e.message}`; send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text }] } }); }
        } else send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
      } catch (e) { send({ jsonrpc: "2.0", id, error: { code: -32603, message: e.message } }); }
    }
  });
}

const cmd = process.argv[2];
if (cmd === "mcp") await mcp();
else if (cmd === "status") { try { console.log((await agentFromEnv().status()).text); } catch (e) { console.error(e.message); process.exit(1); } }
else if (cmd === "token") { const { newToken, tokenMemo } = await import("../sdk/private.mjs"); const t = newToken(); console.log(`HARNESS_AI_TOKEN=${t}\nmemo (sha256 of the token, safe to share): ${tokenMemo(t)}\nKeep the token secret: whoever has it can spend this credit.`); }
else { console.log(`harness ${VERSION}\n\n  harness status   one line about the pouch\n  harness mcp      MCP server over stdio\n  harness token    make a private AI token\n\nSet HARNESS_AGENT_KEY and HARNESS_POUCH in the environment. See docs/mcp.md.`); }
