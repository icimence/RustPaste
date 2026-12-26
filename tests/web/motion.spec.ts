import { expect, test } from "@playwright/test";
import { calls, load } from "./host";

test("one native slide follows the committed deck on open and close", async ({ page }) => {
  const errors = await load(page, { motion: true });
  await page.evaluate(() => {
    const host = (window as any).testHost;
    host.emit("closed");
    host.emit("opened", 34);
  });
  await expect.poll(async () => (await calls(page, "present")).at(-1)?.fraction).toBe(1);
  const frames = await calls(page, "present");
  expect(frames[0]).toEqual({ ticket: 34, fraction: 0 });
  expect(
    frames.every(
      (f: { ticket: number; fraction: number }, i: number) =>
        f.ticket === 34 && f.fraction >= (frames[i - 1]?.fraction || 0),
    ),
  ).toBeTruthy();
  expect(
    await page
      .locator("#deck")
      .evaluate((el) => [getComputedStyle(el).opacity, getComputedStyle(el).transform]),
  ).toEqual(["1", "none"]);
  await page.keyboard.press("Escape");
  await expect(page.locator("#deck")).toHaveCount(0);
  const exit = (await calls(page, "present")).slice(frames.length);
  expect(exit.at(-1)).toEqual({ ticket: 34, fraction: 0 });
  expect(await calls(page, "hide")).toHaveLength(1);
  expect(errors).toEqual([]);
});
test("reduced motion reveals a fully composed panel once, without delayed slides", async ({ page }) => {
  const errors = await load(page);
  await page.evaluate(() => {
    const h = (window as any).testHost;
    h.emit("closed");
    h.emit("opened", 9);
  });
  await expect.poll(() => calls(page, "present")).toEqual([{ ticket: 9, fraction: 1 }]);
  expect(errors).toEqual([]);
});
test("a superseded open can never animate a later session", async ({ page }) => {
  const errors = await load(page, { motion: true });
  await page.evaluate(() => {
    const h = (window as any).testHost;
    h.emit("opened", 2);
    h.emit("closed");
    h.emit("opened", 3);
  });
  await expect.poll(async () => (await calls(page, "present")).at(-1)).toEqual({ ticket: 3, fraction: 1 });
  expect((await calls(page, "present")).every((c: { ticket: number }) => c.ticket === 3)).toBeTruthy();
  expect(errors).toEqual([]);
});
test("Windows character-only space toggles Quick Look but remains text during search", async ({ page }) => {
  const errors = await load(page);
  await expect(page.locator("#search-text")).toBeFocused();
  await page.keyboard.insertText(" ");
  await expect(page.locator(".quick-content.link")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+f");
  await expect(page.locator("#search-text")).toBeFocused();
  await page.keyboard.insertText("two words");
  await expect(page.locator("#search-text")).toHaveValue("two words");
  expect(errors).toEqual([]);
});
