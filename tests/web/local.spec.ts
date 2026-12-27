import { expect, test } from "@playwright/test";
import { calls, load } from "./host";

test("Local-only backups, password verification, cancellation, restore and no sharing paths", async ({
  page,
}) => {
  const errors = await load(page, { motion: true });
  await page.getByRole("tab", { name: "重要笔记" }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /锁定/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /共享|同步/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "本地备份", exact: true }).click();
  await expect(page.locator(".settings-window")).not.toContainText(/同步|OneDrive|连接个人资料库/);
  await page.getByRole("button", { name: "导出…" }).click();
  await expect(page.getByRole("heading", { name: "导出加密备份" })).toBeVisible();
  await page.getByRole("button", { name: "选择保存位置…" }).click();
  await expect(page.locator(".error")).toContainText("至少");
  await page.locator("input[type=password]").first().fill("illustrative-test-only");
  await page.locator("input[type=password]").last().fill("different-passphrase");
  await page.getByRole("button", { name: "选择保存位置…" }).click();
  await expect(page.locator(".error")).toContainText("不一致");
  expect(await calls(page, "backup_action")).toHaveLength(0);
  await page.locator("input[type=password]").last().fill("illustrative-test-only");
  await page.getByRole("button", { name: "选择保存位置…" }).click();
  await expect(page.getByRole("region", { name: "通知" }).getByText("已备份 3 条记录")).toBeVisible();
  await page.getByRole("button", { name: "导入…" }).click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "导入…" }).click();
  await page.locator("input[type=password]").fill("illustrative-test-only");
  await page.getByRole("button", { name: "选择文件…" }).click();
  await expect(page.getByRole("region", { name: "通知" }).getByText("已恢复 3 条记录")).toBeVisible();
  expect((await calls(page, "backup_action")).map((a: { action: { op: string } }) => a.action.op)).toEqual([
    "backup",
    "restore",
  ]);
  expect(await calls(page, "sync_action")).toHaveLength(0);
  expect(errors).toEqual([]);
});
test("Keyboard shortcuts without a physical code or during composition", async ({ page }) => {
  const errors = await load(page);
  await page.evaluate(() => {
    const send = (key: string, code: string, keyCode: number, composing = false) =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key,
          code,
          keyCode,
          ctrlKey: true,
          isComposing: composing,
        }),
      );
    send("2", "", 229, true);
    send("2", "Unidentified", 50);
  });
  await expect
    .poll(() => calls(page, "choose"))
    .toEqual([{ ids: ["2"], plain: false, asFile: false, paste: true }]);
  await page.evaluate(() =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "f", code: "", ctrlKey: true }),
    ),
  );
  await expect(page.locator("#filter")).toBeVisible();
  expect(errors).toEqual([]);
});

test("App accelerators route once and do not paste during search, composition or editing", async ({
  page,
}) => {
  const errors = await load(page);
  const chord = (code: string, shiftKey = false) =>
    page.evaluate((payload) => (window as any).testHost.emit("panel-shortcut", payload), {
      code,
      ctrlKey: true,
      altKey: false,
      shiftKey,
    });
  await expect(page.locator("#search-text")).toBeFocused();
  await chord("Digit2", true);
  await expect
    .poll(() => calls(page, "choose"))
    .toEqual([{ ids: ["2"], plain: true, paste: true, asFile: false }]);
  await page.locator("#search-text").dispatchEvent("compositionstart");
  await chord("Digit1");
  await page.locator("#search-text").dispatchEvent("compositionend");
  await expect(page.locator("#filter")).toBeVisible();
  await chord("Digit2");
  await page.keyboard.press("Escape");
  await expect(page.locator("#filter")).toBeHidden();
  await chord("KeyN");
  await expect(page.locator(".editor-area")).toBeFocused();
  await chord("Digit1");
  await chord("KeyQ");
  await page.keyboard.type("local test");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("short");
  await expect(page.locator(".editor-area")).toHaveText("short");
  await page.keyboard.press("Control+z");
  await expect(page.locator(".editor-area")).toHaveText("local test");
  expect(await calls(page, "choose")).toHaveLength(1);
  expect(await calls(page, "quit")).toHaveLength(0);
  await chord("KeyS");
  await expect(page.locator(".editor-area")).toHaveCount(0);
  await chord("KeyF");
  await expect(page.locator("#filter")).toBeVisible();
  expect(errors).toEqual([]);
});
