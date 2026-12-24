// LLM Atlas (repo: model-vis): model view (design.md §8). Loads catalog.json once and one model file on demand.
import { buildGraph } from "./graph.js?v=7b4a54531e";
import { Renderer } from "./render.js?v=7b4a54531e";
import { renderPanel } from "./panel.js?v=7b4a54531e";
import { esc, layersLabel } from "./format.js?v=7b4a54531e";
import { renderFamily } from "./family.js?v=7b4a54531e";
import { renderTimeline } from "./timeline.js?v=7b4a54531e";
import { renderCompare } from "./compare.js?v=7b4a54531e";
import { initSheet } from "./sheet.js?v=7b4a54531e";
import { renderIdeas, ideasUi } from "./ideas.js?v=7b4a54531e";
import { renderTrends } from "./trends.js?v=7b4a54531e";
import { renderReports, repUi } from "./reports.js?v=7b4a54531e";
import { renderAttn, attnKinds } from "./attn.js?v=7b4a54531e";
import { initLearn } from "./learn.js?v=7b4a54531e";
import { feedbackMenu } from "./feedback.js?v=7b4a54531e";
import { initI18n, t, getLang, setLang, LANGS, loadOverlay, overlay } from "./i18n.js?v=7b4a54531e";

const DEFAULT_MODEL = "deepseek-ai/DeepSeek-V4-Pro";
const DEFAULT_FAMILY = "deepseek";                     // Family tab opened before any model or family was picked   // Model tab opened before any model was picked
const DEFAULT_COMPARE = ["deepseek-ai/DeepSeek-V3", "moonshotai/Kimi-K2-Instruct", "Qwen/Qwen3-235B-A22B", "zai-org/GLM-4.5"];

const $ = (id) => document.getElementById(id);
const elk = new ELK();
const SIG_COLORS = ["#6aa9ff", "#4fd1a5", "#e8b04f", "#ea7fc0", "#9b8cff", "#f2916b", "#5fd0d6", "#c7d45f", "#d08af0", "#8a96a6"];

const state = {
  catalog: null, blocks: null, model: null, entry: null, family: null, generation: null,
  level: 1, expanded: new Set(), collapsed: new Set(), selected: null, built: null,
  view: "model", famKey: null, cmp: [], cmpDiff: false,
  attn: {},                                     // attention-analysis page: kind, phase, inputs
};
const cache = new Map();

const sheet = initSheet($("model-view"), $("panel"), $("sheet-grip"));   // phones: the panel is a bottom sheet
// Phones: raise the sheet after a tap, but wait for a possible second tap (double tap expands the block),
// and keep the tapped block in view above the sheet.
let sheetTimer = 0;
const raiseSheet = (id) => {
  clearTimeout(sheetTimer);
  sheetTimer = setTimeout(() => { const h = sheet.open(); if (h) renderer.reveal(id, $("model-view").getBoundingClientRect().bottom - h); }, 350);
};
const renderer = new Renderer($("svg"), $("tooltip"), {
  onSelect: (id) => { state.selected = id; state.clickedLayer = null; redrawSelection(); pushHash(); if (id) raiseSheet(id); },
  onToggle: (id) => { clearTimeout(sheetTimer); toggle(id); },
});

// ------------------------------------------------------------------ URL state (D1)
// The page is named in the query string (?model=, ?fam=, ?idea=, ?view=, plus ?lang=): search engines
// index each query as its own page, and ignore the #hash. Display state (level, open blocks, selection,
// compare list, attention kind) stays in the hash. Older links with everything in the hash still work.
function readHash() {
  const q = new URLSearchParams(location.search), hh = new URLSearchParams(location.hash.slice(1));
  const get = (k) => q.get(k) ?? hh.get(k);
  const model = get("model"), fam = get("fam"), idea = get("idea"), report = get("report");
  return {
    model,
    level: +get("level") || 1,
    open: new Set((get("open") || "").split(",").filter(Boolean)),
    closed: new Set((get("closed") || "").split(",").filter(Boolean)),
    sel: get("sel"),
    view: get("view") || (report ? "reports" : idea ? "ideas" : fam ? "family" : model ? "model" : "timeline"),   // bare address: the Timeline
    fam,
    idea,
    cmp: get("cmp") ? get("cmp").split(",") : null,
    diff: get("diff") === "1",
    ak: get("ak"),
    area: get("area"),
    report, slide: Math.max(0, (+get("s") || 1) - 1), mode: get("m"),
  };
}
function pushHash() {
  const q = new URLSearchParams(), h = new URLSearchParams();
  const v = state.view;
  if (v === "model") {
    if (!state.model) return;
    q.set("model", state.model.id);
    h.set("level", state.level);
    if (state.expanded.size) h.set("open", [...state.expanded].join(","));
    if (state.collapsed.size) h.set("closed", [...state.collapsed].join(","));
    if (state.selected) h.set("sel", state.selected);
  } else if (v === "family") {
    if (state.famKey) q.set("fam", state.famKey); else q.set("view", "family");
  } else if (v === "ideas") {
    if (state.idea) q.set("idea", state.idea);
    else { q.set("view", "ideas"); if (ideasUi.area !== "architecture") q.set("area", ideasUi.area); }
  } else if (v === "attn") {
    q.set("view", "attn");
    if (state.model) { q.set("model", state.model.id); if (state.attn.kind) h.set("ak", state.attn.kind); }
  } else if (v === "compare") {
    q.set("view", "compare");
    h.set("cmp", state.cmp.join(","));
    if (state.cmpDiff) h.set("diff", "1");
  } else if (v === "reports" && repUi.id) {
    q.set("report", repUi.id);
    if (repUi.s) h.set("s", repUi.s + 1);
    if (repUi.mode) h.set("m", repUi.mode);
  } else if (v !== "timeline") q.set("view", v);
  const lang = new URLSearchParams(location.search).get("lang");
  if (lang) q.set("lang", lang);
  const qs = q.toString().replace(/%2F/gi, "/"), hs = h.toString();   // "/" is legal in a query: keep model ids readable
  history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + (hs ? "#" + hs : ""));
  setMeta(qs);
}

// Page title, description and canonical URL for the current page (what a search result shows).
const fmtN = (n) => (n >= 1e12 ? `${+(n / 1e12).toFixed(1)}T` : n >= 1e10 ? `${Math.round(n / 1e9)}B` : `${+(n / 1e9).toFixed(1)}B`);
function sizeText(p) {
  const total = p?.language, act = p?.language_active;
  if (!total) return "";
  return act && act < total * 0.95 ? t("seo.size.moe", { total: fmtN(total), active: fmtN(act) }) : t("seo.size", { total: fmtN(total) });
}
function headTag(sel, make) {
  let el = document.head.querySelector(sel);
  if (!el) { el = make(); document.head.appendChild(el); }
  return el;
}
function setMeta(qs) {
  const v = state.view;
  let title = "", desc = "";
  if ((v === "model" || v === "attn") && state.model) {
    const name = state.model.id.split("/").pop();
    title = t(v === "attn" ? "seo.attn" : "seo.model", { name });
    desc = t("seo.model.desc", { name, size: sizeText(state.model.params) });
  } else if (v === "family" && state.famKey) {
    const f = state.catalog.families.find((x) => x.key === state.famKey);
    if (f) { title = t("seo.fam", { name: f.family }); desc = t("seo.fam.desc", { name: f.family, org: f.org || "" }); }
  } else if (v === "ideas" && state.idea && state.ideaInfo) {
    title = state.ideaInfo.name; desc = state.ideaInfo.summary || "";
  } else if (v === "ideas") {
    const a = state.ideasData?.areas?.find((x) => x.id === ideasUi.area);
    title = a ? `${a.name} — ${t("nav.ideas")}` : t("nav.ideas");
    desc = a?.intro || "";
  } else if (v === "reports" && repUi.id && state.reportInfo) {
    title = state.reportInfo.title; desc = state.reportInfo.summary || "";
  } else if (v !== "timeline") title = t(`nav.${v}`);
  const app = t("app.name");
  document.title = title ? `${title} — ${app}` : app;
  headTag('meta[name="description"]', () => Object.assign(document.createElement("meta"), { name: "description" }))
    .setAttribute("content", desc || t("seo.desc"));
  const url = location.origin + location.pathname + (qs ? "?" + qs : "");
  headTag('link[rel="canonical"]', () => Object.assign(document.createElement("link"), { rel: "canonical" })).setAttribute("href", url);
  document.head.querySelector('meta[property="og:url"]')?.setAttribute("content", url);
}

// ------------------------------------------------------------------ pickers
function allEntries() {
  const out = [];
  for (const f of state.catalog.families) for (const g of f.generations) for (const m of g.models) out.push({ f, g, m });
  return out;
}
function fillFamilies() {
  const sel = $("family");
  const fams = [...state.catalog.families.filter((f) => !f.closed), ...state.catalog.families.filter((f) => f.closed)];
  sel.innerHTML = fams.map((f) => `<option value="${esc(f.key)}">${esc(f.family)}${f.closed ? t("pick.closed_suffix") : ""}</option>`).join("");
}
function fillModels(famKey, wantId) {
  const fam = state.catalog.families.find((f) => f.key === famKey);
  const sel = $("model");
  let h = "";
  for (const g of fam.generations) {
    const ms = g.models.filter((m) => m.file);
    if (!ms.length) continue;
    h += `<optgroup label="${esc(g.name)}${g.released ? " · " + esc(String(g.released).slice(0, 7)) : ""}">`;
    for (const m of ms) h += `<option value="${esc(m.hf || m.label)}">${esc(m.label)}</option>`;
    h += `</optgroup>`;
  }
  sel.innerHTML = h || `<option disabled>${t("pick.no_models")}</option>`;
  if (wantId) sel.value = wantId;
}

// ------------------------------------------------------------------ load + draw
// a model file by id, through the same cache as loadModel (report slides draw diagrams from it)
async function fetchModel(id) {
  const hit = allEntries().find(({ m }) => (m.hf || m.label) === id && m.file);
  if (!hit) return null;
  let model = cache.get(hit.m.file);
  if (!model) { model = await (await fetch(`data/${hit.m.file}`)).json(); cache.set(hit.m.file, model); }
  return model;
}
async function loadModel(id, keepView = false) {
  const hit = allEntries().find(({ m }) => (m.hf || m.label) === id && m.file);
  if (!hit) return;
  const { f, g, m } = hit;
  let model = cache.get(m.file);
  if (!model) {
    $("status").textContent = t("status.loading");
    model = await (await fetch(`data/${m.file}`)).json();
    cache.set(m.file, model);
  }
  Object.assign(state, { model, entry: m, family: f, generation: g });
  if (!keepView) { state.expanded.clear(); state.collapsed.clear(); state.selected = null; }
  $("family").value = f.key;
  fillModels(f.key, m.hf || m.label);
  drawStrips();
  await relayout(!keepView);
  if (state.view === "attn") showAttn();
}

async function relayout(fit) {
  const t0 = performance.now();
  const built = buildGraph({ model: state.model, blocks: state.blocks, level: state.level,
                             expanded: state.expanded, collapsed: state.collapsed });
  state.built = built;
  levelHints(built);
  let laid;
  try {
    laid = await elk.layout(built.elk);
  } catch (e) {
    console.error(e);
    $("status").textContent = t("status.layout_failed", { msg: e.message });
    return;
  }
  renderer.draw(laid, built.meta, built.edges, state.selected);
  if (fit) state.level === 1 ? renderer.fit() : renderer.focusTop();
  const n = built.meta.size;
  $("status").textContent = t("status.laid_out", { n, ms: Math.round(performance.now() - t0) });
  redrawSelection(false);
  pushHash();
}

function redrawSelection(redraw = true) {
  const sel = state.selected ? state.built?.meta.get(state.selected) : null;
  renderPanel($("panel"), { sel, model: state.model, entry: state.entry, family: state.family,
                            generation: state.generation, blocks: state.blocks, glossary: state.glossary, level: state.level,
                            clickedLayer: state.clickedLayer });
  if (redraw) {
    document.querySelectorAll(".node.sel").forEach((n) => n.classList.remove("sel"));
    if (state.selected) document.querySelector(`.node[data-id="${CSS.escape(state.selected)}"]`)?.classList.add("sel");
  }
  document.querySelectorAll(".strip .cell.on").forEach((c) => c.classList.remove("on"));
  if (sel?.layers && sel.part) {
    document.querySelectorAll(`.strip[data-part="${sel.part}"] .cell`).forEach((c) => {
      const i = +c.dataset.layer;
      if (i >= sel.layers[0] && i <= sel.layers[1]) c.classList.add("on");
    });
  }
}

async function toggle(id) {
  const m = state.built.meta.get(id);
  if (!m) return;
  if (m.open) { state.expanded.delete(id); state.collapsed.add(id); }
  else { state.collapsed.delete(id); state.expanded.add(id); }
  state.selected = id;
  await relayout(false);
  renderer.center(id);
}

// ------------------------------------------------------------------ layer pattern strips
function drawStrips() {
  const S = state.model.structure || {};
  const names = { language: t("strip.language"), mtp: t("strip.mtp"), draft: t("strip.draft"), vision: t("strip.vision"), audio: t("strip.audio") };
  let h = "";
  for (const part of ["language", "mtp", "draft", "vision", "audio"]) {
    const st = S[part];
    if (!st || !st.strip || st.strip.length < 2 && part !== "language") continue;
    const sigs = [...new Set(st.strip)];
    const first = st.layer_ids ? st.layer_ids[0] : 0;
    h += `<div class="strip" data-part="${part}"><span class="name">${names[part]}</span><span class="cells">`;
    [...st.strip].forEach((s, i) => {
      const c = SIG_COLORS[sigs.indexOf(s) % SIG_COLORS.length];
      h += `<span class="cell" data-layer="${first + i}" data-sig="${s}" style="background:${c}" title="${t("strip.cell_title", { layer: first + i, sig: s })}"></span>`;
    });
    h += `</span><span>${sigs.map((s) => `<span style="color:${SIG_COLORS[sigs.indexOf(s) % SIG_COLORS.length]}">■</span> ${s}`).join(" ")}</span></div>`;
  }
  $("strips").innerHTML = h;
  $("strips").querySelectorAll(".cell").forEach((c) => c.addEventListener("click", () =>
    focusLayer(c.closest(".strip").dataset.part, +c.dataset.layer, c.dataset.sig)));
}

// Clicking a layer in the strip: show that layer's detail (Layer level at least), opening the groups
// that contain it, and select the layer node. Inside a repeat only the first repetition is drawn, so a
// later layer selects the node of its layer type there.
async function focusLayer(part, li, sig) {
  if (state.level < 2) {
    state.level = 2;
    document.querySelectorAll("#level button").forEach((b) => b.setAttribute("aria-checked", String(+b.dataset.level === 2)));
  }
  let target = null;
  for (let pass = 0; pass < 6; pass++) {
    await relayout(false);
    const { meta, parent } = state.built;
    const depth = (id) => { let d = 0; for (let p = parent.get(id); p; p = parent.get(p)) d++; return d; };
    const holds = [...meta.entries()].filter(([, m]) => m.part === part && m.layers &&
      (m.kind === "segment" || m.kind === "repeat") && li >= m.layers[0] && li <= m.layers[1]);
    if (!holds.length) break;
    const [id, m] = holds.sort((a, b) => depth(b[0]) - depth(a[0]))[0];
    if (m.kind === "segment") { target = id; if (!m.open) { state.collapsed.delete(id); state.expanded.add(id); continue; } break; }
    if (!m.open) { state.collapsed.delete(id); state.expanded.add(id); continue; }
    // an open repeat/group whose drawn children do not cover this layer: pick the child of the same type
    const kids = [...meta.entries()].filter(([k, x]) => x.kind === "segment" && x.sig === sig && x.part === part &&
      [...function* () { for (let p = parent.get(k); p; p = parent.get(p)) yield p; }()].includes(id));
    target = kids.length ? kids[0][0] : id;
    if (kids.length && !kids[0][1].open) { state.collapsed.delete(target); state.expanded.add(target); continue; }
    break;
  }
  if (!target) return;
  state.clickedLayer = { part, layer: li };
  state.selected = target;
  redrawSelection();
  renderer.center(target);
  pushHash();
}

function drawLegend() {
  const cats = ["attention", "attention_aux", "linear", "ffn", "norm", "embedding", "residual", "memory", "mtp", "vision", "unknown"];
  $("legend").innerHTML = cats.map((c) => `<span><span class="sw" style="background:var(--c-${c});border-color:var(--s-${c})"></span>${t("cat." + c)}</span>`).join("")
    + `<span style="margin-left:auto" class="note">${t("legend.hint")}</span>`;
}

// Detail bar hints: the bar shows the default depth; parts opened deeper (or closed) by hand are
// marked on the level they reach, and "reset" puts everything back to the bar's level.
function levelHints(built) {
  const reach = new Map();                        // level -> parts opened to it by hand
  for (const lv of built.deeper.values()) reach.set(lv, (reach.get(lv) || 0) + 1);
  document.querySelectorAll("#level button").forEach((b) => {
    const n = reach.get(+b.dataset.level) || 0;
    b.classList.toggle("deeper", n > 0);
    b.title = n ? t("level.deeper_title", { n }) : "";
  });
  const o = built.deeper.size, c = built.shallower.size;
  const r = $("level-reset");
  r.hidden = !(o || c);
  r.innerHTML = [o && t("level.n_opened", { n: o }), c && t("level.n_closed", { n: c })].filter(Boolean).join(t("list.sep"))
    + ` · <button type="button">${t("level.reset")}</button>`;
}

function setLevel(l) {
  state.level = l;
  state.expanded.clear();
  state.collapsed.clear();
  document.querySelectorAll("#level button").forEach((b) => b.setAttribute("aria-checked", String(+b.dataset.level === l)));
  relayout(true);
}

// ------------------------------------------------------------------ views
async function setView(v) {
  state.idea = null;                               // openIdea sets it again after switching
  state.view = v;
  document.body.dataset.view = v;
  document.querySelectorAll("#views button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === v)));
  document.querySelectorAll("#views button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.view === v)));
  $("model-view").hidden = v !== "model";
  $("view").hidden = v === "model";
  const view = $("view");
  if (v !== "reports") view.classList.remove("rp-root", "rp-bs");   // reports remap the colour variables; don't leak them
  if (v === "family") {
    state.famKey ||= state.family?.key                                 // the open model's family, else DeepSeek
      || (state.catalog.families.find((f) => f.key === DEFAULT_FAMILY) || state.catalog.families.find((f) => !f.closed)).key;
    $("family").value = state.famKey;
    await renderFamily(view, { catalog: state.catalog, blocks: state.blocks, glossary: state.glossary, famKey: state.famKey, elk, onOpen: openModel });
  } else if (v === "timeline") {
    renderTimeline(view, { catalog: state.catalog, onOpen: openModel, allSizes: false,
                           onFamily: (k) => { state.famKey = k; setView("family"); } });
  } else if (v === "trends") {
    state.trendsP ||= fetch("data/trends.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const tr = await state.trendsP;
    if (tr) renderTrends(view, { trends: tr, catalog: state.catalog, onOpen: openModel });
    else view.innerHTML = `<div class="view-head"><h2>${t("nav.trends")}</h2></div><p class="note" style="padding:0 20px">${t("tr.missing")}</p>`;
  } else if (v === "ideas") {
    const ideas = await state.ideasP;
    if (ideas) renderIdeas(view, { ideas, catalog: state.catalog, onOpen: openModel, onAttn: openAttn, onChange: () => { state.idea = null; pushHash(); }, onFamily: (k) => { state.famKey = k; setView("family"); } });
    else view.innerHTML = `<div class="view-head"><h2>${t("nav.ideas")}</h2></div><p class="note" style="padding:0 20px">${t("ideas.missing")}</p>`;
  } else if (v === "compare") {
    if (!state.cmp.length) state.cmp = DEFAULT_COMPARE.filter((id) => allEntries().some(({ m }) => m.hf === id && m.file));
    const draw = () => renderCompare(view, { catalog: state.catalog, blocks: state.blocks, ids: state.cmp, onlyDiff: state.cmpDiff,
      onOpen: openModel, onChange: (ids, d) => { state.cmp = ids; state.cmpDiff = d; draw(); pushHash(); } });
    draw();
  } else if (v === "reports") {
    await renderReports(view, { blocks: state.blocks, elk, getModel: fetchModel, onOpen: openModel, onIdea: openIdea,
      onInfo: (info) => { state.reportInfo = info; }, onState: () => pushHash() });
  } else if (v === "attn") {
    if (!state.model) await loadModel(state.startId, true);
    showAttn();
  } else {
    if (!state.model) await loadModel(state.startId, true);       // lazy: first visit to the Model tab
    else await relayout(false);
    if (state.needsFrame) { state.needsFrame = false; frameStart(); }
  }
  pushHash();
}

// First drawing after a page load: restore the view saved by a language switch, else frame the
// diagram as picking a model does, centred on the selected node if the URL has one.
function frameStart() {
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem("mv-view") || "null");
    sessionStorage.removeItem("mv-view");
  } catch { /* ignore */ }
  if (saved && saved.model === state.model.id && saved.level === state.level && saved.view) {
    renderer.view = { ...saved.view };
    renderer._apply();
    return;
  }
  state.level === 1 ? renderer.fit() : renderer.focusTop();
  if (state.selected && state.built?.meta.has(state.selected)) renderer.center(state.selected);
}

async function openModel(id, block, level) {
  if (level && level !== state.level) {          // from the guide: open at a given detail level
    state.level = level;
    state.expanded.clear();
    state.collapsed.clear();
    document.querySelectorAll("#level button").forEach((b) => b.setAttribute("aria-checked", String(+b.dataset.level === level)));
  }
  state.view = "model";
  document.body.dataset.view = "model";
  $("model-view").hidden = false;
  $("view").hidden = true;
  document.querySelectorAll("#views button").forEach((b) => {
    b.setAttribute("aria-checked", String(b.dataset.view === "model"));
    b.setAttribute("aria-selected", String(b.dataset.view === "model"));
  });
  await loadModel(id);
  state.needsFrame = false;                     // loadModel already framed it
  if (block) {                                  // e.g. from the Compare grid: select that block
    const hit = [...(state.built?.meta || new Map()).entries()].find(([, m]) => m.kind === "block" && m.block === block);
    if (hit) { state.selected = hit[0]; redrawSelection(); renderer.center(hit[0]); raiseSheet(hit[0]); }
  }
  pushHash();
}

// Attention analysis of the open model (view "attn", reached from an attention block in the panel).
function showAttn() {
  const st = state.attn;
  st.onChange = () => pushHash();
  renderAttn($("view"), { model: state.model, entry: state.entry, st, blocks: state.blocks, elk,
    onBack: () => { setView("model"); } });
  pushHash();
}

// "mla", "window", "dsa_indexer", "gated_deltanet|kda", "lt:reuses top-k": attention type, label text,
// a block in the layer, or text of the layer type; "|" separates alternatives
const matchKind = (k, which) => which.split("|").some((w) => (w.startsWith("lt:") ? (k.sig.layer_type || "").includes(w.slice(3))
  : k.attn.kind === w || k.label.includes(w) || k.sig.blocks.some((b) => b.block === w)));

// Attention page of a model, from a guide link; `which` picks the layer kind by attention type or label text.
async function openAttn(id, which, preset) {
  if (!state.model || state.model.id !== id) {
    state.view = "attn";                       // loadModel then draws the attention page, not the diagram
    document.body.dataset.view = "attn";
    $("model-view").hidden = true;
    $("view").hidden = false;
    state.attn.kind = null;
    await loadModel(id);
  }
  const kinds = attnKinds(state.model);
  const k = which && kinds.find((x) => matchKind(x, which));
  if (k) state.attn.kind = k.id;
  if (preset) {                                // a link from the Ideas page: open in a given phase / batch / KV type
    const st = state.attn;                     // unset fields go back to the defaults, not to the last link's
    st.phase = preset.phase || "decode"; st.B = preset.B || 1; st.kvBytes = preset.kv || 2; st.mlaForm = preset.mla || "auto";
  }
  await setView("attn");
}

async function openIdea(id) {
  const it = (await state.ideasP)?.ideas.find((i) => i.id === id);   // show the area (and level) the card is in
  if (it) {
    ideasUi.area = it.area; ideasUi.mode = "cards";
    if (it.level && it.level !== "essential") ideasUi.all = true;
  }
  await setView("ideas");
  if (it) { state.idea = id; state.ideaInfo = it; pushHash(); }   // the card has its own address (?idea=)
  const card = document.getElementById(`idea-${id}`);
  if (card) { card.scrollIntoView({ block: "center" }); card.classList.add("flash"); setTimeout(() => card.classList.remove("flash"), 1200); }
}

// ------------------------------------------------------------------ start
async function main() {
  const theme = localStorage.getItem("mv-theme");
  if (theme) document.documentElement.dataset.theme = theme;
  await initI18n();
  const themeIcon = (th) => { $("theme").textContent = th === "dark" ? "☀" : "☾"; $("theme").title = t(th === "dark" ? "theme.light" : "theme.dark"); };
  themeIcon(document.documentElement.dataset.theme);
  const ls = $("lang");                           // language picker: one button per other language
  ls.innerHTML = Object.entries(LANGS).map(([k, name]) =>
    `<button type="button" data-lang="${k}" aria-checked="${k === getLang()}" role="radio" title="${name}">${k === "zh" ? "中" : k.toUpperCase()}</button>`).join("");
  ls.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    // switching language reloads the page: keep the exact zoom/pan for the reload to restore
    if (state.view === "model" && state.model) {
      try {
        sessionStorage.setItem("mv-view", JSON.stringify({ model: state.model.id, level: state.level, view: renderer.view }));
      } catch { /* ignore */ }
    }
    setLang(b.dataset.lang);
  }));

  let over;
  [state.catalog, state.blocks, state.glossary, over] = await Promise.all([
    fetch("data/catalog.json").then((r) => r.json()),
    fetch("data/blocks.json").then((r) => r.json()),
    fetch("data/glossary.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    loadOverlay(),
  ]);
  state.ideasP = fetch("data/ideas.json").then((r) => (r.ok ? r.json() : null)).catch(() => null)   // only the Ideas view needs it
    .then((d) => (d ? { ...d, ideas: overlay(d.ideas, over.ideas), categories: overlay(d.categories, over.idea_categories),
                    areas: overlay(d.areas || [], over.idea_areas) } : null));
  state.ideasP.then((d) => { state.ideasData = d; });   // for page titles
  state.blocks = overlay(state.blocks, over.blocks);       // translated explanations over the English ones
  state.glossary = overlay(state.glossary, over.glossary);
  fillFamilies();
  drawLegend();

  const h = readHash();
  state.level = h.level;
  document.querySelectorAll("#level button").forEach((b) => b.setAttribute("aria-checked", String(+b.dataset.level === state.level)));
  const entries = allEntries().filter(({ m }) => m.file);
  const start = (h.model && entries.find(({ m }) => m.hf === h.model)) || entries.find(({ m }) => m.hf === DEFAULT_MODEL) || entries[0];
  state.startId = start.m.hf || start.m.label;
  state.expanded = h.open;
  state.collapsed = h.closed;
  state.selected = h.sel;
  state.famKey = h.fam;
  state.cmp = h.cmp || [];
  state.cmpDiff = h.diff;
  state.needsFrame = true;                        // frame the diagram once the model view is visible
  state.attn.kind = h.ak;
  if (h.area) ideasUi.area = h.area;
  if (h.report) Object.assign(repUi, { id: h.report, s: h.slide, mode: h.mode === "article" || h.mode === "slides" ? h.mode : null });
  if (h.view === "model" || h.view === "attn") await loadModel(state.startId, true);   // other views: the model file loads when first needed
  else { $("family").value = start.f.key; fillModels(start.f.key, state.startId); }
  if (h.idea) await openIdea(h.idea); else await setView(h.view);
  fetch("data/learn.json").then((r) => (r.ok ? r.json() : null)).then(async (learn) => {
    if (!learn) return;
    learn.steps = overlay(learn.steps, over.learn);
    learn.changelog = overlay(learn.changelog || [], over.changelog);
    const ideas = await state.ideasP;
    initLearn({ learn, ideasById: Object.fromEntries((ideas?.ideas || []).map((i) => [i.id, i])),
      onModel: (id, block, level) => openModel(id, block, level), onView: (v) => setView(v), onIdea: openIdea,
      onAttn: openAttn, onFamily: (k) => { state.famKey = k; setView("family"); },
      onReport: (id) => { Object.assign(repUi, { id, s: 0, mode: null }); setView("reports"); } });
  }).catch(() => {});

  document.querySelectorAll("#views button").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));
  $("family").addEventListener("change", (e) => {
    if (state.view === "family") { state.famKey = e.target.value; setView("family"); return; }
    fillModels(e.target.value);
    loadModel($("model").value);
  });
  $("model").addEventListener("change", (e) => loadModel(e.target.value));
  document.querySelectorAll("#level button").forEach((b) => b.addEventListener("click", () => setLevel(+b.dataset.level)));
  $("level-reset").addEventListener("click", (e) => { if (e.target.closest("button")) setLevel(state.level); });
  $("fit").addEventListener("click", () => renderer.fit());
  feedbackMenu($("feedback"));
  $("theme").addEventListener("click", () => {
    const th = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = th;
    localStorage.setItem("mv-theme", th);
    themeIcon(th);
  });
  $("panel").addEventListener("mv-overview", (e) => {     // "← Model overview" / compute-chart link
    state.selected = null;
    state.clickedLayer = null;
    redrawSelection();
    pushHash();
    const a = e.detail?.anchor;
    $("panel").scrollTop = 0;
    if (a) document.getElementById(a === "compute" ? "compute-chart" : a)?.scrollIntoView({ block: "start" });
  });
  $("panel").addEventListener("mv-attn", (e) => {          // "Attention analysis" link on an attention block
    state.attn.kind = e.detail?.kind ?? state.attn.kind;
    setView("attn");
  });
  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "SELECT" || e.target.tagName === "INPUT") return;
    if (state.view !== "model") return;
    if (e.key === "Escape" && state.selected && $("drawer").hidden) { $("panel").dispatchEvent(new CustomEvent("mv-overview")); return; }
    if (e.key >= "1" && e.key <= "4") setLevel(+e.key);
    if (e.key === "f") renderer.fit();
    if (e.key === "+" || e.key === "=") renderer.zoom(1.2);
    if (e.key === "-") renderer.zoom(1 / 1.2);
  });
}

window.__mv = { state, renderer };  // handy in the browser console
main().catch((e) => { console.error(e); $("status").textContent = t("status.error", { msg: e.message }); });
