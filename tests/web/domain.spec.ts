import { expect, test } from "@playwright/test";
import {
  geometry,
  pick,
  resetSelection,
  dateLimits,
  age,
  sliceAt,
  suggest,
  initialQuery,
  language,
} from "../../web/src/domain";
test("reference geometry and compact threshold", () => {
  expect(geometry(1280, 700, 0)).toMatchObject({ side: 228, gap: 23, height: 315 });
  expect(geometry(1280, 700, 187).compact).toBe(true);
  expect(geometry(1280, 700, 188).compact).toBe(false);
  for (const [w, h] of [
    [400, 340],
    [1366, 768],
    [2560, 1440],
    [3840, 2160],
  ]) {
    const layout = geometry(w, h, 520);
    expect(layout.height + 2 * layout.inset).toBeLessThanOrEqual(h);
    expect(layout.side + layout.gap * 2).toBeLessThanOrEqual(w);
  }
});
test("selection survives an empty list, deletion and reverse shift selection", () => {
  const ids = ["a", "b", "c", "d"];
  const initial = resetSelection(ids, { ids: [], sel: resetSelection([]) });
  expect(initial.selected.has("a")).toBe(true);
  let sel = pick(ids, initial, 1);
  sel = pick(ids, sel, 3, true);
  expect([...sel.selected]).toEqual(["b", "c", "d"]);
  sel = pick(ids, sel, 0, true);
  expect([...sel.selected]).toEqual(["a", "b"]);
  sel = resetSelection(["b", "c"], { ids, sel });
  expect(sel.index).toBe(0);
  expect([...sel.selected]).toEqual(["b"]);
});
test("time filters follow local rather than UTC boundaries", () => {
  const day = new Date(2024, 2, 3, 22);
  expect(dateLimits("lastMonth", day)).toEqual({
    after: +new Date(2024, 1, 1),
    before: +new Date(2024, 2, 1),
  });
  expect(dateLimits("week", day).after).toBe(+new Date(2024, 1, 26));
  expect(age(+day - 3600000, false, language(true), +day)).toBe("1 hour ago");
});
test("bounded viewport and filter completion", () => {
  for (const offset of [0, 25000, 1500000, 2400005]) {
    const [a, b] = sliceAt(offset, 1920, 240, 10000);
    expect(a >= 0 && b <= 10000 && b - a <= 15).toBe(true);
  }
  const query = initialQuery();
  query.text = "fi";
  expect(suggest([{ type: "type", value: "file", label: "文件" }], query)[0].value).toBe("file");
});
