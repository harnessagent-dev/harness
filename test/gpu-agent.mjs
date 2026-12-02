// GPU agent: the candidate list and the checks on the model's answer (no network).
import { createRequire } from "node:module";
const GA = createRequire(import.meta.url)("../gpu/agent.cjs");
let pass = 0, fail = 0; const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };
const R = (gpu, vram_gb, gpus, provider, price_gpu_hr, link = "https://x.test/") => ({ gpu, vram_gb, gpus, provider, kind: "k", price_gpu_hr, price_total_hr: price_gpu_hr * gpus, link });
const rows = [R("RTX 2060", 12, 4, "Vast.ai", 0.05), R("RTX 2060", 12, 4, "Vast.ai", 0.07), R("RTX 3080", 20, 2, "Vast.ai", 0.12), R("Q RTX 8000", 48, 1, "Vast.ai", 0.26),
  R("RTX A6000", 48, 1, "RunPod", 0.33), R("RTX A6000", 48, 1, "Akash", 0.4), R("H100", 80, 1, "RunPod", 2.1), R("Bad", 24, 1, "X", 0)];
const c = GA.candidates(rows);
ok("one candidate per GPU, count and provider, the cheapest", c.filter((x) => x.row.gpu === "RTX 2060").length === 1 && c.find((x) => x.row.gpu === "RTX 2060").row.price_gpu_hr === 0.05);
ok("both providers of a single GPU are kept", c.filter((x) => x.row.gpu === "RTX A6000").length === 2);
ok("big GPUs are in the list, not only the cheap end", c.some((x) => x.row.gpu === "H100"));
ok("rows without a price are left out", !c.some((x) => x.row.gpu === "Bad"));
const big = Array.from({ length: 400 }, (_, i) => R("G" + i, 8 + (i % 10) * 8, 1, "P" + (i % 3), 0.01 * (i + 1)));
ok("the list is capped", GA.candidates(big).length <= 110, `${GA.candidates(big).length} of 400`);
const id = (g, p) => c.find((x) => x.row.gpu === g && (!p || x.row.provider === p)).id;
const m = GA.messages("70B under $1", c);
ok("the prompt carries every candidate id and the question", c.every((x) => m.at(-1).content.includes(x.id + " | ")) && m.at(-1).content.endsWith("70B under $1") && m[0].role === "system");
const ans = JSON.stringify({ vram_gb: 42, summary: "s", assumptions: "int4", picks: [{ id: id("RTX A6000", "RunPod"), why: "fits" }, { id: id("RTX 3080"), why: "40 GB" }, { id: "g999", why: "made up" }, { id: id("Q RTX 8000"), why: "cheap" }] });
const p = GA.parse("Here you go:\n```json\n" + ans + "\n```", c);
ok("reads JSON wrapped in text or a code fence", p && p.vram_gb === 42);
ok("drops ids not in the list and picks with too little VRAM", p.picks.map((x) => x.row.gpu).join(",") === "RTX A6000,Q RTX 8000" && p.dropped === 2, p.picks.map((x) => x.row.gpu).join(", "));
ok("multi-GPU offers count total VRAM", GA.parse(JSON.stringify({ vram_gb: 42, picks: [{ id: id("RTX 2060") }] }), c).picks.length === 1);
ok("prices come from the table row", p.picks[0].row.price_gpu_hr === 0.33);
ok("not JSON gives null, so the page shows the text", GA.parse("I think a 4090", c) === null);
ok("a silly vram_gb is ignored", GA.parse(JSON.stringify({ vram_gb: "lots", picks: [{ id: id("H100") }] }), c).vram_gb === null);
console.log(`\nHarness GPU agent · ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
