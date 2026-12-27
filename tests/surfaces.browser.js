// Real native windows, isolated data. Do not send keyboard input outside this webview.
(async function surfaces() {
  const { invoke } = window.__TAURI__.core;
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const measure = () => invoke("native_layout");
  const assert = (flag, label) => {
    if (!flag) throw Error(label);
  };
  const find = (selector) => document.querySelector(selector);
  const textButton = (s, within = document) =>
    [...within.querySelectorAll("button")].find((b) => b.textContent.trim() === s);
  async function until(read, label, timeout = 3000) {
    const limit = performance.now() + timeout;
    do {
      const result = await read();
      if (result) return result;
      await wait(35);
    } while (performance.now() < limit);
    throw Error(label);
  }
  const key = (key, code = key, ctrlKey = false, shiftKey = false) => {
    (document.activeElement || document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key, code, ctrlKey, shiftKey, bubbles: true, cancelable: true }),
    );
  };
  const cmd = (k) => key(k, k === "," ? "Comma" : "Key" + k.toUpperCase(), true);
  const errors = [];
  window.addEventListener("error", (e) => errors.push(e.message));
  window.addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)));
  let before,
    ci = 0,
    stage = "",
    events = 0;
  const resize = () => {
    events++;
  };
  async function check(label, selector, action, delay = 525) {
    stage = label;
    action();
    const surface = await until(() => find(selector), label + " did not open");
    await wait(delay);
    const at = await measure();
    await wait(260);
    const after = await measure();
    assert(surface.isConnected, label + " did not persist");
    const box = surface.getBoundingClientRect();
    const summary = {
      case: label,
      hostSizes: after.resizeCount - before.resizeCount,
      hostMoves: after.moveCount - before.moveCount,
      frames: after.frames - before.frames,
      idleResizes: after.resizeCount - at.resizeCount,
      idleMoves: after.moveCount - at.moveCount,
      idleFrames: after.frames - at.frames,
      viewportResizes: events,
      overflow: surface.scrollWidth - surface.clientWidth,
    };
    await invoke("report_probe", { report: JSON.stringify(summary) });
    assert(events === 0 && after.stale === before.stale, label + " viewport instability");
    assert(
      summary.idleResizes === 0 && summary.idleMoves === 0 && summary.idleFrames === 0,
      label + " did not settle",
    );
    assert(after.region > 0 && !after.caption && after.cloaked > 0, label + " wrong frame");
    const dock = find("#deck");
    if (dock && !dock.closest("[inert]") && before.brush) {
      const [x, y, w, h, r, a] = after.brush;
      const b = dock.getBoundingClientRect();
      assert(
        Math.abs(after.left + x / after.scale - b.left) < 1.5 &&
          Math.abs(after.top + y / after.scale - b.top) < 1.5 &&
          Math.abs(w / after.scale - b.width) < 1.5 &&
          Math.abs(h / after.scale - b.height) < 1.5 &&
          r > 0 &&
          a === 1,
        label + " glass mismatch",
      );
    }
    assert(!errors.length, label + " " + errors.join(", "));
    assert(
      box.left >= -1 && box.top >= -1 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1,
      label + " offscreen",
    );
    assert(
      box.top >= after.top - 2 &&
        box.left >= after.left - 2 &&
        box.bottom <= after.top + after.height + 2 &&
        box.right <= after.left + after.width + 2,
      label + " native crop mismatch",
    );
    assert(summary.overflow < 3, label + " unexpected horizontal overflow");
    before = after;
    ci++;
  }
  async function close(label, selector, action = () => key("Escape")) {
    stage = "closing " + label;
    action();
    await until(() => !find(selector), label + " did not close");
    await wait(240);
    assert(!errors.length, errors.join(", "));
    before = await measure();
  }
  try {
    await invoke("test_cycle", { show: true });
    await until(() => find('#rail .clip-cell[aria-selected="true"]'), "missing initial selection");
    await wait(480);
    before = await measure();
    window.addEventListener("resize", resize);
    await check("More menu", "[role=menu]", () => find("#more").click());
    await close("More menu", "[role=menu]");
    await check("image context menu", "[role=menu]", () => key("ContextMenu"));
    await close("image context menu", "[role=menu]");
    await check("image quick look", ".quick-bubble", () => key(" ", "Space"));
    await close("image quick look", ".quick-bubble", () => key(" ", "Space"));
    await check("rename", ".rename-bubble", () => cmd("r"));
    await close("rename", ".rename-bubble");
    key("ArrowRight");
    await wait(130);
    await check("editor", ".edit-bubble", () => cmd("e"));
    await close("editor", ".edit-bubble");
    await check("new board", ".board-dialog", () => find("#new-board").click());
    await close("new board", ".board-dialog");
    await check("settings", ".settings-window", () => cmd(","));
    await check("selection menu", '.choice-menu[aria-hidden="false"]', () =>
      find(".choice-button").click(),
    );
    await close("selection menu", '.choice-menu[aria-hidden="false"]');
    for (const tab of ["隐私", "快捷键", "声音", "本地备份", "关于", "本地备份"]) {
      await check(tab, ".settings-window", () => textButton(tab, find(".preferences-nav")).click(), 395);
      assert(find(".preferences-content h2")?.textContent === tab, "wrong settings title");
    }
    await check("backup", ".form-dialog", () => textButton("导出…", find(".preferences-content")).click());
    await check("cancel backup", ".settings-window", () =>
      textButton("取消", find(".form-dialog")).click(),
    );
    await close("settings", ".settings-window");
    await check("search", "#deck", () => cmd("f"));
    await check("filters", "[role=menu]", () => cmd("f"));
    await close("filters", "[role=menu]");
    await close("search", "#filter");
    await check("pause menu", "[role=menu]", () => cmd("t"));
    await close("pause menu", "[role=menu]");
    await check("new text", ".edit-bubble", () => cmd("n"));
    await close("new text", ".edit-bubble");
    await invoke("test_cycle", { show: false });
    await invoke("finish", {
      ok: true,
      report: ci + " native animated surfaces, " + events + " content resizes",
    });
  } catch (e) {
    await invoke("test_cycle", { show: false }).catch(() => {});
    await invoke("finish", { ok: false, report: stage + " " + String(e) + "; " + errors.join(",") });
  }
})();
