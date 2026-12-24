// Roofline for the attention page (attn.js): where one attention layer sits against a GPU's peak
// compute and memory bandwidth.
//
// First version: two GPUs, numbers from SOLAR 2.0.1's configs/arch (H200_SXM.yaml, B200.yaml): dense
// tensor-core peaks (MAC_per_cycle_<p>_tc_dense × 2 FLOP/MAC × freq_GHz; SOLAR's "realistic bound" — its
// default headline uses the 2:4-sparse peaks, twice as high) and HBM bandwidth (DRAM_byte_per_cycle × freq).
// Attainable = min(peak, FLOPs per byte × bandwidth), i.e. SOLAR's max(compute, memory) roofline. As in SOLAR
// 2.0.1 the compute side counts contraction FLOPs only (res.total.tc, steps' fc): softmax is left out.
// A speed-of-light analysis (per kernel, on-chip memory levels, measured kernels) and more hardware
// come with the SOLAR integration.
import { esc } from "./format.js?v=7b4a54531e";
import { t } from "./i18n.js?v=7b4a54531e";

export const HW = {
  H200: { name: "H200 SXM", bf16: 247375 * 2 * 2.0e9, fp8: 494750 * 2 * 2.0e9, bw: 2400 * 2.0e9, src: "SOLAR 2.0.1 configs/arch/H200_SXM.yaml (dense)" },
  B200: { name: "B200", bf16: 750000 * 2 * 1.5e9, fp8: 1500000 * 2 * 1.5e9, bw: 5333.3 * 1.5e9, src: "SOLAR 2.0.1 configs/arch/B200.yaml (dense)" },
};
const DECODE_B = [1, 8, 32, 128, 256];
const CHUNKS = [2048, 8192];
const COL = { naive: "naive", official: "official", bound: "bound" };

const fmtT = (v) => (v >= 1e15 ? `${(v / 1e15).toPrecision(3)} PFLOP/s` : `${(v / 1e12).toPrecision(3)} TFLOP/s`);
const fmtAI = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
const fmtLen = (n) => (n >= 1048576 ? `${n / 1048576}M` : n >= 1024 ? `${Math.round(n / 1024)}K` : String(n));
const logTicks = (lo, hi) => {
  const out = [];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) out.push(10 ** e);
  return out.filter((v) => v >= lo * 0.999 && v <= hi * 1.001);
};

// Step groups of one analysis: FLOPs and bytes under the chosen memory model, and the compute ceiling.
function groups(res, col, hw) {
  const G = [
    { id: "proj", steps: res.steps.filter((s) => s.group === "proj" || s.group === "out") },
    { id: "idx", steps: res.steps.filter((s) => s.group === "idx") },
    { id: "core", steps: res.steps.filter((s) => s.group === "core" || s.group === "cache") },
  ].filter((g) => g.steps.length);
  for (const g of G) {
    g.f = g.steps.reduce((p, s) => p + s.fc, 0);
    g.b = g.steps.reduce((p, s) => p + s[col], 0);
    const typed = g.steps.filter((s) => s.dt);
    g.fp8 = g.id === "proj" && typed.length && typed.every((s) => /^F8/.test(s.dt));
  }
  const all = { id: "layer", f: res.total.tc, b: res.total[col], fp8: false };
  return [...G.filter((g) => g.f > 0 && g.b > 0), all].map((g) => {
    const peak = g.fp8 ? hw.fp8 : hw.bf16;
    const ai = g.f / g.b;
    return { ...g, ai, peak, perf: Math.min(peak, ai * hw.bw), memBound: ai * hw.bw < peak };
  });
}

export function roofHtml(st, res) {
  st.hw ||= "H200"; st.rcol ||= "official";
  let h = `<h3 id="roofline">${t("rf.title")}</h3>`;
  h += `<p class="note rf-todo">${t("rf.todo")}</p>`;
  h += `<div class="attn-ctl"><div class="seg" role="radiogroup">${Object.keys(HW).map((k) =>
    `<button type="button" data-hw="${k}" role="radio" aria-checked="${k === st.hw}">${esc(HW[k].name)}</button>`).join("")}</div>`;
  h += `<label class="field">${t("rf.mem")}<select data-rcol>${Object.keys(COL).map((k) =>
    `<option value="${k}"${st.rcol === k ? " selected" : ""}>${t("attn." + k)}</option>`).join("")}</select></label>
    <a href="#" class="rf-help" data-explain-link title="${esc(t("attn.ex_title"))}">?</a></div>`;
  const hw = HW[st.hw];
  h += `<p class="note">${t("rf.hw_line", { bf16: fmtT(hw.bf16), fp8: fmtT(hw.fp8), bw: (hw.bw / 1e12).toFixed(2), r: fmtAI(hw.bf16 / hw.bw), src: esc(hw.src) })}</p>`;
  const other = res ? res.total.flops - res.total.tc : 0;    // softmax: counted, not priced (SOLAR 2.0.1)
  h += `<p class="note">${t("rf.sol_note")}${other > 0 ? " " + t("rf.sol_other", { p: ((other / res.total.flops) * 100).toFixed(1) }) : ""}</p>`;
  h += `<div class="rf-charts"><div class="rf-c1" data-rf1></div><div class="rf-c2" data-rf2></div></div>`;
  return h;
}

// Draws both charts into the placeholders; `analyse(q, Lp, B)` runs the attention analysis.
export function wireRoof(el, { res, st, analyse, maxCtx, rerender }) {
  el.querySelectorAll("[data-hw]").forEach((b) => b.addEventListener("click", () => { st.hw = b.dataset.hw; rerender(); }));
  el.querySelector("[data-rcol]")?.addEventListener("change", (e) => { st.rcol = e.target.value; rerender(); });
  const hw = HW[st.hw], col = st.rcol;
  drawRoofline(el.querySelector("[data-rf1]"), groups(res, col, hw), hw);
  drawSweep(el.querySelector("[data-rf2]"), { hw, col, analyse, maxCtx, st });
}

// ------------------------------------------------------------------ chart 1: roofline
function drawRoofline(box, pts, hw) {
  if (!box) return;
  const W = 520, H = 300, L = 62, R = 14, T = 14, B = 40;
  const x0 = Math.min(0.1, ...pts.map((p) => p.ai / 3)), x1 = Math.max(1e4, ...pts.map((p) => p.ai * 3));
  const y1 = hw.fp8 * 2, y0 = Math.min(hw.bw * x0, ...pts.map((p) => p.perf / 3));
  const X = (v) => L + (Math.log(v / x0) / Math.log(x1 / x0)) * (W - L - R);
  const Y = (v) => T + (1 - Math.log(v / y0) / Math.log(y1 / y0)) * (H - T - B);
  let s = `<svg class="rf-svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(t("rf.c1"))}">`;
  for (const v of logTicks(x0, x1)) s += `<line class="grid" x1="${X(v)}" x2="${X(v)}" y1="${T}" y2="${H - B}"/><text x="${X(v)}" y="${H - B + 14}" text-anchor="middle">${v >= 1 ? v.toLocaleString("en-US") : v}</text>`;
  for (const v of logTicks(y0, y1)) s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 5}" y="${Y(v) + 3}" text-anchor="end">${v >= 1e15 ? v / 1e15 + "P" : v >= 1e12 ? v / 1e12 + "T" : v / 1e9 + "G"}</text>`;
  s += `<text class="axis" x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle">${t("rf.x1")}</text>`;
  s += `<text class="axis" transform="translate(13 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle">${t("rf.y1")}</text>`;
  // roofs: bandwidth slope up to each ceiling, then flat
  for (const [peak, cls, lab] of [[hw.bf16, "roof", "BF16"], [hw.fp8, "roof fp8", "FP8"]]) {
    const knee = peak / hw.bw;
    s += `<path class="${cls}" d="M${X(x0)},${Y(hw.bw * x0)} L${X(knee)},${Y(peak)} L${X(x1)},${Y(peak)}"/>`;
    s += `<text class="roof-lab" x="${W - R - 2}" y="${Y(peak) - 4}" text-anchor="end">${lab} ${fmtT(peak)}</text>`;
  }
  s += `<line class="ridge" x1="${X(hw.bf16 / hw.bw)}" x2="${X(hw.bf16 / hw.bw)}" y1="${Y(hw.bf16)}" y2="${H - B}"/>`;
  const sym = { proj: "rf-proj", idx: "rf-idx", core: "rf-core", layer: "rf-layer" };
  const labs = [];
  for (const p of pts) {
    const cx = X(p.ai), cy = Y(p.perf);
    s += `<g class="rf-pt ${sym[p.id]}"><circle cx="${cx}" cy="${cy}" r="${p.id === "layer" ? 7 : 5.5}"/>
      <title>${esc(t("rf.g_" + p.id))}: ${fmtAI(p.ai)} FLOPs/byte · ${fmtT(p.perf)} · ${t(p.memBound ? "rf.membound" : "rf.compbound")}</title></g>`;
    const nearRoof = [hw.bf16, hw.fp8].some((pk) => Math.abs(Y(pk) - cy) < 16);   // keep clear of the roof labels
    labs.push({ x: cx + 10, y: nearRoof ? cy + 18 : cy + 4, text: t("rf.g_" + p.id) });
  }
  labs.sort((a, b) => a.y - b.y);                           // keep labels apart vertically
  for (let i = 1; i < labs.length; i++) if (labs[i].y - labs[i - 1].y < 13) labs[i].y = labs[i - 1].y + 13;
  for (const l of labs) s += `<text class="rf-lab" x="${l.x}" y="${l.y}">${esc(l.text)}</text>`;
  s += `</svg>`;
  let tab = `<table class="rf-tab"><thead><tr><th></th><th>FLOPs/byte</th><th>${t("rf.attain")}</th><th></th></tr></thead><tbody>`;
  for (const p of pts) {
    tab += `<tr><td><i class="dot ${sym[p.id]}"></i>${esc(t("rf.g_" + p.id))}${p.fp8 ? " <span class=\"sub\">(FP8)</span>" : ""}</td><td>${fmtAI(p.ai)}</td><td>${fmtT(p.perf)}</td>
      <td class="sub">${t(p.memBound ? "rf.membound" : "rf.compbound")} · ${((p.perf / p.peak) * 100).toFixed(p.perf / p.peak < 0.1 ? 1 : 0)}% ${t("rf.of_peak")}</td></tr>`;
  }
  tab += `</tbody></table>`;
  box.innerHTML = `<div class="rf-cap">${t("rf.c1")}</div>` + s + tab;
}

// ------------------------------------------------------------------ chart 2: FLOPs/byte vs context
function drawSweep(box, { hw, col, analyse, maxCtx, st }) {
  if (!box) return;
  const top = Math.max(8192, maxCtx || 131072);
  const xs = [];
  for (let n = 1024; n <= top * 1.0001; n *= Math.SQRT2) xs.push(Math.round(n));
  const ai = (r) => r.total.tc / r.total[col];
  const lines = [
    ...DECODE_B.map((B, i) => ({ id: `d${B}`, label: `${t("attn.ph_decode")} B=${B}`, short: `B=${B}`, cls: `rf-d rf-d${i}`,
      ys: xs.map((n) => ai(analyse(1, n, B))), typical: B === 32, hi: B === 256 })),
    { id: "p", label: `${t("attn.ph_prefill")} B=1`, short: t("attn.ph_prefill"), cls: "rf-p", ys: xs.map((n) => ai(analyse(n, 0, 1))) },
    ...CHUNKS.map((c, i) => ({ id: `c${c}`, label: `${t("attn.ph_chunked")} ${fmtLen(c)}`, short: `${t("rf.chunk")} ${fmtLen(c)}`, cls: `rf-c rf-c${i}`,
      ys: xs.map((n) => ai(analyse(c, n, 1))) })),
  ];
  const ridge = hw.bf16 / hw.bw;
  const all = lines.flatMap((l) => l.ys).filter((v) => v > 0 && Number.isFinite(v));
  const y0 = Math.min(ridge, ...all) / 1.6, y1 = Math.max(ridge, ...all) * 1.6;
  const W = 520, H = 300, L = 50, R = 92, T = 14, B = 40;
  const X = (n) => L + (Math.log(n / xs[0]) / Math.log(xs[xs.length - 1] / xs[0])) * (W - L - R);
  const Y = (v) => T + (1 - Math.log(v / y0) / Math.log(y1 / y0)) * (H - T - B);
  let s = `<svg class="rf-svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(t("rf.c2"))}">`;
  for (const v of logTicks(y0, y1)) s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 5}" y="${Y(v) + 3}" text-anchor="end">${v.toLocaleString("en-US")}</text>`;
  for (const n of [1024, 8192, 65536, 524288].filter((n) => n <= top)) s += `<line class="grid" x1="${X(n)}" x2="${X(n)}" y1="${T}" y2="${H - B}"/><text x="${X(n)}" y="${H - B + 14}" text-anchor="middle">${fmtLen(n)}</text>`;
  s += `<text class="axis" x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle">${t("rf.x2")}</text>`;
  s += `<text class="axis" transform="translate(12 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle">FLOPs / byte</text>`;
  s += `<line class="ridge" x1="${L}" x2="${W - R}" y1="${Y(ridge)}" y2="${Y(ridge)}"/><text class="roof-lab" x="${L + 4}" y="${Y(ridge) - 4}">${t("rf.ridge", { hw: esc(hw.name), r: fmtAI(ridge) })}</text>`;
  const ends = [];
  for (const l of lines) {
    s += `<path class="rf-line ${l.cls}${l.typical ? " typical" : ""}" d="M${xs.map((n, i) => `${X(n).toFixed(1)},${Y(l.ys[i]).toFixed(1)}`).join(" L")}"/>`;
    ends.push({ y: Y(l.ys[l.ys.length - 1]), l });
  }
  ends.sort((a, b) => a.y - b.y);                          // end labels, nudged apart
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 11) ends[i].y = ends[i - 1].y + 11;
  for (const e of ends) s += `<text class="rf-end ${e.l.cls}" x="${W - R + 4}" y="${e.y + 3}">${esc(e.l.short)}${e.l.typical ? " ★" : ""}</text>`;
  // the current setting
  const p = st.p[st.phase];
  const curLen = st.phase === "prefill" ? p.q : p.Lp;
  if (curLen >= xs[0] && curLen <= xs[xs.length - 1]) {
    const r = analyse(p.q, p.Lp, st.B);
    s += `<circle class="rf-cur" cx="${X(curLen)}" cy="${Y(ai(r))}" r="5"><title>${esc(t("rf.current"))}: ${fmtAI(ai(r))}</title></circle>`;
  }
  s += `<line class="rf-cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>`;
  s += `<rect class="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}"/></svg>`;
  const legend = `<div class="rf-legend"><span><i class="ln rf-d rf-d2"></i>${t("rf.leg_decode")}</span><span><i class="ln rf-p"></i>${t("rf.leg_prefill")}</span>
    <span><i class="ln rf-c rf-c0"></i>${t("rf.leg_chunk")}</span><span><i class="ln ridge"></i>${t("rf.leg_ridge")}</span><span><i class="cur"></i>${t("rf.current")}</span></div>`;
  box.innerHTML = `<div class="rf-cap">${t("rf.c2")}</div>` + s + legend + `<div class="rf-read note" data-read>${t("rf.hover")}</div>` + `<p class="note">${t("rf.batch_note")}</p>`;
  const svg = box.querySelector("svg"), cross = svg.querySelector(".rf-cross"), read = box.querySelector("[data-read]");
  svg.querySelector(".hit").addEventListener("pointermove", (ev) => {   // mouse hover, or a finger dragged sideways
    const r = svg.getBoundingClientRect();
    const x = ((ev.clientX - r.left) / r.width) * W;
    let i = 0;
    xs.forEach((n, j) => { if (Math.abs(X(n) - x) < Math.abs(X(xs[i]) - x)) i = j; });
    cross.setAttribute("x1", X(xs[i])); cross.setAttribute("x2", X(xs[i])); cross.setAttribute("visibility", "visible");
    read.innerHTML = `<b>${fmtLen(xs[i])}</b> · ` + lines.map((l) => `${esc(l.short)} <b>${fmtAI(l.ys[i])}</b>${l.ys[i] < ridge ? "" : " ▲"}`).join(" · ")
      + ` <span class="sub">(▲ ${t("rf.above")})</span>`;
  });
  svg.querySelector(".hit").addEventListener("pointerleave", (ev) => {  // a lifted finger keeps the last reading
    if (ev.pointerType !== "mouse") return;
    cross.setAttribute("visibility", "hidden"); read.textContent = t("rf.hover");
  });
}
