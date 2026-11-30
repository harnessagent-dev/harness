// A pretend chain for tests: reads come from Robinhood Chain mainnet, writes are replayed with eth_simulateV1
// on top of everything "sent" so far. Real USDG, the real deployed HarnessRules, no keys, nothing broadcast.
import { custom, parseTransaction, recoverTransactionAddress, keccak256 } from "viem";

const RPC = "https://rpc.mainnet.chain.robinhood.com";
async function rpc(method, params) {
  for (let k = 0; k < 10; k++) {
    const j = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
    if (j.error?.code === 429) { await new Promise((s) => setTimeout(s, 2000 * (k + 1))); continue; }
    if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; e.data = j.error.data; throw e; }
    return j.result;
  }
  throw new Error("rate limited");
}

export function simChain() {
  const history = []; // { from, to, data } applied in order
  const receipts = new Map();
  const txs = new Map();
  let block = null;

  async function simulate(extra) {
    const calls = [...history, ...extra].map((c) => ({ from: c.from, to: c.to, data: c.data || "0x", value: c.value || "0x0", gas: "0x1e8480" }));
    const res = await rpc("eth_simulateV1", [{ blockStateCalls: [{ calls }], validation: false }, "latest"]);
    return res[0].calls.slice(history.length);
  }
  /** Apply a call as if it had been mined. Returns { ok, returnData, error }. */
  async function apply(call) {
    const [r] = await simulate([call]);
    const ok = r.status === "0x1";
    if (ok) history.push(call);
    return { ok, returnData: r.returnData, error: r.error };
  }
  async function call(c) {
    const [r] = await simulate([c]);
    if (r.status !== "0x1") { const e = new Error("execution reverted"); e.code = 3; e.data = r.error?.data || r.returnData; throw e; }
    return r.returnData;
  }

  const transport = custom({
    async request({ method, params }) {
      switch (method) {
        case "eth_chainId": return "0x1237";
        case "eth_call": return call(params[0]);
        case "eth_estimateGas": await call(params[0]); return "0x200000";
        case "eth_getTransactionCount": return "0x" + history.length.toString(16);
        case "eth_sendRawTransaction": {
          const tx = parseTransaction(params[0]);
          const from = await recoverTransactionAddress({ serializedTransaction: params[0] });
          const r = await apply({ from, to: tx.to, data: tx.data, value: tx.value ? "0x" + tx.value.toString(16) : "0x0" });
          const hash = keccak256(params[0]);
          block = block || (await rpc("eth_getBlockByNumber", ["latest", false]));
          receipts.set(hash, {
            transactionHash: hash, transactionIndex: "0x0", blockHash: block.hash, blockNumber: block.number, from, to: tx.to,
            cumulativeGasUsed: "0x30000", gasUsed: "0x30000", effectiveGasPrice: "0x989680", contractAddress: null, logs: [],
            logsBloom: "0x" + "0".repeat(512), status: r.ok ? "0x1" : "0x0", type: "0x2",
          });
          txs.set(hash, { hash, from, to: tx.to, input: tx.data || "0x", nonce: "0x" + (tx.nonce || 0).toString(16), value: "0x" + (tx.value || 0n).toString(16),
            gas: "0x" + (tx.gas || 0n).toString(16), gasPrice: "0x989680", maxFeePerGas: "0x989680", maxPriorityFeePerGas: "0x0", type: "0x2", chainId: "0x1237",
            blockHash: block.hash, blockNumber: block.number, transactionIndex: "0x0", v: "0x0", r: tx.r || "0x0", s: tx.s || "0x0", yParity: "0x0", accessList: [] });
          return hash;
        }
        case "eth_getTransactionByHash": return txs.get(params[0]) || null;
        case "eth_getTransactionReceipt": return receipts.get(params[0]) || null;
        default: return rpc(method, params);
      }
    },
  });
  return { transport, apply, call, history };
}
