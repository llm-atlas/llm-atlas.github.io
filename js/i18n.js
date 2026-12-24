// Interface languages. Text lives in i18n/<lang>.json (flat keys); anything missing falls back to
// English, then to the key itself. Explanations (blocks, glossary) come as an overlay in
// data/i18n/<lang>.json, merged over the English data at load time.
//
// Adding a language: add it to LANGS, add i18n/<lang>.json, and optionally data/i18n/<lang>/*.yaml.

export const LANGS = { en: "English", zh: "中文" };

let lang = "en";
let dict = {};
let en = {};

// ?lang= in the URL wins (shared links), then the saved choice, then the browser language
function pick() {
  const q = new URLSearchParams(location.search).get("lang");
  if (q && LANGS[q]) return q;
  try {
    const saved = localStorage.getItem("mv-lang");
    if (saved && LANGS[saved]) return saved;
  } catch { /* storage may be unavailable */ }
  const nav = (navigator.language || "en").toLowerCase();
  return nav.startsWith("zh") ? "zh" : "en";
}

const load = (url) => fetch(url).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));

export async function initI18n() {
  lang = pick();
  en = await load("i18n/en.json");
  dict = lang === "en" ? en : await load(`i18n/${lang}.json`);
  document.documentElement.lang = lang === "zh" ? "zh-CN" : lang;
  applyStatic(document);
  document.title = t("app.name");
  return lang;
}

export const getLang = () => lang;

// t("key", {n: 3}) -> "3 layers". A value may be {one, other}: picked by vars.n (English plurals).
export function t(key, vars = {}) {
  let s = dict[key] ?? en[key] ?? key;
  if (s && typeof s === "object") s = (vars.n === 1 ? s.one : s.other) ?? s.other ?? s.one ?? key;
  return String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
}

export const has = (key) => key in dict || key in en;

// Static markup: data-i18n="key" sets the text, data-i18n-title / -aria set those attributes.
export function applyStatic(root) {
  root.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll("[data-i18n-title]").forEach((el) => { el.title = t(el.dataset.i18nTitle); });
  root.querySelectorAll("[data-i18n-aria]").forEach((el) => { el.setAttribute("aria-label", t(el.dataset.i18nAria)); });
}

// Switch language: remember it, put it in the URL (keeping the view in the hash) and reload, so every
// view is drawn again in the new language.
export function setLang(l) {
  if (!LANGS[l] || l === lang) return;
  try { localStorage.setItem("mv-lang", l); } catch { /* ignore */ }
  const u = new URL(location.href);
  if (l === "en") u.searchParams.delete("lang"); else u.searchParams.set("lang", l);
  // replace + reload rather than `location.href = u`: when the language came from the saved choice
  // (no ?lang in the URL), switching to English leaves the URL unchanged apart from the hash, and
  // assigning it then only jumps to the hash — the page never reloads and the click seems ignored
  history.replaceState(null, "", u.toString());
  location.reload();
}

// Explanation overlay for the current language: {blocks: {id: {...}}, glossary: {id: {...}}}.
export async function loadOverlay() {
  return lang === "en" ? {} : load(`data/i18n/${lang}.json`);
}

// Merge translated fields over English data. Arrays of objects are matched by `to` (compare) or
// `label` (numbers) or position; anything not translated keeps the English text.
export function overlay(base, over) {
  if (!over) return base;
  if (Array.isArray(base) && Array.isArray(over)) {
    return base.map((b, i) => {
      const o = over.find((x) => x && b && ((x.to && x.to === b.to) || (x.key && x.key === b.label) || (x.id && x.id === b.id)))
        ?? (over.every((x) => !x?.to && !x?.key && !x?.id) ? over[i] : null);
      return o ? overlay(b, o) : b;
    });
  }
  if (base && typeof base === "object" && over && typeof over === "object") {
    const out = { ...base };
    for (const [k, v] of Object.entries(over)) out[k] = k in base ? overlay(base[k], v) : v;
    return out;
  }
  return over ?? base;
}
