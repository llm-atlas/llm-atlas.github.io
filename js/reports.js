// Reports view: long-form research on one trend, as 16:9 slides (desktop) or one scrolling article (phones).
// Data: data/reports/index.json and data/reports/<id>.json (tools/build_reports.py), with <id>.<lang>.json
// translation overlays. Numbers and chart data are frozen at build time (each report has an "as of" date); the
// attention diagrams are drawn live from the model files. Slides are sized from the width (container units), not
// scaled with a transform, so embedded diagrams keep real pixel geometry for drag and zoom.
import { esc } from "./format.js?v=7b4a54531e";
import { t, getLang, overlay } from "./i18n.js?v=7b4a54531e";
import { dateValue } from "./diff.js?v=7b4a54531e";
import { chartDefs, card, wireTips } from "./trends.js?v=7b4a54531e";
import { attnFigure } from "./attn.js?v=7b4a54531e";
import { feedbackMenu } from "./feedback.js?v=7b4a54531e";

// open report, slide (0-based) and reading mode; app.js keeps them in the URL (?report=, #s=, #m=)
export const repUi = { id: null, s: 0, mode: null };
const files = new Map();
const load = (url) => {
  if (!files.has(url)) files.set(url, fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  return files.get(url);
};
const phone = () => matchMedia("(max-width: 760px)").matches;
const modeNow = () => repUi.mode || (phone() ? "article" : "slides");
let keyHandler = null;
let serNow = null;            // the open report's series: { title, part, of, prev, next } (null when not in a series)
const pad2 = (n) => String(n).padStart(2, "0");

// Reports use the "Broadside" look (beautiful-html-templates by Zara Zhang, MIT): Barlow + IBM Plex Mono, loaded only
// when this view first opens. Noto Sans SC covers Chinese. The light theme uses the "Editorial Forest" skin
// (css/rp-forest.css: Source Serif 4, Noto Serif SC, JetBrains Mono); browsers fetch only the faces a page uses.
function ensureFonts() {
  if (document.getElementById("rp-fonts")) return;
  const l = document.createElement("link");
  l.id = "rp-fonts"; l.rel = "stylesheet";
  l.href = "https://fonts.googleapis.com/css2?family=Barlow:wght@400;500;600;700;800;900&family=IBM+Plex+Mono:wght@400;500&family=Noto+Sans+SC:wght@400;500;700;900&family=Source+Serif+4:opsz,wght@8..60,400;8..60,500;8..60,600&family=Noto+Serif+SC:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap";
  document.head.appendChild(l);
}

export async function renderReports(root, ctx) {
  if (keyHandler) { document.removeEventListener("keydown", keyHandler); keyHandler = null; }
  root.classList.add("rp-root", "rp-bs");
  ensureFonts();
  if (!repUi.id) return renderList(root, ctx);
  const lang = getLang();
  let rep = await load(`data/reports/${repUi.id}.json`);
  if (!rep) { root.innerHTML = `<div class="view-head"><h2>${t("rep.title")}</h2></div><p class="note attn-pad">${t("rep.missing")}</p>`; return; }
  if (lang !== "en") rep = overlay(rep, await load(`data/reports/${repUi.id}.${lang}.json`));
  ctx.onInfo?.({ title: rep.title, summary: rep.summary });
  serNow = rep.series ? await seriesOf(rep, lang) : null;
  repUi.s = Math.max(0, Math.min(rep.slides.length - 1, repUi.s));
  const mode = modeNow();
  const N = rep.slides.length;

  let h = `<div class="rp-bar"><a href="#" class="rp-back" data-list>← ${t("rep.back")}</a>
    <span class="rp-name">${esc(rep.title)}${rep.draft ? ` <span class="rp-draft">${t("rep.draft")}</span>` : ""}</span>
    ${serNow ? serBar() : ""}<span class="sub">${t("rep.as_of", { date: esc(rep.as_of) })}</span><span class="spacer"></span>`;
  if (mode === "slides") h += `<button type="button" class="btn" data-go="-1" aria-label="${t("rep.prev")}">←</button>
    <span class="rp-no" data-no>${repUi.s + 1} / ${N}</span>
    <button type="button" class="btn" data-go="1" aria-label="${t("rep.next")}">→</button>
    <button type="button" class="btn" data-overview aria-pressed="false">${t("rep.overview")}</button>`;
  h += `<div class="seg" role="radiogroup">${["slides", "article"].map((m) =>
    `<button type="button" role="radio" data-mode="${m}" aria-checked="${m === mode}">${t("rep.mode_" + m)}</button>`).join("")}</div>
    <button type="button" class="btn" data-print title="${t("rep.print_title")}">${t("rep.print")}</button>
    <button type="button" class="btn rp-fb" data-feedback title="${t("fb.rep_title")}">${t("fb.title")}</button></div>`;
  if (mode === "slides") {
    h += `<div class="rp-deck"><div class="rp-stage">${rep.slides.map((s, i) => slideHtml(rep, s, i, N, ctxOf(rep)[i])).join("")}</div>
      <div class="rp-over" hidden>${rep.slides.map((s, i) => `<button type="button" class="rp-thumb${s.layout === "section" || s.layout === "title" ? " sec" : ""}" data-to="${i}"><span class="n">${pad2(i + 1)}</span>${esc(plain(s.title || ""))}</button>`).join("")}</div></div>`;
  } else {
    h += `<div class="rp-article">${rep.slides.map((s, i) => sectionHtml(rep, s, i, ctxOf(rep)[i])).join("")}</div>`;
  }
  h += `<div class="tr-tip" hidden></div>`;
  root.innerHTML = h;
  wire(root, rep, ctx, mode);
}

// ------------------------------------------------------------------ series
// A series (data/reports/series/<id>.yaml) is several reports read in order: the list shows one card for it, and each
// part shows "Part n of N" with links to the previous and next parts. Drafts link only to drafts' neighbours by URL.
async function seriesOf(rep, lang) {
  const ix = await load("data/reports/index.json");
  const sr = ix?.series?.find((x) => x.id === rep.series);
  if (!sr) return null;
  const byId = Object.fromEntries((ix.reports || []).map((r) => [r.id, { ...r, ...(r.tr?.[lang] || {}) }]));
  const parts = sr.parts.map((id) => byId[id]).filter((r) => r && (rep.draft || !r.draft));
  const at = parts.findIndex((r) => r.id === rep.id);
  return { title: (sr.tr?.[lang] || {}).title || sr.title, part: rep.part, of: sr.of,
           prev: at > 0 ? parts[at - 1] : null, next: at >= 0 && at < parts.length - 1 ? parts[at + 1] : null };
}
const partLink = (r, dir) => `<a href="?report=${esc(r.id)}" class="rp-part" data-rep="${esc(r.id)}" title="${t(dir < 0 ? "rep.prev_part" : "rep.next_part")}: ${esc(r.title)}">${
  dir < 0 ? "‹ " : ""}${t("rep.part", { n: r.part })}${dir > 0 ? " ›" : ""}</a>`;
const serBar = () => `<span class="rp-ser">${serNow.prev ? partLink(serNow.prev, -1) : ""}<span>${esc(serNow.title)} · ${
  t("rep.part_of", { n: serNow.part, of: serNow.of })}</span>${serNow.next ? partLink(serNow.next, 1) : ""}</span>`;
const coverKicker = () => (serNow ? `LLM Atlas — ${esc(serNow.title)} · ${t("rep.part_of", { n: serNow.part, of: serNow.of })}` : `LLM Atlas — ${t("rep.report")}`);

// ------------------------------------------------------------------ list
async function renderList(root, ctx) {
  ctx.onInfo?.(null);
  const ix = await load("data/reports/index.json");
  const lang = getLang();
  const reps = (ix?.reports || []).filter((r) => !r.draft).map((r) => ({ ...r, ...(r.tr?.[lang] || {}) }));
  const card = (r) => `<a href="#" class="rp-card" data-open-rep="${esc(r.id)}"><span class="kicker">${t("rep.report")}</span><h3>${esc(r.title)}</h3>
      ${r.subtitle ? `<p class="rp-cs">${esc(r.subtitle)}</p>` : ""}${r.summary ? `<p>${esc(r.summary)}</p>` : ""}
      <p class="mono">${t("rep.slides", { n: r.slides })} · ${t("rep.as_of", { date: esc(r.as_of) })}</p></a>`;
  const serCard = (sr, parts) => {                       // one card for a series: its parts in order, planned ones greyed
    const x = { ...sr, ...(sr.tr?.[lang] || {}) };
    const byPart = Object.fromEntries(parts.map((r) => [r.part, r]));
    return `<div class="rp-card rp-series"><span class="kicker">${t("rep.series")} · ${t("rep.parts", { n: sr.of })}</span><h3>${esc(x.title)}</h3>
      ${x.subtitle ? `<p class="rp-cs">${esc(x.subtitle)}</p>` : ""}${x.summary ? `<p>${esc(x.summary)}</p>` : ""}<ol class="rp-parts">${
      Array.from({ length: sr.of }, (_, i) => byPart[i + 1]).map((r, i) => (r
        ? `<li><a href="#" data-open-rep="${esc(r.id)}"><span class="mono">${t("rep.part", { n: i + 1 })}</span> ${esc(r.title)}</a> <span class="mono">${t("rep.slides", { n: r.slides })}</span></li>`
        : `<li class="planned"><span class="mono">${t("rep.planned", { n: i + 1 })}</span></li>`)).join("")}</ol></div>`;
  };
  const done = new Set();
  const items = reps.flatMap((r) => {
    if (!r.series) return [card(r)];
    if (done.has(r.series)) return [];
    done.add(r.series);
    const sr = ix.series?.find((x) => x.id === r.series);
    return sr ? [serCard(sr, reps.filter((x) => x.series === r.series))] : [card(r)];
  });
  let h = `<div class="view-head"><div><h2>${t("rep.title")}</h2><div class="sub">${t("rep.sub")}</div></div></div><div class="rp-list">`;
  h += items.length ? items.join("") : `<p class="note">${t("rep.none")}</p>`;
  root.innerHTML = h + `</div>`;
  root.querySelectorAll("[data-open-rep]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault(); repUi.id = a.dataset.openRep; repUi.s = 0; renderReports(root, ctx); ctx.onState?.();
  }));
}

// ------------------------------------------------------------------ text
const plain = (s) => String(s).replace(/\[\^\d+\]/g, "").replace(/\{(?:idea|model|report):[^|}]+\|?([^}]*)\}/g, "$1").replace(/\*\*?|`/g, "");
function inline(s, sid) {
  let x = esc(s);
  x = x.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, "$1<i>$2</i>").replace(/`([^`]+)`/g, "<code>$1</code>");
  x = x.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener" class="ext">$1</a>');
  x = x.replace(/\{idea:([\w-]+)\|?([^}]*)\}/g, (_, id, l) => `<a href="#" data-idea="${id}">${l || id}</a>`);
  x = x.replace(/\{report:([\w-]+)\|?([^}]*)\}/g, (_, id, l) => `<a href="?report=${id}" data-rep="${id}">${l || id}</a>`);
  x = x.replace(/\{model:([^|}]+)\|?([^}]*)\}/g, (_, id, l) => `<a href="#" data-open="${id}">${l || id.split("/").pop()}</a>`);
  x = x.replace(/\[\^(\d+)\]/g, (_, n) => `<sup class="fn"><a href="#" data-src="${esc(sid)}-${n}">${n}</a></sup>`);
  return x;
}
function blocks(s, sid) {
  return String(s || "").trim().split(/\n\s*\n/).map((b) => {
    const lines = b.split("\n");
    if (lines.every((l) => /^\s*- /.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*- /, ""), sid)}</li>`).join("")}</ul>`;
    return `<p>${inline(b.replace(/\n/g, " "), sid)}</p>`;
  }).join("");
}
const sourcesHtml = (s) => (s.sources?.length
  ? `<ol class="rp-src">${s.sources.map((x, i) => `<li id="src-${esc(s.id)}-${i + 1}"><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a></li>`).join("")}</ol>` : "");

// ------------------------------------------------------------------ one slide / one article section
// Per slide: the part it belongs to (section slides number the parts) and the kicker shown in the top bar.
function ctxOf(rep) {
  let part = 0, sec = null;
  return rep.slides.map((s) => {
    if (s.layout === "section") { part += 1; sec = s.title; return { part }; }
    return { part, kicker: s.kicker || (sec != null ? plain(sec) : plain(rep.title)) };
  });
}
const asOf = (rep) => `LLM Atlas · ${t("rep.as_of", { date: esc(rep.as_of) })}`;
const coverMeta = (rep, N) => `<div class="bs-meta"><span>${asOf(rep)}</span><span class="r">${t("rep.slides", { n: N })}</span></div>`;

// Readiness badge (slide field `grade: {tier, score, sub: [S, R, A, K, T, C]}`): tier chip with the six sub-scores on hover.
const TIERS = ["shipped", "scaled", "promising", "speculative"];
function gradeHtml(s) {
  const g = s.grade;
  if (!g || !TIERS.includes(g.tier)) return "";
  const sub = Array.isArray(g.sub) && g.sub.length === 6 ? g.sub : null;
  const tip = t("rep.grade_tip", { tier: t("rep.tier_" + g.tier), score: g.score }) + (sub ? " · " + ["S", "R", "A", "K", "T", "C"]
    .map((k, i) => `${t("rep.crit_" + k)} ${sub[i]}`).join(" · ") : "");
  return `<span class="rp-grade g-${g.tier}" title="${esc(tip)}">${esc(t("rep.tier_" + g.tier))}${g.score != null ? ` · ${esc(String(g.score))}/12` : ""}</span>`;
}
function slideHtml(rep, s, i, N, c) {
  const L = s.layout, no = `${pad2(i + 1)} / ${pad2(N)}`;
  let body, reg = "dark";
  if (L === "title") {
    reg = "orange";
    body = `<div class="bs-num">${coverKicker()}</div><div class="sl-cover"><div class="bs-rule"></div><h1>${inline(s.title, s.id)}</h1>
      ${s.sub ? `<p class="sl-sub">${inline(s.sub, s.id)}</p>` : ""}</div>${coverMeta(rep, N)}`;
  } else if (L === "section") {
    reg = "orange";
    body = `<div class="bs-num">${t("rep.part", { n: pad2(c.part) })}</div><div class="sl-section"><div class="bs-rule"></div><h2>${inline(s.title, s.id)}</h2>
      ${s.body ? blocks(s.body, s.id) : ""}</div><div class="bs-meta"><span>${esc(plain(rep.title))}</span><span class="r">${no}</span></div>`;
  } else {
    const fig = s.fig ? figSlot(s) : "";
    const text = s.body ? `<div class="sl-text">${blocks(s.body, s.id)}</div>` : "";
    body = `<header class="bs-chrome"><span class="kicker">${esc(c.kicker)}</span>${gradeHtml(s)}<span class="r">${no}</span></header>
      <h2 class="sl-h">${inline(s.title, s.id)}</h2><div class="sl-main sl-${L}">${text + fig}</div>
      <footer class="bs-foot">${s.sources?.length ? sourcesHtml(s) : "<span></span>"}<span class="r">${asOf(rep)}</span></footer>`;
  }
  return `<section class="slide reg-${reg}${i === repUi.s ? " on" : ""}" data-i="${i}" aria-label="${i + 1} / ${N}">${body}</section>`;
}
function sectionHtml(rep, s, i, c) {
  if (s.layout === "title") {
    return `<header class="rp-cover"><div class="bs-num">${coverKicker()}</div><h1>${inline(s.title, s.id)}</h1>
      ${s.sub ? `<p class="sl-sub">${inline(s.sub, s.id)}</p>` : ""}${coverMeta(rep, rep.slides.length)}</header>`;
  }
  if (s.layout === "section") {
    return `<section class="rp-sec big" id="sl-${esc(s.id)}" data-i="${i}"><div class="bs-num">${t("rep.part", { n: pad2(c.part) })}</div>
      <h2>${inline(s.title, s.id)}</h2>${s.body ? blocks(s.body, s.id) : ""}</section>`;
  }
  return `<section class="rp-sec" id="sl-${esc(s.id)}" data-i="${i}"><span class="kicker">${esc(c.kicker)}</span>${gradeHtml(s)}<h3>${inline(s.title, s.id)}</h3>
    ${s.body ? blocks(s.body, s.id) : ""}${s.fig ? figSlot(s) : ""}
    ${s.notes ? `<p class="note rp-notes">${inline(s.notes, s.id)}</p>` : ""}${sourcesHtml(s)}</section>`;
}
const figSlot = (s) => `<figure class="rp-fig fig-${esc(s.fig.type)}"><div class="rp-fig-body" data-fig="${esc(s.id)}"></div>${
  s.fig.caption ? `<figcaption>${inline(s.fig.caption, s.id)}</figcaption>` : ""}</figure>`;

// ------------------------------------------------------------------ figures (mounted when first shown)
async function mountFig(slot, rep, ctx) {
  if (slot.dataset.mounted) return;
  slot.dataset.mounted = "1";
  const s = rep.slides.find((x) => x.id === slot.dataset.fig), f = s.fig, frozen = rep.figs?.[s.id];
  try {
    if (f.type === "table") {
      slot.innerHTML = `<table class="rp-tbl">${f.head?.length ? `<thead><tr>${f.head.map((c) => `<th>${inline(c, s.id)}</th>`).join("")}</tr></thead>` : ""}<tbody>${
        (f.rows || []).map((r) => `<tr>${r.map((c, j) => (j ? `<td>${inline(c, s.id)}</td>` : `<th>${inline(c, s.id)}</th>`)).join("")}</tr>`).join("")}</tbody></table>`;
    } else if (f.type === "stats") {
      const items = f.items || [];
      slot.innerHTML = `<div class="rp-stats" style="--n:${Math.min(items.length, 4)}">${items.map((x) =>
        `<div class="rp-stat${x.accent ? " hl" : ""}"><div class="v">${inline(x.value, s.id)}</div>${x.label ? `<div class="l">${inline(x.label, s.id)}</div>` : ""}${
          x.note ? `<div class="n">${inline(x.note, s.id)}</div>` : ""}</div>`).join("")}</div>`;
    } else if (f.type === "kvbars") {
      slot.innerHTML = kvBars(frozen, f.accent);
    } else if (f.type === "trend") {
      const def = chartDefs(frozen).find((c) => c.key === f.chart);
      const famName = Object.fromEntries(frozen.families.map((x) => [x.key, x.name]));
      const rows = frozen.rows.filter((r) => r.largest).map((r) => ({ ...r, x: dateValue(r.date) }));
      const hl = f.highlight || [];
      slot.innerHTML = card(def, rows, (fam) => hl.indexOf(fam) + 1, famName);
      wireTips(slot.closest(".rp-root"));
    } else if (f.type === "svg" || f.type === "img") {
      const url = `reports/${rep.id}/${f.file}`;
      if (f.type === "img") slot.innerHTML = `<img src="${esc(url)}" alt="${esc(plain(f.caption || s.title || ""))}">`;
      else slot.innerHTML = await (await fetch(url)).text();
    } else if (f.type === "attn") {
      slot.innerHTML = `<p class="note">${t("rep.loading")}</p>`;
      const model = await ctx.getModel(f.model);
      if (!model) { slot.innerHTML = `<p class="note">${t("rep.missing_model", { id: esc(f.model) })}</p>`; return; }
      slot.innerHTML = "";
      await attnFigure(slot, { model, blocks: ctx.blocks, elk: ctx.elk, kindId: f.kind });
    }
  } catch (e) {
    slot.innerHTML = `<p class="note">${esc(e.message)}</p>`;
  }
  slot.querySelectorAll("[data-open]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); ctx.onOpen(a.dataset.open); }));
}

// KV cache for one sequence at a frozen context: one bar per model (log scale), plain-MHA baseline behind it in grey,
// one GPU's HBM as dashed lines
function kvBars(fz, accent) {
  const hl = new Set(accent || []);
  const rows = fz.rows, W = 760, rowH = 34, L = 190, R = 90, T = 26, H = T + rows.length * rowH + 26;
  const vals = rows.flatMap((r) => [r.kv, r.mha].filter(Boolean)).concat([80e9, 288e9]);
  const lo = 10 ** Math.floor(Math.log10(Math.min(...vals))), hi = 10 ** Math.ceil(Math.log10(Math.max(...vals)));
  const X = (v) => L + (Math.log10(v / lo) / Math.log10(hi / lo)) * (W - L - R);
  const gb = (v) => (v >= 1e12 ? `${+(v / 1e12).toFixed(1)} TB` : `${v >= 1e10 ? Math.round(v / 1e9) : +(v / 1e9).toFixed(1)} GB`);
  let s = `<svg viewBox="0 0 ${W} ${H}" class="rp-bars" role="img" aria-label="${esc(t("rep.kv_axis"))}">`;
  for (let v = lo; v <= hi * 1.0001; v *= 10) s += `<line x1="${X(v)}" x2="${X(v)}" y1="${T - 6}" y2="${H - 22}" class="grid"/><text x="${X(v)}" y="${H - 6}" text-anchor="middle" class="ax">${gb(v)}</text>`;
  rows.forEach((r, i) => {
    const y = T + i * rowH;
    if (r.mha) s += `<rect x="${L}" y="${y + 6}" width="${X(r.mha) - L}" height="${rowH - 12}" class="b-mha"><title>${esc(t("rep.kv_mha"))}: ${gb(r.mha)}</title></rect>`;
    s += `<rect x="${L}" y="${y + 10}" width="${Math.max(2, X(r.kv) - L)}" height="${rowH - 20}" class="b-kv${r.ctx >= fz.ctx ? "" : " short"}${hl.has(r.id) ? " hl" : ""}"><title>${esc(r.label)}: ${gb(r.kv)}</title></rect>`;
    s += `<text x="${L - 10}" y="${y + rowH / 2 + 4}" text-anchor="end" class="lab"><a href="#" data-open="${esc(r.id)}">${esc(r.label)}</a></text>`;
    s += `<text x="${X(Math.max(r.kv, r.mha || 0)) + 6}" y="${y + rowH / 2 + 4}" class="val${hl.has(r.id) ? " hl" : ""}">${gb(r.kv)}</text>`;
  });
  for (const [v, lab, end] of [[80e9, "H100 80 GB", true], [288e9, "MI355X 288 GB", false]]) {   // labels on either side
    s += `<line x1="${X(v)}" x2="${X(v)}" y1="${T - 10}" y2="${H - 22}" class="tr-ref"/><text x="${X(v) + (end ? -4 : 4)}" y="${T - 12}"${end ? ' text-anchor="end"' : ""} class="tr-ref-l">${lab}</text>`;
  }
  s += `</svg>`;
  const key = `<div class="tr-key"><span><i class="sw kv"></i>${t("rep.kv_model", { ctx: fz.ctx >= 1048576 ? `${fz.ctx / 1048576}M` : `${fz.ctx / 1024}K` })}</span>${
    rows.some((r) => r.mha) ? `<span><i class="sw mha"></i>${t("rep.kv_mha")}</span>` : ""}${rows.some((r) => !(r.ctx >= fz.ctx)) ? `<span><i class="sw kv short"></i>${t("rep.kv_short")}</span>` : ""}</div>`;
  return s + key;
}

// ------------------------------------------------------------------ interaction
function wire(root, rep, ctx, mode) {
  const N = rep.slides.length;
  const mountIn = (el) => el.querySelectorAll("[data-fig]").forEach((slot) => mountFig(slot, rep, ctx));
  root.querySelector("[data-list]").addEventListener("click", (e) => { e.preventDefault(); repUi.id = null; renderReports(root, ctx); ctx.onState?.(); });
  root.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => { repUi.mode = b.dataset.mode; renderReports(root, ctx); ctx.onState?.(); }));
  feedbackMenu(root.querySelector("[data-feedback]"), () =>     // where: report, slide or section
    `${rep.title} (${repUi.id}), ${mode === "slides" ? t("fb.slide", { n: repUi.s + 1, of: N }) : t("fb.article")}`);
  root.querySelector("[data-print]").addEventListener("click", async () => {
    root.querySelectorAll(".slide, .rp-sec").forEach(mountIn);
    await new Promise((r) => setTimeout(r, 600));          // let figures draw before the print dialog
    window.print();
  });
  root.querySelectorAll("[data-idea]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); ctx.onIdea(a.dataset.idea); }));
  root.querySelectorAll("[data-rep]").forEach((a) => a.addEventListener("click", (e) => {    // another report (series parts, cross-links)
    e.preventDefault(); Object.assign(repUi, { id: a.dataset.rep, s: 0 }); renderReports(root, ctx); ctx.onState?.(); window.scrollTo(0, 0);
  }));
  root.querySelectorAll(".rp-stage [data-open], .rp-article [data-open]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); ctx.onOpen(a.dataset.open); }));
  root.querySelectorAll("[data-src]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    const li = root.querySelector(`#src-${CSS.escape(a.dataset.src)}`);
    if (li) { li.classList.remove("flash"); void li.offsetWidth; li.classList.add("flash"); if (mode === "article") li.scrollIntoView({ block: "center", behavior: "smooth" }); }
  }));

  if (mode === "article") {
    const io = new IntersectionObserver((es) => es.forEach((en) => { if (en.isIntersecting) { mountIn(en.target); io.unobserve(en.target); } }), { rootMargin: "400px" });
    root.querySelectorAll(".rp-sec").forEach((s) => io.observe(s));
    const at = root.querySelector(`.rp-sec[data-i="${repUi.s}"]`);
    if (repUi.s > 0 && at) at.scrollIntoView();
    return;
  }

  const slides = [...root.querySelectorAll(".slide")], over = root.querySelector(".rp-over"), stage = root.querySelector(".rp-stage");
  const show = (i) => {
    repUi.s = Math.max(0, Math.min(N - 1, i));
    slides.forEach((el, j) => el.classList.toggle("on", j === repUi.s));
    root.querySelector("[data-no]").textContent = `${repUi.s + 1} / ${N}`;
    mountIn(slides[repUi.s]);
    ctx.onState?.();
  };
  const overview = (on) => {
    over.hidden = !on; stage.hidden = on;
    root.querySelector("[data-overview]").setAttribute("aria-pressed", String(on));
    over.querySelectorAll(".rp-thumb").forEach((b, j) => b.classList.toggle("cur", j === repUi.s));
  };
  root.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => show(repUi.s + +b.dataset.go)));
  root.querySelector("[data-overview]").addEventListener("click", () => overview(over.hidden));
  over.querySelectorAll("[data-to]").forEach((b) => b.addEventListener("click", () => { overview(false); show(+b.dataset.to); }));
  keyHandler = (e) => {
    if (document.body.dataset.view !== "reports" || !repUi.id || e.target.closest("input, select, textarea")) return;
    const k = e.key;
    if (k === "ArrowRight" || k === "PageDown" || (k === " " && !e.shiftKey)) { e.preventDefault(); show(repUi.s + 1); }
    else if (k === "ArrowLeft" || k === "PageUp" || (k === " " && e.shiftKey)) { e.preventDefault(); show(repUi.s - 1); }
    else if (k === "Home") show(0);
    else if (k === "End") show(N - 1);
    else if (k === "o" || k === "O") overview(over.hidden);
    else if (k === "Escape" && !over.hidden) overview(false);
  };
  document.addEventListener("keydown", keyHandler);
  let sx = null;                                           // swipe left / right (not on a diagram, which pans)
  stage.addEventListener("touchstart", (e) => { sx = e.target.closest(".attn-diag") ? null : e.touches[0].clientX; }, { passive: true });
  stage.addEventListener("touchend", (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx; sx = null;
    if (Math.abs(dx) > 50) show(repUi.s + (dx < 0 ? 1 : -1));
  });
  mountIn(slides[repUi.s]);
}

