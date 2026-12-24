// Compute per token (FLOPs), from model.compute written by tools/compact.py.
//
// Weights: 2 FLOPs per active weight (routed experts at top-k). Attention over the context: for each
// position a query reads, 2·H·dqk for the scores and 2·H·dv for the weighted values; how many positions
// it reads depends on the layer (full, sliding window, top-k of compressed entries, …). Sparse layers
// add their indexer (2·H·d per scored position); linear attention / SSM layers add a fixed state update.
//
// decode(n): FLOPs to generate one token with n tokens of context.
// prefill(N): FLOPs to process an N-token prompt (also returned per token). For CED (DeepSeek-V4.1) the
// decoder half only replays the last `window` tokens; its KV projections still see every token.
import { esc } from "./format.js?v=7b4a54531e";
import { t } from "./i18n.js?v=7b4a54531e";

// positions a query at position n reads, and the sum of that over positions 1..N
export function reads(r, n) {
  if (r.kind === "full") return n;
  if (r.kind === "window") return Math.min(n, r.w);
  if (r.kind === "topk") return Math.min(n / r.r, r.k);
  if (r.kind === "ratio") return n / r.r;
  return 0;
}
export function readsSum(r, N) {
  const tri = (x) => (x * (x + 1)) / 2;
  if (r.kind === "full") return tri(N);
  if (r.kind === "window") return N <= r.w ? tri(N) : tri(r.w) + (N - r.w) * r.w;
  if (r.kind === "topk") {                       // min(i / r, k): grows until i = k·r, then flat
    const knee = r.k * r.r;
    return N <= knee ? tri(N) / r.r : tri(knee) / r.r + (N - knee) * r.k;
  }
  if (r.kind === "ratio") return tri(N) / r.r;
  return 0;
}

// Attention FLOPs for one layer of this type: per token at context n (decode), or summed over a prompt.
function attn(a, n, prefill) {
  const out = { ctx: 0, idx: 0, state: 0 };
  if (!a) return out;
  if (a.state) { out.state = a.state * (prefill ? n : 1); return out; }
  if (!a.reads) return out;
  const dqk = prefill && a.dqk_pre ? a.dqk_pre : a.dqk, dv = prefill && a.dv_pre ? a.dv_pre : a.dv;
  const per = 2 * a.H * (dqk + dv) * (a.sub || 1);
  for (const r of a.reads) out.ctx += per * (prefill ? readsSum(r, n) : reads(r, n));
  if (a.idx) {
    const ir = { kind: "ratio", r: a.idx.r || 1 };
    out.idx = 2 * a.idx.H * a.idx.d * (prefill ? readsSum(ir, n) : reads(ir, n));
  }
  return out;
}

// One evaluation: totals by part, for the share bar. `cat(block)` maps a block id to a category.
export function flops(c, n, mode, cat) {
  const parts = {};
  const add = (k, v) => { if (v > 0) parts[k] = (parts[k] || 0) + v; };
  const prefill = mode === "prefill";
  const ced = prefill && c.ced;
  const inDec = (sid) => ced && c.sigs[sid].first >= ced.decoder[0];
  for (const [sid, s] of Object.entries(c.sigs)) {
    const dec = inDec(sid);
    const tokens = prefill ? (dec ? Math.min(n, ced.window) : n) : 1;
    for (const [b, p] of Object.entries(s.w)) {
      const seen = dec && ced.kv_blocks.includes(b) ? n : tokens;      // CED: KV projections see the whole prompt
      add(cat(b), 2 * p * seen * s.n);
    }
    let a;
    if (dec) {                                   // CED decoder: only the last tokens attend, each over the full context
      const one = attn(s.attn, n, false);
      a = { ctx: one.ctx * tokens, idx: one.idx * tokens, state: one.state * tokens };
    } else {
      a = attn(s.attn, n, prefill);
    }
    add("ctx", a.ctx * s.n);
    add("idx", a.idx * s.n);
    add("state", a.state * s.n);
  }
  add("head", 2 * c.head * (prefill ? n : 1));
  const total = Object.values(parts).reduce((x, y) => x + y, 0);
  const weights = total - (parts.ctx || 0) - (parts.idx || 0);
  const div = prefill ? n : 1;                   // prefill is shown per prompt token
  return { total, perToken: total / div, weights: weights / div, parts, n };
}

export const fmtFlops = (v) => {
  const u = [[1e15, "P"], [1e12, "T"], [1e9, "G"], [1e6, "M"], [1, ""]];
  const [d, s] = u.find(([d]) => v >= d) || u[u.length - 1];
  const x = v / d;
  return `${x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2)} ${s}FLOP`;
};
const tick = (v) => (v >= 1e15 ? `${v / 1e15}P` : v >= 1e12 ? `${v / 1e12}T` : v >= 1e9 ? `${v / 1e9}G` : v >= 1e6 ? `${v / 1e6}M` : String(v));
// axis labels: round numbers; the readout keeps enough precision that small lengths visibly change
const fmtCtx = (n) => (n >= 1048576 ? `${n / 1048576}M` : n >= 1024 ? `${Math.round(n / 1024)}K` : String(n));
// The picked length is snapped to what its label shows, so one label is always one length:
// exact tokens below 10K ("1,126"), whole K above ("37K", "1,280K").
const snapLen = (n) => (n < 10240 ? Math.round(n) : Math.round(n / 1024) * 1024);
const fmtLen = (n) => (n < 10240 ? Math.round(n).toLocaleString("en-US") : `${Math.round(n / 1024).toLocaleString("en-US")}K`);

// ------------------------------------------------------------------ panel section
// Returns HTML with a placeholder; call wireCompute(el, …) after it is in the document.
export function computeHtml() {
  return `<h3 id="compute-chart">${t("cmpt.title")}</h3><div class="cmpt" data-compute></div>`;
}

const COLORS = { ctx: "#d06bdc", idx: "var(--s-attention_aux)", state: "var(--s-linear)", head: "var(--s-head)" };

export function wireCompute(el, model, blocks, catName) {
  const box = el.querySelector("[data-compute]");
  const c = model.compute;
  if (!box || !c?.sigs) return;
  for (const [sid, s] of Object.entries(c.sigs)) s.first ??= model.structure.language.signatures[s.of || sid]?.first_layer ?? 0;
  const cat = (b) => (b === "moe" || b === "latent_moe" || b === "zc_moe" ? "moe" : blocks[b]?.category || "unknown");
  const label = (k) => (k === "ctx" ? t("cmpt.ctx") : k === "idx" ? t("cmpt.idx") : k === "state" ? t("cmpt.state")
    : k === "moe" ? t("pcat.moe_experts") : catName(k));
  const color = (k) => COLORS[k] || (k === "moe" ? "var(--s-ffn)" : `var(--s-${k})`);
  const maxN = Math.max(4096, c.context || 131072);
  const xs = [];
  for (let n = 1024; n <= maxN * 1.0001; n *= Math.SQRT2) xs.push(Math.round(n));
  let mode = "decode", at = Math.min(32768, maxN);

  const W = 360, H = 150, L = 46, R = 8, T = 8, B = 22;
  const draw = () => {
    const pts = xs.map((n) => flops(c, n, mode, cat));
    const ys = pts.flatMap((p) => [p.perToken, p.weights]).filter((v) => v > 0);
    const y0 = Math.min(...ys) / 1.3, y1 = Math.max(...ys) * 1.3;
    const X = (n) => L + (Math.log(n / xs[0]) / Math.log(xs[xs.length - 1] / xs[0])) * (W - L - R);
    const Y = (v) => T + (1 - Math.log(v / y0) / Math.log(y1 / y0)) * (H - T - B);
    const path = (f) => "M" + pts.map((p) => `${X(p.n).toFixed(1)},${Y(f(p)).toFixed(1)}`).join(" L");
    let s = `<svg class="cmpt-chart" viewBox="0 0 ${W} ${H}" width="100%">`;
    const ticks = [];                            // 1, 2, 3, 5 × 10^e inside the range; only powers of ten if many
    for (let e = Math.floor(Math.log10(y0)); e <= Math.ceil(Math.log10(y1)); e++) for (const m of [1, 2, 3, 5]) ticks.push(m * 10 ** e);
    let shown = ticks.filter((v) => v >= y0 && v <= y1);
    if (shown.length > 6) shown = shown.filter((v) => Math.log10(v) % 1 === 0);
    for (const v of shown) {
      s += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${L - 4}" y="${Y(v) + 3}" text-anchor="end">${tick(v)}</text>`;
    }
    for (const n of [1024, 8192, 65536, 524288].filter((n) => n <= maxN)) {
      s += `<line x1="${X(n)}" x2="${X(n)}" y1="${T}" y2="${H - B}" class="grid"/><text x="${X(n)}" y="${H - 6}" text-anchor="middle">${fmtCtx(n)}</text>`;
    }
    s += `<path d="${path((p) => p.weights)}" class="w"/><path d="${path((p) => p.perToken)}" class="tot"/>`;
    s += `<line class="at" x1="${X(at)}" x2="${X(at)}" y1="${T}" y2="${H - B}"/>`;
    s += `<rect class="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}"/></svg>`;

    const p = flops(c, at, mode, cat);
    const parts = Object.entries(p.parts).sort((a, b) => b[1] - a[1]);
    const tot = p.total || 1;
    const attnShare = ((p.parts.ctx || 0) + (p.parts.idx || 0)) / tot;
    let h = `<div class="seg cmpt-mode" role="radiogroup">${["decode", "prefill"].map((m) =>
      `<button type="button" data-mode="${m}" aria-checked="${m === mode}" role="radio">${t("cmpt." + m)}</button>`).join("")}</div>`;
    h += s;
    h += `<div class="cmpt-legend"><span><i class="tot"></i>${t("cmpt.total")}</span><span><i class="w"></i>${t("cmpt.weights_only")}</span></div>`;
    h += `<div class="cmpt-read">${t(mode === "decode" ? "cmpt.read_decode" : "cmpt.read_prefill", {
      n: fmtLen(at), v: fmtFlops(p.perToken), tot: fmtFlops(p.total), a: (attnShare * 100).toFixed(attnShare < 0.1 ? 1 : 0) })}</div>`;
    h += `<div class="bar">${parts.map(([k, v]) => `<span title="${esc(label(k))} ${fmtFlops(v / (mode === "prefill" ? at : 1))}" style="width:${(v / tot) * 100}%;background:${color(k)}"></span>`).join("")}</div>`;
    h += `<div class="barlegend">${parts.map(([k, v]) => `<span><i style="background:${color(k)}"></i>${esc(label(k))} ${((v / tot) * 100).toFixed(v / tot < 0.01 ? 1 : 0)}%</span>`).join("")}</div>`;
    h += `<p class="note">${t("cmpt.note")}${c.ced && mode === "prefill" ? " " + t("cmpt.note_ced", { w: c.ced.window }) : ""}</p>`;
    box.innerHTML = h;
    box.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => { mode = b.dataset.mode; draw(); }));
    const svg = box.querySelector("svg"), hit = svg.querySelector(".hit");
    const pick = (ev) => {
      const r = svg.getBoundingClientRect();
      const x = ((ev.clientX - r.left) / r.width) * W;
      const f = Math.min(1, Math.max(0, (x - L) / (W - L - R)));
      at = snapLen(xs[0] * (xs[xs.length - 1] / xs[0]) ** f);
      draw();
    };
    hit.addEventListener("click", pick);
    hit.addEventListener("mousemove", (ev) => { if (ev.buttons) pick(ev); });
  };
  draw();
}
