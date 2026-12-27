import { test, expect, type Page } from "@playwright/test";
import { load, calls } from "./host";
const snapshot = async (page: Page, label: string) => {
  if (process.env.RUSTPASTE_SCREENSHOTS === "1")
    await page.screenshot({ path: "target/screens/" + label + ".png" });
};
async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = () =>
      document
        .getAnimations()
        .filter((a) => a.effect && Number.isFinite(a.effect.getComputedTiming().endTime));
    await Promise.all(finite().map((a) => a.finished.catch(() => {})));
  });
}
test("Full motion transitions preserve placement, nested selector and sound control", async ({ page }) => {
  const errors = await load(page, { mode: "fresh", motion: true });
  await settle(page);
  const select = page.locator(".choice-button").filter({ hasText: "历史保留时间" });
  await select.click();
  await page.getByRole("option", { name: "1 周" }).click();
  await expect(select).toContainText("1 周");
  await page.locator(".choice-button").filter({ hasText: "自动更新" }).click();
  await page.getByRole("option", { name: "手动", exact: true }).click();
  expect(await calls(page, "update_action")).toHaveLength(0);
  await page.getByRole("button", { name: "开始记录" }).click();
  await expect(page.locator("#deck")).toBeVisible();
  await settle(page);
  await expect
    .poll(() => calls(page, "preferences"))
    .toMatchObject([{ prefs: { keep: 7, updates: "manual" } }]);
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).testHost.frames.some((f: any) => Math.abs(f.y - 437) <= 1)),
    )
    .toBe(true);
  await page.locator("#more").click();
  await page.getByRole("menuitem", { name: /设置/ }).click();
  await expect(page.locator(".settings-window")).toBeVisible();
  await expect(page.locator("#deck")).toHaveCount(0);
  await page.getByRole("button", { name: "声音", exact: true }).click();
  await page.getByRole("slider").focus();
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(async () => (await calls(page, "preferences")).at(-1)?.prefs.volume)
    .toBeGreaterThan(26);
  await page.keyboard.press("Escape");
  await expect(page.locator("#deck")).toBeVisible();
  expect(errors).toEqual([]);
});
test("Resize from the top edge and show compact cards with dark appearance", async ({ page }) => {
  const errors = await load(page, { motion: true, dark: true });
  await settle(page);
  const grip = await page.locator("#grip").boundingBox();
  await page.mouse.move(grip!.x + 252, grip!.y + 4);
  await page.mouse.down();
  await page.mouse.move(grip!.x + 248, grip!.y + 100, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator("#deck")).toHaveClass(/compact/);
  await expect(page.locator("#clip-1 .clip")).toHaveClass(/small/);
  await expect.poll(async () => (await calls(page, "preferences")).at(-1)?.prefs.size).toBeLessThan(188);
  await settle(page);
  await snapshot(page, "compact-dark");
  await page.locator("#grip").dblclick();
  await expect(page.locator("#deck")).not.toHaveClass(/compact/);
  expect(errors).toEqual([]);
});
test("Quick Look advances, restores focus, and can edit live colors", async ({ page }) => {
  const errors = await load(page, { motion: true });
  await expect(page.locator("#search-text")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.locator(".quick-content.link")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".quick-text")).toContainText("会议");
  await page.keyboard.press("Escape");
  await expect(page.locator(".quick-content")).toHaveCount(0);
  await page.locator("#clip-4").click();
  await page.keyboard.press("Control+e");
  await expect(page.locator(".color-studio")).toBeVisible();
  await settle(page);
  for (const css of [".edit-bubble", ".color-studio"]) {
    expect(await page.locator(css).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
      1,
    );
  }
  await snapshot(page, "color");
  await page.getByRole("textbox", { name: "十六进制色值" }).fill("4488cc");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator("#clip-4")).toContainText("#4488CC");
  expect(errors).toEqual([]);
});
test("Opening a sub-menu does not steal key navigation from its parent", async ({ page }) => {
  const errors = await load(page);
  await page.locator("#clip-4").click({ button: "right" });
  await page.getByRole("menuitem", { name: "固定到" }).hover();
  const pin = page.getByRole("menuitem", { name: "重要笔记", exact: true });
  await expect(pin).toBeVisible();
  await pin.click();
  await expect
    .poll(() => calls(page, "change"))
    .toContainEqual({ action: { op: "pin", ids: ["4"], board: "notes", before: "", keep: false } });
  await page.getByRole("tab", { name: "重要笔记" }).click();
  await expect(page.locator("#clip-4 .pinned-card")).toBeVisible();
  await page.keyboard.press("Control+ArrowLeft");
  await expect(page.getByRole("tab", { name: "设计参考" })).toHaveAttribute("aria-selected", "true");
  expect(errors).toEqual([]);
});
test("IME composition does not initiate a paste while selecting a candidate", async ({ page }) => {
  const errors = await load(page);
  await expect(page.locator("#search-text")).toBeFocused();
  await page.locator("#search-text").evaluate((node) => {
    node.dispatchEvent(new CompositionEvent("compositionstart", { data: "", bubbles: true }));
    node.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, isComposing: true }),
    );
    node.dispatchEvent(new CompositionEvent("compositionend", { data: "会议", bubbles: true }));
  });
  expect(await calls(page, "choose")).toHaveLength(0);
  await page.keyboard.insertText("会议");
  await expect(page.locator(".clip-cell")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.locator("#rail")).toBeFocused();
  expect(await calls(page, "choose")).toHaveLength(0);
  expect(errors).toEqual([]);
});
test("English keyboard-only flow, date selector and cancel", async ({ page }) => {
  const errors = await load(page, { lang: "en", dark: true });
  await page.keyboard.press("Control+f");
  await expect(page.locator("#filter")).toBeVisible();
  await expect(page.locator("#search-text")).toBeFocused();
  await page.keyboard.press("Control+f");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.getByRole("menuitem", { name: "Date", exact: true }).hover();
  await page.getByRole("menuitem", { name: /Date Range/ }).click();
  await expect(page.getByRole("dialog", { name: "Date range", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tab", { name: "Clipboard", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(errors).toEqual([]);
});
for (const width of [420, 720, 1440, 2560]) {
  test("No overflow at " + width + " px, board modal and settings", async ({ page }) => {
    await page.setViewportSize({ width, height: width < 700 ? 630 : 780 });
    const errors = await load(page, { lang: width < 800 ? "en" : "zh" });
    const viewport = async (selector: string) =>
      expect
        .poll(() =>
          page.locator(selector).evaluate((n) => {
            const rect = n.getBoundingClientRect();
            return (
              rect.x >= 0 &&
              rect.y >= 0 &&
              rect.right <= innerWidth + 1 &&
              rect.bottom <= innerHeight + 1 &&
              n.scrollWidth <= n.clientWidth + 1
            );
          }),
        )
        .toBe(true);
    await viewport("#deck");
    await viewport(".bar");
    await page.locator("#new-board").click();
    await viewport(".board-dialog");
    await page.keyboard.press("Escape");
    await expect(page.locator(".board-dialog")).toHaveCount(0);
    await page.keyboard.press("Control+,");
    await expect(page.locator(".settings-window")).toBeVisible();
    await viewport(".settings-window");
    await snapshot(page, "settings-" + width);
    expect(errors).toEqual([]);
  });
}

test("File Quick Look flips PDF pages without leaving the history selection", async ({ page }) => {
  const errors = await load(page);
  await page.locator("#clip-7").click();
  await page.keyboard.press("Space");
  await expect(page.getByRole("img", { name: "第 1 页" })).toBeVisible();
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(page.getByRole("img", { name: "第 2 页" })).toBeVisible();
  await expect(page.getByRole("button", { name: "下一页" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.locator("#clip-7")).toHaveAttribute("aria-selected", "true");
  expect(errors).toEqual([]);
});

test("All settings are keyboard reachable with live motion and the primary view stays small", async ({
  page,
}) => {
  const errors = await load(page, { mode: "stress", motion: true });
  await expect(page.locator("#search-text")).toBeFocused();
  await settle(page);
  const timings = await page.evaluate(async () => {
    const frames: number[] = [];
    let maxCards = 0;
    for (let i = 0; i < 36; i++) {
      const started = performance.now();
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { code: "ArrowRight", key: "ArrowRight", bubbles: true }),
      );
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      frames.push(performance.now() - started);
      maxCards = Math.max(maxCards, document.querySelectorAll(".clip-cell").length);
    }
    frames.sort((a, b) => a - b);
    return { median: Math.round(frames[18]), p95: Math.round(frames[34]), maxCards };
  });
  console.log("Stress navigation", JSON.stringify(timings));
  expect(timings.maxCards).toBeLessThan(18);
  await page.keyboard.press("Control+,");
  await expect(page.locator(".settings-window")).toBeVisible();
  await page.getByRole("button", { name: "关于", exact: true }).click();
  await page.getByRole("button", { name: "查看开源许可" }).click();
  await expect(page.locator(".license-copy")).toContainText("Saurabh Chauhan");
  await expect(page.locator(".license-copy")).toContainText("MIT License");
  expect(errors).toEqual([]);
});

test("Pausing from the keyboard offers a duration before changing state", async ({ page }) => {
  const errors = await load(page);
  await page.keyboard.press("Control+t");
  await expect(page.getByRole("menuitem", { name: "15 分钟" })).toBeVisible();
  expect(await calls(page, "pause")).toHaveLength(0);
  await page.getByRole("menuitem", { name: "15 分钟" }).click();
  await expect.poll(() => calls(page, "pause")).toContainEqual({ minutes: 15 });
  await expect(page.getByText("已暂停", { exact: true })).toBeVisible();
  await page.keyboard.press("Control+t");
  await expect.poll(() => calls(page, "pause")).toContainEqual({ minutes: 0 });
  expect(errors).toEqual([]);
});
test("Quick Look loads the link on demand, switches to Reader and can pin to an existing board", async ({
  page,
}) => {
  const errors = await load(page);
  await page.locator("#clip-6").click();
  await page.keyboard.press("Space");
  await expect(page.locator(".quick-content.link")).toBeVisible();
  expect(await calls(page, "read_link")).toHaveLength(0);
  await expect.poll(() => page.evaluate(() => (window as any).testHost.web?.id)).toBe("6");
  await page.getByRole("button", { name: "阅读模式", exact: true }).click();
  await expect(page.getByText("Read this safely.")).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).testHost.web)).toBeNull();
  await page.locator(".quick-pin").click();
  await expect(page.locator(".pin-choices")).toBeVisible();
  await page.locator(".pin-choices").getByRole("button", { name: "重要笔记" }).click();
  await expect
    .poll(() => calls(page, "change"))
    .toContainEqual({ action: { op: "pin", ids: ["6"], board: "notes", before: "", keep: false } });
  expect(errors).toEqual([]);
});
