// Checks that the code at the deployed address is exactly what this repo compiles to.
// Read-only: it runs the creation code in an eth_call and compares the result with eth_getCode.
import fs from "node:fs";
const D = JSON.parse(fs.readFileSync(new URL("../deployments/robinhood-chain.json", import.meta.url)));
const B = JSON.parse(fs.readFileSync(new URL("../out/HarnessRules.json", import.meta.url)));
const rpc = async (method, params) => {
  const j = await (await fetch(D.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  return j.result;
};
const args = D.constructorArgs.token.slice(2).toLowerCase().padStart(64, "0") + BigInt(D.constructorArgs.maxDaily).toString(16).padStart(64, "0");
const expected = await rpc("eth_call", [{ data: B.bytecode + args }, "latest"]);
const onchain = await rpc("eth_getCode", [D.HarnessRules, "latest"]);
const same = expected.toLowerCase() === onchain.toLowerCase();
console.log(`HarnessRules ${D.HarnessRules}`);
console.log(`runtime on chain ${(onchain.length - 2) / 2} bytes · compiled here ${(expected.length - 2) / 2} bytes`);
console.log(same ? "MATCH: the deployed code is exactly this source." : "MISMATCH");
process.exit(same ? 0 : 1);
