import { bridge, isStack } from "./bridge";
import type { Rect } from "./types";

// The layout viewport is the work area. Only these visible surfaces may
// contribute pixels or hit targets to the native window.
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
const tracked = new Set<HTMLElement>();
const resize = new ResizeObserver(schedule);
function schedule() {
  if (!frame) frame = requestAnimationFrame(measure);
}
function boxOf(node: HTMLElement): Rect | undefined {
  if (!node.offsetWidth || node.closest('[inert],[aria-hidden="true"]')) return;
  const style = getComputedStyle(node);
  if (style.visibility === "hidden") return;
  // Don't resize the top-level window for every frame of the dock's entrance.
  const box =
    node.id === "deck"
      ? {
          left: node.offsetLeft,
          top: node.offsetTop,
          right: node.offsetLeft + node.offsetWidth,
          bottom: node.offsetTop + node.offsetHeight,
        }
      : node.getBoundingClientRect();
  const x = Math.max(0, Math.floor(box.left)),
    y = Math.max(0, Math.floor(box.top));
  const width = Math.min(innerWidth, Math.ceil(box.right)) - x;
  const height = Math.min(innerHeight, Math.ceil(box.bottom)) - y;
  if (width < 3 || height < 3 || (width >= innerWidth - 1 && height >= innerHeight - 1)) return;
  const radius = parseFloat(style.borderTopLeftRadius);
  return { x, y, width, height, radius: Math.min(radius || 12, height / 2) };
}
function measure() {
  frame = 0;
  if (isStack) return;
  if (busy) {
    dirty = true;
    return;
  }
  const rects: Rect[] = [];
  const nodes = new Set(document.querySelectorAll<HTMLElement>(floating));
  const site = document.querySelector<HTMLElement>("[data-web-id][data-web-token]");
  const siteBounds = site && boxOf(site);
  const web =
    site && siteBounds
      ? { id: site.dataset.webId!, token: site.dataset.webToken!, bounds: siteBounds }
      : undefined;
  for (const node of nodes) {
    const box = boxOf(node);
    if (box) rects.push(box);
  }
  if (site) nodes.add(site);
  for (const node of tracked) {
    if (!nodes.has(node)) {
      resize.unobserve(node);
      tracked.delete(node);
    }
  }
  for (const node of nodes) {
    if (!tracked.has(node)) {
      resize.observe(node);
      tracked.add(node);
    }
  }
  if (!rects.length) return;
  const keep = rects.length <= 10 ? rects : [rects[0], ...rects.slice(-9)];
  const contained = keep.some((outer) =>
    keep.every(
      (r) =>
        r.x >= outer.x &&
        r.y >= outer.y &&
        r.x + r.width <= outer.x + outer.width &&
        r.y + r.height <= outer.y + outer.height,
    ),
  );
  document.documentElement.classList.toggle("has-portals", !contained);
  const key = JSON.stringify([innerWidth, innerHeight, keep, web]);
  if (last === key) return;
  busy = true;
  last = key;
  bridge
    .frame(keep, web)
    .then((applied) => {
      if (applied === false) last = "";
    })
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
    attributeFilter: ["style", "class", "inert", "aria-hidden", "open", "data-web-token", "data-web-id"],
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
