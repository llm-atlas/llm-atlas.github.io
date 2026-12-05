// Phone layout of the model view: the info panel is a bottom sheet over the diagram, with three heights
// (peek: just the title, half, nearly full). Drag the grip to resize, tap it to open / close. Nothing
// happens on wider screens, where the panel stays a side column (CSS ignores --sheet there).
const PHONE = matchMedia("(max-width: 760px)");
const PEEK = 96;

export function initSheet(layout, panel, grip) {
  let cur = 0;
  const snaps = () => [PEEK, Math.round(layout.clientHeight * 0.5), Math.round(layout.clientHeight * 0.88)];
  const set = (px) => layout.style.setProperty("--sheet", `${px}px`);
  const snap = (i) => { cur = i; set(snaps()[i]); };
  let drag = null;
  grip.addEventListener("pointerdown", (e) => {
    if (!PHONE.matches) return;
    grip.setPointerCapture(e.pointerId);
    drag = { y: e.clientY, h: panel.getBoundingClientRect().height, moved: 0 };
    layout.classList.add("sheet-drag");
  });
  grip.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dy = e.clientY - drag.y;
    drag.moved = Math.max(drag.moved, Math.abs(dy));
    const s = snaps();
    set(Math.max(s[0], Math.min(s[2], drag.h - dy)));
  });
  const end = () => {
    if (!drag) return;
    layout.classList.remove("sheet-drag");
    if (drag.moved < 6) snap(cur === 0 ? 1 : 0);   // a tap toggles peek / half
    else {
      const h = panel.getBoundingClientRect().height, s = snaps();
      snap(s.reduce((bi, v, i) => (Math.abs(v - h) < Math.abs(s[bi] - h) ? i : bi), 0));
    }
    drag = null;
  };
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
  PHONE.addEventListener("change", () => { if (!PHONE.matches) layout.style.removeProperty("--sheet"); else snap(cur); });
  if (PHONE.matches) snap(0);
  return {
    // raise from peek to half height; returns the height the sheet now covers (0 on wide screens)
    open() {
      if (!PHONE.matches) return 0;
      if (cur === 0) { snap(1); panel.scrollTop = 0; }
      return snaps()[cur];
    },
  };
}
