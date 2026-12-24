// Touch pan / pinch-zoom for a diagram. Only touch pointers are handled here: mouse and trackpad input stay
// with the caller's own handlers, so desktop behaviour does not change.
//   pan(dx, dy)          move the view by screen pixels
//   zoomAt(x, y, f)      zoom by factor f around (x, y), relative to the element's top-left corner
export function touchPanZoom(el, { pan, zoomAt }) {
  el.style.touchAction = "none";                   // the page must not scroll or zoom while a finger is on the diagram
  const pts = new Map();
  let last = null;
  const now = () => {
    const p = [...pts.values()];
    if (p.length === 1) return { x: p[0].x, y: p[0].y, d: 0 };
    const [a, b] = p;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
  };
  el.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last = pts.size <= 2 ? now() : last;
  });
  el.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "touch" || !pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size > 2 || !last) return;
    const s = now();
    pan(s.x - last.x, s.y - last.y);               // two fingers: the midpoint pans, the spread zooms
    if (pts.size === 2 && last.d > 0) {
      const r = el.getBoundingClientRect();
      zoomAt(s.x - r.left, s.y - r.top, s.d / last.d);
    }
    last = s;
  });
  const up = (e) => { if (!pts.delete(e.pointerId)) return; last = pts.size ? now() : null; };
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}
