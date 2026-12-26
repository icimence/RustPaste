(async function firstRun() {
  const { invoke } = window.__TAURI__.core;
  const checks = [];
  const expect = (flag, label) => {
    if (!flag) throw Error(label);
    checks.push(label);
  };
  const until = (selector) =>
    new Promise((resolve, reject) => {
      if (document.querySelector(selector)) {
        resolve();
        return;
      }
      const observer = new MutationObserver(() => {
        if (document.querySelector(selector)) {
          observer.disconnect();
          clearTimeout(timer);
          resolve();
        }
      });
      const timer = setTimeout(() => {
        observer.disconnect();
        reject(Error("Missing " + selector));
      }, 6500);
      observer.observe(document.body, { subtree: true, childList: true });
    });
  try {
    await until(".welcome");
    const initial = await invoke("snapshot");
    expect(initial.needsSetup && !initial.recording, "no permissions before choice");
    expect(!document.querySelector("#deck, .clip-cell"), "tutorial is the only surface");
    expect(!initial.total && !initial.boards.length, "no initial history or boards");
    expect(initial.prefs.updates === "auto", "automatic update preference available at setup");
    document.querySelector(".welcome .form-actions button:last-child").click();
    await until("#deck");
    const configured = await invoke("snapshot");
    expect(!configured.needsSetup && configured.recording, "recording opted in");
    expect(
      !document.querySelector(".clip-cell, .welcome") && document.querySelector(".empty"),
      "empty timeline",
    );
    await invoke("preferences", {
      prefs: { ...configured.prefs, keep: 7, volume: 18, updates: "manual" },
      start: false,
    });
    await invoke("restart");
    const restored = await invoke("snapshot");
    expect(!restored.needsSetup, "one-time setup");
    expect(restored.prefs.updates === "manual", "manual mode survives restart");
    expect(
      restored.recording && restored.prefs.keep === 7 && restored.prefs.volume === 18,
      "retention, recording and sound saved",
    );
    expect(!restored.total && !restored.boards.length, "no preloaded content on restart");
    const deck = document.getElementById("deck");
    await invoke("frame", {
      rects: [
        {
          x: deck.offsetLeft,
          y: deck.offsetTop,
          width: deck.offsetWidth,
          height: deck.offsetHeight,
          radius: 25,
        },
      ],
    });
    await invoke("finish", { ok: true, report: "first launch " + checks.length + " checks passed" });
  } catch (e) {
    await invoke("finish", { ok: false, report: "first launch " + checks.length + " " + String(e) });
  }
})();
