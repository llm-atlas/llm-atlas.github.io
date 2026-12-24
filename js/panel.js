// Side panel: details of the selection (B2, B5, level-4 tensor table) and the model card (C1, C2).
import { fmtParams, fmtInt, tpl, esc, layersLabel, derive, rich, richInline, termsIn, changeOf } from "./format.js?v=7b4a54531e";
import { fillCode } from "./code.js?v=7b4a54531e";
import { t } from "./i18n.js?v=7b4a54531e";
import { computeHtml, wireCompute } from "./compute.js?v=7b4a54531e";
import { attnKinds } from "./attn.js?v=7b4a54531e";

const catName = (cat) => t("pcat." + cat);

const chip = (cat) => `<span class="chip" style="border-color:var(--s-${cat});background:var(--c-${cat})">${esc(catName(cat))}</span>`;

export function renderPanel(el, ctx) {
  const { sel } = ctx;
  // a selection shows only itself (under a one-line model header); the full model card is the
  // overview, shown when nothing is selected — one click on "Model overview", Esc or empty canvas
  el.innerHTML = sel ? slimHeaderHtml(ctx) + selectionHtml(ctx) + computeLinkHtml(ctx) : modelCardHtml(ctx);
  el.querySelectorAll("[data-overview]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    el.dispatchEvent(new CustomEvent("mv-overview", { bubbles: true, detail: { anchor: a.dataset.overview } }));
  }));
  el.querySelectorAll("[data-attn]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    el.dispatchEvent(new CustomEvent("mv-attn", { bubbles: true, detail: { kind: a.dataset.attn } }));
  }));
  el.querySelectorAll("[data-tensors]").forEach((b) => b.addEventListener("click", () => {
    b.nextElementSibling.hidden = !b.nextElementSibling.hidden;
    b.textContent = t(b.nextElementSibling.hidden ? "p.show_tensors" : "p.hide_tensors");
  }));
  fillCode(el, ctx);
  wireCompute(el, ctx.model, ctx.blocks, catName);
  el.querySelectorAll(".term").forEach((tm) => tm.addEventListener("click", () => {
    const g = el.querySelector(`#g-${tm.dataset.term}`);
    if (!g) return;
    g.scrollIntoView({ behavior: "smooth", block: "center" });
    g.classList.remove("flash"); void g.offsetWidth; g.classList.add("flash");
  }));
}

// Explanation of a block type: how it works, why, numbers for this model, comparisons, terms, papers.
function explainHtml(def, cfg, blocks, glossary) {
  const ex = def.explain || {};
  let h = "";
  if (ex.what) h += `<h3>${t("p.how")}</h3>` + rich(ex.what, cfg, glossary);
  if (ex.why) h += `<h3>${t("p.why")}</h3>` + rich(ex.why, cfg, glossary);
  const nums = (def.numbers || []).map((n) => ({ ...n, v: tpl(n.value, cfg) })).filter((n) => !n.v.includes("?"));
  if (nums.length) {
    h += `<h3>${t("p.for_model")}</h3><table class="t nums">`;
    for (const n of nums) {
      const note = n.note ? tpl(n.note, cfg) : "";
      h += `<tr><td>${esc(tpl(n.label, cfg))}${note && !note.includes("?") ? `<div class="note">${esc(note)}</div>` : ""}</td><td class="mono" style="text-align:right">${esc(n.v)}</td></tr>`;
    }
    h += `</table>`;
  }
  if (ex.compare?.length) {
    h += `<h3>${t("p.compared")}</h3><ul class="cmp">`;
    for (const c of ex.compare) {
      const other = blocks[c.to];
      h += `<li><b>${esc(other?.name || c.to)}</b>${rich(c.text, cfg, glossary)}</li>`;
    }
    h += `</ul>`;
  }
  const ids = [...new Set([...(def.terms || []), ...termsIn(ex.what), ...termsIn(ex.why),
                           ...(ex.compare || []).flatMap((c) => termsIn(c.text))])].filter((id) => glossary[id]);
  if (ids.length) {
    h += `<h3>${t("p.terms")}</h3><dl class="gloss">`;
    for (const id of ids) {
      const g = glossary[id];
      h += `<dt id="g-${id}">${esc(g.term)}</dt><dd>${rich(g.text, cfg, glossary)}${g.url ? ` <a href="${esc(g.url)}" target="_blank" rel="noopener">${t("p.source")}</a>` : ""}</dd>`;
    }
    h += `</dl>`;
  }
  if (def.papers?.length) h += linksHtml(t("p.papers"), def.papers);
  return h;
}

// ------------------------------------------------------------------ selection
function selectionHtml(ctx) {
  const { sel, model, blocks, level } = ctx;
  const glossary = ctx.glossary || {};
  const cfg = derive(model.config || {});
  const m = sel;
  let h = `<section>`;
  if (m.kind === "segment" || m.kind === "repeat") {
    h += `<h2>${esc(m.label)}</h2><div class="sub">${esc(layersLabel(...m.layers))} · ${esc(t("partname." + m.part))}</div>`;
    const cl = ctx.clickedLayer;
    if (cl != null && cl.part === m.part && (cl.layer < m.layers[0] || cl.layer > m.layers[1])) {
      h += `<p class="note">${t("p.clicked_layer", { n: cl.layer })}</p>`;
    }
    h += `<dl class="kv" style="margin-top:10px"><dt>${t("p.parameters")}</dt><dd class="big">${fmtParams(m.params)}</dd>`;
    h += `<dt>${t("p.layers")}</dt><dd>${m.kind === "repeat" ? t("p.n_repeats", { n: m.count }) : m.count}</dd></dl>`;
    const struct = model.structure[m.part];
    const sigs = m.kind === "repeat" ? m.unit.map((u) => u.sig) : [m.sig];
    for (const sid of sigs) {
      const sig = struct.signatures[sid];
      h += `<h3>${t("p.layer_contains", { sig: esc(sid) })}</h3><table class="t"><tr><th>${t("p.col_block")}</th><th>${t("p.col_slot")}</th><th style="text-align:right">${t("p.col_params_layer")}</th></tr>`;
      for (const b of sig.blocks) {
        const d = blocks[b.block] || {};
        h += `<tr><td>${esc(d.name || b.block)}</td><td class="note">${esc(b.slot || "")}</td><td style="text-align:right">${fmtParams(b.params)}</td></tr>`;
      }
      if (sig.unrecognised?.length) h += `<tr><td colspan="3" class="mono">${t("p.unrecognised", { list: esc(sig.unrecognised.join(", ")) })}</td></tr>`;
      h += `</table>`;
    }
    h += `<h3>${t("p.official_code")}</h3><div class="codebox" data-block="_layer"><p class="note">${t("status.loading")}</p></div>`;
  } else if (m.kind === "part") {
    h += `<h2>${esc(m.label)}</h2><div class="sub">${esc(m.sub)}</div>`;
    h += `<dl class="kv" style="margin-top:10px"><dt>${t("p.parameters")}</dt><dd class="big">${fmtParams(m.params)}</dd></dl>`;
    h += `<p class="note">${t("p.part_note")}</p>`;
  } else if (m.kind === "io") {
    h += `<h2>${esc(m.label)}</h2><div class="sub">${esc(m.sub || "")}</div>`;
  } else {
    const def = blocks[m.block] || {};
    const isWeight = m.kind === "weight" || m.kind === "op";
    h += `<h2>${esc(isWeight ? m.label : def.name || m.label)}</h2>`;
    h += `<div class="sub">${chip(m.category === "op" ? (def.category || "norm") : m.category)}${isWeight ? t("p.in_block", { name: esc(def.name || m.block) }) : ""}${m.layers ? " · " + esc(layersLabel(...m.layers)) : ""}</div>`;
    if (m.kind === "op" && m.block) h += `<p class="note">${t("p.op_no_weights")}</p>`;
    if (isWeight && m.sub) h += `<p class="mono">${esc(m.sub)}</p>`;
    if (isWeight && m.note) h += rich(m.note, cfg, glossary);
    if (!isWeight && def.summary) h += rich(def.summary, cfg, glossary);
    if (m.params || m.inst) {
      const p = m.params ?? m.inst?.params;
      h += `<dl class="kv">`;
      if (m.count > 1) h += `<dt>${t("p.params_per_layer")}</dt><dd>${fmtParams(p)}</dd><dt>${t("p.times_layers", { n: m.count })}</dt><dd class="big">${fmtParams(p * m.count)}</dd>`;
      else h += `<dt>${t("p.parameters")}</dt><dd class="big">${fmtParams(p)}</dd>`;
      h += `</dl>`;
    }
    if (!isWeight && def.category === "memory" && m.part !== "lookup") {
      // the big table of a memory block lives in the separate "lookup" part; show it here
      const look = model.structure?.lookup;
      const tables = [];
      for (const b of look?.top || []) if (b.block === m.block) tables.push(b.params);
      for (const sig of Object.values(look?.signatures || {})) for (const b of sig.blocks) if (b.block === m.block) tables.push(b.params);
      if (tables.length) {
        const per = tables[0];
        h += `<dl class="kv"><dt>${t(m.count > 1 || tables.length > 1 ? "p.lookup_each" : "p.lookup")}</dt><dd class="big">${fmtParams(per)}</dd>
          <dt>${t("p.lookup_all")}</dt><dd>${fmtParams(model.params?.lookup)}</dd></dl>
          <p class="note">${t("p.lookup_note")}</p>`;
      }
    }
    if (m.block === "moe" && cfg.experts && cfg.top_k && m.params) {
      h += `<p class="note">${t(cfg.shared_experts ? "p.moe_note_shared" : "p.moe_note", { k: cfg.top_k, n: cfg.experts, s: cfg.shared_experts })}</p>`;
    }
    const mods = m.modules || m.inst?.modules || [];
    if (mods.length) {
      const rows = tensorsFor(model, m.part, mods, m.layers);
      const show = level >= 4;
      h += `<h3>${t("p.weights")}</h3><button class="btn" data-tensors>${t(show ? "p.hide_tensors" : "p.show_tensors")}</button><div ${show ? "" : "hidden"}>${tensorTable(rows)}</div>`;
    }
    if (m.block) h += `<h3>${t("p.official_code")}</h3><div class="codebox" data-block="${esc(m.block)}"><p class="note">${t("status.loading")}</p></div>`;
    if (!isWeight) h += explainHtml(def, cfg, blocks, glossary);
    else if (def.name) h += `<p class="note">${t("p.select_whole", { name: esc(def.short || def.name) })}</p>`;
    if (def.links?.length) h += linksHtml(t("p.read_more"), def.links);
  }
  return h + `</section><hr style="border:0;border-top:1px solid var(--border);margin:18px 0">`;
}

// Tensors in model.tensors whose name contains one of the modules, within the given layers.
function tensorsFor(model, part, modules, layers) {
  const rows = [];
  const want = modules.map((m) => m.replace(/\./g, "\\.").replace(/N/g, "\\d+|N"));
  for (const [pat, shape, dt, ranges, count] of model.tensors) {
    const hit = modules.some((mod) => {
      const i = pat.indexOf(mod);
      if (i < 0) return false;
      const before = pat[i - 1], after = pat[i + mod.length];
      return (i === 0 || before === ".") && (after === undefined || after === ".");
    });
    if (!hit) continue;
    let n = count;
    if (layers && ranges.length) {
      const lr = ranges[0];
      if (!lr.some(([a, b]) => a <= layers[1] && b >= layers[0])) continue;
      // the first index is the layer: keep the share of tensors that fall in the selected layers
      const total = lr.reduce((acc, [a, b]) => acc + b - a + 1, 0);
      const inside = lr.reduce((acc, [a, b]) => acc + Math.max(0, Math.min(b, layers[1]) - Math.max(a, layers[0]) + 1), 0);
      n = Math.round((count * inside) / total);
    }
    if (part === "language" && /(^|\.)(vision|visual|mtp|audio)/.test(pat)) continue;
    rows.push({ pat, shape, dt, count: n });
  }
  return rows;
}

function tensorTable(rows) {
  if (!rows.length) return `<p class="empty">${t("p.no_tensors")}</p>`;
  let h = `<table class="t"><tr><th>${t("p.col_tensor")}</th><th>${t("p.col_shape")}</th><th>${t("p.col_type")}</th><th style="text-align:right" title="${t("p.col_count_title")}">#</th></tr>`;
  for (const r of rows.slice(0, 60)) {
    h += `<tr><td class="mono">${esc(r.pat)}</td><td class="mono">[${r.shape.join(", ")}]</td><td>${esc(r.dt)}</td><td style="text-align:right">${fmtInt(r.count)}</td></tr>`;
  }
  if (rows.length > 60) h += `<tr><td colspan="4" class="note">${t("p.n_more", { n: rows.length - 60 })}</td></tr>`;
  return h + `</table><p class="note">${t("p.tensor_note")}</p>`;
}

// ------------------------------------------------------------------ model card
function slimHeaderHtml({ model, entry, family, generation }) {
  const p = model.params || {};
  const act = p.language_active != null && p.language_active !== p.language ? ` / ${fmtParams(p.language_active)} ${t("c.active_short")}` : "";
  return `<div class="slim-head"><a href="#" data-overview="">← ${t("p.overview")}</a>
    <div><b>${esc(entry.label)}</b> <span class="sub">${esc(family.family)} · ${esc(generation.name)} · ${fmtParams(p.language)}${act}</span></div></div>`;
}

// attention-type blocks: the context-length cost lives in the model overview's compute chart
const ATTN_CATS = new Set(["attention", "attention_aux", "linear"]);
function computeLinkHtml({ sel, model, blocks }) {
  const b = sel?.block || sel?.parentBlock;
  if (!b || !model.compute?.sigs || !ATTN_CATS.has(blocks[b]?.category)) return "";
  let h = "";
  const kind = attnKindOf(sel, model);
  if (kind) h += `<p class="note cmpt-link"><a href="#" data-attn="${kind.id}">${t("p.attn_link")} →</a></p>`;
  return h + `<p class="note cmpt-link"><a href="#" data-overview="compute">${t("p.compute_link")} →</a></p>`;
}

// the attention kind (attn.js) of the layer a selected block sits in
function attnKindOf(sel, model) {
  const lang = model.structure?.language;
  if (sel.part !== "language" || !sel.layers || !lang?.strip) return null;
  const sid = lang.strip[sel.layers[0] - (lang.layer_ids?.[0] ?? 0)];
  return attnKinds(model).find((k) => k.sids.includes(sid)) || null;
}

function modelCardHtml({ model, entry, family, generation, blocks, glossary = {} }) {
  const cfg = model.config || {};
  const p = model.params || {};
  let h = `<section><h2>${esc(entry.label)}</h2>`;
  h += `<div class="sub">${esc(family.family)} · ${esc(generation.name)}${entry.released || generation.released ? " · " + esc(entry.released || generation.released) : ""}</div>`;
  h += `<div class="sub"><a href="https://huggingface.co/${esc(model.id)}" target="_blank" rel="noopener">${esc(model.id)}</a></div>`;

  h += `<h3>${t("p.parameters")}</h3><dl class="kv">`;
  h += `<dt>${t("c.language")}</dt><dd class="big">${fmtParams(p.language)}</dd>`;
  if (p.language_active != null && p.language_active !== p.language) {
    h += `<dt>${t(p.active_upper_bound ? "c.active_upper" : "c.active")}</dt><dd class="big">${fmtParams(p.language_active)}</dd>`;
    if (p.language_active_looped) h += `<dt>${t("c.active_looped")}</dt><dd>${fmtParams(p.language_active_looped)}</dd>`;
  }
  if (p.mtp) h += `<dt>${t("c.mtp")}</dt><dd>${fmtParams(p.mtp)}</dd>`;
  if (p.draft) h += `<dt>${t("part.draft")}</dt><dd>${fmtParams(p.draft)}</dd>`;
  if (p.vision) h += `<dt>${t("part.vision")}</dt><dd>${fmtParams(p.vision)}</dd>`;
  if (p.audio) h += `<dt>${t("part.audio")}</dt><dd>${fmtParams(p.audio)}</dd>`;
  if (p.lookup) h += `<dt>${t("c.lookup")}</dt><dd>${fmtParams(p.lookup)}</dd>`;
  if (entry.size) h += `<dt class="note">${t("c.stated")}</dt><dd class="note">${esc(entry.size)}</dd>`;
  h += `</dl>`;
  if (p.active_upper_bound) h += `<p class="note">${t("c.zero_note")}</p>`;
  if (p.lookup) h += `<p class="note">${t("c.lookup_note")}</p>`;

  // C2: where the language-model parameters are
  const byCat = {};
  const lang = model.structure?.language;
  if (lang) {
    for (const s of lang.segments) {
      const n = s.layers[1] - s.layers[0] + 1;
      for (const b of lang.signatures[s.sig].blocks) {
        const cat = b.block === "moe" ? "ffn" : (blocks[b.block]?.category || "unknown");
        const key = b.block === "moe" ? t("pcat.moe_experts") : catName(cat);
        byCat[key] = byCat[key] || { cat, v: 0 };
        byCat[key].v += b.params * n;
      }
    }
    for (const b of lang.top) {
      const cat = blocks[b.block]?.category || "unknown";
      const key = catName(cat);
      byCat[key] = byCat[key] || { cat, v: 0 };
      byCat[key].v += b.params;
    }
  }
  const parts = Object.entries(byCat).filter(([, x]) => x.v > 0).sort((a, b) => b[1].v - a[1].v);
  const tot = parts.reduce((a, [, x]) => a + x.v, 0);
  if (tot) {
    h += `<h3>${t("c.where")}</h3><div class="bar">`;
    for (const [k, x] of parts) h += `<span title="${esc(k)} ${fmtParams(x.v)}" style="width:${(x.v / tot) * 100}%;background:var(--s-${x.cat})"></span>`;
    h += `</div><div class="barlegend">`;
    for (const [k, x] of parts) h += `<span><i style="background:var(--s-${x.cat})"></i>${esc(k)} ${((x.v / tot) * 100).toFixed(x.v / tot < 0.01 ? 1 : 0)}%</span>`;
    h += `</div>`;
  }

  if (model.compute?.sigs) h += computeHtml();

  const prec = model.precision?.language;
  if (prec) {
    const colors = ["#5fb6f0", "#4fd1a5", "#e8b04f", "#ea7fc0", "#9b8cff", "#8a96a6"];
    h += `<h3>${t("c.precision")}</h3><div class="bar">`;
    Object.entries(prec).forEach(([k, v], i) => (h += `<span title="${esc(k)}" style="width:${v * 100}%;background:${colors[i % colors.length]}"></span>`));
    h += `</div><div class="barlegend">`;
    Object.entries(prec).forEach(([k, v], i) => (h += `<span><i style="background:${colors[i % colors.length]}"></i>${esc(k)} ${(v * 100).toFixed(v < 0.01 ? 1 : 0)}%</span>`));
    h += `</div>`;
    h += numericsHtml(model.numerics, prec);
  }

  h += `<h3>${t("c.config")}</h3><dl class="kv">`;
  const row = (k, v) => (v != null && v !== "" ? `<dt>${t("cfg." + k)}</dt><dd>${esc(v)}</dd>` : "");
  h += row("layers", cfg.layers);
  h += row("hidden", cfg.hidden);
  h += row("heads", cfg.heads ? `${cfg.heads} / ${cfg.kv_heads ?? cfg.heads}` : null);
  if (cfg.kv_lora_rank) h += row("kv_lora_rank", cfg.kv_lora_rank);
  if (cfg.experts) h += row("experts", `${cfg.experts} / ${cfg.top_k ?? "?"} / ${cfg.shared_experts ?? 0}`);
  if (cfg.expert_ffn) h += row("expert_ffn", cfg.expert_ffn);
  h += row("dense_ffn", cfg.dense_ffn);
  if (cfg.window) h += row("window", fmtInt(cfg.window));
  h += row("context", cfg.context ? fmtInt(cfg.context) : null);
  h += row("vocab", cfg.vocab ? fmtInt(cfg.vocab) : null);
  h += row("quantization", cfg.quantization);
  h += row("architecture", cfg.architecture);
  h += `</dl>`;

  if (generation.changes?.length) {
    const cfgD = derive(model.config || {});
    const items = generation.changes.map(changeOf);
    h += `<h3>${t("c.what_changed", { name: esc(generation.name) })}</h3><ul class="links changes">${items.map((c) => c.more
      ? `<li><details><summary>${richInline(c.text, cfgD, glossary)}</summary>${rich(c.more, cfgD, glossary)}</details></li>`
      : `<li>${richInline(c.text, cfgD, glossary)}</li>`).join("")}</ul>`;
    const ids = [...new Set(items.flatMap((c) => [...termsIn(c.text), ...termsIn(c.more)]))].filter((id) => glossary[id]);
    if (ids.length) {
      h += `<dl class="gloss">` + ids.map((id) => `<dt id="g-${id}">${esc(glossary[id].term)}</dt><dd>${rich(glossary[id].text, cfgD, glossary)}${glossary[id].url ? ` <a href="${esc(glossary[id].url)}" target="_blank" rel="noopener">${t("p.source")}</a>` : ""}</dd>`).join("") + `</dl>`;
    }
  }
  const links = [...(entry.links || []), ...(generation.links || []), ...(family.links || [])];
  if (links.length) h += linksHtml(t("c.reports"), links);
  // capability is measured elsewhere: this site stores no benchmark scores
  h += benchHtml(entry, model, family);
  return h + `</section>`;
}

// Capability benchmarks: links to this model's pages on independent evaluators (found by
// tools/bench_links.py), the vendor's own numbers in the model card, else generic leaderboards.
function benchHtml(entry, model, family) {
  const b = entry.bench || {};
  const a = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener">${text}</a>`;
  const ind = [];
  if (b.openrouter) ind.push(a(`https://openrouter.ai/${b.openrouter}#benchmarks`, `OpenRouter <span class="note">(${t("c.bench_or")})</span>`));
  if (b.aa) ind.push(a(`https://artificialanalysis.ai/models/${b.aa}`, "Artificial Analysis"));
  if (b.epoch) ind.push(a(`https://epoch.ai/models/${b.epoch}`, "Epoch AI"));
  for (const l of (family.links || []).filter((l) => l.kind === "leaderboard")) ind.push(a(l.url, esc(l.title)));
  let h = `<h3>${t("c.bench")}</h3><dl class="kv bench">`;
  if (ind.length) h += `<dt>${t("c.bench_independent")}</dt><dd>${ind.join("<br>")}</dd>`;
  if (b.card) h += `<dt>${t("c.bench_vendor")}</dt><dd>${a(`https://huggingface.co/${entry.hf || model.id}${b.card === true ? "" : "#" + b.card}`, t("c.bench_card"))}</dd>`;
  h += `</dl>`;
  if (!ind.length) h += `<p class="note">${t("c.bench_none")} ${a("https://lmarena.ai/leaderboard", "LMArena")} · ${a("https://artificialanalysis.ai/models", "Artificial Analysis")}</p>`;
  return h;
}

function linksHtml(title, links) {
  return `<h3>${esc(title)}</h3><ul class="links">${links.map((l) =>
    `<li><a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.title)}</a> <span class="kind">${esc(l.kind ? t("kind." + l.kind) : "")}</span>${l.note ? ` <span class="note">${esc(l.note)}</span>` : ""}</li>`).join("")}</ul>`;
}

// How the stored precision was reached: native low-precision training, QAT or post-training quantisation.
// Comes from the family YAML (sourced); without it a low-precision release says "method not stated".
const LOWP = /^(F8|FP8|FP4|MXFP4|NVFP4|INT4|U8|I8)/i;
function numericsHtml(num, prec) {
  if (num?.length) {
    let h = `<ul class="numerics">`;
    for (const n of num) {
      const scope = n.scope ? ` · ${esc(n.scope)}` : "";
      const src = n.source ? ` <a href="${esc(n.source)}" target="_blank" rel="noopener">${t("num.source")}</a>` : "";
      h += `<li><b>${esc((n.format || "").toUpperCase())}</b> ${t("num." + n.method)}${scope}${src}</li>`;
    }
    return h + `</ul>`;
  }
  const low = Object.entries(prec || {}).some(([k, v]) => v > 0.5 && LOWP.test(k));
  return low ? `<div class="numerics muted">${t("num.unstated")}</div>` : "";
}
