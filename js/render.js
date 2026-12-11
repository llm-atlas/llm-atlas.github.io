// Draw a laid-out ELK graph as SVG, with zoom / pan, hover and click.
import { esc, fmtParams } from "./format.js?v=5332bd85e9";
import { t } from "./i18n.js?v=5332bd85e9";
import { touchPanZoom } from "./touch.js?v=5332bd85e9";

const NS = "http://www.w3.org/2000/svg";
const CAT_VARS = new Set(["attention", "attention_aux", "linear", "ffn", "norm", "embedding", "head", "residual",
  "memory", "mtp", "vision", "segment", "loop", "op", "unknown"]);
const fill = (c) => `var(--c-${CAT_VARS.has(c) ? c : c === "io" ? "op" : "unknown"})`;
const stroke = (c) => `var(--s-${CAT_VARS.has(c) ? c : c === "io" ? "op" : "unknown"})`;

export class Renderer {
  // wheelPan: false leaves plain scrolling to the page (pan by dragging, zoom with ctrl/⌘ + wheel)
  constructor(svg, tooltip, { onSelect, onToggle, wheelPan = true }) {
    this.wheelPan = wheelPan;
    this.svg = svg;
    this.tip = tooltip;
    this.onSelect = onSelect;
    this.onToggle = onToggle;
    this.view = { k: 1, x: 0, y: 0 };
    this.g = document.createElementNS(NS, "g");
    svg.appendChild(this.g);
    this._panZoom();
  }

  draw(laid, meta, edgeInfo, selected) {
    this.meta = meta;
    const g = this.g;
    g.innerHTML = "";
    // ELK returns child positions relative to the parent and edge points relative to the
    // edge's container: convert everything to absolute coordinates first.
    const nodes = [];
    const abs = new Map([["root", { x: 0, y: 0 }]]);
    const walk = (n, depth, ox, oy) => {
      for (const c of n.children || []) {
        const ax = ox + (c.x || 0), ay = oy + (c.y || 0);
        abs.set(c.id, { x: ax, y: ay });
        nodes.push({ n: { ...c, x: ax, y: ay }, depth, m: meta.get(c.id) });
        walk(c, depth + 1, ax, ay);
      }
    };
    walk(laid, 0, 0, 0);
    this.bounds = { w: laid.width || 0, h: laid.height || 0 };

    const compounds = nodes.filter((x) => x.n.children && x.n.children.length).sort((a, b) => a.depth - b.depth);
    const leaves = nodes.filter((x) => !(x.n.children && x.n.children.length));
    const cls = new Map(edgeInfo.map((e) => [e.id, e]));

    const layerC = el("g", {});
    const layerE = el("g", {});
    const layerN = el("g", {});
    g.append(layerC, layerE, layerN);

    for (const { n, m } of compounds) layerC.appendChild(this._node(n, m, true, selected));

    const allEdges = [];
    const collect = (n) => {
      for (const e of n.edges || []) allEdges.push({ e, owner: n.id });
      for (const c of n.children || []) collect(c);
    };
    collect(laid);
    for (const { e, owner } of allEdges) {
      const info = cls.get(e.id) || {};
      const o = abs.get(e.container || owner) || { x: 0, y: 0 };
      const grp = el("g", { class: `edge ${info.cls || ""}` });
      for (const s of e.sections || []) {
        const pts = [s.startPoint, ...(s.bendPoints || []), s.endPoint];
        grp.appendChild(el("path", { d: "M" + pts.map((p) => `${p.x + o.x},${p.y + o.y}`).join(" L"), "marker-end": "url(#arrow)" }));
      }
      for (const l0 of e.labels || []) {
        const l = { ...l0, x: l0.x + o.x, y: l0.y + o.y };
        grp.appendChild(el("rect", { class: "lblbg", x: l.x - 2, y: l.y, width: l.width + 2, height: l.height, rx: 3 }));
        const lt = el("text", { x: l.x + 2, y: l.y + 11 });
        lt.textContent = l.text;
        grp.appendChild(lt);
      }
      layerE.appendChild(grp);
    }
    for (const { n, m } of leaves) layerN.appendChild(this._node(n, m, false, selected));

    if (!this.svg.querySelector("defs")) {
      const defs = el("defs", {});
      defs.innerHTML = `<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M0,0 L10,5 L0,10 z" fill="var(--edge)"/></marker>`;
      this.svg.insertBefore(defs, this.svg.firstChild);
    }
    this._apply();
  }

  _node(n, m, compound, selected) {
    m = m || { kind: "dot" };
    const grp = el("g", { class: `node ${m.kind}${compound ? " compound" : ""}${m.category === "unknown" ? " unknown" : ""}${selected === n.id ? " sel" : ""}`, "data-id": n.id });
    if (m.kind === "dot") {
      grp.appendChild(el("circle", { class: "dot", cx: n.x + n.width / 2, cy: n.y + n.height / 2, r: 3 }));
      grp.style.cursor = "default";
      return grp;
    }
    const r = m.kind === "op" ? 14 : m.kind === "io" ? 14 : 7;
    grp.appendChild(el("rect", {
      x: n.x, y: n.y, width: n.width, height: n.height, rx: Math.min(r, n.height / 2),
      fill: compound ? fill(m.category) : m.kind === "op" ? "var(--c-op)" : fill(m.category),
      stroke: m.kind === "op" ? "var(--s-op)" : stroke(m.category),
    }));
    const pad = 12;
    let y = n.y + (compound ? 20 : m.kind === "op" && !m.sub ? n.height / 2 + 4.5 : 20);
    const cx = m.kind === "op" ? n.x + n.width / 2 : n.x + pad;
    const anchor = m.kind === "op" ? "middle" : "start";
    const txt = el("text", { class: "t", x: cx, y, "text-anchor": anchor });
    txt.textContent = m.label;
    grp.appendChild(txt);
    if (m.sub && !compound) {
      y += 17;
      const s = el("text", { class: "s", x: cx, y, "text-anchor": anchor });
      s.textContent = m.sub;
      grp.appendChild(s);
    } else if (m.sub && compound) {
      const s = el("text", { class: "s", x: n.x + pad, y: y + 15 });
      s.textContent = m.sub;
      grp.appendChild(s);
    }
    if (m.paramText && !compound) {
      y += 17;
      const p = el("text", { class: "p", x: cx, y, "text-anchor": anchor });
      p.textContent = m.paramText;
      grp.appendChild(p);
    }
    if (m.expandable) {
      const tg = el("g", { class: "tog", "data-tog": n.id });
      const bx = n.x + n.width - 24, by = n.y + 6;
      tg.appendChild(el("rect", { x: bx, y: by, width: 18, height: 18, rx: 4 }));
      const tt = el("text", { x: bx + 9, y: by + 13.5, "text-anchor": "middle" });
      tt.textContent = m.open ? "−" : "+";
      tg.appendChild(tt);
      const title = el("title", {});
      title.textContent = t(m.open ? "node.collapse" : "node.expand");
      tg.appendChild(title);
      grp.appendChild(tg);
    }
    grp.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (ev.target.closest(".tog")) return this.onToggle(n.id);
      // touch has no reliable dblclick: a second tap on the same block within 400 ms expands / collapses it
      if (this._ptr === "touch" && m.expandable && this._tap?.id === n.id && ev.timeStamp - this._tap.t < 400) {
        this._tap = null;
        return this.onToggle(n.id);
      }
      this._tap = { id: n.id, t: ev.timeStamp };
      this.onSelect(n.id);
    });
    grp.addEventListener("dblclick", (ev) => {          // touch double taps are handled in click (some browsers also send dblclick)
      ev.stopPropagation();
      if (m.expandable && this._ptr !== "touch") this.onToggle(n.id);
    });
    grp.addEventListener("mousemove", (ev) => this._tipShow(ev, m));
    grp.addEventListener("mouseleave", () => (this.tip.hidden = true));
    return grp;
  }

  _tipShow(ev, m) {
    if (!m || m.kind === "dot" || this._ptr === "touch") return;   // on touch the panel shows the details instead
    const lines = [`<b>${esc(m.label)}</b>`];
    if (m.sub) lines.push(`<div class="muted">${esc(m.sub)}</div>`);
    if (m.params) lines.push(`<div>${t(m.count > 1 && m.kind === "block" ? "tip.params_per_layer" : "tip.params", { p: fmtParams(m.params) })}</div>`);
    if (m.modules && m.modules.length) lines.push(`<div class="muted mono">${esc(m.modules.slice(0, 4).join(", "))}${m.modules.length > 4 ? " …" : ""}</div>`);
    if (m.expandable && !m.open) lines.push(`<div class="muted">${t("tip.expand")}</div>`);
    this.tip.innerHTML = lines.join("");
    const box = this.svg.getBoundingClientRect();
    this.tip.hidden = false;
    const tx = Math.min(ev.clientX - box.left + 14, box.width - 350);
    this.tip.style.left = `${Math.max(4, tx)}px`;
    this.tip.style.top = `${ev.clientY - box.top + 14}px`;
  }

  // ------------------------------------------------ zoom / pan
  fit() {
    const box = this.svg.getBoundingClientRect();
    if (!this.bounds || !this.bounds.w) return;
    const k = Math.min(1.2, (box.width - 40) / this.bounds.w, (box.height - 40) / this.bounds.h);
    this.view = { k, x: (box.width - this.bounds.w * k) / 2, y: 20 };
    this._apply();
  }
  focusTop() {
    const box = this.svg.getBoundingClientRect();
    if (!this.bounds || !this.bounds.w) return;
    const k = Math.min(1, (box.width - 40) / this.bounds.w);
    this.view = { k, x: (box.width - this.bounds.w * k) / 2, y: 20 };
    this._apply();
  }
  center(id) {
    const node = this.svg.querySelector(`.node[data-id="${CSS.escape(id)}"] rect`);
    if (!node) return;
    const box = this.svg.getBoundingClientRect();
    const x = +node.getAttribute("x") + +node.getAttribute("width") / 2;
    const y = +node.getAttribute("y") + +node.getAttribute("height") / 2;
    this.view.x = box.width / 2 - x * this.view.k;
    this.view.y = box.height / 3 - y * this.view.k;
    this._apply();
  }
  // keep a block visible when something covers the screen below y = `edge` (the phone sheet's top)
  reveal(id, edge) {
    const node = this.svg.querySelector(`.node[data-id="${CSS.escape(id)}"] rect`);
    if (!node) return;
    const box = this.svg.getBoundingClientRect(), r = node.getBoundingClientRect();
    const free = Math.min(box.bottom, edge) - box.top;
    const cy = r.top + r.height / 2 - box.top;
    if (cy > 16 && cy < free - 16) return;          // already visible
    this.view.y += free / 2 - cy;
    this._apply();
  }
  _apply() {
    const { k, x, y } = this.view;
    this.g.setAttribute("transform", `translate(${x},${y}) scale(${k})`);
  }
  _panZoom() {
    const svg = this.svg;
    const wrap = svg.parentElement;
    let drag = null;
    svg.addEventListener("wheel", (ev) => {
      if (!this.wheelPan && !(ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();
      const box = svg.getBoundingClientRect();
      const mx = ev.clientX - box.left, my = ev.clientY - box.top;
      if (ev.ctrlKey || ev.metaKey) {           // trackpad pinch also arrives as ctrl + wheel
        const f = Math.exp(-ev.deltaY * 0.01);
        this._zoomAt(mx, my, f);
      } else {
        this.view.x -= ev.deltaX;
        this.view.y -= ev.deltaY;
        this._apply();
      }
    }, { passive: false });
    // A drag may start anywhere, on boxes too: zoomed in, one large group box can fill the whole panel. Moving more
    // than a few pixels makes it a pan and swallows the click that follows, so boxes still open on a plain click.
    let moved = false;
    svg.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();                      // no text selection while dragging
      drag = { x: ev.clientX, y: ev.clientY, vx: this.view.x, vy: this.view.y };
      moved = false;
    });
    window.addEventListener("mousemove", (ev) => {
      if (!drag) return;
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) { moved = true; wrap.classList.add("dragging"); this.tip.hidden = true; }
      this.view.x = drag.vx + dx;
      this.view.y = drag.vy + dy;
      this._apply();
    });
    window.addEventListener("mouseup", () => { drag = null; wrap.classList.remove("dragging"); });
    svg.addEventListener("click", (ev) => { if (moved) { moved = false; ev.stopPropagation(); ev.preventDefault(); } }, true);
    svg.addEventListener("click", (ev) => { if (!ev.target.closest(".node")) this.onSelect(null); });
    svg.addEventListener("pointerdown", (ev) => { this._ptr = ev.pointerType; if (ev.pointerType === "touch") this.tip.hidden = true; }, true);
    touchPanZoom(svg, {
      pan: (dx, dy) => { this.view.x += dx; this.view.y += dy; this._apply(); },
      zoomAt: (x, y, f) => this._zoomAt(x, y, f),
    });
  }
  _zoomAt(mx, my, f) {
    const k = Math.max(0.1, Math.min(3, this.view.k * f));
    const r = k / this.view.k;
    this.view.x = mx - (mx - this.view.x) * r;
    this.view.y = my - (my - this.view.y) * r;
    this.view.k = k;
    this._apply();
  }
  zoom(f) {
    const box = this.svg.getBoundingClientRect();
    this._zoomAt(box.width / 2, box.height / 2, f);
  }
}

function el(tag, attrs) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}
