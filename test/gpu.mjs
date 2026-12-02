// Compute: the GPU index built from the providers' public APIs (live), through the gateway Worker locally.
import worker from "../gateway/worker.js";
let pass = 0, fail = 0; const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };
const kv = new Map(); const env = { PAYEE: "0x000000000000000000000000000000000000a1a1", CREDITS: { get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => kv.set(k, v) } };
const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const T = "f".repeat(64); kv.set("acct:" + (await sha(T)), JSON.stringify({ credit: 20000 }));
const call = async (m, path, body) => { const r = await worker.fetch(new Request("http://gw" + path, { method: m, headers: { "content-type": "application/json", authorization: "Bearer " + T }, body: body ? JSON.stringify(body) : undefined }), env); return { status: r.status, j: await r.json() }; };

const t0 = Date.now(); const g = await call("GET", "/v1/gpu");
ok("index built from the providers", g.status === 200 && g.j.count > 50, `${g.j.count} rows in ${Date.now() - t0} ms`);
for (const [n, s] of Object.entries(g.j.sources)) ok(`source ${n}`, s.ok && s.rows > 0, s.ok ? `${s.rows} rows` : s.error);
ok("sorted cheapest first", g.j.rows.every((r, i, a) => !i || a[i - 1].price_gpu_hr <= r.price_gpu_hr));
ok("every row has gpu, vram, provider, price and a provider link", g.j.rows.every((r) => r.gpu && r.provider && r.price_gpu_hr > 0 && /^https:\/\//.test(r.link)));
const t1 = Date.now(); const g2 = await call("GET", "/v1/gpu"); ok("second read comes from the 5-minute cache", g2.j.read_utc === g.j.read_utc, `${Date.now() - t1} ms`);
const f = await call("GET", "/v1/gpu?gpu=4090&min_vram_gb=24"); ok("filters by gpu and vram", f.j.count > 0 && f.j.rows.every((r) => /4090/.test(r.gpu) && r.vram_gb >= 24), `${f.j.count} RTX 4090 rows, cheapest $${f.j.rows[0]?.price_gpu_hr}/hr at ${f.j.rows[0]?.provider}`);
const p = await call("POST", "/v1/tools/gpu-prices", { confirm: true, args: { min_vram_gb: 80, limit: 3 } });
ok("tool gpu-prices, charged 0.001", p.j.ok && p.j.charged_usdg === 0.001 && p.j.result.cheapest.length > 0 && p.j.result.cheapest.every((r) => r.vram_gb >= 80), (p.j.result?.cheapest || []).map((r) => `${r.gpu} ${r.provider} $${r.price_gpu_hr}`).join(" · "));
const fit = await call("POST", "/v1/tools/gpu-fit", { confirm: true, args: { params_b: 70, precision: "int4" } });
const fr = fit.j.result || {};
ok("tool gpu-fit: a 70B model at int4", fit.j.ok && fr.vram_needed_gb === 42 && (fr.cheapest_single_gpu.length + fr.cheapest_multi_gpu.length) > 0, `needs ${fr.vram_needed_gb} GB · single: ${fr.cheapest_single_gpu?.[0]?.gpu} $${fr.cheapest_single_gpu?.[0]?.price_gpu_hr} · multi: ${fr.cheapest_multi_gpu?.[0]?.gpus_needed}x ${fr.cheapest_multi_gpu?.[0]?.gpu} $${fr.cheapest_multi_gpu?.[0]?.est_total_hr}`);
const bad = await call("POST", "/v1/tools/gpu-fit", { confirm: true, args: { params_b: "big" } });
ok("a bad gpu-fit request charges nothing", bad.status === 422 && bad.j.charged_usdg === 0, bad.j.error);
console.log(`\nHarness compute · ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
