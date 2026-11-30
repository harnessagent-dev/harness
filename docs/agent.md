# Agent guide

Your agent needs three things from the owner: its **key**, the **pouch id**, and the **payees** it may pay. It needs a little ETH on Robinhood Chain for gas. It never needs USDG.

## The two calls

```js
// at or below the ask line: paid now, or reverts with the rule that refused it
pay(pouchId, payee, amount, memo)

// above the ask line: waits for the owner
request(pouchId, payee, amount, memo)
```

`amount` is in USDG units with 6 decimals (`parseUnits("2.5", 6)`). `memo` is any 32 bytes, for example an invoice id; it is emitted in the event so the owner can see what a payment was for.

## Simulate first

Always simulate before you sign. If a rule refuses the payment, the simulation reverts with its name, and you have spent no gas. [`examples/agent.mjs`](../examples/agent.mjs) does this with viem:

```js
const { request } = await publicClient.simulateContract({ account: agent, address: HARNESS, abi, functionName: "pay", args });
const hash = await walletClient.writeContract(request);
```

## Handling refusals

| error | what the agent should do |
|---|---|
| `AboveApprovalLine` | call `request` instead and tell the user it is waiting |
| `OverDaily` | stop for today, or ask the owner to raise the budget |
| `OverPerPayment` | split only if the task genuinely allows it; otherwise ask |
| `NotPayee` | do not pay; ask the owner to add the payee |
| `PouchPaused`, `NotAgent` | stop; the owner has paused the pouch or revoked this key |
| `TransferFailed` | the owner's USDG approval or balance ran out; ask the owner |

## Keep the key out of prompts

Store the agent key as a secret in the agent's runtime, not in a prompt, a log or a chat. If it leaks, whoever has it can do exactly what the agent can and nothing more. The owner can pause the pouch or revoke the key in one transaction.

## Try it without code

The app has a **Try it as the agent** panel (tab 03). Load the key file there and press Pay or Request. The key stays in that browser tab and every payment is simulated before it is signed.
