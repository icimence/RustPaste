import { expect, test } from "@playwright/test";
import { calls, load } from "./host";

test("Switching Quick Look records never reuses the previous web guest or its controls", async ({
  page,
}) => {
  const errors = await load(page, { motion: true });
  await page.keyboard.press("Space");
  const guest = page.locator(".web-page");
  await expect(guest).toHaveAttribute("data-web-id", "1");
  const old = await guest.getAttribute("data-web-token");
  const bubble = await page.locator(".quick-bubble").elementHandle();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".quick-text")).toContainText("会议安排");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".quick-content.image")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".quick-content.color")).toHaveText("#FF754F");
  await page.keyboard.press("Home");
  await expect(guest).toHaveAttribute("data-web-id", "1");
  await expect(guest).not.toHaveAttribute("data-web-token", old!);
  expect(await bubble?.evaluate((node) => node.isConnected)).toBeTruthy();
  await page.keyboard.press("Space");
  await expect(page.locator(".quick-bubble")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).testHost.frames.length)).toBe(1);
  expect(errors).toEqual([]);
});
test("Board drag and drop pins a multi-selection and reorders the tabs", async ({ page }) => {
  const errors = await load(page, { motion: true });
  const notes = page.getByRole("tab", { name: "重要笔记" });
  const project = page.getByRole("tab", { name: "设计参考" });
  await page.locator("#clip-3").click();
  await page.keyboard.press("Shift+ArrowRight");
  await page.locator("#clip-3").dragTo(notes);
  await expect
    .poll(() => calls(page, "change"))
    .toContainEqual({ action: { op: "pin", ids: ["3", "4"], board: "notes", before: "", keep: false } });
  await notes.click();
  await expect(page.locator(".pinned-card")).toHaveCount(3);
  await notes.dragTo(project, { targetPosition: { x: 7, y: 13 } });
  await expect
    .poll(() => calls(page, "change"))
    .toContainEqual({ action: { op: "reorderBoards", ids: ["notes", "project", "code"] } });
  await expect(page.locator(".dragging,.over,.edge")).toHaveCount(0);
  await expect(page.getByRole("tab").nth(1)).toContainText("重要笔记");
  expect(errors).toEqual([]);
});
test("Image rotate, export and OCR preserve edit focus, caret motion and newlines", async ({ page }) => {
  const errors = await load(page, { motion: true });
  await page.locator("#clip-3").click();
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "向右旋转" }).click();
  await expect(page.locator(".quick-foot")).toContainText("900 × 1600");
  await page.getByRole("button", { name: "保存到文件" }).click();
  await expect.poll(() => calls(page, "save_item")).toEqual([{ id: "3" }]);
  await page.getByRole("button", { name: "提取文字" }).click();
  const box = page.locator(".editor-area");
  await expect(box).toHaveText("Blue sky");
  await expect(box).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await page.keyboard.type("test");
  await expect(box).toContainText("test");
  expect(await calls(page, "choose")).toHaveLength(0);
  await page.keyboard.press("Control+s");
  await expect
    .poll(() => calls(page, "change"))
    .toContainEqual({ action: expect.objectContaining({ op: "save", id: "", text: "Blue sk\ntesty" }) });
  expect(errors).toEqual([]);
});
test("Stack reorders by keyboard, reverses, supports undo, plain mode and drop", async ({ page }) => {
  await page.setViewportSize({ width: 282, height: 352 });
  const errors = await load(page, { mode: "stack", motion: true });
  const more = page.getByRole("button", { name: "更多" });
  const front = page.locator(".stack-entry").first();
  const undo = page.getByRole("button", { name: "撤销" });
  await expect(front).toContainText("example.org/design");
  await page.locator(".handle").first().press("ArrowDown");
  await expect
    .poll(() => calls(page, "stack_action"))
    .toContainEqual({ action: { op: "order", ids: ["s1", "s0", "s2", "s3"] } });
  await expect(front).toContainText("会议");
  await more.click();
  await page.getByText("反转顺序", { exact: true }).click();
  await expect(front).toContainText("#FF754F");
  await undo.click();
  await expect(front).toContainText("会议");
  await more.click();
  await page.getByText("纯文本模式", { exact: true }).click();
  await expect.poll(() => calls(page, "stack_action")).toContainEqual({ action: { op: "plain" } });
  await page.locator("#stack").evaluate((node) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", "dropped item");
    node.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
  });
  await expect(front).toContainText("dropped item");
  await more.click();
  await page.getByText("全部粘贴", { exact: true }).click();
  await expect(page.locator("#stack")).toHaveCount(0);
  expect(errors).toEqual([]);
});
test("Confirm, cancel and relock do not act on a rejected Windows Hello request", async ({ page }) => {
  const errors = await load(page);
  await page.getByRole("tab", { name: "重要笔记" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: /锁定/ }).click();
  await page.getByRole("button", { name: "继续", exact: true }).click();
  await expect.poll(() => calls(page, "verify")).toEqual([{ board: "notes", locked: true }]);
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  await page.keyboard.press("Control+Shift+l");
  await expect.poll(() => calls(page, "lock_all")).toHaveLength(1);
  await expect(page.locator("#clip-1")).toBeVisible();
  await page.keyboard.press("Control+o");
  await expect(page.getByText("用默认应用打开？")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("用默认应用打开？")).toHaveCount(0);
  expect(await calls(page, "open_item")).toHaveLength(0);
  expect(await calls(page, "change")).toHaveLength(0);
  expect(errors).toEqual([]);
});
test("Delete a range, cancel, confirm, undo and use the first and last navigation bindings", async ({
  page,
}) => {
  const errors = await load(page, { motion: true });
  await page.keyboard.press("Control+ArrowDown");
  await expect(page.locator("#clip-9")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+ArrowUp");
  await expect(page.locator("#clip-1")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Delete");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  expect(await calls(page, "change")).toHaveLength(0);
  await page.keyboard.press("Delete");
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.locator("#clip-1")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.locator("#clip-1")).toBeVisible();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  await expect
    .poll(() => calls(page, "choose"))
    .toEqual([
      { ids: ["1", "2", "3", "4", "5", "6", "7", "8", "9"], plain: false, asFile: false, paste: false },
    ]);
  expect(errors).toEqual([]);
});

test("A single row stack keeps all menu choices inside the small window", async ({ page }) => {
  await page.setViewportSize({ width: 282, height: 133 });
  const errors = await load(page, { mode: "stack", motion: true });
  await page.evaluate(() => {
    const host = (window as any).testHost;
    host.stack.items = host.stack.items.slice(0, 1);
    host.emit("stack-changed");
  });
  await expect(page.locator(".stack-row")).toHaveCount(1);
  await page.getByRole("button", { name: "更多" }).click();
  await expect(page.getByText("纯文本模式", { exact: true })).toBeVisible();
  const menu = page.locator(".stack-menu");
  await expect
    .poll(() =>
      menu.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const last = el.lastElementChild!.getBoundingClientRect();
        return (
          box.left >= 0 &&
          box.top >= 0 &&
          box.right <= innerWidth &&
          box.bottom <= innerHeight &&
          last.bottom <= innerHeight
        );
      }),
    )
    .toBe(true);
  await page.getByText("纯文本模式", { exact: true }).click();
  await expect.poll(() => calls(page, "stack_action")).toContainEqual({ action: { op: "plain" } });
  await page.getByRole("button", { name: "关闭并清空" }).click();
  await expect(page.locator("#stack")).toHaveCount(0);
  expect(errors).toEqual([]);
});
test("Color editor reaches the end stops without a horizontal scrollbar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 480 });
  const errors = await load(page, { motion: true });
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+e");
  const field = page.getByRole("textbox", { name: "十六进制色值" });
  await expect(field).toBeVisible();
  for (const value of ["000000", "FF0000", "FF00FF", "FFFFFF"]) {
    await field.fill(value);
    await field.press("Tab");
    await expect(field).toHaveValue(new RegExp(value, "i"));
    await expect
      .poll(() => page.locator(".color-studio").evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
  }
  const hue = page.getByRole("slider", { name: "色调" });
  await hue.press("Home");
  await expect(hue).toHaveAttribute("aria-valuenow", "0");
  await page.keyboard.press("Escape");
  await expect(page.locator(".color-studio")).toHaveCount(0);
  expect(errors).toEqual([]);
});
