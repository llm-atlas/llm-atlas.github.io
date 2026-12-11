// The "?" drawer: a short guided path through the site (Guide) and a What's-new log.
// Opens by itself on a first visit; the ? button shows a dot while there is news the visitor has not seen.
// Data: data/learn.json (tools/build_learn.py), translated through the i18n overlay.
import { esc } from "./format.js?v=5332bd85e9";
import { t } from "./i18n.js?v=5332bd85e9";

const K_STEP = "mv-guide-step", K_SEEN = "mv-guide-seen", K_NEWS = "mv-news-seen";
const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const put = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage may be unavailable */ } };

export function initLearn({ learn, ideasById, onModel, onView, onIdea, onAttn, onFamily, onReport }) {
  const btn = document.getElementById("help"), box = document.getElementById("drawer");
  let tab = "guide", step = Math.min(+(get(K_STEP) || 0), learn.steps.length - 1);
  const latest = learn.changelog?.[0]?.date || "";
  const dot = () => btn.classList.toggle("dot", !!latest && (get(K_NEWS) || "") < latest);

  const para = (s) => esc(s || "").split(/\n\s*\n/).map((p) => `<p>${p.trim()}</p>`).join("");
  const linkBtn = (l) => `<button class="see" data-model="${esc(l.model || "")}" data-level="${l.level || ""}" data-block="${esc(l.block || "")}" data-view="${esc(l.view || "")}" data-idea="${esc(l.idea || "")}" data-fam="${esc(l.fam || "")}" data-attn="${esc(l.attn || "")}" data-report="${esc(l.report || "")}">${esc(l.label)}</button>`;

  function draw() {
    let h = `<div class="dr-head"><div class="seg">${["guide", "news"].map((k) =>
      `<button data-tab="${k}" aria-checked="${k === tab}">${t("dr." + k)}${k === "news" && btn.classList.contains("dot") ? " •" : ""}</button>`).join("")}</div>
      <button class="dr-x" aria-label="${t("dr.close")}">×</button></div><div class="dr-body">`;
    if (tab === "guide") {
      const s = learn.steps[step];
      h += `<ol class="dr-steps">${learn.steps.map((x, i) => `<li><button data-step="${i}" class="${i === step ? "on" : ""}" title="${esc(x.title)}">${i + 1}</button></li>`).join("")}</ol>`;
      h += `<h3>${step + 1}. ${esc(s.title)}</h3>${para(s.text)}`;
      if (s.see?.length) h += `<div class="dr-see"><span class="lbl">${t("dr.see")}</span>${s.see.map(linkBtn).join("")}</div>`;
      if (s.ideas?.length) h += `<div class="dr-see"><span class="lbl">${t("dr.ideas")}</span>${s.ideas.map((i) => linkBtn({ idea: i, label: ideasById[i]?.name || i })).join("")}</div>`;
      h += `<div class="dr-nav"><button class="btn" data-go="-1" ${step ? "" : "disabled"}>← ${t("dr.prev")}</button>
        <button class="btn" data-go="1" ${step < learn.steps.length - 1 ? "" : "disabled"}>${t("dr.next")} →</button></div>`;
    } else {
      h += (learn.changelog || []).map((c) => `<div class="dr-news"><div class="date">${esc(c.date)}</div><p>${esc(c.text)}</p>${(c.links || []).map(linkBtn).join("")}</div>`).join("") || `<p class="note">${t("dr.no_news")}</p>`;
    }
    box.innerHTML = h + `</div>`;
    box.querySelector(".dr-x").onclick = close;
    box.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; if (tab === "news") { put(K_NEWS, latest); dot(); } draw(); }));
    box.querySelectorAll("[data-step]").forEach((b) => (b.onclick = () => go(+b.dataset.step)));
    box.querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => go(step + +b.dataset.go)));
    box.querySelectorAll(".see").forEach((b) => (b.onclick = () => {
      const d = b.dataset;
      if (d.view === "attn" && d.model) onAttn(d.model, d.attn || null);
      else if (d.model) onModel(d.model, d.block || null, d.level ? +d.level : null);
      else if (d.view) onView(d.view);
      else if (d.idea) onIdea(d.idea);
      else if (d.fam) onFamily?.(d.fam);
      else if (d.report) onReport?.(d.report);
    }));
  }
  function go(i) { step = Math.max(0, Math.min(learn.steps.length - 1, i)); put(K_STEP, String(step)); draw(); }
  function open(which) { if (which) tab = which; box.hidden = false; btn.setAttribute("aria-expanded", "true"); put(K_SEEN, "1"); if (tab === "news") put(K_NEWS, latest); dot(); draw(); }
  function close() { box.hidden = true; btn.setAttribute("aria-expanded", "false"); }

  btn.onclick = () => (box.hidden ? open() : close());
  window.addEventListener("keydown", (e) => { if (e.key === "Escape" && !box.hidden) close(); });
  dot();
  if (!get(K_SEEN)) open("guide");                 // first visit
}
