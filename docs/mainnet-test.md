# Mainnet test · 30 Nov 2026

The first pouch on the live contract, run with real USDG on Robinhood Chain. Every row below is an event emitted by HarnessRules at `0x177929C0f8F5a598B3900f92687E88500C887498`; follow the link to see it on the explorer.

Setup: the owner approved HarnessRules for exactly 2 USDG, opened pouch #0 with 2 USDG a day, 1 per payment and an ask line of 0.5, allowed one payee, and sent the agent key 0.0002 ETH for gas. The agent then paid from the app's *Try it as the agent* panel, with the key loaded only in that browser tab.

## What happened on chain

| time | event | what it means | tx |
|---|---|---|---|
| 13:23:13 UTC | `Opened` | owner `0x909b…1F92` opens pouch #0 for agent `0x45A5…778d` | [`0xb2ae3dd2…`](https://robinhoodchain.blockscout.com/tx/0xb2ae3dd208939c9e5cfa0c5a84232dfbf32adc1be7e606f4e0e8c31b10c5a7e8) |
| 13:23:13 UTC | `RulesSet` | rules: 2 USDG a day, 1 per payment, ask above 0.5 | [`0xb2ae3dd2…`](https://robinhoodchain.blockscout.com/tx/0xb2ae3dd208939c9e5cfa0c5a84232dfbf32adc1be7e606f4e0e8c31b10c5a7e8) |
| 13:23:13 UTC | `PayeeSet` | payee `0x9961…573B` allowed | [`0xb2ae3dd2…`](https://robinhoodchain.blockscout.com/tx/0xb2ae3dd208939c9e5cfa0c5a84232dfbf32adc1be7e606f4e0e8c31b10c5a7e8) |
| 13:29:27 UTC | `Paid` | **0.3 USDG paid** to `0x9961…573B` by the agent | [`0x7b547ccf…`](https://robinhoodchain.blockscout.com/tx/0x7b547ccf3e1e27c676b79c9c5db8c385c159c263dccb15ae58b820c4d6b7e527) |
| 13:29:33 UTC | `Paid` | **0.3 USDG paid** to `0x9961…573B` by the agent | [`0x8d51e715…`](https://robinhoodchain.blockscout.com/tx/0x8d51e715b6017288ad7fde7f1d921b1f39c1f787e6fc521199b41bee05aaf104) |
| 13:32:39 UTC | `Requested` | agent requests **0.8 USDG** (above the ask line): queued as request #0, budget reserved | [`0x8ec9d9d1…`](https://robinhoodchain.blockscout.com/tx/0x8ec9d9d1697725f3efe0778ca442c56e09ffc8e2191ef222684a546a7eaa5ecc) |
| 13:35:26 UTC | `Paid` | **0.8 USDG paid** to `0x9961…573B` when the owner approved request #0 | [`0xaac69800…`](https://robinhoodchain.blockscout.com/tx/0xaac69800ddad1dea73a752d9d31637b074235e8e9a0765c4f6191a37d947f5c7) |
| 13:36:12 UTC | `Paused` | owner pauses the pouch | [`0xd35632a3…`](https://robinhoodchain.blockscout.com/tx/0xd35632a35c4e99160859c9943c91fff1e9e7cd855b99ec3e3b6074a3fb7f456f) |

The agent's 0.3 USDG payment went out twice because the Pay button was pressed twice; both payments were inside the rules, and the app now locks its buttons while a transaction is running.

## What the rules refused

These never reached the chain. The agent simulated each one first, the contract refused it, and nothing was signed:

| attempt | refused with |
|---|---|
| pay 2 USDG (cap per payment is 1) | `OverPerPayment` |
| pay 0.8 USDG (ask line is 0.5) | `AboveApprovalLine` |
| pay 0.3 USDG to an address not on the list | `NotPayee` |
| pay 0.1 USDG while the pouch was paused | `PouchPaused` |

## Balances after the test

| | before | after |
|---|---|---|
| owner wallet | 2.151591 USDG | 0.751591 USDG |
| payee | 0 USDG | 1.4 USDG |
| HarnessRules | 0 USDG | 0 USDG |
| owner's approval to HarnessRules | 2 USDG | 0.6 USDG |
| pouch #0 used today | 0 of 2 | 1.4 of 2 |

The owner lost exactly what the payee received: 0.3 + 0.3 + 0.8 = 1.4 USDG. The contract held nothing at any point.
