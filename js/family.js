// Family view (F1, F2): generations laid out by lineage, sizes inside, "what changed" badges.
import { esc, fmtParams, plainText, changeOf } from "./format.js?v=5332bd85e9";
import { touchPanZoom } from "./touch.js?v=5332bd85e9";
import { diffModels, representative, findGeneration, closestIn } from "./diff.js?v=5332bd85e9";
import { t } from "./i18n.js?v=5332bd85e9";

// Lineage direction: "across" (generations left to right) or "down" (top to bottom). The reader's
// choice is remembered; until then long lineages start downwards, short ones across.
const K_DIR = "mv-fam-dir";
const savedDir = () => { try { return localStorage.getItem(K_DIR); } catch { return null; } };

export async function renderFamily(root, { catalog, blocks, glossary = {}, famKey, elk, onOpen }) {
  const fam = catalog.families.find((f) => f.key === famKey);
  const dir = savedDir() || (fam.generations.length > 5 ? "down" : "across");
  root.innerHTML = `<div class="view-head"><div><h2>${esc(fam.family)}</h2><div class="sub">${esc(fam.org || "")} ·
      ${t("fam.n_generations", { n: fam.generations.length })} · <span class="badge manual">${t("fam.badge_manual")}</span>
      <span class="badge computed">${t("fam.badge_computed")}</span></div></div>
      <div class="fam-ctl"><div class="seg" role="radiogroup" aria-label="${t("fam.dir")}">${["across", "down"].map((d) =>
        `<button type="button" role="radio" data-dir="${d}" aria-checked="${d === dir}" title="${t("fam.dir_" + d + "_title")}">${d === "across" ? "→" : "↓"} ${t("fam.dir_" + d)}</button>`).join("")}</div>
      <div class="note">${t(fam.closed ? "fam.hint_closed" : "fam.hint_open")} ${t("fam.hint_pan")}</div></div></div>
    ${fam.note ? `<p class="note" style="padding:0 20px">${esc(fam.note)}</p>` : ""}
    <div class="pz"><div class="pz-inner"><svg class="pz-edges"></svg></div></div>`;
  root.querySelectorAll("[data-dir]").forEach((b) => b.addEventListener("click", () => {
    try { localStorage.setItem(K_DIR, b.dataset.dir); } catch { /* ignore */ }
    renderFamily(root, { catalog, blocks, glossary, famKey, elk, onOpen });
  }));
  const inner = root.querySelector(".pz-inner");
  const svg = root.querySelector(".pz-edges");

  // one card per generation
  const cards = new Map();
  for (const g of fam.generations) {
    const rep = representative(g);
    const from = findGeneration(catalog, fam, g.derived_from);
    const prevRep = from && rep ? closestIn(from.gen, rep) : null;
    const computed = rep && prevRep ? diffModels(prevRep, rep, blocks) : [];
    const card = document.createElement("div");
    card.className = "gen" + (g.status === "announced" ? " announced" : g.closed ? " closed" : "");
    let h = `<div class="gen-h"><b>${esc(g.name)}</b><span class="note">${esc(g.released || "")}</span></div>`;
    if (g.status === "announced") h += `<div class="note">${g.expected ? t("fam.announced_expected", { when: esc(g.expected) }) : t("fam.announced")}</div>`;
    if (g.new_start) h += `<div class="badges"><span class="badge manual new-start">${t("fam.new_start")}</span></div>`;
    if (g.note) h += `<div class="note">${esc(g.note)}</div>`;
    const vs = prevRep && rep ? " · " + t("fam.badges_compare", { a: esc(prevRep.label), b: esc(rep.label) }) : "";
    if (from && from.family.key !== fam.key) h += `<div class="note">${t("fam.from", { name: esc(from.family.family + " " + from.gen.name) })}${vs}</div>`;
    else if (from) h += `<div class="note">${t("fam.from", { name: esc(from.gen.name) })}${vs}</div>`;
    const manual = g.changes || [];
    if (manual.length || computed.length) {
      h += `<div class="badges">`;
      for (const c of manual.map(changeOf)) {                // longer notes show on hover here, in full in the model panel
        const full = plainText(c.text, glossary), label = full.split(/:\s/)[0];   // "CSA2: shared KV …" -> "CSA2"
        const tip = [label !== full ? full : "", c.more ? plainText(c.more, glossary).replace(/\s+/g, " ").trim() : ""]
          .filter(Boolean).join("\n\n");
        h += `<span class="badge manual${tip ? " has-more" : ""}"${tip ? ` title="${esc(tip)}"` : ""}>${esc(label)}</span>`;
      }
      for (const c of computed) h += `<span class="badge computed ${c.kind}" title="${t("fam.computed_title")}">${esc(c.text)}</span>`;
      h += `</div>`;
      if (rep && prevRep && !(rep.card?.rules && prevRep.card?.rules)) h += `<div class="note">${t("fam.no_rules")}</div>`;
    }
    h += `<div class="gen-models">`;
    for (const m of g.models) {
      const p = m.params;
      const size = p ? `${fmtParams(p.language)}${p.language_active && p.language_active < p.language * 0.95 ? " / " + t("fam.active", { p: fmtParams(p.language_active) }) : ""}` : esc(m.size || "");
      if (m.file) h += `<button class="gm" data-id="${esc(m.hf || m.label)}"><span>${esc(m.label)}</span><span class="note">${size}${m.same_as ? " · " + t("fam.drawn_from", { name: esc(m.same_as) }) : ""}</span></button>`;
      else h += `<div class="gm off"><span>${esc(m.label)}</span><span class="note">${t(m.no_weights ? "fam.no_safetensors" : m.hf ? "fam.not_fetched" : "fam.no_open")}${m.size ? " · " + esc(m.size) : ""}</span></div>`;
    }
    if (!g.models.length && g.status !== "announced") h += `<div class="gm off"><span class="note">${t(g.closed ? "fam.closed_weights" : "fam.no_hf")}</span></div>`;
    h += `</div>`;
    const rep2 = (g.links || []).find((l) => l.kind === "tech-report") || (g.links || [])[0];
    if (rep2) h += `<a class="note" href="${esc(rep2.url)}" target="_blank" rel="noopener">${esc(rep2.kind === "tech-report" ? t("fam.tech_report") : rep2.title)} ↗</a>`;
    card.innerHTML = h;
    inner.appendChild(card);
    cards.set(g.name, { card, g, from });
  }
  inner.querySelectorAll(".gm[data-id]").forEach((b) => b.addEventListener("click", () => onOpen(b.dataset.id)));

  // ELK places the cards; edges follow derived_from inside the family
  const graph = { id: "root", layoutOptions: {
      "elk.algorithm": "layered", "elk.direction": dir === "down" ? "DOWN" : "RIGHT",
      "elk.layered.spacing.nodeNodeBetweenLayers": dir === "down" ? "40" : "56", "elk.spacing.nodeNode": "26",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF", "elk.edgeRouting": "SPLINES",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES" },
    children: [], edges: [] };
  for (const [name, { card }] of cards) graph.children.push({ id: name, width: card.offsetWidth, height: card.offsetHeight });
  for (const [name, { from }] of cards) {
    if (from && from.family.key === fam.key && cards.has(from.gen.name)) {
      graph.edges.push({ id: `${from.gen.name}->${name}`, sources: [from.gen.name], targets: [name] });
    }
  }
  const laid = await elk.layout(graph);
  for (const n of laid.children) {
    const { card } = cards.get(n.id);
    card.style.left = `${n.x}px`;
    card.style.top = `${n.y}px`;
  }
  svg.setAttribute("width", laid.width);
  svg.setAttribute("height", laid.height);
  svg.innerHTML = `<defs><marker id="farrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--edge)"/></marker></defs>`
    + (laid.edges || []).map((e) => e.sections.map((s) => {
      const pts = [s.startPoint, ...(s.bendPoints || []), s.endPoint];
      return `<path d="M${pts.map((p) => `${p.x},${p.y}`).join(" L")}" marker-end="url(#farrow)"/>`;
    }).join("")).join("");
  inner.style.width = `${laid.width}px`;
  inner.style.height = `${laid.height}px`;
  panZoom(root.querySelector(".pz"), inner, dir === "down");
}

// Pan / zoom for an HTML layer (family view).
export function panZoom(wrap, inner, tall = false) {
  const v = { k: 1, x: 24, y: 16 };
  const apply = () => (inner.style.transform = `translate(${v.x}px,${v.y}px) scale(${v.k})`);
  const box = wrap.getBoundingClientRect();
  const w = inner.offsetWidth, h = inner.offsetHeight;
  if (tall) {                                      // top-to-bottom: full size, centred, scroll down the lineage
    v.k = Math.min(1, (box.width - 48) / w);
    v.x = Math.max(24, (box.width - w * v.k) / 2);
  } else {
    // fit, but never so small that cards become unreadable (long lineages scroll / pan instead)
    v.k = Math.max(0.6, Math.min(1, (box.width - 48) / w, Math.max(0.6, (box.height - 32) / h)));
  }
  apply();
  let drag = null;
  wrap.onmousedown = (e) => { if (e.target.closest("button,a")) return; drag = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y }; };
  window.addEventListener("mousemove", (e) => { if (!drag) return; v.x = drag.vx + e.clientX - drag.x; v.y = drag.vy + e.clientY - drag.y; apply(); });
  window.addEventListener("mouseup", () => (drag = null));
  touchPanZoom(wrap, {
    pan: (dx, dy) => { v.x += dx; v.y += dy; apply(); },
    zoomAt: (mx, my, f) => {
      const k = Math.max(0.2, Math.min(2.5, v.k * f));
      v.x = mx - (mx - v.x) * (k / v.k); v.y = my - (my - v.y) * (k / v.k); v.k = k; apply();
    },
  });
  wrap.onwheel = (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const r = wrap.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const k = Math.max(0.2, Math.min(2.5, v.k * Math.exp(-e.deltaY * 0.01)));
      v.x = mx - (mx - v.x) * (k / v.k); v.y = my - (my - v.y) * (k / v.k); v.k = k;
    } else { v.x -= e.deltaX; v.y -= e.deltaY; }
    apply();
  };
}
