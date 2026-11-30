# Harness MCP server

Give Claude, Cursor or any MCP client a budget instead of a wallet. The server runs on your machine over stdio and exposes these tools:

| tool | what it does |
|---|---|
| `harness_status` | the pouch's rules, what is left today, paused or not, the pay-per-call float |
| `harness_pay` | pay an allowed payee now, at or below the ask line |
| `harness_request` | ask the owner to approve a larger payment |
| `harness_fetch` | fetch a URL and pay its x402 price from the float, if the host and price are allowed |
| `harness_receipts` | recent payments and requests of the pouch, read from Robinhood Chain |
| `harness_ask` | ask an AI model privately: end-to-end encrypted to a TEE, with a verified receipt |
| `harness_ai_topup` | buy private AI credit with a pouch payment to the gateway |
| `harness_ai_credit` | private AI credit left |

Every payment is simulated first. When a rule says no, the tool returns the rule's name and nothing is signed.

## Set it up

1. Open a pouch at [harnessagent.tech/app.html](https://harnessagent.tech/app.html) and save the agent key it makes. Send the agent a little ETH for gas.
2. Add the server to your MCP client. For Claude Desktop or Cursor:

```json
{
  "mcpServers": {
    "harness": {
      "command": "npx",
      "args": ["-y", "github:harnessagent-dev/harness", "mcp"],
      "env": {
        "HARNESS_AGENT_KEY": "0x… the agent key, not your wallet key",
        "HARNESS_POUCH": "3",
        "HARNESS_ALLOW_HOSTS": "api.example.com",
        "HARNESS_MAX_PER_CALL": "0.05"
      }
    }
  }
}
```

The key is read from the environment and never appears in the chat or in tool results. Use the agent key from the pouch, never your own wallet's key.

| variable | meaning |
|---|---|
| `HARNESS_AGENT_KEY` | the pouch's agent key (required) |
| `HARNESS_POUCH` | the pouch id (required) |
| `HARNESS_ALLOW_HOSTS` | hosts `harness_fetch` may pay, comma separated |
| `HARNESS_MAX_PER_CALL` | most `harness_fetch` pays for one call, in USDG (default 0.10) |
| `HARNESS_FLOAT` | float to refill up to, in USDG (default: the pouch's cap per payment) |
| `HARNESS_RPC` | Robinhood Chain RPC (default: the public one) |
| `HARNESS_AI_GATEWAY` | private AI gateway, for `harness_ask` (see [private-ai.md](private-ai.md)) |
| `HARNESS_AI_TOKEN` | the agent's private AI token, from `harness token` |

## From the terminal

```bash
HARNESS_AGENT_KEY=0x… HARNESS_POUCH=3 npx -y github:harnessagent-dev/harness status
```

## Tested

`npm run test:mcp` starts the server and talks to it like a client: handshake, tool list, a live status read of pouch #0, a refused payment, a plain fetch, and receipts read from chain.
