// Wide charts on narrow screens: the chart scrolls sideways inside its wrapper, the lane labels (elements with
// class "pin" inside the SVG) stay at the left edge, and on phones the chart opens scrolled to the latest dates.
// On a desktop the chart fits, the wrapper never scrolls, and nothing moves.
export const PHONE = matchMedia("(max-width: 760px)");

export function pinLabels(wrap, { toEnd = true } = {}) {
  if (!wrap) return;
  const pad = parseFloat(getComputedStyle(wrap).paddingLeft) || 0;
  const move = () => {
    const dx = Math.max(0, wrap.scrollLeft - pad);
    wrap.classList.toggle("scrolled", dx > 0);
    wrap.querySelectorAll(".pin").forEach((e) => e.setAttribute("transform", dx ? `translate(${dx},0)` : ""));
  };
  wrap.addEventListener("scroll", move, { passive: true });
  if (toEnd && PHONE.matches) wrap.scrollLeft = wrap.scrollWidth;
  move();
}
