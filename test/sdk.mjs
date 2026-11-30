// End to end test of the Harness SDK against real USDG and the deployed HarnessRules, through simChain.
// A local x402 server charges for an endpoint, checks the agent's signature and settles it in the same simulation.
import http from "node:http";
import { createPublicClient, createWalletClient, encodeFunctionData, parseAbi, parseUnits, formatUnits } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createHarness, HARNESS_RULES, USDG, ROBINHOOD, HarnessRefused } from "../sdk/harness.mjs";
import { HARNESS_ABI } from "../sdk/abi.mjs";
import { simChain } from "./simchain.mjs";

const OWNER = "0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca"; // WETH/USDG pool: holds USDG, plays the owner in simulation only
const API_PAYEE = "0x00000000000000000000000000000000000a91a1";
const FACILITATOR = "0x0000000000000000000000000000000000000fac";
const ERC = parseAbi(["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)", "function transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)"]);
const u = (x) => parseUnits(String(x), 6);

let pass = 0, fail = 0;
const ok = (label, cond, extra = "") => { cond ? pass++ : fail++; console.log(`  ${cond ? "✓" : "✗"}  ${label}${extra ? "  " + extra : ""}`); };
async function refused(label, p, rule) { try { await p; ok(label, false, "(not refused)"); } catch (e) { ok(label, e instanceof HarnessRefused && e.rule === rule, `→ ${e.rule || e.message}`); } }

const chain = simChain();
const pub = createPublicClient({ chain: ROBINHOOD, transport: chain.transport });
const agent = privateKeyToAccount(generatePrivateKey());
const wallet = createWalletClient({ account: agent, chain: ROBINHOOD, transport: chain.transport });
const bal = async (w) => pub.readContract({ address: USDG, abi: ERC, functionName: "balanceOf", args: [w] });

// owner: approve 5 USDG, open a pouch with 5/day, 2 per payment, ask above 2, the agent itself as payee (pay-per-call float)
const pouchId = await pub.readContract({ address: HARNESS_RULES, abi: HARNESS_ABI, functionName: "pouchCount" });
await chain.apply({ from: OWNER, to: USDG, data: encodeFunctionData({ abi: ERC, functionName: "approve", args: [HARNESS_RULES, u(5)] }) });
await chain.apply({ from: OWNER, to: HARNESS_RULES, data: encodeFunctionData({ abi: HARNESS_ABI, functionName: "open", args: [agent.address, u(5), u(2), u(2), [agent.address, API_PAYEE]] }) });

// a local x402 API: 0.25 USDG per call on /v2 (PAYMENT-REQUIRED header), 0.10 on /v1 (JSON body), 9 USDG on /pricey
const price = { "/v2": u(0.25), "/v1": u(0.1), "/pricey": u(9) };
const server = http.createServer(async (req, res) => {
  const p = price[req.url]; const opt = { scheme: "exact", network: "eip155:4663", asset: USDG, payTo: API_PAYEE, maxTimeoutSeconds: 120, extra: { name: "Global Dollar", version: "1" } };
  const sig = req.headers["payment-signature"] || req.headers["x-payment"];
  if (!sig) {
    if (req.url === "/v1") { res.writeHead(402, { "content-type": "application/json" }); return res.end(JSON.stringify({ x402Version: 1, accepts: [{ ...opt, maxAmountRequired: String(p) }] })); }
    res.writeHead(402, { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify({ x402Version: 2, resource: { url: req.url }, accepts: [{ ...opt, amount: String(p) }] })).toString("base64") });
    return res.end();
  }
  const body = JSON.parse(Buffer.from(sig, "base64").toString());
  const a = body.payload.authorization, s = body.payload.signature;
  const r = "0x" + s.slice(2, 66), sv = "0x" + s.slice(66, 130), v = parseInt(s.slice(130, 132), 16);
  const settled = await chain.apply({ from: FACILITATOR, to: USDG, data: encodeFunctionData({ abi: ERC, functionName: "transferWithAuthorization", args: [a.from, a.to, BigInt(a.value), BigInt(a.validAfter), BigInt(a.validBefore), a.nonce, v, r, sv] }) });
  if (!settled.ok) { res.writeHead(402); return res.end("payment failed"); }
  res.writeHead(200, { "content-type": "application/json", "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ success: true, transaction: "0xsimulated" })).toString("base64") });
  res.end(JSON.stringify({ answer: 42 }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const h = createHarness({ pouch: pouchId, publicClient: pub, walletClient: wallet, allowHosts: ["127.0.0.1"], maxPerCall: "1" });

console.log(`· pouch #${pouchId} opened in simulation · agent ${agent.address}`);
const s0 = await h.status();
ok("status reads the live pouch: 5/day, float on, float empty", s0.daily === u(5) && s0.floatEnabled && s0.float === 0n, s0.text);

console.log("· pay-per-call");
const r1 = await h.fetch(base + "/v2");
ok("x402 v2 call: 402, refill, sign, paid 200", r1.status === 200 && (await r1.json()).answer === 42);
ok("float was refilled by the pouch (2 USDG, the per-payment cap)", h.receipts.some((x) => x.kind === "refill" && x.amount === "2"));
ok("API payee got exactly 0.25 USDG", (await bal(API_PAYEE)) === u(0.25));
ok("float left: 1.75 USDG", (await bal(agent.address)) === u(1.75));
const r2 = await h.fetch(base + "/v1");
ok("x402 v1 call paid from the float, no new refill", r2.status === 200 && h.receipts.filter((x) => x.kind === "refill").length === 1);
ok("API payee now has 0.35 USDG", (await bal(API_PAYEE)) === u(0.35));

console.log("· limits the SDK enforces");
await refused("price above maxPerCall is not paid", h.fetch(base + "/pricey"), "OverMaxPerCall");
const strict = createHarness({ pouch: pouchId, publicClient: pub, walletClient: wallet, allowHosts: ["api.example.com"] });
await refused("host outside allowHosts is not paid", strict.fetch(base + "/v2"), "HostNotAllowed");
ok("API payee unchanged after refusals", (await bal(API_PAYEE)) === u(0.35));

console.log("· limits the contract enforces");
await refused("direct pay above the ask line", h.pay(API_PAYEE, "2.5"), "OverPerPayment");
await refused("pay to an address not on the list", h.pay("0x00000000000000000000000000000000000000c3", "0.1"), "NotPayee");
const p3 = await h.pay(API_PAYEE, "1", "invoice 7");
ok("direct pay inside the rules, from the owner's wallet", p3.kind === "pay" && (await bal(API_PAYEE)) === u(1.35));
const big = createHarness({ pouch: pouchId, publicClient: pub, walletClient: wallet, allowAnyHost: true, maxPerCall: "10", float: "10" });
for (let i = 0; i < 3; i++) await big.fetch(base + "/v2").catch(() => {});
const sEnd = await h.status();
ok("refills never exceed the daily budget", sEnd.leftToday >= 0n && sEnd.daily - sEnd.leftToday <= u(5), `used ${formatUnits(sEnd.daily - sEnd.leftToday, 6)} of 5`);

server.close();
console.log(`Harness SDK · ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
