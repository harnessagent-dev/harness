# Harness GPU Market

Live GPU rental prices from Vast.ai, RunPod and Akash on one table, per GPU-hour, and an agent that picks a GPU for your model. Page: [harnessagent.tech/gpu-market](https://harnessagent.tech/gpu-market/).

Harness rents no GPUs, takes no fee and has no referral links. You rent on the provider's own site.

## Where the prices come from

| provider | source | what a row is |
|---|---|---|
| Vast.ai | public offers API, verified hosts, on-demand | a live marketplace offer (one or more GPUs on one machine), with reliability |
| RunPod | public `gpuTypes` GraphQL | catalog price per GPU type and tier; flat $0.50 placeholders on tiers a GPU doesn't have are skipped |
| Akash | console API `gpu-prices` | the network median for that GPU, with how many are free |

Vultr was tried and left out: its public API refuses requests from Cloudflare Workers, where the gateway runs. No API keys are used. The index is read by the gateway, cached for 5 minutes, sorted cheapest first. Prices are before storage, bandwidth and setup fees.

## Free endpoint

```
GET https://harness-ai.team-541.workers.dev/v1/gpu?gpu=4090&min_vram_gb=24&max_price=0.5&provider=Vast.ai&limit=100
```

All filters are optional. The answer:

```json
{ "read_utc": "…", "cache_seconds": 300, "sources": { "Vast.ai": { "ok": true, "rows": 64 }, … }, "count": 3,
  "rows": [ { "gpu": "RTX 4090", "vram_gb": 24, "gpus": 1, "provider": "Vast.ai", "kind": "marketplace", "region": "…",
              "reliability": 99.4, "price_gpu_hr": 0.31, "price_total_hr": 0.31, "link": "https://…" } ], "note": "…" }
```

## The GPU agent

On the page, a person writes what they want to run and their budget, in any language. The question and a short list of live offers (the cheapest per GPU, GPU count and provider, about 110 rows, each with an id) are sent end-to-end encrypted to an open model in an Intel TDX enclave, the same way [Chat](chat.md) works, and the enclave's signed receipt is checked in the page.

What keeps it honest:

- The model answers with offer ids. The page shows the GPU, price and link from the live table for each id, never prices from the model's text.
- Ids that are not in the list, and picks with less total VRAM than the model itself says is needed, are removed in code.
- Under the picks, code computes the cheapest single GPU and the cheapest offer overall that fit, so a reader can see when the model's first pick is not the cheapest.

It uses the visitor's chat key: a few free questions a day, then the same credit as Chat. The logic is in [`gpu/agent.cjs`](../gpu/agent.cjs) (served to the page as `/gpu-agent.js`, same file) and tested in `test/gpu-agent.mjs`.

## For agents

Two paid [Tools](tools.md) read the same index, charged from Harness credit only when they return a result. HARNESS holders pay less.

| tool | price (USDG) | args | returns |
|---|---|---|---|
| `gpu-prices` | 0.001 | `gpu`, `min_vram_gb`, `max_price`, `provider`, `limit` | the cheapest matching offers |
| `gpu-fit` | 0.002 | `params_b`, `precision` (fp16, bf16, fp8, int8, int4) | `vram_needed_gb`, `cheapest_single_gpu[]`, `cheapest_multi_gpu[]` (up to 8 GPUs) |

```js
await ai.run("gpu-fit", { params_b: 70, precision: "int4" });
```

From Claude or Cursor, through the MCP server: `harness_tool_run` with `name: "gpu-fit"`.

## Limits, plainly

- The VRAM estimate is a rough guide for inference (weights x 1.2). Long contexts and big batches need more.
- Splitting a model across GPUs needs software that supports it.
- An agent can't pay a GPU provider from a Harness pouch: providers bill on their own sites.
