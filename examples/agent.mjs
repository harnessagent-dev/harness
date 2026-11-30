// A minimal agent that pays through a Harness pouch.
//
//   AGENT_KEY=0x...  POUCH_ID=0  PAYEE=0x...  AMOUNT=0.3  node examples/agent.mjs
//   add MODE=request for amounts above the pouch's ask line
//
// The agent key only needs a little ETH for gas. It never holds USDG: each payment is pulled
// from the owner's wallet by HarnessRules, and only if it passes every rule of the pouch.
import fs from "node:fs";
import { createPublicClient, createWalletClient, http, parseUnits, stringToHex, BaseError, ContractFunctionRevertedError } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const D = JSON.parse(fs.readFileSync(new URL("../deployments/robinhood-chain.json", import.meta.url)));
const { abi } = JSON.parse(fs.readFileSync(new URL("../out/HarnessRules.json", import.meta.url)));
const chain = { id: D.chainId, name: D.network, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [D.rpc] } } };

const need = (k) => { if (!process.env[k]) { console.error(`missing ${k}`); process.exit(1); } return process.env[k]; };
const agent = privateKeyToAccount(need("AGENT_KEY"));
const fn = process.env.MODE === "request" ? "request" : "pay";
const args = [BigInt(need("POUCH_ID")), need("PAYEE"), parseUnits(need("AMOUNT"), 6), stringToHex((process.env.MEMO || "").slice(0, 31), { size: 32 })];

const pub = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ account: agent, chain, transport: http() });

try {
  // simulate first: a payment the rules refuse is never signed
  const { request } = await pub.simulateContract({ account: agent, address: D.HarnessRules, abi, functionName: fn, args });
  const hash = await wallet.writeContract(request);
  const r = await pub.waitForTransactionReceipt({ hash });
  console.log(`${fn} ${process.env.AMOUNT} USDG · ${r.status} · ${D.explorer}/tx/${hash}`);
} catch (e) {
  const rev = e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError);
  console.log(`refused by the rules: ${rev?.data?.errorName ?? e.shortMessage ?? e.message}`);
  process.exit(1);
}
