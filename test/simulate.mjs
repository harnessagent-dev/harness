// HarnessRules against the real USDG token on Robinhood Chain, using eth_simulateV1.
// A fresh copy of the contract is deployed inside each simulation, so nothing is sent and no key is needed.
// The public RPC refuses simulations with more than about 10 calls, so the checks are split into small scenarios.
import fs from "node:fs";
import { encodeFunctionData, encodeDeployData, decodeErrorResult, getContractAddress, parseAbi, toHex, pad } from "viem";
const B = JSON.parse(fs.readFileSync(new URL("../out/HarnessRules.json", import.meta.url)));
const RPC = "https://rpc.mainnet.chain.robinhood.com", USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const OWNER = "0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca"; // the WETH/USDG pool: it holds USDG, so it can play the owner inside a simulation
const D = "0x00000000000000000000000000000000000d3a10", AG = "0x0000000000000000000000000000000000a6e170", X = "0x00000000000000000000000000000000005a7e11";
const PA = "0x00000000000000000000000000000000000000a1", PB = "0x00000000000000000000000000000000000000b2", PC = "0x00000000000000000000000000000000000000c3";
const ERC = parseAbi(["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const H = getContractAddress({ from: D, nonce: 0n }), U = (n) => BigInt(Math.round(n * 1e6)), Z = pad("0x0");
const h = (fn, a) => encodeFunctionData({ abi: B.abi, functionName: fn, args: a });
const rpc = async (m, p) => { for (let k = 0; k < 12; k++) { const j = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: m, params: p }) })).json(); if (j.error?.code === 429) { await new Promise((r) => setTimeout(r, 2500 * (k + 1))); continue; } if (j.error) throw new Error(JSON.stringify(j.error)); return j.result; } throw new Error("rate limited"); };
const deploy = { label: "", call: { from: D, data: encodeDeployData({ abi: B.abi, bytecode: B.bytecode, args: [USDG, U(100)] }), gas: "0x5b8d80" }, expect: "ok" };
const c = (label, from, to, data, expect = "ok") => ({ label, call: { from, to, data, gas: "0x1e8480" }, expect });
const bal = (who, key) => c("", D, USDG, encodeFunctionData({ abi: ERC, functionName: "balanceOf", args: [who] }), "read:" + key);
const setup = [deploy, c("", OWNER, USDG, encodeFunctionData({ abi: ERC, functionName: "approve", args: [H, U(100)] })), c("", OWNER, H, h("open", [AG, U(20), U(5), U(4), [PA, PB]]))];
const S = [
  ["rules and caps", [deploy,
    c("open above the 100/day hard cap", OWNER, H, h("open", [AG, U(200), U(5), U(4), []]), "BadRules"),
    c("open with perPay above daily", OWNER, H, h("open", [AG, U(10), U(11), U(1), []]), "BadRules"),
    c("open with approval line above perPay", OWNER, H, h("open", [AG, U(10), U(5), U(6), []]), "BadRules"),
    c("open 20/day, 5 per pay, ask above 4, payees A+B", OWNER, H, h("open", [AG, U(20), U(5), U(4), [PA, PB]]))]],
  ["a normal payment", [...setup, bal(PA, "a0"),
    c("agent pays A 3 USDG", AG, H, h("pay", [0n, PA, U(3), pad("0x01")])), bal(PA, "a1"), bal(H, "held")]],
  ["refusals", [...setup,
    c("pay C, not a payee", AG, H, h("pay", [0n, PC, U(1), Z]), "NotPayee"),
    c("pay 6, over 5 per payment", AG, H, h("pay", [0n, PA, U(6), Z]), "OverPerPayment"),
    c("pay 4.5, above the approval line", AG, H, h("pay", [0n, PA, U(4.5), Z]), "AboveApprovalLine"),
    c("pay 0", AG, H, h("pay", [0n, PA, 0n, Z]), "ZeroAmount"),
    c("a stranger pays", X, H, h("pay", [0n, PA, U(1), Z]), "NotAgent"),
    c("agent edits its own rules", AG, H, h("setRules", [0n, U(100), U(100), U(100)]), "NotOwner"),
    c("agent adds a payee", AG, H, h("setPayee", [0n, PC, true]), "NotOwner")]],
  ["approval queue", [...setup,
    c("agent requests 4.5 to B", AG, H, h("request", [0n, PB, U(4.5), pad("0x02")])),
    c("agent approves its own request", AG, H, h("approve", [0n]), "NotOwner"),
    bal(PB, "b0"), c("owner approves it", OWNER, H, h("approve", [0n])), bal(PB, "b1"),
    c("owner approves it again", OWNER, H, h("approve", [0n]), "NotOpen")]],
  ["daily budget", [...setup,
    c("agent pays 4, 4, 4, 4", AG, H, h("pay", [0n, PA, U(4), Z])), c("", AG, H, h("pay", [0n, PA, U(4), Z])), c("", AG, H, h("pay", [0n, PA, U(4), Z])), c("", AG, H, h("pay", [0n, PA, U(4), Z])),
    c("agent pays 4.5 more (16 + 4.5 > 20)", AG, H, h("request", [0n, PA, U(4.5), Z]), "OverDaily"),
    c("agent requests 4 (fits, holds the budget)", AG, H, h("request", [0n, PA, U(4), Z]))]],
  ["drop gives budget back", [...setup,
    c("", AG, H, h("pay", [0n, PA, U(4), Z])), c("", AG, H, h("pay", [0n, PA, U(4), Z])), c("", AG, H, h("pay", [0n, PA, U(4), Z])), c("", AG, H, h("pay", [0n, PA, U(4), Z])),
    c("agent requests 4 (budget now full)", AG, H, h("request", [0n, PA, U(4), Z])),
    c("agent pays 1 while the request holds the budget", AG, H, h("pay", [0n, PA, U(1), Z]), "OverDaily"),
    c("owner drops the request", OWNER, H, h("drop", [0n])),
    c("agent pays 1 (budget given back)", AG, H, h("pay", [0n, PA, U(1), Z]))]],
  ["new UTC day resets the budget", [...setup, c("", AG, H, h("pay", [0n, PA, U(4), Z])), c("", AG, H, h("pay", [0n, PA, U(4), Z])), c("", AG, H, h("pay", [0n, PA, U(4), Z])), c("", AG, H, h("pay", [0n, PA, U(4), Z])), c("", AG, H, h("pay", [0n, PA, U(4), Z])),
    c("21st USDG the same day", AG, H, h("pay", [0n, PA, U(1), Z]), "OverDaily")], [c("next day: agent pays 4", AG, H, h("pay", [0n, PA, U(4), Z]))]],
  ["pause, revoke, approvals", [...setup,
    c("owner pauses", OWNER, H, h("setPaused", [0n, true])), c("agent pays while paused", AG, H, h("pay", [0n, PA, U(1), Z]), "PouchPaused"),
    c("owner unpauses and revokes the key", OWNER, H, h("setPaused", [0n, false])), c("", OWNER, H, h("setAgent", [0n, "0x0000000000000000000000000000000000000000"])),
    c("old key pays", AG, H, h("pay", [0n, PA, U(1), Z]), "NotAgent")]],
  ["owner cuts the token approval", [...setup,
    c("owner sets the approval to 0", OWNER, USDG, encodeFunctionData({ abi: ERC, functionName: "approve", args: [H, 0n] })),
    c("agent pays with nothing approved", AG, H, h("pay", [0n, PA, U(1), Z]), "TransferFailed"), bal(H, "held2")]],
];
let pass = 0, fail = 0; const R = {};
const t0 = parseInt((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp, 16);
for (const [name, steps, next] of S) {
  const bsc = [{ calls: steps.map((s) => s.call) }]; if (next) bsc.push({ blockOverrides: { time: toHex(t0 + 86400 + 60) }, calls: next.map((s) => s.call) });
  const all = [...steps, ...(next || [])];
  const res = await rpc("eth_simulateV1", [{ blockStateCalls: bsc, validation: false }, "latest"]);
  console.log(`· ${name}`);
  res.flatMap((b) => b.calls).forEach((r, i) => {
    const s = all[i], ok = r.status === "0x1";
    if (s.expect.startsWith("read:")) { R[s.expect.slice(5)] = BigInt(r.returnData); return; }
    let err = ""; if (!ok) { const rd = (r.returnData && r.returnData !== "0x") ? r.returnData : r.error?.data; try { err = decodeErrorResult({ abi: B.abi, data: rd }).errorName; } catch { err = "revert " + JSON.stringify(r.error || rd).slice(0, 80); } }
    const good = s.expect === "ok" ? ok : !ok && err === s.expect; good ? pass++ : fail++;
    if (s.label || !good) console.log(`    ${good ? "✓" : "✗"}  ${s.label || "(setup)"}${ok ? "" : "  → " + err}`);
  });
  await new Promise((r) => setTimeout(r, 1200));
}
for (const [l, x] of [["A received exactly 3 USDG", R.a1 - R.a0 === U(3)], ["B received exactly 4.5 USDG on approval", R.b1 - R.b0 === U(4.5)], ["the contract never holds USDG", R.held === 0n && R.held2 === 0n]]) { x ? pass++ : fail++; console.log(`  ${x ? "✓" : "✗"}  ${l}`); }
console.log(`HarnessRules · ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
