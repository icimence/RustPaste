(async function verifyNative() {
  const { invoke } = window.__TAURI__.core;
  const checks = [];
  function verify(flag, label) {
    if (!flag) throw Error(label);
    checks.push(label);
  }
  try {
    const view = await invoke("snapshot");
    verify(!view.needsSetup && !view.recording && view.total === 47, "live snapshot");
    const get = (q = {}) => invoke("browse", { q });
    const save = (action) => invoke("change", { action });
    const results = await get();
    verify(results.ids.length === 47 && results.items[0].kind === "image", "initial render");
    const cards = document.querySelectorAll(".clip-cell");
    verify(cards.length > 0 && cards.length < 30, "virtualization");
    verify(document.querySelector(".clip-name").offsetHeight > 0, "WebView2 CSS");
    verify(cards[0].style.getPropertyValue("--head") === "#0088ff", "dynamic properties");
    const first = results.items[0];
    const bytes = await invoke("picture", { id: first.id, full: true });
    verify(bytes.byteLength > 12 && new Uint8Array(bytes)[0] === 137, "PNG IPC");
    await save({ op: "rotate", id: first.id });
    const rotated = await invoke("detail", { id: first.id });
    verify(rotated.width === 60 && rotated.height === 120, "rotate");
    await save({ op: "undo" });
    const original = await invoke("detail", { id: first.id });
    verify(original.width === 120 && original.height === 60, "rotation undo");
    const extra = await invoke("cards", { ids: results.ids.slice(24, 30) });
    verify(extra.length === 6, "paging");
    const board = view.boards[0].id;
    await save({ op: "pin", ids: [first.id], board });
    verify((await get({ board })).ids[0] === first.id, "pin");
    const { focus } = await save({
      op: "save",
      id: "",
      board,
      text: "RustPaste 你好",
      html: "<b>RustPaste</b> 你好",
    });
    const detail = await invoke("detail", { id: focus });
    verify(detail.text === "RustPaste 你好", "save");
    verify(detail.html === "<b>RustPaste</b> 你好", "rich text");
    await save({ op: "rename", id: focus, title: "筛选标签" });
    const found = await get({ search: true, text: "筛选", tags: [{ type: "board", value: board }] });
    verify(found.ids[0] === focus && found.ids.length === 1, "filtered search");
    await save({ op: "remove", ids: [focus], board });
    verify((await get({ board })).ids.length === 1, "delete");
    await save({ op: "undo" });
    verify((await get({ board })).ids.length === 2, "undo");
    const second = await save({ op: "board", board: "", title: "second", color: "#0088ff" });
    await save({ op: "reorderBoards", ids: [second.board, board] });
    verify((await invoke("snapshot")).boards[0].id === second.board, "board order");
    await save({ op: "deleteBoard", board: second.board });
    verify((await invoke("snapshot")).boards.length === 1, "board removal");
    await invoke("pause", { minutes: 15 });
    const paused = await invoke("snapshot");
    verify(!paused.recording && paused.pausedUntil > Date.now() + 14 * 60000, "timed pause");
    await invoke("pause", { minutes: 0 });
    verify((await invoke("snapshot")).recording, "resume");
    await invoke("pause", { minutes: -1 });
    verify(!(await invoke("snapshot")).recording, "manual pause");
    await invoke("lock_all");
    verify(!(await invoke("snapshot")).unlocked, "relock");
    verify(typeof (await invoke("hello_check")) === "boolean", "Windows Hello availability query");
    const canvas = document.createElement("canvas");
    canvas.width = 580;
    canvas.height = 180;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 580, 180);
    ctx.fillStyle = "#000";
    ctx.font = "bold 58px Arial";
    ctx.fillText("RUSTPASTE 2875", 24, 103);
    const png = Array.from(Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), (s) => s.charCodeAt(0)));
    const ocr = await invoke("ocr_check", { png });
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
    await invoke("finish", {
      ok: true,
      report:
        checks.length + " checks passed, " + innerWidth + " x " + innerHeight + ", Windows OCR " + ocr,
    });
  } catch (e) {
    await invoke("finish", { ok: false, report: "after " + checks.length + " checks: " + String(e) });
  }
})();
