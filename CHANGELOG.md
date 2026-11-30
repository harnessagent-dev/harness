# Changelog

## 0.2.0 · 2026-12-01

Pay-per-call and MCP. Same contract, nothing redeployed.

- SDK (`sdk/harness.mjs`): `pay`, `request`, `status`, and `fetch` that pays x402 (v1 and v2, `exact`, USDG on Robinhood Chain) from a small float the pouch refills inside its rules. `allowHosts` and `maxPerCall` are enforced by the SDK.
- MCP server (`harness mcp`): `harness_status`, `harness_pay`, `harness_request`, `harness_fetch`, `harness_receipts`, configured from the environment.
- CLI: `harness status`.
- Tests: SDK end to end against real USDG and the deployed HarnessRules through `eth_simulateV1` (14 checks), MCP server spoken to as a client (7 checks).
- Docs: [x402](docs/x402.md), [MCP](docs/mcp.md).

## 0.1.0 · 2026-11-30

First release.

- HarnessRules deployed on Robinhood Chain at `0x177929C0f8F5a598B3900f92687E88500C887498` (block 126544172) and verified on Sourcify.
- Pouches: daily budget, cap per payment, payee list, ask line, pause, agent key replacement and revocation.
- Approval queue: `request`, `approve`, `drop`, with budget reserved while a request waits.
- Hard cap of 100 USDG per pouch per day until an external audit.
- Simulation suite: 72 checks against real USDG via `eth_simulateV1`.
- `verify-deployment` script that proves the deployed code matches this source.
- Example agent with simulate-before-sign.
- Mainnet test with real USDG, recorded in [docs/mainnet-test.md](docs/mainnet-test.md).
