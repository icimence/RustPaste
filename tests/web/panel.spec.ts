import { test, expect, type Page } from "@playwright/test";
import { calls, load } from "./host";

async function shot(page: Page, name: string) {
  if (process.env.RUSTPASTE_SCREENSHOTS === "1") {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect && Number.isFinite(a.effect.getComputedTiming().endTime))
          .map((a) => a.finished.catch(() => undefined)),
      );
    });
    await page.screenshot({ path: "target/screens/" + name + ".png" });
  }
}
test("First launch starts empty, saves the choice once and opens a real library", async ({ page }) => {
  const errors = await load(page, { mode: "fresh" });
  await expect(page.getByRole("heading", { name: "欢迎使用 RustPaste" })).toBeVisible();
  await expect(page.locator("#deck")).toHaveCount(0);
  await shot(page, "welcome");
  await page.getByRole("button", { name: "开始记录" }).click();
  await expect(page.getByText("剪贴板历史为空")).toBeVisible();
  await expect(page.locator(".clip-cell")).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(1);
  expect((await calls(page, "preferences"))[0]).toMatchObject({ start: true, record: true });
  await page.evaluate(() => {
    (window as any).testHost.emit("closed");
    (window as any).testHost.emit("opened");
  });
  await expect(page.locator("#deck")).toBeVisible();
  await expect(page.locator(".welcome")).toHaveCount(0);
  await shot(page, "empty");
  expect(errors).toEqual([]);
});
test("Pause at first launch does not opt in, then resume", async ({ page }) => {
  await load(page, { mode: "fresh" });
  await page.getByRole("button", { name: "暂不记录" }).click();
  await expect(page.getByText("记录已暂停")).toBeVisible();
  expect((await calls(page, "preferences"))[0]).toMatchObject({ start: true, record: false });
  await page.getByRole("button", { name: "继续记录" }).click();
  await expect(page.getByText("剪贴板历史为空")).toBeVisible();
});
test("Clip navigation, mixed selection and plain quick paste", async ({ page }) => {
  const errors = await load(page);
  const selected = page.locator('.clip-cell[aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  await expect(page.locator("#clip-3 img")).toBeVisible();
  await shot(page, "clips");
  await page.keyboard.press("ArrowRight");
  await expect(selected).toHaveAttribute("id", "clip-2");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(selected).toHaveCount(2);
  await page.keyboard.press("Control+c");
  await expect
    .poll(() => calls(page, "choose"))
    .toContainEqual({ ids: ["2", "3"], paste: false, plain: false, asFile: false });
  await page.keyboard.down("Control");
  await expect(page.locator(".quick-number").first()).toBeVisible();
  await page.keyboard.press("Shift+Digit4");
  await page.keyboard.up("Control");
  await expect
    .poll(() => calls(page, "choose"))
    .toContainEqual({ ids: ["4"], paste: true, plain: true, asFile: false });
  expect(errors).toEqual([]);
});
test("Direct typing, search tags, focus handoff, jumping and dismissal", async ({ page }) => {
  const errors = await load(page);
  const q = page.locator("#search-text");
  await expect(q).toBeFocused();
  await page.keyboard.insertText("会议");
  await expect(page.locator(".clip-cell")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.locator("#rail")).toBeFocused();
  expect(await calls(page, "choose")).toHaveLength(0);
  await page.keyboard.press("Enter");
  await expect
    .poll(() => calls(page, "choose"))
    .toContainEqual({ ids: ["2"], paste: true, plain: false, asFile: false });
  await page.keyboard.press("Control+g");
  await expect(page.getByRole("tab", { name: "重要笔记" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+f");
  await expect(q).toBeFocused();
  await page.keyboard.insertText("图像");
  await expect(page.locator(".suggestion")).toHaveCount(1);
  await page.locator(".suggestion").first().click();
  await expect(page.locator(".filter-tag")).toHaveCount(1);
  await shot(page, "search");
  await expect(page.locator(".clip-cell")).toHaveAttribute("id", "clip-3");
  await page.keyboard.press("Backspace");
  await expect(page.locator(".filter-tag")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".opened")).toHaveCount(0);
  expect(errors).toEqual([]);
});
test("Settings, audio, privacy and shortcuts", async ({ page }) => {
  const errors = await load(page);
  await page.keyboard.press("Control+,");
  await expect(page.locator(".settings-window")).toBeVisible();
  await shot(page, "general");
  await page.getByRole("button", { name: "声音", exact: true }).click();
  await expect(page.getByText("界面音效")).toBeVisible();
  await shot(page, "sound");
  await page.getByRole("button", { name: "复制", exact: true }).click();
  const counts = () =>
    page.evaluate(() => {
      const h = (window as any).testHost;
      return h.sounds + h.playback;
    });
  await expect.poll(counts).toBeGreaterThan(0);
  await page.locator(".mute-toggle").click();
  await expect.poll(() => calls(page, "preferences")).toMatchObject([{ prefs: { sound: false } }]);
  await page.getByRole("button", { name: "隐私", exact: true }).click();
  await expect(page.getByText("忽略应用")).toBeVisible();
  await shot(page, "privacy");
  const before = await counts();
  await page.getByRole("switch", { name: "复制时生成链接缩略图" }).click();
  await expect(page.getByRole("switch", { name: "复制时生成链接缩略图" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  expect(await counts()).toBe(before);
  await page.getByRole("button", { name: "快捷键", exact: true }).click();
  await expect(page.getByText("唤起 RustPaste")).toBeVisible();
  await page.getByRole("button", { name: "本地备份", exact: true }).click();
  await expect(page.getByText("加密备份")).toBeVisible();
  await expect(page.getByText(/个人同步|OneDrive|共享收藏板/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-window")).toHaveCount(0);
  expect(errors).toEqual([]);
});
test("Menu via right click, edit, rename and undo", async ({ page }) => {
  const errors = await load(page);
  await page.locator("#clip-2").click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await shot(page, "menu");
  await page.getByRole("menuitem", { name: /重命名/ }).click();
  const title = page.getByRole("textbox", { name: "标题" });
  await title.fill("会议纪要");
  await title.press("Enter");
  await expect(page.locator("#clip-2 .clip-name")).toHaveText("会议纪要");
  await page.keyboard.press("Control+e");
  await expect(page.locator(".editor-area")).toBeVisible();
  await shot(page, "edit");
  await page.locator(".editor-area").fill("明天见");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator("#clip-2")).toContainText("明天见");
  await page.keyboard.press("Delete");
  await expect(page.locator("#clip-2")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.locator("#clip-2")).toContainText("明天见");
  expect(errors).toEqual([]);
});
test("No clipboard scripts, style imports or embedded images in formatted text", async ({ page }) => {
  await load(page);
  await page.keyboard.press("End");
  await expect(page.locator("#clip-8 b")).toHaveText("Test rich content");
  await expect(page.locator("#clip-8 .rich script,#clip-8 .rich img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).bad)).toBeUndefined();
});
test("Create, color and use a new pinboard", async ({ page }) => {
  const errors = await load(page);
  await page.locator("#new-board").click();
  const title = page.getByRole("textbox", { name: "收藏板名称" });
  await title.fill("工作");
  await shot(page, "board");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page.getByRole("tab", { name: "工作" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "新建文本", exact: true }).click();
  await page.locator(".editor-area").fill("新记录");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".clip-cell")).toHaveCount(1);
  await expect(page.locator(".clip-cell")).toContainText("新记录");
  expect(errors).toEqual([]);
});
test("Long history has bounded DOM and can reach the last item", async ({ page }) => {
  const errors = await load(page, { mode: "stress" });
  await page.keyboard.press("Control+End");
  await expect(page.locator("#clip-10009")).toBeVisible();
  expect(await page.locator(".clip-cell").count()).toBeLessThan(20);
  await page.keyboard.press("Home");
  await expect(page.locator("#clip-1")).toBeVisible();
  expect(errors).toEqual([]);
});
test("Standalone stack supports individual removal and paste", async ({ page }) => {
  await page.setViewportSize({ width: 282, height: 352 });
  const errors = await load(page, { mode: "stack" });
  await expect(page.locator(".stack-row")).toHaveCount(4);
  await shot(page, "stack");
  await page.locator(".stack-entry").first().dblclick();
  await expect(page.locator(".stack-row")).toHaveCount(3);
  await page.locator(".stack-remove").first().click();
  await expect(page.locator(".stack-row")).toHaveCount(2);
  expect(errors).toEqual([]);
});
