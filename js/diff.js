// "What changed" between two models, computed from their catalog cards (design.md §8, F2/F3).
import { fmtParams } from "./format.js?v=58c7594244";
import { t } from "./i18n.js?v=58c7594244";

// [config key, label]; labels are i18n keys cfgrow.<key> (long) and cfgshort.<key> (badges)
export const CONFIG_KEYS = ["layers", "hidden", "heads", "kv_heads", "head_dim", "kv_lora_rank", "q_lora_rank", "experts", "top_k",
  "shared_experts", "expert_ffn", "dense_ffn", "window", "hc_mult", "index_topk", "context", "vocab", "quantization"];
export const configRows = () => CONFIG_KEYS.map((k) => [k, t("cfgrow." + k)]);
const SHORT = (k) => t("cfgshort." + k);

// Blocks that every model has; they never make a useful badge.
const QUIET = new Set(["embedding", "final_norm", "lm_head", "rmsnorm"]);
const PART_NAMES = (k) => t("diffpart." + k);

const compact = (v) => {
  if (typeof v !== "number" || v < 10000) return String(v);
  if (v % 1048576 === 0) return `${v / 1048576}M`;
  if (v % 1024 === 0) return `${v / 1024}K`;
  return v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : `${Math.round(v / 1000)}K`;
};

export function diffModels(a, b, blocks) {
  const out = [];
  const ca = a.card || {}, cb = b.card || {};
  const name = (id) => blocks[id]?.short || id;

  // block types (only when both models are fully covered by naming rules)
  if (ca.rules && cb.rules) {
    const la = ca.block_layers || {}, lb = cb.block_layers || {};
    const nb = cb.config?.layers || 0;
    for (const k of Object.keys(lb)) {
      if (QUIET.has(k)) continue;
      if (!(k in la)) {
        const part = lb[k] && nb && lb[k] < nb ? t("diff.on_n_of", { n: lb[k], total: nb }) : "";
        out.push({ kind: "add", text: `+ ${name(k)}${part}` });
      } else if (la[k] !== lb[k] && la[k] && lb[k] && Math.abs(la[k] - lb[k]) > 0) {
        const fa = la[k] / (ca.config?.layers || la[k]), fb = lb[k] / (nb || lb[k]);
        if (Math.abs(fa - fb) > 0.05) out.push({ kind: "change", text: t("diff.on_layers", { name: name(k), a: la[k], b: lb[k] }) });
      }
    }
    for (const k of Object.keys(la)) if (!QUIET.has(k) && !(k in lb)) out.push({ kind: "remove", text: `− ${name(k)}` });
  }
  // separate parts (MTP, vision …)
  const pa = ca.parts || {}, pb = cb.parts || {};
  for (const k of Object.keys(pb)) if (!(k in pa)) out.push({ kind: "add", text: `+ ${PART_NAMES(k)}` });
  for (const k of Object.keys(pa)) if (!(k in pb)) out.push({ kind: "remove", text: `− ${PART_NAMES(k)}` });
  // config
  for (const k of CONFIG_KEYS) {
    const va = ca.config?.[k], vb = cb.config?.[k];
    if (va == null && vb == null) continue;
    if (va === vb) continue;
    if (va == null) { if (k !== "quantization") out.push({ kind: "change", text: `${SHORT(k)} ${compact(vb)}` }); continue; }
    if (vb == null) continue;
    out.push({ kind: "change", text: `${SHORT(k)} ${compact(va)} → ${compact(vb)}` });
  }
  // size
  const sa = a.params?.language, sb = b.params?.language;
  if (sa && sb && Math.abs(sb - sa) / sa > 0.02) out.push({ kind: "size", text: `${fmtParams(sa)} → ${fmtParams(sb)}` });
  if (!out.length) out.push({ kind: "same", text: t("diff.same") });
  return out;
}

// First listed model with data: the generation's flagship.
export function representative(gen) {
  return gen.models.find((m) => m.file && m.card) || null;
}

// The model in `gen` closest in size to `ref` (so V4.1-Flash is compared with V4-Flash, not V4-Pro).
export function closestIn(gen, ref) {
  const ms = gen.models.filter((m) => m.file && m.card);
  if (!ms.length || !ref?.params?.language) return ms[0] || null;
  const r = ref.params.language;
  return ms.reduce((best, m) => (Math.abs(Math.log(m.params.language / r)) < Math.abs(Math.log(best.params.language / r)) ? m : best));
}

export function findGeneration(catalog, family, ref) {
  if (!ref) return null;
  if (ref.includes(":")) {
    const [fk, gn] = ref.split(":");
    const f = catalog.families.find((x) => x.key === fk);
    const g = f?.generations.find((x) => x.name === gn);
    return g ? { family: f, gen: g } : null;
  }
  const g = family.generations.find((x) => x.name === ref);
  return g ? { family, gen: g } : null;
}

export function dateValue(s) {
  if (!s) return null;
  const [y, m = "6", d = "15"] = String(s).split("-");
  return +y + (+m - 1) / 12 + (+d - 1) / 365;
}
