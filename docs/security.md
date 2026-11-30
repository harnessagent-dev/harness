# Security and limits

**HarnessRules has not had an external audit.** Until it does, every pouch is capped at 100 USDG per day by an immutable setting in the contract. Start small.

## What it protects

- **The owner's funds stay in the owner's wallet.** The contract never holds USDG. It only calls `transferFrom(owner, payee, amount)` at the moment a payment passes every rule. The test suite checks the contract balance stays zero.
- **The agent cannot widen its own limits.** Only the pouch owner can change rules, payees or the agent key, pause, approve or drop. Calls from anyone else revert with `NotOwner`.
- **Every limit is checked on chain.** Payee list, per-payment cap, daily budget, ask line and pause are enforced by the contract, not by the app.
- **No admin.** There is no owner of the contract, no pause switch for everyone, no fee and no upgrade path. Nobody can change the rules of your pouch except you.

## What it does not protect

- **The approval is shared.** USDG approvals are per spender, so one approval from your wallet to HarnessRules covers all of your pouches. Each pouch still has its own daily cap, so the most that can move in a day is the smaller of your approval and the sum of your pouches' daily budgets. Approve only what you mean to spend.
- **A leaked agent key can spend inside the rules.** Whoever holds it can pay your allowed payees up to today's budget. Pause or revoke as soon as you notice.
- **Pay-per-call puts a float with the agent.** x402 payments are signed by the payer, so in that mode the agent holds a small amount of USDG. A leaked key can spend that float anywhere, plus refills inside the pouch rules until you pause or revoke. Host and price limits for x402 are enforced by the SDK, not by the contract. Keep the float small. See [x402.md](x402.md).
- **Payees are trusted by you.** Harness checks the address is on your list. It cannot tell whether the service at that address delivered.
- **The UTC day boundary.** Budgets reset at 00:00 UTC, so in the minutes around midnight an agent can spend one day's budget just before and the next day's just after.
- **Requests keep the day they were made.** A request reserves budget on the day it is queued. If you approve it on a later day, it is paid without counting against the new day. `drop` only returns budget on the same day.
- **Removing a payee blocks its queued requests.** `approve` checks the payee is still allowed, so drop those requests or add the payee back.
- **Pausing does not revoke the approval.** To cut off every pouch at once, set the USDG approval for HarnessRules to 0.
- **No fixes in place.** The contract is immutable. A bug would mean a new deployment and moving pouches to it.

## Checks you can run

```bash
npm install
npm run verify   # the code at the address is exactly contracts/HarnessRules.sol
npm test         # 72 checks against real USDG in a simulation
```

The source is also verified on [Sourcify](https://repo.sourcify.dev/4663/0x177929C0f8F5a598B3900f92687E88500C887498).

## Reporting a problem

See [SECURITY.md](../SECURITY.md).
