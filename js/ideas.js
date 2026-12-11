// Ideas view: the design ideas behind the catalogue, grouped by category (cards) or drawn as a
// lineage over time (one lane per category, arrows from an idea to the ideas that refine it).
// Data: data/ideas.json, built by tools/build_ideas.py (adopters come from the weights).
import { pinLabels } from "./pin.js?v=5332bd85e9";
import { esc } from "./format.js?v=5332bd85e9";
import { dateValue } from "./diff.js?v=5332bd85e9";
import { t } from "./i18n.js?v=5332bd85e9";

const STATUS = ["mainstream", "spreading", "niche", "revived", "precursor", "abandoned"];
// area: one of ideas.areas (model architecture, training & release, inference / training / RL systems);
// all: systems areas show essential ideas unless this is set. Exported so app.js can keep it in the URL.
export const ideasUi = { area: "architecture", mode: "cards", all: false };
const ui = ideasUi;

export function renderIdeas(root, ctx) {
  const { ideas, catalog, onOpen, onFamily, onAttn, onChange } = ctx;
  const famName = Object.fromEntries(catalog.families.map((f) => [f.key, f.family]));
  const byId = Object.fromEntries(ideas.ideas.map((i) => [i.id, i]));
  const children = {};
  for (const i of ideas.ideas) if (i.evolved_from) (children[i.evolved_from] ||= []).push(i);
  const areas = (ideas.areas || []).filter((a) => ideas.ideas.some((i) => i.area === a.id));
  if (!areas.some((a) => a.id === ui.area)) ui.area = areas[0]?.id || "architecture";
  const area = areas.find((a) => a.id === ui.area) || {};
  const inArea = (i) => i.area === ui.area || (i.also || []).includes(ui.area);
  const shown = (i) => !area.systems || ui.all || i.level === "essential";
  const keep = (i) => inArea(i) && shown(i);
  const list = ideas.ideas.filter(keep);
  const rerender = () => { renderIdeas(root, ctx); onChange?.(); };

  const seg = (name, vals, cur, label) => `<div class="seg" data-seg="${name}">${vals.map((v) =>
    `<button data-v="${v}" aria-checked="${v === cur}">${label(v)}</button>`).join("")}</div>`;
  const all = ideas.ideas.filter(inArea);
  const counts = STATUS.map((s) => [s, all.filter((i) => i.status === s).length]).filter(([, n]) => n);
  let h = `<div class="view-head"><div><h2>${t("nav.ideas")}</h2>
      <div class="sub">${t("ideas.sub", { n: all.length })} · ${counts.map(([s, n]) => `<span class="st st-${s}">${t("ideas.status." + s)}</span> ${n}`).join(" ")}</div></div>
      <div class="ideas-ctl">${seg("mode", ["cards", "lineage"], ui.mode, (v) => t("ideas.mode." + v))}</div></div>`;
  h += `<div class="ideas-areas" role="tablist">${areas.map((a) =>
    `<button role="tab" data-area="${esc(a.id)}" aria-selected="${a.id === ui.area}">${esc(a.name)}<span class="n">${ideas.ideas.filter((i) => i.area === a.id).length}</span></button>`).join("")}</div>`;
  if (area.intro) h += `<p class="ideas-area-intro">${esc(area.intro)}</p>`;
  if (area.systems) {
    h += mapHtml(area, ideas.ideas.filter(inArea), byId);
    if (area.table) h += tableHtml(area, all, byId, famName);
    const nEss = all.filter((i) => i.level === "essential").length;
    h += `<div class="ideas-level">${seg("all", ["0", "1"], ui.all ? "1" : "0", (v) => (v === "1" ? t("ideas.show_all", { n: all.length }) : t("ideas.show_essential", { n: nEss })))}
      <span class="sub">${["essential", "standard", "advanced"].map((l) => `<span class="lv lv-${l}">${t("ideas.level." + l)}</span>`).join(" ")}</span></div>`;
  }
  const usedLbl = Object.fromEntries((ideas.areas || []).map((a) => [a.id, a.used_label || t("ideas.used_in")]));
  h += ui.mode === "cards" ? cards(ideas.categories, list, { byId, children, famName, area, usedLbl })
                           : `<div class="tl-wrap">${lineage(root, homeFirst(ideas.categories, area.id), list, byId)}</div>`;
  root.innerHTML = h;
  pinLabels(root.querySelector(".tl-wrap"));            // lineage: lane names stay visible, phones open at the latest years

  root.querySelectorAll("[data-tg] .tg-h button").forEach((b) => b.addEventListener("click", () => {
    const tb = b.closest("[data-tg]"), open = tb.classList.toggle("shut") === false;
    b.setAttribute("aria-expanded", open);
    tgOpen.set(tb.dataset.tg, open);
  }));
  root.querySelectorAll("[data-area]").forEach((b) => b.addEventListener("click", () => { ui.area = b.dataset.area; rerender(); }));
  root.querySelectorAll("[data-seg] button").forEach((b) => b.addEventListener("click", () => {
    const k = b.parentElement.dataset.seg;
    ui[k] = k === "all" ? b.dataset.v === "1" : b.dataset.v;
    rerender();
  }));
  root.querySelectorAll("[data-open]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    onOpen(a.dataset.open, a.dataset.block || undefined, a.dataset.level ? +a.dataset.level : undefined);
  }));
  root.querySelectorAll("[data-attn-model]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    onAttn?.(a.dataset.attnModel, a.dataset.attnWhich || null, a.dataset.attnPreset ? JSON.parse(a.dataset.attnPreset) : null);
  }));
  root.querySelectorAll("[data-fam]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); onFamily(a.dataset.fam); }));
  root.querySelectorAll("[data-idea]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    const id = a.dataset.idea, it = byId[id];
    if (!it) return;
    if (ui.mode !== "cards" || !keep(it)) {           // switch to the area / level that shows it
      ui.mode = "cards";
      if (!inArea(it)) ui.area = it.area;
      if (!shown(it) || (it.level && it.level !== "essential")) ui.all = ui.all || it.level !== "essential";
      rerender();
    }
    const card = root.querySelector(`#idea-${CSS.escape(id)}`);
    if (card) { card.scrollIntoView({ behavior: "smooth", block: "center" }); card.classList.add("flash"); setTimeout(() => card.classList.remove("flash"), 1200); }
  }));
}

const LV = ["essential", "standard", "advanced"];
// the area's own problem groups first, then the groups of ideas shared from other areas
const homeFirst = (cats, id) => [...cats].sort((a, b) => (a.area !== id) - (b.area !== id));

// ------------------------------------------------------------------ map (systems areas)
// One row per layer of the stack, one chip per idea; level sets the chip's weight. Ideas whose home is
// another area carry a ↗.
function mapHtml(area, items, byId) {
  let h = `<div class="ideas-map${(area.layers || []).some((l) => l.spec) ? " has-spec" : ""}" aria-label="${esc(area.name)}">`;
  for (const l of area.layers || []) {
    const row = items.filter((i) => i.layer === l.id || (i.area !== area.id && (i.also_layer?.[area.id] === l.id)))
      .sort((a, b) => (a.area !== area.id) - (b.area !== area.id) || LV.indexOf(a.level) - LV.indexOf(b.level));
    if (!row.length) continue;
    const spec = l.spec ? (l.spec_url ? `<a class="im-spec" href="${esc(l.spec_url)}" target="_blank" rel="noopener">${esc(l.spec)}</a>` : `<span class="im-spec">${esc(l.spec)}</span>`) : "";
    h += `<div class="im-row"><div class="im-lbl"><span>${esc(l.name)}${spec}</span></div><div class="im-chips">${row.map((i) =>
      `<a href="#" class="im-chip lv-${i.level || "standard"}" data-idea="${esc(i.id)}" title="${esc(i.summary)}">${esc(i.short || i.name)}${i.area !== area.id ? " ↗" : ""}</a>`).join("")}</div></div>`;
  }
  return h + `</div>`;
}

// ------------------------------------------------------------------ comparison table (areas with `table`)
// One row per idea of the area that has `facts`, in map order (layer, then level); the name opens the card.
// An area with `tools` lists those instead (reliability): one row per tool, its name links out, and the
// last column links to the cards of the ideas it implements.
function tableHtml(area, items, byId, famName = {}) {
  const cols = area.table || [];
  if (area.tools?.length) {
    const groups = area.tool_groups?.length ? area.tool_groups : [{ id: "" }];
    let body = "";
    for (const g of groups) {
      const rows = area.tools.filter((tl) => (tl.group || "") === g.id);
      if (!rows.length) continue;
      const key = `${area.id}:${g.id}`, open = tgOpen.get(key) ?? (!g.id || !!g.open);
      body += `<tbody${g.id ? ` class="tg${open ? "" : " shut"}" data-tg="${esc(key)}"` : ""}>`;
      if (g.id) body += `<tr class="tg-h"><th colspan="${cols.length + 2}"><button type="button" aria-expanded="${open}"><span class="tg-ar">▸</span>${esc(g.name)} <span class="n">${rows.length}</span></button></th></tr>`;
      body += rows.map((tl) => toolRow(tl, cols, byId, famName)).join("") + `</tbody>`;
    }
    return `<div class="tbl-wrap ideas-tbl-wrap"><table class="ideas-tbl"><thead><tr><th></th>${cols.map((c) => `<th>${esc(c.name)}</th>`).join("")}<th>${t("ideas.tbl_ideas")}</th></tr></thead>${body}</table></div>`;
  }
  const lay = (area.layers || []).map((l) => l.id);
  const rows = items.filter((i) => i.area === area.id && i.facts)
    .sort((a, b) => lay.indexOf(a.layer) - lay.indexOf(b.layer) || LV.indexOf(a.level) - LV.indexOf(b.level));
  if (!rows.length) return "";
  return `<div class="tbl-wrap ideas-tbl-wrap"><table class="ideas-tbl"><thead><tr><th></th>${cols.map((c) => `<th>${esc(c.name)}</th>`).join("")}</tr></thead><tbody>${
    rows.map((i) => `<tr><th><a href="#" data-idea="${esc(i.id)}">${esc(i.short || i.name)}</a></th>${cols.map((c) => `<td>${esc(i.facts[c.id] ?? "")}</td>`).join("")}</tr>`).join("")
  }</tbody></table></div>`;
}

// Tool groups the reader opened or closed (area:group -> open); groups marked `open` start open.
const tgOpen = new Map();
// One tool row: name (links out) with a status tag when not active, its facts, the ideas it implements.
// The `used` column also links the catalogue families the tool is documented to have trained.
function toolRow(tl, cols, byId, famName) {
  const nm = tl.url ? `<a href="${esc(tl.url)}" target="_blank" rel="noopener" class="ext">${esc(tl.name)}</a>` : esc(tl.name);
  const st = tl.status ? `<span class="tl-st tl-st-${esc(tl.status)}">${t("ideas.tool_status." + tl.status)}</span>` : "";
  const cell = (c) => {
    let v = esc(tl.facts?.[c.id] ?? "");
    if (c.id === "used" && tl.fams?.length)
      v = tl.fams.map((f) => `<a href="#" data-fam="${esc(f)}">${esc(famName[f] || f)}</a>`).join(", ") + (v ? ` · ${v}` : "");
    return `<td>${v}</td>`;
  };
  return `<tr><th>${nm}${st}</th>${cols.map(cell).join("")}<td>${
    (tl.ideas || []).filter((x) => byId[x]).map((x) => `<a href="#" data-idea="${esc(x)}">${esc(byId[x].short || byId[x].name)}</a>`).join(", ")}</td></tr>`;
}

// ------------------------------------------------------------------ cards
function cards(categories, list, { byId, children, famName, area, usedLbl }) {
  let h = `<div class="ideas">`;
  const home = list.filter((i) => i.area === area.id), shared = list.filter((i) => i.area !== area.id);
  for (const c of categories) {
    const items = home.filter((i) => i.category === c.id);
    if (!items.length) continue;
    h += `<h3 class="ideas-cat">${esc(c.name)}</h3>${c.intro ? `<p class="ideas-intro">${esc(c.intro)}</p>` : ""}<div class="ideas-grid">`;
    for (const i of items) h += card(i, byId, children, famName, usedLbl);
    h += `</div>`;
  }
  if (shared.length) {
    h += `<h3 class="ideas-cat">${t("ideas.shared")}</h3><div class="ideas-grid">`;
    for (const i of shared) h += card(i, byId, children, famName, usedLbl);
    h += `</div>`;
  }
  return h + `</div>`;
}

function card(i, byId, children, famName, usedLbl = {}) {
  const o = i.origin || {};
  const link = (x) => (x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.what || x.url)}</a>` : esc(x.what || ""));
  let h = `<article class="idea st-${i.status}" id="idea-${esc(i.id)}">
    <header><h4>${esc(i.name)}</h4>
      <span class="st st-${i.status}">${i.status === "abandoned" ? "✕ " : ""}${t("ideas.status." + i.status)}</span>
      ${i.level ? `<span class="lv lv-${i.level}">${t("ideas.level." + i.level)}</span>` : ""}</header>
    <p class="sum">${esc(i.summary)}</p>
    <dl class="kv idea-kv">
      <dt>${t("ideas.why")}</dt><dd>${esc(i.motivation)}</dd>
      <dt>${t("ideas.origin")}</dt><dd>${esc(o.who)} · ${link(o)}${o.date ? ` · <span class="nw">${esc(String(o.date))}</span>` : ""}</dd>`;
  if (i.shipped) h += `<dt>${t("ideas.shipped")}</dt><dd>${esc(i.shipped.who)} · ${link(i.shipped)} · <span class="nw">${esc(String(i.shipped.date))}</span></dd>`;
  const f = i.first_in_catalog;
  if (f) h += `<dt>${t("ideas.first")}</dt><dd><a href="#" data-open="${esc(f.id)}">${esc(famName[f.family] || f.family)} ${esc(f.model)}</a> · <span class="nw">${esc(f.released)}</span></dd>`;
  if (i.attn_links?.length) {                     // the attention page of models that show it
    h += `<dt>${t("ideas.attn_calc")}</dt><dd>${i.attn_links.map((l) => `<a href="#" data-attn-model="${esc(l.id)}" data-attn-which="${esc(l.which || "")}">${esc(l.label)}</a>`).join(" · ")}</dd>`;
  }
  if (i.see?.length) {                            // hand-picked views of this site that show the idea at work
    h += `<dt>${t("ideas.see")}</dt><dd>${i.see.map((l) => {
      if (!l.attn) return `<a href="#" data-open="${esc(l.model)}" data-block="${esc(l.block || "")}" data-level="${l.level || ""}">${esc(l.label)}</a>`;
      const pre = esc(JSON.stringify({ phase: l.phase, B: l.B, kv: l.kv, mla: l.mla }));
      return `<a href="#" data-attn-model="${esc(l.model)}" data-attn-which="${esc(l.attn || "")}" data-attn-preset="${pre}">${esc(l.label)}</a>`;
    }).join("<br>")}</dd>`;
  }
  if (i.evolved_from && byId[i.evolved_from]) h += `<dt>${t("ideas.from")}</dt><dd><a href="#" data-idea="${esc(i.evolved_from)}">${esc(byId[i.evolved_from].name)}</a></dd>`;
  if (children[i.id]) h += `<dt>${t("ideas.into")}</dt><dd>${children[i.id].map((c) => `<a href="#" data-idea="${esc(c.id)}">${esc(c.name)}</a>`).join(", ")}</dd>`;
  h += `</dl>`;
  h += gainsHtml(i);
  if (i.adopters?.length) {
    h += `<div class="adopt"><span class="lbl">${t("ideas.adopters")}</span>`;
    for (const a of i.adopters) {
      const span = a.first === a.last ? esc(a.first) : `${esc(a.first)} → ${esc(a.last)}`;
      h += `<a href="#" class="chip fam${a.current ? "" : " old"}" data-fam="${esc(a.family)}" title="${span} · ${t("ideas.n_models", { n: a.models })}${a.current ? "" : " · " + t("ideas.not_latest")}">${esc(a.name || famName[a.family] || a.family)}${a.current ? "" : " ⌁"}</a>`;
    }
    h += `</div>`;
  } else if (i.detect && !i.adopters_extra?.length) {
    h += `<div class="adopt muted">${t("ideas.none")}</div>`;
  }
  if (i.adopters_extra?.length) h += `<div class="adopt"><span class="lbl">${t(i.adopters?.length ? "ideas.also" : "ideas.known")}</span>${i.adopters_extra.map((x) => `<span class="chip extra">${esc(x)}</span>`).join("")}</div>`;
  if (i.frameworks?.length) {
    h += `<div class="adopt"><span class="lbl">${esc(usedLbl[i.area] || t("ideas.used_in"))}</span>${i.frameworks.map((f) => {
      const tip = esc(f.note || "");
      return f.url ? `<a class="chip fw" href="${esc(f.url)}" target="_blank" rel="noopener" title="${tip}">${esc(f.name)}</a>`
                   : `<span class="chip fw" title="${tip}">${esc(f.name)}</span>`;
    }).join("")}</div>`;
  }
  const rel = (i.related || []).filter((x) => byId[x]);
  if (rel.length) h += `<div class="adopt"><span class="lbl">${t("ideas.related")}</span>${rel.map((x) => `<a href="#" class="chip rel" data-idea="${esc(x)}">${esc(byId[x].name)}</a>`).join("")}</div>`;
  if (i.status_note) h += `<p class="note-st">${esc(i.status_note)}</p>`;
  return h + `</article>`;
}

// ------------------------------------------------------------------ gains & costs
const fmtBytes = (v) => (v >= 2 ** 30 ? `${(v / 2 ** 30).toFixed(v >= 10 * 2 ** 30 ? 0 : 1)} GiB` : `${(v / 2 ** 20).toFixed(0)} MiB`);
const fmtFl = (v) => (v >= 1e12 ? `${(v / 1e12).toFixed(1)} TFLOP` : v >= 1e9 ? `${(v / 1e9).toFixed(v >= 1e10 ? 0 : 1)} GFLOP` : `${(v / 1e6).toFixed(0)} MFLOP`);
const fmtCtx = (n) => (n >= 1048576 ? `${n / 1048576}M` : `${Math.round(n / 1024)}K`);
const FMT = { kv: fmtBytes, attn: fmtFl, active: (v) => `${(v * 100).toFixed(0)}%` };

const note = (i, c) => i.compare?.[c.ci]?.note ?? c.note;    // the compare list carries the translation

function gainsHtml(i) {
  let h = "";
  if (i.gains?.length || i.computed?.length) {
    h += `<div class="gains"><span class="lbl">${t(i.gains?.length ? "ideas.gains" : "ideas.measured")}</span><ul>`;
    for (const g of i.gains || []) {
      h += `<li><b>${esc(g.metric)}:</b> ${esc(g.value)} <span class="vs">${t("ideas.vs")} ${esc(g.vs)} · ${esc(g.setting)}</span> <a href="${esc(g.source)}" target="_blank" rel="noopener" class="src">${t("num.source")}</a></li>`;
    }
    h += `</ul>`;
    for (const c of i.computed || []) {
      const a = c.a.value, b = c.b.value, mx = Math.max(a, b) || 1, f = FMT[c.metric];
      const d = a ? (b - a) / a : 0;
      const pct = `${d > 0 ? "+" : "−"}${Math.abs(d * 100).toFixed(Math.abs(d) < 0.1 ? 1 : 0)}%`;
      const what = t("ideas.metric." + c.metric) + (c.ctx ? ` · ${t("ideas.at_ctx", { n: fmtCtx(c.ctx) })}` : "");
      h += `<div class="cmpd"><div class="cmpd-h">${what} <span class="delta ${d <= 0 ? "down" : "up"}">${pct}</span></div>
        <div class="cmpd-row"><a href="#" data-open="${esc(c.a.id)}">${esc(c.a.label)}</a><span class="bar1"><i style="width:${(a / mx) * 100}%"></i></span><span class="v">${f(a)}</span></div>
        <div class="cmpd-row"><a href="#" data-open="${esc(c.b.id)}">${esc(c.b.label)}</a><span class="bar1 b"><i style="width:${(b / mx) * 100}%"></i></span><span class="v">${f(b)}</span></div>
        ${note(i, c) ? `<div class="cmpd-note">${t("ideas.computed_note")} ${esc(note(i, c))}</div>` : ""}</div>`;
    }
    h += `</div>`;
  }
  if (i.costs?.length) {
    h += `<div class="costs"><span class="lbl">${t("ideas.costs")}</span><ul>${i.costs.map((c) =>
      `<li>${esc(c.text)}${c.source ? ` <a href="${esc(c.source)}" target="_blank" rel="noopener" class="src">${t("num.source")}</a>` : ""}</li>`).join("")}</ul></div>`;
  }
  return h;
}

// ------------------------------------------------------------------ lineage
function lineage(root, categories, list, byId) {
  const cats = categories.filter((c) => list.some((i) => i.category === c.id));
  const pts = list.map((i) => {
    const t0 = i.origin?.date ? dateValue(String(i.origin.date)) : null;   // undated ideas are left off the timeline
    const ship = i.shipped?.date ? dateValue(String(i.shipped.date)) : null;
    const first = i.first_in_catalog ? dateValue(i.first_in_catalog.released) : null;
    const t1 = Math.max(...[ship, first].filter((v) => v != null && v > t0 + 0.05), -Infinity);
    return { i, t0, t1: Number.isFinite(t1) ? t1 : null };
  }).filter((p) => p.t0 != null);
  const lo = Math.floor(Math.min(...pts.map((p) => p.t0))), hi = Math.ceil(Math.max(...pts.map((p) => p.t1 ?? p.t0)) + 0.1);
  const W = Math.max(1000, root.clientWidth - 40), left = 215, top = 40, rowH = 26;
  const x = (v) => left + ((v - lo) / (hi - lo)) * (W - left - 140);
  const lw = (s) => [...s].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e80 ? 11.5 : 6.1), 0) + 14;

  // rows inside each lane: greedy, by start time, label to the right of the dot
  const laneRows = {}, pos = {};
  for (const p of [...pts].sort((a, b) => a.t0 - b.t0)) {
    const rows = (laneRows[p.i.category] ||= []);
    const x0 = x(p.t0) - 6, x1 = Math.max(x(p.t1 ?? p.t0) + 4, x(p.t0) - 4 + lw(short(p.i)));
    let r = rows.findIndex((right) => x0 > right + 8);
    if (r < 0) { r = rows.length; rows.push(0); }
    rows[r] = x1;
    pos[p.i.id] = { p, r };
  }
  let y = top;
  const laneY = {};
  for (const c of cats) { laneY[c.id] = y; y += Math.max(1, laneRows[c.id]?.length || 1) * rowH + 14; }
  const H = y + 24;
  const yOf = (id) => laneY[pos[id].p.i.category] + pos[id].r * rowH + 18;   // dot / bar; the label sits above

  let s = `<svg class="tl ideas-tl" width="${W}" height="${H}" role="img" aria-label="${t("ideas.lineage_aria")}">
    <defs><marker id="ia" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" class="ia-head"/></marker></defs>`;
  for (let v = lo; v <= hi; v++) {
    s += `<line x1="${x(v)}" x2="${x(v)}" y1="${top - 10}" y2="${H - 20}" class="grid-y"/><text x="${x(v) + 4}" y="${top - 16}" class="tl-year">${v}</text>`;
  }
  for (const c of cats) {
    const yy = laneY[c.id] - 6;
    s += `<line x1="8" x2="${W - 20}" y1="${yy}" y2="${yy}" class="lane"/><text x="8" y="${yy + 18}" class="tl-fam lane-name pin">${esc(c.name)}</text>`;
  }
  // evolved-from arrows: from the parent's dot to the child's dot
  for (const { p } of Object.values(pos)) {
    const par = p.i.evolved_from;
    if (!par || !pos[par]) continue;
    const ax = x(pos[par].p.t0), ay = yOf(par), bx = x(p.t0), by = yOf(p.i.id);
    const mx = (ax + bx) / 2;
    s += `<path d="M${ax} ${ay} C${mx} ${ay} ${mx} ${by} ${bx - 6} ${by}" class="ia" marker-end="url(#ia)"/>`;
  }
  for (const { p } of Object.values(pos)) {
    const i = p.i, cy = yOf(i.id), cx = x(p.t0), st = i.status;
    const tip = `${i.name} · ${i.origin.who}${i.origin.date ? ` · ${i.origin.date}` : ""}${i.first_in_catalog ? ` · ${t("ideas.first")}: ${i.first_in_catalog.model} (${i.first_in_catalog.released})` : ""}`;
    if (p.t1) s += `<line x1="${cx}" x2="${x(p.t1)}" y1="${cy}" y2="${cy}" class="ib st-${st}"/><circle cx="${x(p.t1)}" cy="${cy}" r="3" class="ie st-${st}"/>`;
    s += st === "abandoned"
      ? `<path d="M${cx - 4} ${cy - 4}L${cx + 4} ${cy + 4}M${cx + 4} ${cy - 4}L${cx - 4} ${cy + 4}" class="ix"/>`
      : `<circle cx="${cx}" cy="${cy}" r="5" class="id st-${st}${st === "precursor" ? " hollow" : ""}"/>`;
    s += `<a href="#" data-idea="${esc(i.id)}"><text x="${cx - 4}" y="${cy - 7}" class="il st-${st}">${esc(short(i))}<title>${esc(tip)}</title></text></a>`;
  }
  s += `<text x="${left}" y="${H - 4}" class="note-svg">${t("ideas.lineage_note")}</text></svg>`;
  return s;
}

// lineage labels: the name without the parenthesised acronym expansion
const short = (i) => i.short || i.name.replace(/\s*\(([^)]*)\)\s*$/, (m, a) => (a.length <= 6 ? ` (${a})` : ""));
