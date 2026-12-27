// Runs only in the isolated verification binary. A hidden/cloaked native
// window can exercise Wry resizing without showing flashes on the desktop.
(async function previewStability() {
  const { invoke } = window.__TAURI__.core;
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const check = (ok, name) => {
    if (!ok) throw new Error(name);
  };
  const until = async (f, name, ms = 4500) => {
    const end = performance.now() + ms;
    do {
      const result = await f();
      if (result) return result;
      await wait(35);
    } while (performance.now() < end);
    throw new Error(name);
  };
  const key = (key, code = key) =>
    (document.activeElement || document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }),
    );
  const space = () => key(" ", "Space");
  const native = () => invoke("native_layout");
  let count = 0,
    meta = "";
  let errors = [];
  window.addEventListener("error", (e) => errors.push(e.message));
  window.addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)));
  let sizes = [],
    resizeCount = 0,
    renders = 0;
  window.addEventListener("resize", () => {
    resizeCount++;
    if (sizes.length < 12) sizes.push(innerWidth + "x" + innerHeight);
  });
  let watch = true;
  const frame = () => {
    renders++;
    if (watch) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  try {
    await wait(180);
    await invoke("test_cycle", { show: true });
    await until(
      () => document.querySelector('#rail [aria-selected="true"]'),
      "Missing selection after reactivation",
    );
    await wait(580);
    const initial = await native();
    const reference = [innerWidth, innerHeight];
    // A cold WebView may deliver its initial work-area resize after "ready".
    // Bound and verify it before the first keystroke. Subsequent resizes,
    // including same-size notifications, are failures.
    const activationResizes = resizeCount;
    check(
      activationResizes <= 1 &&
        sizes.every((size) => size === reference.join("x")) &&
        Math.abs(innerWidth - initial.workWidth) < 1.5 &&
        Math.abs(innerHeight - initial.workHeight) < 1.5,
      "unexpected activation layout: " + JSON.stringify(sizes),
    );
    await wait(250);
    const resting = await native();
    check(
      resizeCount === activationResizes &&
        resting.resizeCount === initial.resizeCount &&
        resting.moveCount === initial.moveCount &&
        resting.frames === initial.frames,
      "panel not stable before preview",
    );
    const first = document.querySelector('#rail [aria-selected="true"]')?.id;
    const deck = document.querySelector("#deck");
    const origin = deck.getBoundingClientRect();
    const tint = getComputedStyle(deck).backgroundColor;
    check(
      first && document.getElementById(first).getAttribute("aria-posinset") === "1",
      "first record not selected",
    );
    check(document.querySelector('#rail [aria-selected="true"] .image-clip'), "expected an image first");
    let baseline = initial;
    async function observe(name, preview, pause) {
      await wait(pause);
      let before = await native();
      const idleResizes = resizeCount;
      await wait(350);
      const last = await native();
      const rect = deck.getBoundingClientRect();
      const popup = document.querySelector(".entry-bubble")?.getBoundingClientRect();
      const report = {
        name,
        host: [last.width, last.height, last.top],
        viewport: [innerWidth, innerHeight],
        activationResizes,
        resizes: resizeCount - activationResizes,
        frameCalls: last.frames - initial.frames,
        stale: last.stale - initial.stale,
        sizes,
        nativeSizes: last.resizeCount - baseline.resizeCount,
        stableSizes: last.resizeCount - before.resizeCount,
        idleFrames: last.frames - before.frames,
        idleResizes: resizeCount - idleResizes,
        stableMoves: last.moveCount - before.moveCount,
        paint: renders,
        visible: !!popup,
        errors,
      };
      meta = JSON.stringify(report);
      await invoke("report_probe", { report: meta });
      check(!!popup === preview, "preview state diverged");
      check(
        !popup ||
          (popup.left >= 9 &&
            popup.top >= 9 &&
            popup.right <= innerWidth - 9 &&
            popup.bottom <= innerHeight - 9),
        "preview left the work area",
      );
      check(!errors.length, "uncaught client error");
      if (initial.brush) {
        const [x, y, w, h, r, a] = last.brush;
        const near = (a, b) => Math.abs(a - b) < 1.5;
        check(
          near(last.left + x / last.scale, origin.left) &&
            near(last.top + y / last.scale, origin.top) &&
            near(w / last.scale, origin.width) &&
            near(h / last.scale, origin.height) &&
            r > 0 &&
            a === 1 &&
            getComputedStyle(deck).backgroundColor === tint,
          "preview changed the dock's glass",
        );
        if (preview) check(last.gap, "glass crosses the gap beside Quick Look");
      }
      check(
        Math.abs(last.height - before.height) < 1 &&
          Math.abs(last.top - before.top) < 1 &&
          report.stableSizes === 0 &&
          report.stableMoves === 0 &&
          report.idleFrames === 0 &&
          report.idleResizes === 0,
        "unstable after settling",
      );
      check(report.resizes === 0 && report.stale === 0, "the preview resized its own viewport");
      check(reference[0] === innerWidth && reference[1] === innerHeight, "webview resized");
      check(
        Math.abs(rect.top - origin.top) <= 1 && Math.abs(rect.height - origin.height) <= 1,
        "deck resized",
      );
      check(last.cloaked > 0 && !last.caption && last.region > 0, "wrong native state");
      if (!preview)
        check(
          Math.abs(last.top - initial.top) < 1 && Math.abs(last.height - initial.height) < 1,
          "did not return to dock",
        );
      count++;
      baseline = last;
    }
    space();
    await until(
      () => document.querySelector(".quick-content.image .image-pixels")?.naturalWidth,
      "unable to decode the first image",
    );
    await observe("first image", true, 530);
    for (let n = 0; n < 10; n++) {
      const event = new KeyboardEvent("keydown", {
        key: " ",
        code: "Space",
        bubbles: true,
        cancelable: true,
        repeat: true,
      });
      (document.activeElement || document.body).dispatchEvent(event);
      check(event.defaultPrevented, "repeating Space inserted text");
    }
    check(document.querySelector(".quick-content.image"), "holding Space changed the selection");
    space();
    await observe("dismissed via space", false, 330);
    for (let n = 0; n < 12; n++) {
      space();
      await until(() => document.querySelector(".quick-content.image"), "did not reopen");
      await wait(38 + (n % 5) * 23);
      space();
      await wait(55);
    }
    await observe("rapid toggles", false, 380);
    space();
    await until(() => document.querySelector(".quick-content.image"), "no image before arrow");
    const sameSurface = document.querySelector(".quick-bubble");
    await observe("reopened", true, 330);
    key("ArrowRight");
    await until(() => document.querySelector(".quick-text"), "no text");
    await observe("text", true, 400);
    check(sameSurface === document.querySelector(".quick-bubble"), "navigation replaced the host");
    key("Home");
    await observe("back to first image", true, 400);
    check(sameSurface === document.querySelector(".quick-bubble"), "return to first replaced the host");
    key("Escape");
    await observe("escape", false, 400);
    check(document.getElementById(first)?.getAttribute("aria-selected") === "true", "selection lost");
    watch = false;
    await invoke("test_cycle", { show: false });
    await invoke("finish", {
      ok: true,
      report:
        count +
        " preview transitions stable, resizes " +
        (resizeCount - activationResizes) +
        ", invalid frames " +
        (baseline.stale - initial.stale),
    });
  } catch (error) {
    watch = false;
    await invoke("test_cycle", { show: false }).catch(() => {});
    await invoke("finish", {
      ok: false,
      report: "preview regression after " + count + ": " + error + " " + meta,
    });
  }
})();
