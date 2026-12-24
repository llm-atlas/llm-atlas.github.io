// Compare view (F3, F6): 2–N models side by side; rows that differ are highlighted.
import { esc, fmtParams, fmtInt } from "./format.js?v=7b4a54531e";
import { configRows, diffModels } from "./diff.js?v=7b4a54531e";
import { t } from "./i18n.js?v=7b4a54531e";
import { renderAnatomy } from "./anatomy.js?v=7b4a54531e";

const SIG_COLORS = ["#6aa9ff", "#4fd1a5", "#e8b04f", "#ea7fc0", "#9b8cff", "#f2916b", "#5fd0d6", "#c7d45f", "#d08af0", "#8a96a6"];
const SKIP_BLOCKS = new Set(["embedding", "final_norm", "lm_head"]);

export function renderCompare(root, { catalog, blocks, ids, onChange, onOpen, onlyDiff }) {
  const all = [];
  for (const f of catalog.families) for (const g of f.generations) for (const m of g.models) if (m.file && m.card) all.push({ f, g, m });
  const pick = ids.map((id) => all.find((x) => (x.m.hf || x.m.label) === id)).filter(Boolean);

  // picker
  let h = `<div class="view-head"><div><h2>${t("nav.compare")}</h2><div class="sub">${t("cmp.sub")}</div></div>
    <div class="cmp-pick"><select id="cmp-fam">${catalog.families.filter((f) => f.generations.some((g) => g.models.some((m) => m.file))).map((f) => `<option value="${esc(f.key)}">${esc(f.family)}</option>`).join("")}</select>
    <select id="cmp-model"></select><button class="btn" id="cmp-add">${t("cmp.add")}</button>
    <label class="note"><input type="checkbox" id="cmp-diff" ${onlyDiff ? "checked" : ""}> ${t("cmp.only_diff")}</label></div></div>`;
  h += `<div class="chips">${pick.map((x, i) => `<span class="mchip">${esc(x.f.family)} · ${esc(x.m.label)} <button data-rm="${i}" aria-label="${t("cmp.remove")}">×</button></span>`).join("")}</div>`;

  if (pick.length) {
    const rows = [];
    const row = (group, label, vals, opts = {}) => rows.push({ group, label, vals, ...opts });
    const G = { model: t("cmp.g_model"), params: t("p.parameters"), config: t("c.config"), blocks: t("cmp.g_blocks"), structure: t("cmp.g_structure"), summary: t("cmp.g_summary") };
    row(G.model, t("nav.family"), pick.map((x) => x.f.family));
    row(G.model, t("cmp.generation"), pick.map((x) => x.g.name));
    row(G.model, t("cmp.released"), pick.map((x) => x.m.released || x.g.released || "–"));
    const P = (k) => pick.map((x) => x.m.params?.[k] || 0);
    row(G.params, t("c.language"), P("language").map(fmtParams), { num: P("language") });
    row(G.params, t("c.active"), P("language_active").map(fmtParams), { num: P("language_active") });
    row(G.params, t("cmp.active_share"), pick.map((x) => x.m.params?.language ? ((x.m.params.language_active / x.m.params.language) * 100).toFixed(1) + "%" : "–"));
    for (const [k, n] of [["mtp", t("c.mtp")], ["draft", t("part.draft")], ["vision", t("part.vision")], ["audio", t("part.audio")], ["lookup", t("c.lookup")]]) {
      if (P(k).some(Boolean)) row(G.params, n, P(k).map((v) => (v ? fmtParams(v) : "–")));
    }
    for (const [k, n] of configRows()) {
      const vals = pick.map((x) => x.m.card.config?.[k]);
      if (vals.every((v) => v == null)) continue;
      row(G.config, n, vals.map((v) => (v == null ? "–" : typeof v === "number" ? fmtInt(v) : String(v))));
    }
    const allRules = pick.every((x) => x.m.card.rules);
    const bset = new Set();
    pick.forEach((x) => Object.keys(x.m.card.block_layers || {}).forEach((b) => !SKIP_BLOCKS.has(b) && bset.add(b)));
    for (const b of [...bset].sort()) {
      row(G.blocks, blocks[b]?.name || b, pick.map((x) => {
        if (!x.m.card.rules) return t("cmp.rules_pending");
        const n = x.m.card.block_layers?.[b];
        return n == null ? "–" : `${n} / ${x.m.card.config?.layers ?? "?"}`;
      }), { warn: !allRules });
    }
    row(G.structure, t("cmp.layer_pattern"), pick.map((x) => strip(x.m.layer_strip)), { html: true, key: pick.map((x) => x.m.layer_strip) });
    row(G.structure, t("cmp.distinct_types"), pick.map((x) => String(x.m.card.signatures)));
    row(G.structure, t("c.precision"), pick.map((x) => Object.entries(x.m.precision || {}).filter(([, v]) => v >= 0.01).map(([k, v]) => `${k} ${(v * 100).toFixed(0)}%`).join(", ") || "–"));
    if (pick.length === 2) {
      const d = diffModels(pick[0].m, pick[1].m, blocks);
      row(G.summary, `${pick[0].m.label} → ${pick[1].m.label}`, [d.map((x) => `<span class="badge computed ${x.kind}">${esc(x.text)}</span>`).join(" "), ""], { html: true, span: true });
    }

    h += `<h3 class="cmp-h">${t("cmp.anatomy")}</h3><div class="an-wrap" id="anatomy"></div><h3 class="cmp-h">${t("cmp.numbers")}</h3>`;
    h += `<div class="cmp-wrap"><table class="cmp"><thead><tr><th></th>${pick.map((x) =>
      `<th><button class="linkbtn" data-open="${esc(x.m.hf || x.m.label)}">${esc(x.m.label)}</button><div class="note">${esc(x.f.family)}</div></th>`).join("")}</tr></thead><tbody>`;
    let group = null;
    for (const r of rows) {
      const key = r.key || r.vals;
      const differ = new Set(key.map(String)).size > 1;
      if (onlyDiff && !differ && r.group !== t("cmp.g_model") && !r.span) continue;
      if (r.group !== group) {
        group = r.group;
        h += `<tr class="grp"><td colspan="${pick.length + 1}">${esc(group)}${r.warn ? ` <span class="note">${t("cmp.rules_note")}</span>` : ""}</td></tr>`;
      }
      if (r.span) { h += `<tr><td>${esc(r.label)}</td><td colspan="${pick.length}">${r.vals[0]}</td></tr>`; continue; }
      h += `<tr class="${differ ? "diff" : ""}"><td>${esc(r.label)}</td>${r.vals.map((v) => `<td>${r.html ? v : esc(v)}</td>`).join("")}</tr>`;
    }
    h += `</tbody></table></div>`;
  } else {
    h += `<p class="empty">${t("cmp.empty")}</p>`;
  }
  root.innerHTML = h;
  if (pick.length) renderAnatomy(root.querySelector("#anatomy"), { picks: pick, blocks, onOpen });

  const famSel = root.querySelector("#cmp-fam"), modSel = root.querySelector("#cmp-model");
  const fill = () => {
    const f = catalog.families.find((x) => x.key === famSel.value);
    modSel.innerHTML = f.generations.flatMap((g) => g.models.filter((m) => m.file).map((m) =>
      `<option value="${esc(m.hf || m.label)}">${esc(g.name)} · ${esc(m.label)}</option>`)).join("");
  };
  if (pick.length) famSel.value = pick[pick.length - 1].f.key;
  fill();
  famSel.addEventListener("change", fill);
  root.querySelector("#cmp-add").addEventListener("click", () => {
    if (!modSel.value || ids.includes(modSel.value) || ids.length >= 6) return;
    onChange([...ids, modSel.value], onlyDiff);
  });
  root.querySelector("#cmp-diff").addEventListener("change", (e) => onChange(ids, e.target.checked));
  root.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => onChange(ids.filter((_, i) => i !== +b.dataset.rm), onlyDiff)));
  root.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => onOpen(b.dataset.open)));
}

function strip(s) {
  if (!s) return "–";
  const sigs = [...new Set(s)];
  return `<span class="mini">${[...s].map((c) => `<i style="background:${SIG_COLORS[sigs.indexOf(c) % SIG_COLORS.length]}"></i>`).join("")}</span>`;
}
