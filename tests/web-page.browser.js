(async function verifyWebsite() {
  const { invoke } = window.__TAURI__.core;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const checks = [];
  let last;
  function verify(ok, label) {
    if (!ok) throw Error(label);
    checks.push(label);
  }
  async function until(check, label, limit = 4200) {
    const end = Date.now() + limit;
    do {
      const value = await check();
      if (value) return value;
      await wait(100);
    } while (Date.now() < end);
    throw Error(label);
  }
  const native = () => invoke("native_layout");
  const key = (key, code = key) =>
    document
      .getElementById("search-text")
      .dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }));
  try {
    await wait(400);
    const deck = document.getElementById("deck");
    const rect = deck.getBoundingClientRect();
    const first = (last = await native());
    verify(!first.mainVisible && !first.guest, "isolated startup");
    verify(
      Math.abs(first.width - rect.width) < 2 && Math.abs(first.height - rect.height) < 2,
      "physical dock bounds",
    );
    verify(
      Math.abs(first.left - rect.left) < 2 && Math.abs(first.top - rect.top) < 2,
      "physical dock origin",
    );
    verify(
      Math.abs(first.workWidth - innerWidth) < 2 && Math.abs(first.workHeight - innerHeight) < 2,
      "stable work area",
    );
    for (let cycle = 0; cycle < 3; cycle++) {
      if (cycle > 0) await invoke("test_cycle", { show: false });
      await invoke("test_cycle", { show: true });
      await wait(420);
      last = await native();
      verify(
        last.mainVisible && last.cloaked > 0 && last.region > 0 && !last.caption,
        "real show preserves native crop",
      );
      verify(
        Math.abs(last.height - first.height) < 2 && Math.abs(last.top - first.top) < 2,
        "reopening the panel must retain dock height",
      );
    }
    key(" ", "Space");
    await until(() => document.querySelector(".web-page"), "web not mounted");
    let ready = false;
    for (let attempt = 0; attempt < 3 && !ready; attempt++) {
      const result = await until(
        async () => {
          last = await native();
          const phase = document.querySelector(".web-page")?.dataset.phase;
          if (phase === "failed" || phase === "blocked") return phase;
          if (phase === "ready" && last.website?.titleOk && last.website?.isGithub) return "ready";
        },
        "WebView2 did not load the page",
        21500,
      );
      ready = result === "ready";
      if (!ready && attempt < 2) {
        const retry = document.querySelector(".web-message button");
        if (!retry) break;
        retry.click();
        await wait(460);
      }
    }
    verify(ready, "GitHub contents unavailable");
    await wait(900);
    last = await native();
    const pane = document.querySelector(".entry-bubble").getBoundingClientRect();
    const body = document.querySelector(".web-page").getBoundingClientRect();
    verify(
      pane.left >= 10 && pane.right <= innerWidth - 10 && pane.top >= 10 && pane.bottom <= innerHeight - 10,
      "onscreen popover",
    );
    verify(
      last.gap && last.top > 0 && last.height < last.workHeight,
      "desktop outside the two surfaces stays clear",
    );
    verify(last.material !== 3, "DWM acrylic removed from the combined rectangle");
    if (first.brush) {
      const [x, y, w, h, r, a] = last.brush;
      verify(
        x === 0 &&
          Math.abs(last.top + y / last.scale - first.top) < 1.5 &&
          Math.abs(w / last.scale - first.width) < 1.5 &&
          Math.abs(h / last.scale - first.height) < 1.5 &&
          r > 0 &&
          a === 1,
        "glass stays on the dock behind web preview",
      );
    }
    verify(
      last.website.visible && !last.website.webMessages && !last.website.hostObjects,
      "no web-to-app bridge",
    );
    verify(last.website.childVisible && last.website.abovePanel, "browser visible above local view");
    verify(
      Math.abs(last.website.left - body.left) < 2 && Math.abs(last.website.top - body.top) < 2,
      "website origin matches the popup",
    );
    verify(
      Math.abs(last.website.width - body.width) < 3 && Math.abs(last.website.height - body.height) < 3,
      "native browser matches DOM",
    );
    await invoke("test_capture", { bottom: false });
    await wait(420);
    key("PageDown");
    await wait(620);
    await invoke("test_capture", { bottom: true });
    await wait(520);
    key(" ", "Space");
    const end = await until(async () => {
      last = await native();
      return !last.guest && Math.abs(last.height - first.height) < 2 ? last : undefined;
    }, "preview not dismissed");
    verify(
      !end.guest && Math.abs(end.top - first.top) < 2 && innerHeight === Math.round(first.workHeight),
      "restored dock",
    );
    verify(end.material === first.material, "material restored");
    await invoke("test_cycle", { show: false });
    await invoke("finish", {
      ok: true,
      report:
        checks.length +
        " live webpage checks passed, host " +
        Math.round(first.width) +
        "x" +
        Math.round(first.height) +
        " on " +
        innerWidth +
        "x" +
        innerHeight +
        ", web " +
        Math.round(body.width) +
        "x" +
        Math.round(body.height),
    });
  } catch (e) {
    await invoke("test_cycle", { show: false });
    await invoke("finish", {
      ok: false,
      report:
        String(e) +
        " after " +
        checks.length +
        " checks; DOM " +
        innerWidth +
        "x" +
        innerHeight +
        " " +
        document.querySelector(".web-page")?.dataset.phase +
        " " +
        JSON.stringify(last),
    });
  }
})();
