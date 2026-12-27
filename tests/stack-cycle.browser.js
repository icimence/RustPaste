// Isolated queue fixture. No clipboard actions and no global keys.
(async function stackCycle() {
  const { invoke } = window.__TAURI__.core;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sequence = [0, 1, 3, 8, 10, 1, -1, 4, 2, -1];
  let step = 0,
    layout;
  try {
    for (const rows of sequence) {
      await invoke("test_stack", { rows });
      await wait(240);
      layout = await invoke("test_stack");
      const {
        visible,
        foreground,
        cloaked,
        caption,
        region,
        webWidth,
        webHeight,
        width,
        height,
        top,
        left,
        workWidth,
        workHeight,
      } = layout;
      const active = rows >= 0;
      if (visible !== active || foreground || !cloaked || caption || region < 2)
        throw Error("visibility, focus or native mask");
      if (visible && document.documentElement.classList.contains("rounded-glass")) {
        const [x, y, w, h, r, a] = layout.brush;
        if (
          x ||
          y ||
          Math.abs(w / layout.scale - width) > 1 ||
          Math.abs(h / layout.scale - height) > 1 ||
          r < 20 ||
          a !== 1
        )
          throw Error("stack glass is not clipped to its content");
      }
      if (Math.abs(webWidth - width) > 1 || Math.abs(webHeight - height) > 1)
        throw Error("webview does not fit");
      if (visible && (top < 0 || left < 0 || top + height > workHeight + 1 || left + width > workWidth + 1))
        throw Error("outside work area");
      if (
        visible &&
        Math.abs(height - Math.min(Math.max(142, 64 + Math.min(rows, 7) * 73), workHeight - 24)) > 1
      )
        throw Error("queue height");
      step++;
    }
    await invoke("finish", {
      ok: true,
      report: step + " native stack sizes and visibility changes passed",
    });
  } catch (e) {
    await invoke("finish", {
      ok: false,
      report: "stack step " + step + ": " + String(e) + " " + JSON.stringify(layout),
    });
  }
})();
