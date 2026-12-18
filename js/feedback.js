// Feedback: a small menu that opens a GitHub issue form on the public site repo, prefilled with the
// page address, where on the site the reader is, and the interface language. The forms live in
// site/.github/ISSUE_TEMPLATE (bug.yml, suggestion.yml), so publish.sh carries them to the Pages repo;
// issue-form fields are prefilled by query parameters named after their ids (page, where, lang).
import { t, getLang } from "./i18n.js?v=8ce25f66e6";
import { esc } from "./format.js?v=8ce25f66e6";

export const REPO = "https://github.com/llm-atlas/llm-atlas.github.io";

export function issueUrl(kind, where) {
  const q = new URLSearchParams({ template: kind === "bug" ? "bug.yml" : "suggestion.yml",
    page: location.href, where: where || document.title, lang: getLang() });
  return `${REPO}/issues/new?${q}`;
}

// Attach the menu to a button. whereFn() describes the reader's place (default: the page title).
export function feedbackMenu(btn, whereFn) {
  const wrap = document.createElement("span");
  wrap.className = "fb-wrap";
  btn.replaceWith(wrap);
  wrap.append(btn);
  const menu = document.createElement("div");
  menu.className = "fb-menu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  wrap.append(menu);
  btn.setAttribute("aria-haspopup", "menu");
  btn.setAttribute("aria-expanded", "false");
  const item = (kind) => `<a role="menuitem" target="_blank" rel="noopener" href="${esc(issueUrl(kind, whereFn?.()))}">
    <b>${t(`fb.${kind}`)}</b><span>${t(`fb.${kind}_sub`)}</span></a>`;
  const close = () => { menu.hidden = true; btn.setAttribute("aria-expanded", "false"); };
  const onDoc = (e) => { if (!wrap.contains(e.target)) { close(); off(); } };
  const onKey = (e) => { if (e.key === "Escape") { close(); off(); btn.focus(); } };
  const off = () => { document.removeEventListener("click", onDoc, true); document.removeEventListener("keydown", onKey); };
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    if (!menu.hidden) { close(); off(); return; }
    menu.innerHTML = item("bug") + item("idea") + `<div class="fb-note">${t("fb.note")}</div>`;  // links built now: current page
    menu.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    menu.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => { close(); off(); }));
    document.addEventListener("click", onDoc, true);
    document.addEventListener("keydown", onKey);
  });
}
