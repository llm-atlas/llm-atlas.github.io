// Timeline view (F5): one lane per family, x = release date, dot area ~ language-model parameters.
import { pinLabels } from "./pin.js?v=58c7594244";
import { esc, fmtParams } from "./format.js?v=58c7594244";
import { dateValue } from "./diff.js?v=58c7594244";
import { t as tr } from "./i18n.js?v=58c7594244";   // `t` is a date in this file

export const FAMILY_COLORS = ["#6aa9ff", "#4fd1a5", "#e8b04f", "#ea7fc0", "#9b8cff", "#f2916b", "#5fd0d6",
  "#c7d45f", "#d08af0", "#ff8a8a", "#8fb4ff", "#7fe0b8", "#f5c97a"];

export function renderTimeline(root, { catalog, onOpen, onFamily, allSizes }) {
  // open-weight families first, then families that only publish closed models
  const open = catalog.families.filter((f) => !f.closed), closed = catalog.families.filter((f) => f.closed);
  const fams = [...open, ...closed];
  const pts = [];
  fams.forEach((f, fi) => {
    for (const g of f.generations) {
      const t = dateValue(g.released);
      if (t == null) continue;
      if (g.closed || g.status === "announced") { pts.push({ f, fi, g, m: null, t, v: null, mark: g.status === "announced" ? "announced" : "closed" }); continue; }
      const ms = g.models.filter((m) => m.params || m.size);
      const shown = allSizes ? ms : ms.slice(0, 1);
      if (!shown.length) pts.push({ f, fi, g, m: null, t, v: null });
      shown.forEach((m, k) => pts.push({ f, fi, g, m, t, v: m.params?.language ?? null, k }));
    }
  });
  const t0 = Math.floor(Math.min(...pts.map((p) => p.t))), t1 = Math.ceil(Math.max(...pts.map((p) => p.t)) + 0.08);
  // label column: wide enough for the longest family name (13px bold) or organisation (11px), within 130–220px
  const textW = (str, px) => [...(str || "")].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e80 ? px : px * 0.56), 0);
  const orgOf = (f) => (f.org || "").replace(/\s*\(.*\)\s*$/, "");
  const left = Math.round(Math.min(220, Math.max(130, 26 + Math.max(...fams.map((f) => Math.max(textW(f.family, 13.6), textW(orgOf(f), 11)))))));
  const W = Math.max(900, root.clientWidth - 40), lane = allSizes ? 70 : 62, top = 40;
  const gap = closed.length ? 34 : 0;               // space for the "closed models" heading
  const cl = 88;                                     // closed lanes are taller: many releases, labels only
  const laneY = (fi) => fi < open.length ? top + fi * lane + lane / 2
    : top + open.length * lane + gap + (fi - open.length) * cl + cl / 2;
  const H = top + open.length * lane + closed.length * cl + gap + 30;
  const x = (t) => left + ((t - t0) / (t1 - t0)) * (W - left - 30);
  const r = (v) => (v ? Math.max(3.5, Math.min(26, Math.sqrt(v / 1e9) * 0.85)) : 3);

  let s = `<svg class="tl" width="${W}" height="${H}" role="img" aria-label="${tr("tl.aria")}">`;
  for (let y = t0; y <= t1; y += 0.25) {
    const yr = Number.isInteger(y);
    s += `<line x1="${x(y)}" x2="${x(y)}" y1="${top - 10}" y2="${H - 24}" class="${yr ? "grid-y" : "grid-q"}"/>`;
    if (yr) s += `<text x="${x(y) + 4}" y="${top - 16}" class="tl-year">${y}</text>`;
  }
  if (closed.length) {
    const yh = top + open.length * lane + 22;
    s += `<text x="8" y="${yh}" class="tl-section">${tr("tl.closed")}</text>`;
    s += `<text x="${left + 4}" y="${yh}" class="note-svg">${tr("tl.closed_note")}</text>`;
  }
  let pin = "";                                       // lane labels: kept at the left edge when the chart scrolls (pin.js)
  fams.forEach((f, fi) => {
    const yy = laneY(fi);
    s += `<line x1="${left - 6}" x2="${W - 20}" y1="${yy}" y2="${yy}" class="lane"/>`;
    const org = orgOf(f);                                // "Ant Group (inclusionAI)" -> "Ant Group"
    pin += `<text x="${left - 14}" y="${yy + (org ? -1 : 4)}" class="tl-fam" text-anchor="end" data-fam="${esc(f.key)}">${esc(f.family)}${f.org ? `<title>${esc(f.org)}</title>` : ""}</text>`;
    if (org) pin += `<text x="${left - 14}" y="${yy + 12}" class="tl-org" text-anchor="end">${esc(org)}</text>`;
  });
  // biggest first so small dots stay clickable on top
  const sorted = [...pts].sort((a, b) => (b.v || 0) - (a.v || 0));
  for (const p of sorted) {
    const yy = laneY(p.fi) + (allSizes ? ((p.k || 0) % 3 - 1) * 9 : 0);
    const c = FAMILY_COLORS[p.fi % FAMILY_COLORS.length];
    if (p.mark) {                                  // closed: hollow diamond; announced: dashed ring
      const tip = `${p.f.family} ${p.g.name} · ${p.mark === "announced"
        ? tr(p.g.expected ? "tl.tip_announced_expected" : "tl.tip_announced", { date: p.g.released, when: p.g.expected })
        : tr("tl.tip_closed", { date: p.g.released })}`;
      const cx = x(p.t);
      s += p.mark === "closed"
        ? `<path d="M${cx} ${yy - 6} L${cx + 6} ${yy} L${cx} ${yy + 6} L${cx - 6} ${yy} Z" fill="none" stroke="${c}" stroke-width="1.6" class="dotm off"><title>${esc(tip)}</title></path>`
        : `<circle cx="${cx}" cy="${yy}" r="8" fill="none" stroke="${c}" stroke-width="1.6" stroke-dasharray="3 3" class="dotm off"><title>${esc(tip)}</title></circle>`;
      continue;
    }
    const tip = `${p.f.family} ${p.g.name}${p.m ? " · " + p.m.label : ""} · ${p.g.released}${p.v ? " · " + fmtParams(p.v) : p.m?.size ? " · " + p.m.size : ""}`;
    const id = p.m && p.m.file ? (p.m.hf || p.m.label) : "";
    s += `<circle cx="${x(p.t)}" cy="${yy}" r="${r(p.v)}" fill="${c}" fill-opacity="${p.m?.file ? 0.55 : 0.18}" stroke="${c}" stroke-width="1.5" ${id ? `data-id="${esc(id)}" class="dotm"` : 'class="dotm off"'}><title>${esc(tip)}</title></circle>`;
  }
  // generation labels: each goes to the first free row (above, below, further above, further below)
  const rowsAt = new Map();                       // family -> right edge of the last label in each row
  for (const p of pts.filter((p) => !p.k).sort((a, b) => a.fi - b.fi || a.t - b.t)) {
    const yy = laneY(p.fi);
    // closed lanes are crowded: drop the family name the lane label already shows ("Claude Opus 4.5" -> "Opus 4.5")
    let name = p.g.name;
    if (p.mark === "closed" && p.f.closed && name.startsWith(p.f.family + " ")) name = name.slice(p.f.family.length + 1);
    if (p.mark === "announced") name += tr("tl.announced_suffix");
    const w = [...name].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e80 ? 11.5 : 6.2), 0), rr = p.mark ? 7 : r(p.v);
    const px = Math.min(Math.max(x(p.t), left + w / 2), W - 20 - w / 2);   // keep the label inside the plot
    const R = p.fi >= open.length ? 6 : 4;
    const rows = rowsAt.get(p.fi) || Array(R).fill(-Infinity);
    let row = rows.findIndex((right) => px - w / 2 > right + 6);
    if (row < 0) row = rows.indexOf(Math.min(...rows));      // all taken: the one that frees up first
    rows[row] = px + w / 2;
    rowsAt.set(p.fi, rows);
    const ty = [yy - rr - 4, yy + rr + 13, yy - rr - 15, yy + rr + 24, yy - rr - 26, yy + rr + 35][row];
    s += `<text x="${px}" y="${ty}" class="tl-gen${p.mark ? " " + p.mark : ""}" text-anchor="middle">${esc(name)}</text>`;
  }
  s += `<text x="${left}" y="${H - 6}" class="note-svg">${tr("tl.footer")}</text>`;
  s += `<g class="pin"><rect class="pin-bg" x="0" y="0" width="${left - 8}" height="${H}"/>${pin}</g></svg>`;
  root.innerHTML = `<div class="view-head"><div><h2>${tr("nav.timeline")}</h2><div class="sub">${tr("tl.n_open", { n: open.length })}${closed.length ? " · " + tr("tl.n_closed", { n: closed.length }) : ""} · ${tr("tl.sub")}</div></div>
    <label class="note"><input type="checkbox" id="tl-all" ${allSizes ? "checked" : ""}> ${tr("tl.all_sizes")}</label></div>
    <div class="tl-wrap">${s}</div>`;
  pinLabels(root.querySelector(".tl-wrap"));
  root.querySelectorAll("circle[data-id]").forEach((c) => c.addEventListener("click", () => onOpen(c.dataset.id)));
  root.querySelectorAll(".tl-fam").forEach((t) => t.addEventListener("click", () => onFamily(t.dataset.fam)));
  root.querySelector("#tl-all").addEventListener("change", (e) => renderTimeline(root, { catalog, onOpen, onFamily, allSizes: e.target.checked }));
}
