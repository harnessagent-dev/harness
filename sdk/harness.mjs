// Harness SDK: an agent that pays through a Harness pouch.
//
//   import { createHarness } from "harness/sdk";
//   const h = createHarness({ key: process.env.AGENT_KEY, pouch: 0, allowHosts: ["api.example.com"], maxPerCall: "0.05" });
//   const res = await h.fetch("https://api.example.com/v1/answer");   // pays x402 on a 402, inside your rules
//
// Two ways to spend:
//   pay / request   USDG goes from the owner's wallet straight to an allowed payee (HarnessRules enforces every rule).
//   fetch           pay-per-call (x402). The agent pays from a small USDG float it holds. The pouch refills that float
//                   by paying the agent's own address, so every refill still passes the pouch rules on chain.
//                   Host list and price per call are enforced here, in the SDK, not on chain.
//
// Every write is simulated first. A payment the rules refuse is never signed.
import { createPublicClient, createWalletClient, http, parseUnits, formatUnits, getAddress, isAddress, stringToHex, toHex, BaseError, ContractFunctionRevertedError } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { HARNESS_ABI } from "./abi.mjs";

export const ROBINHOOD = {
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" } },
};
export const HARNESS_RULES = "0x177929C0f8F5a598B3900f92687E88500C887498";
export const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const USDG_DOMAIN = { name: "Global Dollar", version: "1" };
const NO_REQUEST = 2n ** 256n - 1n;

const ERC20 = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
];
const AUTH_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
  ],
};

export class HarnessRefused extends Error {
  constructor(rule, message) { super(message || rule); this.name = "HarnessRefused"; this.rule = rule; }
}

const usdg = (x) => (typeof x === "bigint" ? x : parseUnits(String(x), 6));
const show = (x) => formatUnits(x, 6);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const unb64 = (s) => JSON.parse(Buffer.from(s, "base64").toString("utf8"));
const memo32 = (m) => (/^0x[0-9a-fA-F]{64}$/.test(String(m || "")) ? String(m) : stringToHex(String(m || "").slice(0, 31), { size: 32 }));
const randomNonce = () => toHex(crypto.getRandomValues(new Uint8Array(32)));

function ruleName(e) {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r?.data?.errorName) return r.data.errorName;
    return e.shortMessage || e.message;
  }
  return e?.message || String(e);
}

/** Read the payment terms from a 402 response. Supports x402 v1 (JSON body) and v2 (PAYMENT-REQUIRED header). */
export async function readPaymentRequired(res) {
  const h = res.headers.get("payment-required");
  if (h) { try { return { version: 2, ...unb64(h) }; } catch { /* fall through */ } }
  try { const body = await res.clone().json(); if (Array.isArray(body?.accepts)) return { version: body.x402Version || 1, ...body }; } catch { /* not JSON */ }
  return null;
}

/** Pick the USDG-on-Robinhood-Chain option from a list of x402 payment options. */
export function pickUsdgOption(accepts) {
  const onRobinhood = (n) => { const s = String(n || "").toLowerCase(); return s === "eip155:4663" || s === "4663" || s.includes("robinhood"); };
  return (accepts || []).find((a) => a && a.scheme === "exact" && onRobinhood(a.network) && String(a.asset || "").toLowerCase() === USDG);
}

export function createHarness(opts) {
  const {
    key, pouch, rpc = ROBINHOOD.rpcUrls.default.http[0], rules = HARNESS_RULES,
    allowHosts = [], allowAnyHost = false, maxPerCall, float, onReceipt,
    publicClient: pc, walletClient: wc,
  } = opts || {};
  if (!key && !wc) throw new Error("createHarness: pass the agent key");
  if (pouch === undefined || pouch === null) throw new Error("createHarness: pass the pouch id");
  const account = wc?.account || privateKeyToAccount(key);
  const chain = { ...ROBINHOOD, rpcUrls: { default: { http: [rpc] } } };
  const pub = pc || createPublicClient({ chain, transport: http(rpc) });
  const wallet = wc || createWalletClient({ account, chain, transport: http(rpc) });
  const pouchId = BigInt(pouch);
  const receipts = [];
  const note = (r) => { const x = { at: new Date().toISOString(), ...r }; receipts.push(x); onReceipt?.(x); return x; };

  async function status() {
    const [p, left] = await pub.readContract({ address: rules, abi: HARNESS_ABI, functionName: "pouch", args: [pouchId] });
    const floatBal = await pub.readContract({ address: USDG, abi: ERC20, functionName: "balanceOf", args: [account.address] });
    const selfPayee = await pub.readContract({ address: rules, abi: HARNESS_ABI, functionName: "isPayee", args: [pouchId, account.address] });
    return {
      pouch: pouchId, agent: account.address, owner: p.owner, isAgent: p.agent.toLowerCase() === account.address.toLowerCase(),
      paused: p.paused, daily: p.daily, perPay: p.perPay, askAbove: p.askAbove, leftToday: left, float: floatBal, floatEnabled: selfPayee,
      text: `pouch #${pouchId} · ${p.paused ? "PAUSED" : "active"} · ${show(left)} of ${show(p.daily)} USDG left today · per payment ${show(p.perPay)} · asks above ${show(p.askAbove)} · float ${show(floatBal)} USDG${selfPayee ? "" : " (float off)"}`,
    };
  }

  async function write(functionName, args, label) {
    let request;
    try { ({ request } = await pub.simulateContract({ account, address: rules, abi: HARNESS_ABI, functionName, args })); }
    catch (e) { const rule = ruleName(e); throw new HarnessRefused(rule, `${label}: refused by the rules (${rule}). Nothing was signed.`); }
    const hash = await wallet.writeContract(request);
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${label}: transaction failed on chain ${hash}`);
    return hash;
  }

  /** Pay an allowed payee now, straight from the owner's wallet. At or below the ask line. */
  async function pay(to, amount, memo) {
    if (!isAddress(to)) throw new Error("pay: not an address");
    const a = usdg(amount);
    const tx = await write("pay", [pouchId, getAddress(to), a, memo32(memo)], `pay ${show(a)} USDG`);
    return note({ kind: "pay", to: getAddress(to), amount: show(a), memo: memo || "", tx });
  }

  /** Ask the owner for a payment above the ask line. It waits in their queue. */
  async function request(to, amount, memo) {
    if (!isAddress(to)) throw new Error("request: not an address");
    const a = usdg(amount);
    const tx = await write("request", [pouchId, getAddress(to), a, memo32(memo)], `request ${show(a)} USDG`);
    return note({ kind: "request", to: getAddress(to), amount: show(a), memo: memo || "", tx });
  }

  /** Make sure the agent's float holds at least `need`. Refills from the pouch, inside its rules. */
  async function ensureFloat(need) {
    const s = await status();
    if (s.float >= need) return null;
    if (!s.floatEnabled) throw new HarnessRefused("FloatOff", `float is ${show(s.float)} USDG and the pouch does not list the agent as its own payee. Turn on pay-per-call in the app.`);
    const cap = [s.perPay, s.askAbove, s.leftToday].reduce((m, x) => (x < m ? x : m));
    const target = float !== undefined ? usdg(float) : cap;
    let want = target > s.float ? target - s.float : 0n;
    if (want < need - s.float) want = need - s.float;
    if (want > cap) want = cap;
    if (s.float + want < need) throw new HarnessRefused("FloatTooSmall", `need ${show(need)} USDG; the float holds ${show(s.float)} and the pouch can add at most ${show(cap)} right now.`);
    const tx = await write("pay", [pouchId, account.address, want, memo32("float")], `refill float ${show(want)} USDG`);
    return note({ kind: "refill", to: account.address, amount: show(want), memo: "float", tx });
  }

  /** fetch() that pays x402 (USDG on Robinhood Chain) from the agent's float, inside your limits. */
  async function hfetch(url, init = {}) {
    const res = await fetch(url, init);
    if (res.status !== 402) return res;
    const host = new URL(url).hostname;
    if (!allowAnyHost && !allowHosts.includes(host)) throw new HarnessRefused("HostNotAllowed", `${host} asked for payment but is not in allowHosts. Nothing was paid.`);
    const req = await readPaymentRequired(res);
    if (!req) throw new HarnessRefused("NoTerms", `${host} returned 402 without x402 payment terms.`);
    const opt = pickUsdgOption(req.accepts);
    if (!opt) throw new HarnessRefused("NoUsdgOption", `${host} does not accept USDG on Robinhood Chain.`);
    const price = BigInt(opt.amount ?? opt.maxAmountRequired);
    if (maxPerCall !== undefined && price > usdg(maxPerCall)) throw new HarnessRefused("OverMaxPerCall", `${host} asks ${show(price)} USDG, above maxPerCall ${maxPerCall}. Nothing was paid.`);
    if (!isAddress(opt.payTo)) throw new HarnessRefused("NoTerms", "payTo is not an address.");

    await ensureFloat(price);
    const now = Math.floor(Date.now() / 1000);
    const authorization = {
      from: account.address, to: getAddress(opt.payTo), value: price,
      validAfter: BigInt(now - 60), validBefore: BigInt(now + Number(opt.maxTimeoutSeconds || 300)), nonce: randomNonce(),
    };
    const signature = await account.signTypedData({
      domain: { name: opt.extra?.name || USDG_DOMAIN.name, version: opt.extra?.version || USDG_DOMAIN.version, chainId: ROBINHOOD.id, verifyingContract: USDG },
      types: AUTH_TYPES, primaryType: "TransferWithAuthorization", message: authorization,
    });
    const payload = { signature, authorization: { ...authorization, value: String(authorization.value), validAfter: String(authorization.validAfter), validBefore: String(authorization.validBefore) } };
    const headers = new Headers(init.headers || {});
    if (req.version >= 2) headers.set("PAYMENT-SIGNATURE", b64({ x402Version: 2, resource: req.resource, accepted: opt, payload }));
    else headers.set("X-PAYMENT", b64({ x402Version: 1, scheme: opt.scheme, network: opt.network, payload }));

    const paid = await fetch(url, { ...init, headers });
    let settlement = null;
    const sh = paid.headers.get("payment-response") || paid.headers.get("x-payment-response");
    if (sh) { try { settlement = unb64(sh); } catch { /* ignore */ } }
    note({ kind: "x402", host, to: getAddress(opt.payTo), amount: show(price), status: paid.status, tx: settlement?.transaction || null });
    return paid;
  }

  return { address: account.address, pouch: pouchId, status, pay, request, ensureFloat, fetch: hfetch, receipts };
}
