// The official OpenAI client, pointed at the Harness gateway with harnessFetch(): messages encrypted on this
// machine, answers decrypted here, receipts checked. The gateway Worker runs locally against the real enclave.
import http from "node:http";
import OpenAI from "openai";
import worker from "../gateway/worker.js";
import { harnessFetch } from "../sdk/openai.mjs";
import { newToken } from "../sdk/private.mjs";

let pass = 0, fail = 0;
const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };
const kv = new Map(), seen = [];
const env = { PHALA_KEY: process.env.PHALA_KEY || "injected-by-proxy", PAYEE: "0x000000000000000000000000000000000000a1a1", MARKUP: "1.2",
  CREDITS: { get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => kv.set(k, v) } };
const server = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  if (req.url.endsWith("/chat/completions")) seen.push(body.toString());
  const r = await worker.fetch(new Request("http://gw" + req.url, { method: req.method, headers: { ...req.headers, "cf-connecting-ip": "192.0.2.1" }, body }), env);
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
const token = newToken();
const client = new OpenAI({ baseURL, apiKey: token, fetch: harnessFetch(), maxRetries: 0 });

console.log("· OpenAI client with harnessFetch");
const models = await client.models.list();
ok("models.list passes through", models.data.length > 5, `${models.data.length} models`);
const r = await client.chat.completions.create({ model: "z-ai/glm-5.3-flash", max_tokens: 400, reasoning: { effort: "low" }, messages: [{ role: "system", content: "Answer in one word." }, { role: "user", content: "Say the word: harness" }] });
ok("chat.completions.create returns the decrypted answer", /harness/i.test(r.choices[0].message.content || ""), JSON.stringify(r.choices[0].message.content));
ok("every receipt check passes", r.harness.verified === true, JSON.stringify(r.harness.checks));
ok("usage and trial info come back", r.usage.total_tokens > 0 && r.harness.trialLeft === 2);
const wire = JSON.parse(seen.at(-1));
ok("the gateway received ciphertext for every message", wire.messages.every((m) => /^[0-9a-f]{120,}$/.test(m.content)) && !seen.at(-1).includes("harness"));
const e = await client.chat.completions.create({ model: "moonshotai/kimi-k3", max_tokens: 50, messages: [{ role: "user", content: "hi" }] }).then(() => null, (x) => x);
ok("gateway refusals surface as OpenAI API errors", e?.status === 402 && /credit/.test(e.message), e?.message?.slice(0, 80));
const s = await client.chat.completions.create({ model: "z-ai/glm-5.3-flash", max_tokens: 50, stream: true, messages: [{ role: "user", content: "hi" }] }).then(() => null, (x) => x);
ok("streaming is refused clearly, nothing sent", /streaming is not supported/.test(s?.message || "") && seen.length === 2);
const plain = new OpenAI({ baseURL, apiKey: token, maxRetries: 0 });
const pe = await plain.chat.completions.create({ model: "z-ai/glm-5.3-flash", max_tokens: 50, messages: [{ role: "user", content: "hi" }] }).then(() => null, (x) => x);
ok("a plain OpenAI client without harnessFetch is refused (no plaintext)", pe?.status === 400 && /E2EE/.test(pe.message));
server.close();
console.log(`\nHarness OpenAI · ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
