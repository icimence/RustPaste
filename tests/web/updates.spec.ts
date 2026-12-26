import { expect, test, type Page } from "@playwright/test";
import { load, calls } from "./host";

async function status(page: Page, phase: string, version = "", progress = 0) {
  await page.evaluate((payload) => (window as any).testHost.emit("update-status", payload), {
    phase,
    version,
    progress,
    portable: false,
    checkedAt: Date.now(),
  });
}
test("background check failure stays silent and leaves the current query alone", async ({ page }) => {
  const errors = await load(page, { motion: true });
  await expect(page.locator("#search-text")).toBeFocused();
  await page.keyboard.insertText("会议");
  await expect(page.locator("#clip-2")).toHaveAttribute("aria-selected", "true");
  const before = await page.evaluate(() => {
    const h = (window as any).testHost;
    return h.sounds + h.playback;
  });
  const count = (await calls(page, "browse")).length;
  await status(page, "checking");
  await status(page, "offline");
  await expect(page.locator("#search-text")).toBeFocused();
  await expect(page.locator("#search-text")).toHaveValue("会议");
  await expect(page.locator("#clip-2")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[role="dialog"],.notice-surface,.has-update')).toHaveCount(0);
  expect((await calls(page, "browse")).length).toBe(count);
  expect(await calls(page, "update_action")).toHaveLength(0);
  const after = await page.evaluate(() => {
    const h = (window as any).testHost;
    return h.sounds + h.playback;
  });
  expect(after).toBe(before);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "关于", exact: true }).click();
  await expect(page.getByTestId("update-detail")).toContainText("稍后自动重试");
  await page.getByRole("button", { name: "检查更新", exact: true }).click();
  expect(await calls(page, "update_action")).toEqual([{ action: "check" }]);
  expect(errors).toEqual([]);
});
test("staged updates show one quiet indicator and cannot install without a click", async ({ page }) => {
  const errors = await load(page);
  await status(page, "available", "1.1.0");
  await expect(page.locator("#more.has-update")).toHaveCount(1);
  await expect(page.locator('[role="dialog"],.notice-surface')).toHaveCount(0);
  await page.locator("#more").click();
  await page.getByRole("menuitem", { name: /发现新版本/ }).click();
  await page.getByRole("button", { name: "下载更新" }).click();
  await status(page, "downloading", "1.1.0", 45);
  await expect(page.getByTestId("update-detail")).toContainText("45%");
  await status(page, "ready", "1.1.0", 100);
  await expect(page.getByTestId("update-detail")).toContainText("已验证版本");
  expect(await calls(page, "update_action")).toEqual([{ action: "download" }]);
  if (process.env.RUSTPASTE_SCREENSHOTS === "1")
    await page.screenshot({ path: "target/screens/updated.png" });
  await page.getByRole("button", { name: "安装并重启" }).click();
  expect(await calls(page, "update_action")).toEqual([{ action: "download" }, { action: "install" }]);
  await status(page, "installBlocked", "1.1.0");
  await expect(page.getByTestId("update-detail")).toContainText("粘贴栈");
  await expect(page.getByRole("button", { name: "安装并重启" })).toBeEnabled();
  await status(page, "installFailed", "1.1.0");
  await expect(page.getByTestId("update-detail")).toContainText("稍后重试");
  await expect(page.locator(".notice-surface")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("#deck")).toBeVisible();
  expect(await calls(page, "update_action")).toHaveLength(2);
  expect(errors).toEqual([]);
});
test("manual update policy persists, invalid artifacts leave clipboard controls usable", async ({
  page,
}) => {
  await load(page);
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "关于", exact: true }).click();
  await page.locator(".update-panel .choice-button").click();
  await page.getByRole("option", { name: "手动", exact: true }).click();
  await expect.poll(async () => (await calls(page, "preferences")).at(-1)?.prefs.updates).toBe("manual");
  await status(page, "rejected", "1.1.0");
  await expect(page.getByTestId("update-detail")).toContainText("未通过");
  await expect(page.getByRole("button", { name: "安装并重启" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("#deck")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect
    .poll(() => calls(page, "choose"))
    .toContainEqual({ ids: ["2"], paste: true, plain: false, asFile: false });
});
