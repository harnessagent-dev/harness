// Harness GPU agent: the part that does not need a browser.
// The model only picks offer ids from a list built from the live index; prices shown come from the index, never from its text.
(function (root) {
  const money = (v) => "$" + (v < 1 ? v.toFixed(3) : v.toFixed(2));

  // A short list of live offers the model may choose from: the cheapest per GPU and GPU count, plus the cheapest
  // per provider for single GPUs, so every VRAM size and every provider is in it, not only the cheapest end.
  function candidates(rows, max = 110) {
    const pick = (keyOf) => { const m = new Map(); for (const r of rows) { if (!(r.price_gpu_hr > 0) || !r.gpu) continue; const k = keyOf(r); if (!m.has(k) || m.get(k).price_gpu_hr > r.price_gpu_hr) m.set(k, r); } return [...m.values()]; };
    const out = new Map();
    for (const r of pick((r) => `${r.gpu}|${r.gpus || 1}`)) out.set(r, 1);
    for (const r of pick((r) => `${r.gpu}|${r.gpus || 1}|${r.provider}`).filter((r) => (r.gpus || 1) === 1)) out.set(r, 1);
    let list = [...out.keys()];
    if (list.length > max) list = list.sort((a, b) => ((a.gpus || 1) - (b.gpus || 1)) || a.price_gpu_hr - b.price_gpu_hr).slice(0, max);
    return list.sort((a, b) => (a.vram_gb || 0) - (b.vram_gb || 0) || a.price_gpu_hr - b.price_gpu_hr).map((r, i) => ({ id: "g" + (i + 1), row: r }));
  }
  const totalVram = (r) => (r.vram_gb || 0) * (r.gpus || 1);

  const line = ({ id, row: r }) => [id, r.gpu, r.vram_gb ? r.vram_gb + " GB each" : "VRAM unknown", (r.gpus || 1) + " GPU" + ((r.gpus || 1) > 1 ? "s" : ""), r.provider + " " + (r.kind || ""),
    money(r.price_gpu_hr) + "/GPU-hr", "total " + money(r.price_total_hr || r.price_gpu_hr * (r.gpus || 1)) + "/hr", r.reliability != null ? r.reliability + "% reliable" : ""].filter(Boolean).join(" | ");

  const SYSTEM = `You are the Harness GPU agent. You help a person choose a GPU to rent for their work.
You get a list of live rental offers, each with an id like g12. Rules:
- Pick only from the list, by id. Never name a GPU or a price that is not in the list.
- Never pick an offer whose total VRAM (VRAM each x GPU count) is below what you estimate is needed.
- Estimate the VRAM needed. Inference: params in billions x bytes per param (fp16/bf16 2, fp8/int8 1, int4 0.5) x 1.2. LoRA fine-tuning in fp16: params x 2 x 1.5. QLoRA: params x 0.5 x 2 + 4. Full fine-tuning: params x 16. Image models like SDXL need about 12 GB, Flux about 24 GB.
- A multi-GPU offer gives VRAM per GPU x GPU count, but the model must support splitting; prefer one GPU when the price is close.
- Respect the person's budget and preferences. If something important is missing, assume a common case and say what you assumed.
- Answer in the same language the person writes in.
Reply with JSON only, no markdown, in this shape:
{"vram_gb": number or null, "summary": "two or three plain sentences", "picks": [{"id": "g12", "why": "one short reason"}], "assumptions": "one short sentence"}
Give up to 3 picks, best first. If nothing in the list fits, give "picks": [] and say why in the summary.`;

  function messages(question, cands, history = []) {
    return [
      { role: "system", content: SYSTEM },
      ...history.slice(-4),
      { role: "user", content: `Live offers (USD, read from the providers just now):\n${cands.map(line).join("\n")}\n\nMy question: ${question}` },
    ];
  }

  // Read the model's JSON and keep only picks that are in the list.
  function parse(text, cands) {
    const s = String(text || "");
    const a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a < 0 || b <= a) return null;
    let j;
    try { j = JSON.parse(s.slice(a, b + 1)); } catch { return null; }
    const byId = new Map(cands.map((c) => [c.id, c.row]));
    const seen = new Set();
    const vram = Number(j.vram_gb), need = vram > 0 && vram < 10000 ? vram : null;
    const picks = (Array.isArray(j.picks) ? j.picks : []).filter((p) => p && byId.has(String(p.id)) && !seen.has(p.id) && seen.add(p.id))
      .filter((p) => !need || !byId.get(String(p.id)).vram_gb || totalVram(byId.get(String(p.id))) >= need * 0.98).slice(0, 3)
      .map((p) => ({ id: String(p.id), row: byId.get(String(p.id)), why: String(p.why || "").slice(0, 300) }));
    const dropped = (Array.isArray(j.picks) ? j.picks.length : 0) - picks.length;
    return { vram_gb: need, summary: String(j.summary || "").slice(0, 1200), assumptions: String(j.assumptions || "").slice(0, 400), picks, dropped: Math.max(0, dropped) };
  }

  const api = { candidates, messages, parse, line, totalVram, SYSTEM };
  root.GA = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
