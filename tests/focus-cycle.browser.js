// Visible, opt-in test of the production toggle handler. It has no clipboard
// listener and dispatches key events only inside its own test document.
(async function focusCycle() {
  const { invoke } = window.__TAURI__.core;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const layout = () => invoke("native_layout");
  const toggle = () => invoke("test_toggle");
  const key = (key, code) =>
    (document.activeElement || document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }),
    );
  let last,
    step = 0;
  async function until(ok, name) {
    const limit = performance.now() + 3500;
    do {
      last = await layout();
      if (ok(last)) return;
      await wait(30);
    } while (performance.now() < limit);
    throw new Error(name);
  }
  const showing = (s) =>
    s.mainVisible &&
    s.foreground &&
    s.alpha === 255 &&
    !s.caption &&
    s.region > 1 &&
    document.hasFocus() &&
    document.querySelector('[aria-selected="true"] .image-clip') &&
    !document.querySelector(".entry-bubble");
  const hidden = (s) => !s.mainVisible && !s.foreground;
  const during = (s) =>
    s.mainVisible &&
    s.foreground &&
    s.alpha === 255 &&
    !s.caption &&
    s.region > 1 &&
    document.querySelector(".quick-content.image .image-pixels")?.naturalWidth;
  try {
    await wait(160);
    const n = 8;
    for (step = 1; step <= n; step++) {
      await toggle();
      await until(showing, "panel or webview did not regain focus");
      await until(() => document.activeElement?.id === "search-text", "no typing focus");
      const deck = last;
      key(" ", "Space");
      await until(during, "first image did not appear");
      if (step % 2 === 0) {
        key(" ", "Space");
        await until(
          (s) => showing(s) && s.height === deck.height && s.top === deck.top,
          "preview did not dismiss",
        );
      }
      if (step % 4 === 0) key("Escape", "Escape");
      else await toggle();
      await until(hidden, "hotkey did not close panel");
      await wait(85);
    }
    await invoke("finish", { ok: true, report: n + " desktop focus and preview cycles passed" });
  } catch (e) {
    await invoke("finish", {
      ok: false,
      report:
        "cycle " +
        step +
        " " +
        String(e) +
        " at " +
        JSON.stringify({ ...last, documentFocus: document.hasFocus(), active: document.activeElement?.id }),
    });
  }
})();
