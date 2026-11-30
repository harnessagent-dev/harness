# Security policy

HarnessRules is early and has not had an external audit. Every pouch is capped at 100 USDG per day.

## Reporting

If you find a way to move funds outside a pouch's rules, or anything else that puts users at risk, email **team@harnessagent.tech** with:

- what you found and how to reproduce it (a simulation is ideal),
- the impact as you see it,
- how you would like to be credited.

Please do not open a public issue or post about it until we have replied and users have had a chance to protect themselves. We will reply within 72 hours.

## Scope

- `contracts/HarnessRules.sol` and the deployment at `0x177929C0f8F5a598B3900f92687E88500C887498` on Robinhood Chain
- the app at harnessagent.tech, where it builds, simulates or signs transactions
