// Compiles contracts/HarnessRules.sol with the exact settings used for the mainnet deployment.
import fs from "node:fs";
import solc from "solc";

const src = fs.readFileSync(new URL("../contracts/HarnessRules.sol", import.meta.url), "utf8");
export const input = {
  language: "Solidity",
  sources: { "HarnessRules.sol": { content: src } },
  settings: {
    viaIR: true,
    optimizer: { enabled: true, runs: 10000 },
    evmVersion: "cancun",
    metadata: { bytecodeHash: "none" },
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
  },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
let failed = false;
for (const e of out.errors || []) { console.log(e.formattedMessage); if (e.severity === "error") failed = true; }
if (failed) process.exit(1);
const c = out.contracts["HarnessRules.sol"].HarnessRules;
fs.mkdirSync(new URL("../out/", import.meta.url), { recursive: true });
fs.writeFileSync(new URL("../out/HarnessRules.json", import.meta.url), JSON.stringify({ abi: c.abi, bytecode: "0x" + c.evm.bytecode.object, compiler: solc.version() }, null, 1));
console.log(`built HarnessRules · solc ${solc.version()} · runtime ${c.evm.deployedBytecode.object.length / 2} bytes`);
