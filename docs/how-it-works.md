# How Harness works

## The problem

An agent that can pay for things needs a key that can move money. Handing it your wallet key means every bug, prompt injection or leaked log can empty the wallet. Harness gives the agent its own key and puts a contract between that key and your money.

## The pieces

**Owner.** Your wallet. It holds the USDG and is the only address that can change anything about a pouch.

**Agent key.** A fresh key for the agent, made in the browser or anywhere else. It holds a little ETH for gas and never holds USDG.

**Pouch.** A set of rules that ties one agent key to one owner:

| rule | meaning |
|---|---|
| `daily` | most the agent can spend per UTC day |
| `perPay` | most a single payment can be |
| `askAbove` | payments above this wait for the owner |
| payees | the only addresses the agent may pay |
| `paused` | when on, nothing goes out |

**HarnessRules.** One contract on Robinhood Chain that stores every pouch and checks every payment. It has no owner of its own, no fee and no upgrade path.

## Setting up a pouch

1. The owner approves HarnessRules to spend an exact amount of USDG, for example one day's budget. This approval is the most the contract can ever pull.
2. The owner calls `open(agent, daily, perPay, askAbove, payees)`.
3. The owner sends the agent key a little ETH for gas.

The app at https://harnessagent.tech/app.html does all three, simulating each transaction before the wallet is asked to sign.

## When the agent pays

The agent calls `pay(pouchId, payee, amount, memo)`. HarnessRules checks, in order: the pouch is not paused, the payee is on the list, the amount is not zero, it is within `perPay`, it fits in what is left of today, and it is at or below `askAbove`. If any check fails, the call reverts with that rule's name and nothing moves. If all pass, the contract calls `USDG.transferFrom(owner, payee, amount)` and emits `Paid`.

## When the agent needs more

For an amount above `askAbove`, the agent calls `request(...)`. The same checks run except the ask line. The amount is counted against today's budget straight away, so the agent cannot queue more than the day allows, and a `Requested` event is emitted. The owner then:

- `approve(requestId)`: the payment goes out, as long as the pouch is not paused and the payee is still allowed;
- `drop(requestId)`: nothing goes out, and if it is still the same UTC day the reserved budget comes back.

## Stopping an agent

From fastest to strongest:

1. `setPaused(id, true)`: every payment and approval is refused until unpaused.
2. `setAgent(id, address(0))`: the key is revoked. `setAgent(id, newKey)` replaces it.
3. Set the USDG approval for HarnessRules to 0 in your wallet: nothing can be pulled from any of your pouches.

## The day

Budgets reset at 00:00 UTC (`block.timestamp / 1 days`). The reset happens lazily on the first payment of a new day.
