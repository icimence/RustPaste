import { bridge, isStack } from "./bridge";
import type { Rect } from "./types";

// BeUI renders menus, selectors, tooltips and dialogs through portals.
// Tell Win32 exactly where they are so the rest of the desktop stays usable.
const floating = [
  '[role="dialog"]',
  '[role="menu"]',
  '[role="tooltip"]',
  '[role="listbox"]:not(#rail)',
  ".notice-surface",
  "[data-frame]",
  "#deck",
].join(",");
let frame = 0,
  last = "",
  busy = false,
  dirty = false;
function schedule() {
  if (!frame) frame = requestAnimationFrame(measure);
}
function measure() {
  frame = 0;
  if (isStack) return;
  if (busy) {
    dirty = true;
    return;
  }
  const rects: Rect[] = [];
  for (const node of document.querySelectorAll<HTMLElement>(floating)) {
    if (!node.offsetWidth || node.closest('[inert],[aria-hidden="true"]')) continue;
    const box = node.getBoundingClientRect();
    if (box.width < 3 || box.height < 3 || box.bottom < 0 || box.top >= innerHeight) continue;
    const style = getComputedStyle(node);
    if (style.visibility === "hidden") continue;
    const radius = parseFloat(style.borderTopLeftRadius);
    const round = Math.round;
    rects.push({
      x: round(box.x),
      y: round(box.y),
      width: round(box.width),
      height: round(box.height),
      radius: Math.min(radius || 12, box.height / 2),
    });
  }
  if (!rects.length) return;
  const keep = rects.slice(-10);
  const key = JSON.stringify(keep);
  if (last === key) return;
  busy = true;
  last = key;
  bridge
    .frame(keep)
    .catch(() => {
      last = "";
    })
    .finally(() => {
      busy = false;
      if (dirty) {
        dirty = false;
        schedule();
      }
    });
}
export function trackFrames() {
  if (isStack) return;
  const changes = new MutationObserver(schedule);
  changes.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["style", "class", "inert", "aria-hidden", "open"],
  });
  const reset = () => {
    last = "";
    schedule();
  };
  window.addEventListener("resize", reset);
  document.addEventListener("scroll", schedule, true);
  void bridge.listen("opened", reset);
  schedule();
}
