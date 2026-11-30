# HarnessRules contract reference

Solidity 0.8.26, viaIR, optimizer 10000 runs, EVM cancun. Source: [`contracts/HarnessRules.sol`](../contracts/HarnessRules.sol).

Deployed on Robinhood Chain at `0x177929C0f8F5a598B3900f92687E88500C887498` with
`token = USDG (0x5fc5360d0400a0fd4f2af552add042d716f1d168)` and `maxDaily = 100000000` (100 USDG, 6 decimals).

## Owner functions

| function | what it does |
|---|---|
| `open(address agent, uint96 daily, uint96 perPay, uint96 askAbove, address[] payees) → uint256 id` | Creates a pouch owned by the caller. |
| `setRules(uint256 id, uint96 daily, uint96 perPay, uint96 askAbove)` | Changes the three limits. |
| `setPayee(uint256 id, address payee, bool allowed)` | Adds or removes one payee. |
| `setAgent(uint256 id, address agent)` | Replaces the agent key. `address(0)` revokes it. |
| `setPaused(uint256 id, bool paused)` | Stops or resumes all payments and approvals. |
| `approve(uint256 requestId)` | Sends a queued request. |
| `drop(uint256 requestId)` | Cancels a queued request. Returns its budget if it is still the same UTC day. |

Rules must satisfy `0 < daily ≤ maxDaily`, `0 < perPay ≤ daily`, `askAbove ≤ perPay`, otherwise `BadRules`. `askAbove = 0` means every payment needs the owner.

## Agent functions

| function | what it does |
|---|---|
| `pay(uint256 id, address to, uint96 amount, bytes32 memo)` | Pays now if every rule passes and `amount ≤ askAbove`. |
| `request(uint256 id, address to, uint96 amount, bytes32 memo) → uint256 requestId` | Queues a payment for the owner and reserves the budget. |

## Views

| function | returns |
|---|---|
| `pouch(uint256 id)` | `(Pouch, uint96 leftToday)` |
| `requestOf(uint256 requestId)` | `Request {pouchId, to, amount, day, open}` |
| `isPayee(uint256 id, address payee)` | `bool` |
| `pouchCount()`, `requestCount()` | `uint256` |
| `token()`, `maxDaily()` | the two constructor settings |

`Pouch` is `{owner, agent, daily, perPay, askAbove, spentToday, day, paused}`. `spentToday` includes queued requests until they are approved or dropped.

## Events

| event | when |
|---|---|
| `Opened(id, owner, agent)` | a pouch is created |
| `RulesSet(id, daily, perPay, askAbove)` | on open and on every rule change |
| `PayeeSet(id, payee, allowed)` | on open and on every payee change |
| `AgentSet(id, agent)` | the key is replaced or revoked |
| `Paused(id, paused)` | pause or unpause |
| `Paid(id, to, amount, requestId, memo)` | money moved. `requestId` is `type(uint256).max` for a direct `pay` |
| `Requested(id, requestId, to, amount, memo)` | a request is queued |
| `Dropped(id, requestId)` | a request is cancelled |

## Errors

| error | meaning |
|---|---|
| `NotOwner` | caller is not the pouch owner |
| `NotAgent` | caller is not the pouch's agent key, or the key was revoked |
| `PouchPaused` | the pouch is paused |
| `NotPayee` | the payee is not on the list |
| `ZeroAmount` | amount is 0 |
| `OverPerPayment` | amount is above `perPay` |
| `OverDaily` | amount does not fit in what is left today |
| `AboveApprovalLine` | amount is above `askAbove`; use `request` |
| `BadRules` | the limits break the rules above |
| `NotOpen` | the request was already approved or dropped |
| `TransferFailed` | USDG refused the transfer: the owner's approval or balance is too low |
