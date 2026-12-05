// Layer anatomy grid for Compare: one column per model (sub-columns per layer type), one row per slot
// of a layer, so the same position lines up across families.
import { esc, brief, derive } from "./format.js?v=58c7594244";
import { t as tr, has } from "./i18n.js?v=58c7594244";   // `t` is a layer type in this file

// [row id, slots]; row names are i18n keys an.row.<id>
const ROWS = [
  ["stream", ["hc", "extra"]], ["pre_mixer", ["pre_mixer"]], ["mixer", ["mixer"]], ["post_mixer", ["post_mixer"]],
  ["pre_ffn", ["pre_ffn"]], ["ffn", ["ffn", "shortcut"]], ["post_ffn", ["post_ffn"]], ["other", ["other", "mtp_in", "mtp_out"]],
];
// short descriptions for blocks whose YAML has no `brief`: i18n key an.cell.<block>, else brief.<block>
const cellText = (b) => (has("an.cell." + b) ? tr("an.cell." + b) : has("brief." + b) ? tr("brief." + b) : "");
const models = new Map();
const load = (file) => {
  if (!models.has(file)) models.set(file, fetch(`data/${file}`).then((r) => r.json()));
  return models.get(file);
};

// Layer types of the language model, merged when they contain the same blocks; ordered by first layer.
function layerTypes(model) {
  const L = model.structure.language;
  const count = {};
  for (const c of L.strip) count[c] = (count[c] || 0) + 1;
  const merged = new Map();
  for (const [sid, sig0] of Object.entries(L.signatures).sort((a, b) => a[1].first_layer - b[1].first_layer)) {
    // a single norm ("pre_any", Nemotron) belongs before the mixer, or before the FFN in FFN-only layers
    const hasMixer = sig0.blocks.some((b) => b.slot === "mixer");
    const sig = { ...sig0, blocks: sig0.blocks.map((b) => b.slot === "pre_any" ? { ...b, slot: hasMixer ? "pre_mixer" : "pre_ffn" } : b) };
    const key = sig.blocks.map((b) => `${b.slot}:${b.block}`).sort().join("|") + "|" + (sig.layer_type || "");
    const t = merged.get(key);
    if (t) t.count += count[sid] || 0;
    else merged.set(key, { sig, count: count[sid] || 0, sids: [sid] });
  }
  return [...merged.values()];
}

function typeLabel(t, blocks) {
  const main = t.sig.blocks.find((b) => b.slot === "mixer" && !b.attach);
  const ffn = t.sig.blocks.find((b) => b.slot === "ffn");
  const sh = (b) => blocks[b.block]?.short || b.block;
  let name = main ? sh(main) : ffn ? tr("an.only", { name: sh(ffn) }) : "—";
  const lt = t.sig.layer_type || "";
  if (/^CSA2 (\w+)/.test(lt)) name = "CSA2 " + /^CSA2 (\w+)/.exec(lt)[1];
  else if (/sliding|local/i.test(lt)) name += tr("g.title_sliding");
  else if (/full|global/i.test(lt) && main) name += tr("an.full");
  if (main && ffn) name += " · " + sh(ffn);
  return `${name} ×${t.count}`;
}

function cell(bs, blocks, cfg) {
  if (!bs.length) return `<div class="an-empty">–</div>`;
  const main = bs.filter((b) => !b.attach);
  const tags = bs.filter((b) => b.attach);
  return main.map((b, i) => {
    const d = blocks[b.block] || {};
    const sub = brief(d.brief || cellText(b.block), cfg);
    const tg = i === 0 && tags.length ? `<div class="an-tags">${tags.map((t) =>
      `<span class="an-tag">+ ${esc(blocks[t.block]?.short || t.block)}</span>`).join("")}</div>` : "";
    return `<div class="an-card" data-block="${esc(b.block)}" style="border-color:var(--s-${d.category || "unknown"});background:var(--c-${d.category || "unknown"})"
      title="${esc(d.name || b.block)}"><div class="an-name">${esc(d.short || d.name || b.block)}${b.slot === "shortcut" ? tr("an.shortcut") : ""}</div>${sub ? `<div class="an-sub">${esc(sub)}</div>` : ""}${tg}</div>`;
  }).join("");
}

export async function renderAnatomy(el, { picks, blocks, onOpen, maxTypes = 4 }) {
  el.innerHTML = `<p class="note">${tr("an.loading")}</p>`;
  const ms = await Promise.all(picks.map((x) => load(x.m.file)));
  const cols = ms.map((model, i) => {
    const types = layerTypes(model);
    return { x: picks[i], model, cfg: derive(model.config || {}), types: types.slice(0, maxTypes), more: types.length - maxTypes };
  });
  const rowsUsed = ROWS.filter(([, slots]) => cols.some((c) => c.types.some((t) => t.sig.blocks.some((b) => slots.includes(b.slot)))));
  const ids = (c, slots) => [...new Set(c.types.flatMap((t) => t.sig.blocks.filter((b) => slots.includes(b.slot)).map((b) => b.block)))].sort().join(",");

  let h = `<table class="anatomy"><thead><tr><th></th>${cols.map((c) =>
    `<th colspan="${c.types.length}" class="an-model"><button class="linkbtn" data-open="${esc(c.x.m.hf || c.x.m.label)}">${esc(c.x.m.label)}</button>
      <div class="note">${esc(c.x.f.family)} · ${tr("g.n_layers", { n: c.model.config?.layers ?? "?" })}${c.more > 0 ? " · " + tr("an.more_types", { n: c.more }) : ""}</div></th>`).join("")}</tr>
    <tr><th></th>${cols.map((c, ci) => c.types.map((t, ti) =>
      `<th class="an-type ${ti === 0 ? "first" : ""}">${esc(typeLabel(t, blocks))}</th>`).join("")).join("")}</tr></thead><tbody>`;
  for (const [rid, slots] of rowsUsed) {
    const base = ids(cols[0], slots);
    h += `<tr><td class="an-row">${esc(tr("an.row." + rid))}</td>`;
    cols.forEach((c, ci) => {
      const differ = ci > 0 && ids(c, slots) !== base;
      c.types.forEach((t, ti) => {
        const bs = t.sig.blocks.filter((b) => slots.includes(b.slot));
        h += `<td class="an-cell ${differ ? "diff" : ""} ${ti === 0 ? "first" : ""}" data-model="${esc(c.x.m.hf || c.x.m.label)}">${cell(bs, blocks, c.cfg)}</td>`;
      });
    });
    h += `</tr>`;
  }
  h += `</tbody></table><p class="note an-foot">${tr("an.foot")}</p>`;
  el.innerHTML = h;
  el.querySelectorAll(".an-card").forEach((card) => card.addEventListener("click", () =>
    onOpen(card.closest("td").dataset.model, card.dataset.block)));
  el.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => onOpen(b.dataset.open)));
}
