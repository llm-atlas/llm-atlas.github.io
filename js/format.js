// Small helpers shared by the graph, renderer and panel.
import { t } from "./i18n.js?v=5332bd85e9";

export function fmtParams(n) {
  if (n == null || isNaN(n)) return "–";
  const a = Math.abs(n);
  if (a >= 1e12) return (n / 1e12).toFixed(2) + "T";
  if (a >= 1e9) return (n / 1e9).toFixed(a >= 1e11 ? 0 : 1) + "B";
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e8 ? 0 : 1) + "M";
  if (a >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return String(Math.round(n));
}

export function fmtInt(n) {
  return n == null ? "–" : Number(n).toLocaleString("en-US");
}

// Normalised config plus a few derived values used by templates and expressions.
export function derive(cfg) {
  const d = { ...cfg };
  d.kvh ??= cfg.kv_heads ?? cfg.heads;
  if (cfg.head_dim != null) d.hd = cfg.head_dim;
  else if (cfg.hidden && cfg.heads && !cfg.kv_lora_rank) d.hd = cfg.hidden / cfg.heads;
  return d;
}

// "{= 2*kvh*hd*layers | bytes}": a small arithmetic expression over config keys.
// Only names, numbers, arithmetic, comparisons, ?: and ?? are allowed; a missing key gives "?".
const FUNCS = { min: Math.min, max: Math.max, ceil: Math.ceil, floor: Math.floor, round: Math.round, log2: Math.log2 };
export function evalExpr(src, cfg) {
  const toks = src.match(/[A-Za-z_]\w*|\d+(?:\.\d+)?(?:e\d+)?|\?\?|[-+*/%()?:<>=!&|,.]|\s+/g) || [];
  if (toks.join("") !== src) return null;
  let missing = false;
  const js = toks.map((t) => {
    if (!/^[A-Za-z_]/.test(t)) return t;
    if (t in FUNCS) return `F.${t}`;
    const v = cfg[t];
    if (v == null || typeof v !== "number") { missing = true; return "undefined"; }
    return String(v);
  }).join("");
  try {
    const v = Function("F", `"use strict"; return (${js});`)(FUNCS);
    return typeof v === "number" && isFinite(v) && !(missing && isNaN(v)) ? v : null;
  } catch { return null; }
}

export function fmtBytes(n) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (Math.abs(n) >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i ? n.toFixed(n >= 100 ? 0 : 1) : Math.round(n)) + " " + u[i];
}

function fmtValue(v, fmt) {
  switch ((fmt || "").trim()) {
    case "bytes": return fmtBytes(v);
    case "params": return fmtParams(v);
    case "x": return (v >= 10 ? Math.round(v) : v.toFixed(1)) + "×";
    case "pct": return (v * 100).toFixed(v < 0.1 ? 1 : 0) + "%";
    case "1": return v.toFixed(1);
    default: return Number.isInteger(v) ? fmtInt(v) : String(+v.toFixed(2));
  }
}

// "{hidden} → {dense_ffn}" with values from the normalised config; unknown keys become "?".
export function tpl(str, cfg) {
  if (!str) return "";
  return String(str)
    .replace(/\{=([^}|]+)(?:\|([^}]+))?\}/g, (_, e, f) => { const v = evalExpr(e.trim(), cfg); return v == null ? "?" : fmtValue(v, f); })
    .replace(/\{(\w+)\}/g, (_, k) => (cfg[k] ?? cfg[k] === 0 ? cfg[k] : "?"));
}

// One line of prose with [[term]] / [[term|label]] glossary links and `code`, as inline HTML.
export function richInline(str, cfg, glossary = {}) {
  return linkTerms(tpl(str, cfg), glossary);
}

function linkTerms(str, glossary) {
  return esc(str).replace(/\[\[([\w-]+)(?:\|([^\]]+))?\]\]/g, (_, id, label) => {
    const g = glossary[id];
    const t = g?.term || id;
    const text = esc(label || (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t));
    return g ? `<span class="term" data-term="${id}" title="${esc(g.short || g.text)}">${text}</span>` : text;
  }).replace(/`([^`]+)`/g, "<code>$1</code>");
}

// Prose with templates and [[term]] / [[term|label]] glossary links, as HTML paragraphs.
export function rich(str, cfg, glossary = {}) {
  if (!str) return "";
  return tpl(str, cfg).trim().split(/\n\s*\n/).map((para) => `<p>${linkTerms(para, glossary)}</p>`).join("");
}

// The same text without markup: [[term|label]] -> label (for badges and tooltips).
export function plainText(str, glossary = {}) {
  return String(str || "").replace(/\[\[([\w-]+)(?:\|([^\]]+))?\]\]/g, (_, id, label) => label || glossary[id]?.term || id)
    .replace(/`([^`]+)`/g, "$1");
}

// A "what changed" entry: a string, or {text, more} with a longer note shown on demand.
export const changeOf = (c) => (typeof c === "string" ? { text: c, more: null } : { text: c.text || "", more: c.more || null });

// Glossary ids referenced as [[id]] in a string.
export function termsIn(str) {
  return [...String(str || "").matchAll(/\[\[([\w-]+)/g)].map((m) => m[1]);
}

// Template, then drop " · "-separated pieces that still contain "?".
export function brief(str, cfg) {
  const s = tpl(str, cfg);
  return s.split(" · ").filter((p) => !p.includes("?")).join(" · ");
}

const canvas = document.createElement("canvas");
const ctx2d = canvas.getContext("2d");
const FAMILY = '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
export const FONTS = {
  title: `600 13px ${FAMILY}`,
  sub: `12px ${FAMILY}`,
  small: `11.5px ${FAMILY}`,
  edge: `11px ${FAMILY}`,
};
export function measure(text, font) {
  ctx2d.font = font;
  return ctx2d.measureText(text || "").width;
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function layersLabel(a, b) {
  return a === b ? t("fmt.layer", { a }) : t("fmt.layers", { a, b });
}
