import type { Board, Entry, Kind, Modifier, Query, Snapshot, Tag, Translate } from "./types";

export const palette = [
  "#ff383c",
  "#ff8a19",
  "#efb500",
  "#33bf5c",
  "#0088ff",
  "#b54ee6",
  "#ff2d68",
  "#8b8c93",
];
export const initialQuery = (): Query => ({ board: "", search: false, tags: [], text: "" });
export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));
export function geometry(w: number, h: number, size: number) {
  const inset = w < 520 ? 5 : 8;
  const side = Math.round(
    clamp(size || clamp(w * 0.178, 212, 240), 100, Math.max(100, Math.min(520, h - 104, w - 42))),
  );
  const gap = Math.round(clamp(side * 0.1, 14, 34)),
    toolbar = Math.round(clamp(side * 0.28, 48, 74));
  return { side, gap, toolbar, inset, step: side + gap, height: side + toolbar + gap, compact: side < 188 };
}
export function sliceAt(x: number, width: number, step: number, count: number) {
  const start = clamp(Math.floor(x / step) - 3, 0, Math.max(count - 1, 0));
  return [start, Math.min(count, start + 7 + Math.ceil(width / step))] as const;
}
export const language =
  (en: boolean): Translate =>
  (zh, english) =>
    en ? english : zh;
export function names(t: Translate): Record<Kind, string> {
  return {
    text: t("文本", "Text"),
    link: t("链接", "Link"),
    image: t("图像", "Image"),
    file: t("文件", "File"),
    color: t("颜色", "Color"),
  };
}
export function countText(count: number, t: Translate) {
  return t(
    count.toLocaleString("zh-CN") + " 个字符",
    count.toLocaleString("en-US") + (count === 1 ? " character" : " characters"),
  );
}
export function age(stamp: number, compact: boolean, t: Translate, now = Date.now()) {
  const minutes = Math.floor(Math.max(0, now - stamp) / 60_000);
  if (!minutes) return t("刚刚", "now");
  const units = [
    [525600, "年", "year", "y"],
    [43200, "个月", "month", "mo"],
    [10080, "周", "week", "w"],
    [1440, "天", "day", "d"],
    [60, "小时", "hour", "h"],
    [1, "分钟", "minute", "m"],
  ] as const;
  const [size, cn, unit, short] = units.find(([v]) => minutes >= v)!;
  const n = Math.floor(minutes / size);
  if (compact) return n + t(cn, short);
  if (n === 1 && unit === "day") return t("昨天", "yesterday");
  if (n === 1 && unit === "week") return t("上周", "last week");
  if (n === 1 && unit === "month") return t("上个月", "last month");
  return t(n + " " + cn + "前", n + " " + unit + (n === 1 ? "" : "s") + " ago");
}
export const colorCode = (value: string) => "#" + value.trim().replace(/^#/, "").toUpperCase();
export function ink(color: string) {
  const code = colorCode(color);
  return parseInt(code.slice(1, 3), 16) * 299 +
    parseInt(code.slice(3, 5), 16) * 587 +
    parseInt(code.slice(5), 16) * 114 >
    141000
    ? "#11131ac4"
    : "#ffffffee";
}
export function isCode(text: string) {
  return /^(?:fn |pub fn |def |const |var |class |import |function |impl |#include |SELECT |let |async function )/.test(
    text.trim(),
  );
}
export function dateLimits(day: string, time = new Date()) {
  const m = time.getMonth(),
    y = time.getFullYear(),
    d = time.getDate();
  const midnight = (offset: number) => +new Date(y, m, d + offset);
  const monday = -((time.getDay() + 6) % 7);
  const ranges: Record<string, [number, number]> = {
    today: [midnight(0), midnight(1)],
    yesterday: [midnight(-1), midnight(0)],
    week: [midnight(monday), midnight(monday + 7)],
    lastWeek: [midnight(monday - 7), midnight(monday)],
    month: [+new Date(y, m, 1), +new Date(y, m + 1, 1)],
    lastMonth: [+new Date(y, m - 1, 1), +new Date(y, m, 1)],
    year: [+new Date(y, 0, 1), +new Date(y + 1, 0, 1)],
  };
  const [after, before] = ranges[day];
  return { after, before };
}
export function options(s: Snapshot, t: Translate): Tag[] {
  const out: Tag[] = [];
  for (const [value, label] of Object.entries(names(t))) out.push({ type: "type", value, label });
  for (const [value, src] of Object.entries(s.apps)) out.push({ type: "app", value, label: src.label });
  for (const b of s.boards) if (!b.locked) out.push({ type: "board", value: b.id, label: b.title });
  for (const [value, zh, en] of [
    ["today", "今天", "Today"],
    ["yesterday", "昨天", "Yesterday"],
    ["week", "本周", "This week"],
    ["lastWeek", "上周", "Last week"],
    ["month", "本月", "This month"],
    ["lastMonth", "上个月", "Last month"],
    ["year", "今年", "This year"],
  ])
    out.push({ type: "date", value, label: t(zh, en), ...dateLimits(value) });
  if (s.devices.length > 1)
    for (const device of s.devices) out.push({ type: "device", value: device, label: device });
  return out;
}
export const sameTag = (a: Tag, b: Tag) => a.type === b.type && a.value === b.value;
export function suggest(filters: Tag[], query: Query) {
  const prefix = query.text.trim().toLowerCase();
  if (!prefix) return [];
  return filters
    .filter(
      (x) =>
        !query.tags.some((y) => sameTag(x, y)) &&
        (x.label.toLowerCase().startsWith(prefix) ||
          ((x.type === "type" || x.type === "date") && x.value.toLowerCase().startsWith(prefix))),
    )
    .slice(0, 7);
}
export function defaultBoardColor(boards: Board[]) {
  return palette.find((c) => !boards.some((b) => b.color === c)) || palette[boards.length % palette.length];
}
// Some input services deliver a virtual key without a physical scan code.
// Keep the physical binding where possible, including on non-US keyboards.
export function shortcutCode(e: Pick<KeyboardEvent, "key" | "code" | "keyCode">) {
  if (e.code && e.code !== "Unidentified") return e.code;
  const key = e.key?.length === 1 ? e.key.toUpperCase() : e.key;
  if (/^[A-Z]$/.test(key)) return "Key" + key;
  if (/^[0-9]$/.test(key)) return "Digit" + key;
  if (key === " " || e.keyCode === 32) return "Space";
  if (key === ",") return "Comma";
  if (e.keyCode >= 65 && e.keyCode <= 90) return "Key" + String.fromCharCode(e.keyCode);
  if (e.keyCode >= 48 && e.keyCode <= 57) return "Digit" + String.fromCharCode(e.keyCode);
  return key || "";
}
export function combo(event: KeyboardEvent) {
  if (["Control", "Shift", "Alt", "Meta"].includes(event.key)) return "";
  const key = shortcutCode(event).replace(/^(Key|Digit)/, "");
  return [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", key]
    .filter(Boolean)
    .join("+");
}
export const pressed = (e: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "shiftKey">, key: Modifier) =>
  ({ Alt: e.altKey, Shift: e.shiftKey, Ctrl: e.ctrlKey })[key];
export const keyLabel = (s: string) =>
  s.replace("ArrowLeft", "←").replace("ArrowRight", "→").replace("ArrowUp", "↑").replace("ArrowDown", "↓");
export const isPlain = (item: Entry) => item.kind !== "image" || !!item.ocr;

export type Selection = { index: number; anchor: number; selected: ReadonlySet<string> };
export function resetSelection(
  ids: string[],
  keep?: { ids: string[]; sel: Selection },
  focus?: string,
): Selection {
  if (!ids.length) return { index: -1, anchor: -1, selected: new Set() };
  const previous = keep?.sel;
  let index = ids.indexOf(focus || keep?.ids[previous!.index] || "");
  if (index < 0) index = clamp(previous?.index || 0, 0, ids.length - 1);
  const selected = new Set(keep && !focus ? ids.filter((id) => keep.sel.selected.has(id)) : []);
  if (selected.size && !selected.has(ids[index])) index = ids.indexOf([...selected][0]);
  if (!selected.size) selected.add(ids[index]);
  const anchor = keep && !focus ? ids.indexOf(keep.ids[keep.sel.anchor]) : -1;
  return { index, anchor: anchor === -1 ? index : anchor, selected };
}
export function pick(ids: string[], s: Selection, to: number, extend = false, toggle = false): Selection {
  if (!ids.length) return s;
  let index = clamp(to, 0, ids.length - 1);
  const id = ids[index];
  if (extend) {
    const a = Math.min(s.anchor, index),
      b = Math.max(s.anchor, index) + 1;
    return { anchor: s.anchor, index, selected: new Set(ids.slice(a, b)) };
  }
  const selected = new Set(toggle ? s.selected : []);
  if (toggle && selected.has(id) && selected.size > 1) {
    selected.delete(id);
    index = ids.indexOf([...selected].at(-1)!);
  } else selected.add(id);
  return { index, anchor: index, selected };
}
export function rearrange(ids: string[], moving: string[], before: string) {
  const chosen = new Set(moving);
  const output = ids.filter((id) => !chosen.has(id));
  const index = output.indexOf(before);
  output.splice(index === -1 ? output.length : index, 0, ...moving);
  return output;
}
