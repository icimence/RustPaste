import { expect, test, type Page } from "@playwright/test";
import { load, calls } from "./host";

async function fits(page: Page, selector: string) {
  await expect(page.locator(selector)).toBeVisible();
  await expect
    .poll(() =>
      page.locator(selector).evaluate((surface) => {
        const b = surface.getBoundingClientRect();
        return b.left >= 10 && b.top >= 10 && b.right <= innerWidth - 10 && b.bottom <= innerHeight - 10;
      }),
    )
    .toBe(true);
}
async function live(page: Page) {
  return page.evaluate(() => (window as any).testHost.web);
}
for (const [width, height] of [
  [2560, 1366],
  [1280, 720],
  [720, 480],
  [390, 600],
]) {
  test("First and last card stay visible at " + width + "x" + height, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const errors = await load(page, { motion: width === 2560 });
    await expect(page.locator("#search-text")).toBeFocused();
    await expect.poll(() => page.evaluate(() => (window as any).testHost.frames.length)).toBe(1);
    await page.keyboard.press("Space");
    await fits(page, ".quick-bubble");
    await expect.poll(async () => (await live(page))?.id).toBe("1");
    const placement = await live(page);
    const box = placement.bounds;
    expect(box.x).toBeGreaterThan(10);
    expect(box.x + box.width).toBeLessThan(width - 10);
    expect(box.y).toBeGreaterThan(10);
    expect(box.y + box.height).toBeLessThan(height - 10);
    const frames = await page.evaluate(() => (window as any).testHost.frames);
    expect(frames.length).toBe(2);
    expect(frames.every((r: any) => r.width < width && r.height < height)).toBeTruthy();
    const surface = await page.locator(".quick-bubble").elementHandle();
    await page.keyboard.press("End");
    await expect(page.locator("#clip-9")).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => live(page)).toBeNull();
    await fits(page, ".quick-bubble");
    await expect(page.locator(".quick-text")).toContainText("Last");
    expect(await surface?.evaluate((node) => node === document.querySelector(".quick-bubble"))).toBe(true);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+r");
    await fits(page, ".rename-bubble");
    await expect(page.getByRole("textbox", { name: "标题" })).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Home");
    await page.keyboard.press("Control+e");
    await fits(page, ".edit-bubble");
    await expect(page.locator(".editor-area")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect.poll(() => page.evaluate(() => (window as any).testHost.frames.length)).toBe(1);
    expect(errors).toEqual([]);
  });
}
test("Link preview is on demand, scrolls, recovers offline and disposes stale requests", async ({
  page,
}) => {
  const errors = await load(page, { motion: true });
  await expect(page.locator("#search-text")).toBeFocused();
  expect(await live(page)).toBeFalsy();
  await page.keyboard.press("Space");
  await expect.poll(async () => (await live(page))?.id).toBe("1");
  const first = await live(page);
  expect(first).not.toHaveProperty("url");
  const emit = async (token: string, phase: string) =>
    page.evaluate((payload) => (window as any).testHost.emit("web-page", payload), { token, phase });
  await emit(first.token, "failed");
  await expect(page.getByText("无法加载网页")).toBeVisible();
  await expect.poll(() => live(page)).toBeNull();
  await page.getByRole("button", { name: "重新加载" }).click();
  await expect.poll(async () => (await live(page))?.id).toBe("1");
  const current = await live(page);
  expect(current.token).not.toBe(first.token);
  await emit(first.token, "failed");
  await expect(page.locator(".web-page")).toHaveAttribute("data-phase", "loading");
  await emit(current.token, "ready");
  await expect(page.locator(".web-page")).toHaveAttribute("data-phase", "ready");
  await page.mouse.move(current.bounds.x + 35, current.bounds.y + 35);
  await page.mouse.wheel(0, 120);
  await expect
    .poll(() => calls(page, "scroll_web_page"))
    .toContainEqual({ token: current.token, delta: 120 });
  await page.keyboard.press("PageDown");
  await expect.poll(() => calls(page, "scroll_web_page")).toHaveLength(2);
  await expect(page.locator("#clip-1")).toHaveAttribute("aria-selected", "true");
  await page.setViewportSize({ width: 510, height: 544 });
  await fits(page, ".quick-bubble");
  await expect.poll(async () => (await live(page))?.bounds.width).toBeLessThan(500);
  expect((await live(page)).token).toBe(current.token);
  await page.keyboard.press("Escape");
  await expect.poll(() => live(page)).toBeNull();
  await expect(page.locator("#search-text")).toBeFocused();
  expect(errors).toEqual([]);
});
test("Turning off web Quick Look keeps link cards local", async ({ page }) => {
  const errors = await load(page);
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "隐私", exact: true }).click();
  const control = page.getByRole("switch", { name: "空格预览网页" });
  await control.click();
  await expect(control).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Space");
  await fits(page, ".quick-bubble");
  await expect(page.locator(".web-page")).toHaveCount(0);
  expect(await live(page)).toBeFalsy();
  expect(await calls(page, "read_link")).toHaveLength(0);
  expect(errors).toEqual([]);
});
