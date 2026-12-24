// Trends view: how open-weight models changed over time, one small chart per measure.
// Data: data/trends.json (tools/build_trends.py). x = release date, one dot per model.
// Colour: every model is a grey dot; up to three families picked by the reader are highlighted
// (categorical slots 1-3 — the most a scatter can carry and stay colour-blind safe).
import { esc, fmtParams } from "./format.js?v=7b4a54531e";
import { dateValue } from "./diff.js?v=7b4a54531e";
import { t } from "./i18n.js?v=7b4a54531e";

const MAX_HL = 3;
const LINE_IDEAS = [["moe"], ["mla"], ["hybrid-linear"], ["dsa", "msa", "qsa", "compressed-attention"], ["lowp-release"]];
const LINE_KEYS = ["moe", "mla", "hybrid", "sparse", "lowp"];
let ui = { all: false, hl: ["deepseek", "qwen", "kimi"] };

const fmtBytes = (v) => (v >= 2 ** 20 ? `${(v / 2 ** 20).toFixed(1)} MiB` : `${(v / 1024).toFixed(v >= 10240 ? 0 : 1)} KiB`);
const fmtFl = (v) => (v >= 1e12 ? `${+(v / 1e12).toFixed(1)}T` : v >= 1e9 ? `${+(v / 1e9).toFixed(1)}G` : `${+(v / 1e6).toFixed(0)}M`);
const fmtTok = (v) => (v >= 1048576 ? `${+(v / 1048576).toFixed(1)}M` : `${Math.round(v / 1024)}K`);
const fmtGB = (v) => (v >= 1e12 ? `${+(v / 1e12).toFixed(1)} TB` : v >= 1e9 ? `${+(v / 1e9).toFixed(v < 1e10 ? 1 : 0)} GB` : `${Math.round(v / 1e6)} MB`);
const fmtX = (v) => (v < 10 ? `${+v.toFixed(1)}×` : `${Math.round(v)}×`);
// the main way a model shrinks its KV cache, strongest first (colour of the reduction chart; 0 = plain MHA, grey)
const TECH = [["compressed", ["compressed-attention"]], ["linear", ["hybrid-linear", "mamba", "gated-deltanet", "gated-deltaproduct", "kda", "lightning-attention"]],
  ["mla", ["mla"]], ["window", ["swa-hybrid"]], ["fewer", ["gqa", "mqa", "mfa"]]];
const tech = (r) => TECH.findIndex(([, ids]) => r.ideas.some((i) => ids.includes(i))) + 1;
// one GPU's HBM, for scale
const HBM = [{ v: 80e9, label: "H100 80 GB" }, { v: 288e9, label: "MI355X 288 GB" }];
const pct = (v) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

export function renderTrends(root, { trends, catalog, onOpen }) {
  const famName = Object.fromEntries(trends.families.map((f) => [f.key, f.name]));
  const rows = trends.rows.filter((r) => (ui.all || r.largest)).map((r) => ({ ...r, x: dateValue(r.date) }));
  const slot = (fam) => ui.hl.indexOf(fam) + 1;   // 0 = grey

  const charts = chartDefs(trends);

  let h = `<div class="view-head"><div><h2>${t("nav.trends")}</h2><div class="sub">${t("tr.sub", { n: rows.length, at: fmtTok(trends.at) })}</div></div>
    <div class="ideas-ctl"><div class="seg" data-seg="all">${["0", "1"].map((v) =>
      `<button data-v="${v}" aria-checked="${String(ui.all) === (v === "1" ? "true" : "false")}">${t(v === "1" ? "tr.all" : "tr.largest")}</button>`).join("")}</div></div></div>
    <div class="tr-fams"><span class="lbl">${t("tr.highlight", { n: MAX_HL })}</span>${trends.families.map((f) => {
      const s = slot(f.key);
      return `<button class="chip tr-fam${s ? " on" : ""}" data-fam="${esc(f.key)}" ${s ? `style="--c: var(--cat-${s})"` : ""}>${s ? "<i></i>" : ""}${esc(f.name)}</button>`;
    }).join("")}</div><div class="tr-grid">`;
  for (const c of charts) h += card(c, rows, slot, famName);
  h += adoptionCard(trends.rows.map((r) => ({ ...r, x: dateValue(r.date) })));
  h += `</div><div class="tr-tip" hidden></div>`;
  root.innerHTML = h;

  root.querySelectorAll("[data-seg=all] button").forEach((b) => b.addEventListener("click", () => { ui.all = b.dataset.v === "1"; renderTrends(root, { trends, catalog, onOpen }); }));
  root.querySelectorAll(".tr-fam").forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.fam;
    if (ui.hl.includes(k)) ui.hl = ui.hl.filter((x) => x !== k);
    else { if (ui.hl.length >= MAX_HL) ui.hl.shift(); ui.hl.push(k); }
    renderTrends(root, { trends, catalog, onOpen });
  }));
  wireTips(root);
  root.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", () => onOpen(el.dataset.open)));
}

export function chartDefs(trends) {
  return [
    { key: "params", log: true, fmt: fmtParams, pair: true, val: (r) => r.active, val2: (r) => r.total },
    { key: "share", fmt: pct, val: (r) => (r.total && r.active ? r.active / r.total : null), zero: true },
    { key: "ctx", log: true, base: 8, unit: 1024, fmt: fmtTok, val: (r) => r.ctx },
    { key: "kv", log: true, base: 8, unit: 1024, fmt: fmtBytes, val: (r) => r.kv_tok },
    { key: "kvlong", log: true, fmt: fmtGB, val: (r) => r.kv_long, refs: HBM, hollow: (r) => !(r.ctx >= trends.long),
      tip: (r) => t("tr.maxctx", { ctx: r.ctx ? fmtTok(r.ctx) : "?" }), key2: "long" },
    { key: "kvred", log: true, fmt: fmtX, val: (r) => (r.kv_mha && r.kv_long ? r.kv_mha / r.kv_long : null), colorBy: tech,
      hollow: (r) => !(r.ctx >= trends.long), tip: (r) => `${t("tr.tech." + (TECH[tech(r) - 1]?.[0] || "mha"))} · ${fmtGB(r.kv_long)} vs ${fmtGB(r.kv_mha)}`, key2: "tech" },
    { key: "attn", log: true, fmt: fmtFl, val: (r) => r.attn },
    { key: "experts", log: true, fmt: (v) => String(Math.round(v)), val: (r) => r.experts },
    { key: "vocab", fmt: (v) => `${Math.round(v / 1000)}K`, val: (r) => r.vocab, zero: true },
  ];
}

// hover tooltips of the scatter dots (also used by report slides); `root` holds a .tr-tip element
export function wireTips(root) {
  const tip = root.querySelector(".tr-tip");
  root.querySelectorAll("[data-tip]").forEach((el) => {
    el.addEventListener("mouseenter", () => { tip.innerHTML = el.dataset.tip; tip.hidden = false; });
    el.addEventListener("mousemove", (e) => {
      const r = root.getBoundingClientRect();
      tip.style.left = `${Math.min(e.clientX - r.left + 14, r.width - 260)}px`;
      tip.style.top = `${e.clientY - r.top + root.scrollTop + 14}px`;
    });
    el.addEventListener("mouseleave", () => { tip.hidden = true; });
  });
}

// ------------------------------------------------------------------ one scatter card
const W = 560, H = 230, L = 58, R = 12, T = 10, B = 24;

// log axes snap to powers of `base` times `unit` (contexts and bytes: 1K, 8K, 64K …; counts: 1, 10, 100 …)
function scales(xs, ys, log, zero, base = 10, unit = 1) {
  const x0 = Math.floor(Math.min(...xs)), x1 = Math.max(...xs) + 0.15;
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  const lb = (v) => Math.log(v / unit) / Math.log(base);
  if (log) { y0 = unit * base ** Math.floor(lb(y0)); y1 = unit * base ** Math.ceil(lb(y1)); }
  else { y0 = zero ? 0 : y0; y1 = y1 * 1.08; }
  const X = (v) => L + ((v - x0) / (x1 - x0)) * (W - L - R);
  const Y = log ? (v) => T + (1 - Math.log(v / y0) / Math.log(y1 / y0)) * (H - T - B) : (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  return { x0, x1, y0, y1, X, Y, base, unit };
}

function axes({ x0, x1, y0, y1, X, Y, base = 10 }, log, fmt) {
  let s = "";
  const ticks = [];
  if (log) for (let v = y0; v <= y1 * 1.0001; v *= base) ticks.push(v);
  else { const st = niceStep((y1 - y0) / 4); for (let v = Math.ceil(y0 / st) * st; v <= y1; v += st) ticks.push(v); }
  const shown = log && ticks.length > 6 ? ticks.filter((_, i) => i % 2 === 0) : ticks;
  for (const v of shown) s += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" class="ax">${fmt(v)}</text>`;
  for (let y = Math.ceil(x0); y <= x1 && X(y) + 30 < W - R; y++) s += `<line x1="${X(y)}" x2="${X(y)}" y1="${T}" y2="${H - B}" class="grid"/><text x="${X(y) + 3}" y="${H - 8}" class="ax">${y}</text>`;
  return s;
}
const niceStep = (r) => { const p = 10 ** Math.floor(Math.log10(r)); const m = r / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; };

export function card(c, rows, slot, famName) {
  const pts = rows.filter((r) => { const v = c.val(r); return v != null && v > 0 && r.x != null; });
  if (pts.length < 3) return "";
  const ys = pts.flatMap((r) => (c.pair ? [c.val(r), c.val2(r)] : [c.val(r)])).concat((c.refs || []).map((x) => x.v));
  const sc = scales(pts.map((r) => r.x), ys, c.log, c.zero, c.base, c.unit);
  const { X, Y } = sc;
  let s = `<svg viewBox="0 0 ${W} ${H}" class="tr-svg" role="img" aria-label="${esc(t(`tr.${c.key}.title`))}">${axes(sc, c.log, c.fmt)}`;
  for (const x of c.refs || []) s += `<line x1="${L}" x2="${W - R}" y1="${Y(x.v)}" y2="${Y(x.v)}" class="tr-ref"/><text x="${L + 4}" y="${Y(x.v) - 4}" class="tr-ref-l">${esc(x.label)}</text>`;
  // grey first, highlighted on top
  const order = [...pts].sort((a, b) => slot(a.family) - slot(b.family));
  for (const r of order) {
    const k = c.colorBy ? c.colorBy(r) : slot(r.family);
    const cls = `${k ? "hl" : "bg"}${k && c.colorBy && slot(r.family) ? " ring" : ""}${c.hollow?.(r) ? " hollow" : ""}"${k ? ` style="--c: var(--cat-${k})"` : ""}`.replace(/"$/, "");
    const v = c.val(r), cx = X(r.x), cy = Y(v);
    let tip = `<b>${esc(famName[r.family] || r.family)} ${esc(r.label)}</b><br>${esc(r.date)} · ${c.fmt(v)}`;
    if (c.pair) tip = `<b>${esc(famName[r.family] || r.family)} ${esc(r.label)}</b><br>${esc(r.date)} · ${t("tr.active")} ${c.fmt(v)} / ${t("tr.total")} ${c.fmt(c.val2(r))}`;
    if (c.key === "experts" && r.top_k) tip += ` · top-${r.top_k}`;
    if (c.tip) tip += `<br>${esc(c.tip(r))}`;
    if (c.pair && c.val2(r) > v) {
      const ty = Y(c.val2(r));
      s += `<line x1="${cx}" x2="${cx}" y1="${ty}" y2="${cy}" class="tr-pair ${k ? "hl" : "bg"}" ${k ? `style="--c: var(--cat-${k})"` : ""}/>`;
      s += `<circle cx="${cx}" cy="${ty}" r="${k ? 4 : 3}" class="tr-dot hollow ${cls}"/>`;
    }
    s += `<circle cx="${cx}" cy="${cy}" r="${k ? 4.5 : 3}" class="tr-dot ${cls}"/>`;
    s += `<circle cx="${cx}" cy="${cy}" r="8" class="tr-hit" data-open="${esc(r.id)}" data-tip="${esc(tip)}"/>`;
  }
  s += `</svg>`;
  return `<section class="tr-card"><h3>${t(`tr.${c.key}.title`)}</h3><p class="tr-cap">${caption(c, pts)}</p>${s}
    ${c.pair ? `<div class="tr-key"><span><i class="dot"></i>${t("tr.active")}</span><span><i class="dot hollow"></i>${t("tr.total")}</span></div>` : ""}${keyHtml(c)}</section>`;
}

// legend for the 1M charts: filled vs hollow (context), and the technique colours
function keyHtml(c) {
  if (!c.key2) return "";
  let h = `<div class="tr-key">`;
  if (c.key2 === "tech") h += [...TECH.map(([k], i) => `<span><i style="background: var(--cat-${i + 1})"></i>${t("tr.tech." + k)}</span>`),
    `<span><i class="dot"></i>${t("tr.tech.mha")}</span>`].join("");
  h += `<span><i class="dot"></i>${t("tr.long_yes")}</span><span><i class="dot hollow"></i>${t("tr.long_no")}</span>`;
  return h + `</div>`;
}

// takeaway: median of the earliest and latest year with enough models
function caption(c, pts) {
  const by = {};
  for (const r of pts) (by[Math.floor(r.x)] ||= []).push(c.val(r));
  const yrs = Object.keys(by).map(Number).filter((y) => by[y].length >= 4).sort();
  if (yrs.length < 2) return t(`tr.${c.key}.cap0`);
  const a = yrs[0], b = yrs[yrs.length - 1];
  return t(`tr.${c.key}.cap`, { y0: a, y1: b, v0: c.fmt(median(by[a])), v1: c.fmt(median(by[b])) });
}

// ------------------------------------------------------------------ adoption lines
function adoptionCard(all) {
  const half = (x) => Math.floor(x * 2) / 2;                   // 2025.0 = H1, 2025.5 = H2
  const by = {};
  for (const r of all) if (r.x != null) (by[half(r.x)] ||= []).push(r);
  const periods = Object.keys(by).map(Number).filter((p) => by[p].length >= 4).sort((a, b) => a - b);
  if (periods.length < 2) return "";
  const series = LINE_IDEAS.map((ids, k) => periods.map((p) => by[p].filter((r) => r.ideas.some((i) => ids.includes(i))).length / by[p].length));
  const sc = scales(periods.map((p) => p + 0.25), [0, 1], false, true);
  sc.y1 = 1;
  const { X, Y } = { X: sc.X, Y: (v) => T + (1 - v) * (H - T - B) };
  let s = `<svg viewBox="0 0 ${W + 140} ${H}" class="tr-svg" role="img" aria-label="${esc(t("tr.adopt.title"))}">${axes({ ...sc, Y }, false, (v) => pct(v))}`;
  const ends = [];
  series.forEach((ys, k) => {
    const d = ys.map((v, i) => `${i ? "L" : "M"}${X(periods[i] + 0.25).toFixed(1)},${Y(v).toFixed(1)}`).join(" ");
    s += `<path d="${d}" class="tr-line" style="--c: var(--cat-${k + 1})"/>`;
    ys.forEach((v, i) => {
      const p = periods[i], n = by[p].length;
      const tip = `<b>${t("tr.adopt." + LINE_KEYS[k])}</b><br>${p % 1 ? "H2" : "H1"} ${Math.floor(p)} · ${pct(v)} (${Math.round(v * n)} / ${n})`;
      s += `<circle cx="${X(p + 0.25)}" cy="${Y(v)}" r="3.5" class="tr-dot hl" style="--c: var(--cat-${k + 1})"/><circle cx="${X(p + 0.25)}" cy="${Y(v)}" r="8" class="tr-hit" data-tip="${esc(tip)}"/>`;
    });
    ends.push({ k, y: Y(ys[ys.length - 1]) });
  });
  ends.sort((a, b) => a.y - b.y);                              // direct labels at the right, nudged apart
  for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
  for (const e of ends) s += `<text x="${W - R + 6}" y="${e.y + 4}" class="tr-lab">${t("tr.adopt." + LINE_KEYS[e.k])}</text>`;
  s += `</svg>`;
  const legend = LINE_KEYS.map((k, i) => `<span><i style="background: var(--cat-${i + 1})"></i>${t("tr.adopt." + k)}</span>`).join("");
  return `<section class="tr-card wide"><h3>${t("tr.adopt.title")}</h3><p class="tr-cap">${t("tr.adopt.cap")}</p>${s}<div class="tr-key">${legend}</div></section>`;
}
