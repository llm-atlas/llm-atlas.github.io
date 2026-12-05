// Official code excerpts: links in the side panel and a viewer with side-by-side comparison.
import { esc } from "./format.js?v=58c7594244";
import { t } from "./i18n.js?v=58c7594244";

let indexP = null;
const srcCache = new Map();

export function codeIndex() {
  indexP ||= fetch("data/code/index.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return indexP;
}
let refP = null;
function reference() {
  refP ||= fetch("data/code/ref.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return refP;
}

// "✓ matches DeepSeek-V3, Qwen3-30B-A3B (max error 3e-15)" for a block, from the test results
export function verifiedText(ref, bid) {
  const v = ref?.verified?.[bid] || [];
  if (!v.length) return t("code.not_tested");
  const ok = v.filter((r) => r.passed), bad = v.filter((r) => !r.passed);
  const names = (rs) => [...new Set(rs.map((r) => r.model.split("/")[1]))].join(", ");
  const maxErr = Math.max(...v.map((r) => r.rel_err));
  if (bad.length) return t("code.differs", { names: names(bad) }) + (ok.length ? "; " + t("code.matches_short", { names: names(ok) }) : "");
  return t("code.matches", { names: names(ok), err: maxErr.toExponential(0) });
}

function source(key) {
  if (!srcCache.has(key)) srcCache.set(key, fetch(`data/code/${key}.json`).then((r) => r.json()));
  return srcCache.get(key);
}

// ------------------------------------------------------------------ panel section
// Fills <div class="codebox" data-block=...> elements inside `el` for the current model.
export async function fillCode(el, { model, blocks, entryLabel }) {
  const boxes = [...el.querySelectorAll(".codebox")];
  if (!boxes.length) return;
  const idx = await codeIndex();
  for (const box of boxes) {
    const bid = box.dataset.block;
    if (!idx) { box.innerHTML = `<p class="note">${t("code.none_extracted")}</p>`; continue; }
    const keys = (idx.models[model.id] || []).filter((k) => idx.sources[k]?.blocks.includes(bid));
    if (!keys.length && !(await reference())?.blocks[bid]) {
      box.innerHTML = `<p class="note">${t(bid === "mtp_input" ? "code.no_match_mtp" : "code.no_match", { tf: esc("transformers " + idx.transformers) })}</p>`;
      continue;
    }
    const from = idx.borrowed?.[model.id];
    let h = !keys.length ? `<p class="note">${t("code.ref_only")}</p>` : "";
    h += from ? `<p class="note">${t("code.borrowed", { from: esc(from) })}</p>` : "";
    for (const k of keys) {
      const s = await source(k);
      const es = s.blocks[bid] || [];
      const main = es.filter((e) => e.role === "main");
      const helpers = es.filter((e) => e.role === "helper").length;
      h += `<div class="coderow"><span class="kindtag ${s.kind}">${s.kind === "transformers" ? "transformers" : t("code.model_repo")}</span>
        <span class="mono">${esc(main.map((e) => e.symbol).join(", "))}</span>
        <span class="note">L${main[0]?.start}–${main[main.length - 1]?.end}${helpers ? " + " + t("code.n_helpers", { n: helpers }) : ""}${main[0]?.note ? " · " + esc(main[0].note) : ""}</span>
        <button class="btn" data-view="${esc(k)}">${t("code.view")}</button></div>`;
    }
    const ref = await reference();
    const allKeys = [...keys];
    if (ref?.blocks[bid]) {
      allKeys.push("ref");
      const main = ref.blocks[bid][0];
      h += `<div class="coderow"><span class="kindtag reference">${t("code.reference")}</span>
        <span class="mono">${esc(main.symbol)}</span>
        <span class="note ${(ref.verified?.[bid] || []).some((r) => !r.passed) ? "bad" : ""}">${esc(verifiedText(ref, bid))}</span>
        <button class="btn" data-view="ref">${t("code.view")}</button></div>`;
    }
    box.innerHTML = h;
    box.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () =>
      openViewer({ bid, key: b.dataset.view, keys: allKeys, model, blocks, idx, ref })));
  }
}

// ------------------------------------------------------------------ viewer
let dlg = null;
function dialog() {
  if (dlg) return dlg;
  dlg = document.createElement("dialog");
  dlg.className = "codeview";
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  document.body.appendChild(dlg);
  return dlg;
}

async function openViewer({ bid, key, keys, model, blocks, idx, ref }) {
  const d = dialog();
  const def = blocks[bid] || {};
  const title = bid === "_layer" ? t("code.decoder_layer") : def.name || bid;
  // other sources with the same block, one per distinct source file, labelled by a model that uses it
  const others = Object.entries(idx.sources).filter(([k, s]) => s.blocks.includes(bid));
  if (ref?.blocks[bid]) others.unshift(["ref", { kind: "reference", models: [] }]);
  const optLabel = ([k, s]) => s.kind === "reference" ? t("code.mv_reference") :
    `${s.models[0]?.split("/")[1] || k} · ${s.kind === "transformers" ? "transformers" : t("code.repo")}`;
  const kindLabel = (k) => k === "ref" ? t("code.mv_reference") :
    idx.sources[k].kind === "transformers" ? "transformers " + idx.transformers : t("code.model_repo");
  const state = { left: key, right: "" };

  const render = async () => {
    const L = await source(state.left);
    const R = state.right ? await source(state.right) : null;
    d.innerHTML = `<div class="cv-head">
        <div><h2>${esc(title)}</h2><div class="sub">${esc(model.label || model.id)}</div></div>
        <div class="cv-ctl">
          ${keys.length > 1 ? `<label>${t("code.source")} <select data-left>${keys.map((k) =>
            `<option value="${esc(k)}" ${k === state.left ? "selected" : ""}>${esc(kindLabel(k))}</option>`).join("")}</select></label>` : ""}
          <label>${t("code.compare_with")} <select data-right><option value="">—</option>${others.filter(([k]) => k !== state.left).map((o) =>
            `<option value="${esc(o[0])}" ${o[0] === state.right ? "selected" : ""}>${esc(optLabel(o))}</option>`).join("")}</select></label>
          <button class="btn" data-close>${t("code.close")}</button>
        </div></div>
      <div class="cv-body ${R ? "two" : ""}">${pane(L, bid)}${R ? pane(R, bid) : ""}</div>`;
    d.querySelector("[data-close]").onclick = () => d.close();
    d.querySelector("[data-left]")?.addEventListener("change", (e) => { state.left = e.target.value; render(); });
    d.querySelector("[data-right]").addEventListener("change", (e) => { state.right = e.target.value; render(); });
  };
  await render();
  if (!d.open) d.showModal();
}

function pane(s, bid) {
  const es = s.blocks[bid] || [];
  let h = `<div class="cv-pane"><div class="cv-src">${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.file)}</a>` : `<span class="mono">${esc(s.file)}</span>`}
    <span class="note">${esc(s.label)}${s.license ? " · " + esc(s.license) : ""}</span></div>`;
  if (s.kind === "reference") {
    h += `<p class="note">${t("code.ref_note", { result: esc(verifiedText(s, bid)) })}</p>`;
  }
  for (const e of es) {
    const url = s.url ? `${s.url}#L${e.start}-L${e.end}` : null;
    if (!e.inline || !s.code[e.symbol]) {
      h += `<div class="cv-sym">${symLink(e, url)}
        <span class="note">${t(e.role === "ref" ? "code.used_here" : "code.helper")} · L${e.start}–${e.end}</span></div>`;
      continue;
    }
    h += `<div class="cv-sym">${symLink(e, url)}
      <span class="note">${e.role === "main" ? "" : t("code.helper") + " · "}${e.file ? esc(e.file) + " " : ""}L${e.start}–${e.end}${e.note ? " · " + esc(e.note) : ""}</span></div>`;
    h += `<pre class="code">${highlight(s.code[e.symbol], e.start)}</pre>`;
  }
  return h + `</div>`;
}

const symLink = (e, url) => url ? `<a href="${esc(url)}" target="_blank" rel="noopener" class="mono">${esc(e.symbol)}</a>`
  : `<span class="mono sym">${esc(e.symbol)}</span>`;

// ------------------------------------------------------------------ highlighting
const KW = new Set(("False None True and as assert async await break class continue def del elif else except finally for from " +
  "global if import in is lambda nonlocal not or pass raise return try while with yield match case").split(" "));
const BUILTIN = new Set("self super len range int float bool str list dict tuple set isinstance getattr setattr hasattr print zip enumerate min max sum any all".split(" "));
const TOK = /(#[^\n]*)|([rbfuRBFU]{0,2}(?:"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'))|(@[\w.]+)|(\b\d[\d_]*(?:\.\d+)?(?:e-?\d+)?\b)|([A-Za-z_]\w*)/g;

export function highlight(code, startLine = 1) {
  let out = "", last = 0, prevWord = "";
  code.replace(TOK, (m, com, str, deco, num, word, off) => {
    out += esc(code.slice(last, off));
    last = off + m.length;
    let cls = com ? "c" : str ? "s" : deco ? "d" : num ? "n" : KW.has(word) ? "k" : BUILTIN.has(word) ? "b" :
      (prevWord === "def" || prevWord === "class") ? "f" : "";
    if (word) prevWord = word;
    out += cls ? `<span class="${cls}">${esc(m)}</span>` : esc(m);
    return m;
  });
  out += esc(code.slice(last));
  // line numbers: split highlighted HTML on newlines (spans never cross lines except multi-line strings/comments)
  const lines = out.split("\n");
  let open = "";
  return lines.map((ln, i) => {
    const text = open + ln;
    // carry an unclosed span (multi-line string) to the next line
    const opens = (text.match(/<span class="\w">/g) || []).length, closes = (text.match(/<\/span>/g) || []).length;
    const fixed = opens > closes ? text + "</span>" : text;
    open = opens > closes ? text.match(/<span class="\w">(?![\s\S]*<span class="\w">)/)?.[0] || "" : "";
    return `<span class="ln">${startLine + i}</span>${fixed}`;
  }).join("\n");
}
