import { useEffect } from "react";
import { app, run } from "./controller";
import { bridge } from "./bridge";
import { combo, pressed, shortcutCode } from "./domain";
import { contextAt } from "./Menus";

function handle(e: KeyboardEvent): boolean {
  const { key, shiftKey: shift, ctrlKey: ctrl, altKey: alt } = e;
  const code = shortcutCode(e);
  const { visible, data, dialog, sel, ids, query } = app.get();
  if (!data || data.needsSetup || !visible || e.defaultPrevented || e.isComposing || e.keyCode === 229)
    return false;
  const node = e.target as HTMLElement;
  if (
    node.closest('[role="menu"],[role="listbox"]:not(#rail)') ||
    document.querySelector('[role="menu"]:not([inert]),[role="listbox"][aria-hidden="false"]')
  )
    return false;
  if (dialog && dialog.kind !== "quick") return false;
  const typing = node.id === "search-text" && query.search;
  if (key === "Escape") {
    if (dialog) app.close();
    else if (query.search) app.endSearch();
    else run(app.hide());
    return true;
  }
  // OCR replaces the contents of Quick Look with a text editor. Caret keys,
  // Enter and selection shortcuts must stay with that field.
  if (node.closest("[contenteditable=true],textarea,input:not(#search-text)")) return false;
  if (ctrl && code === "KeyF") {
    if (dialog) return false;
    if (!query.search) app.search("");
    else document.getElementById("filter")?.click();
    return true;
  }
  if (key === "Tab" && query.search && !dialog) {
    app.focus(!typing);
    return true;
  }
  if (typing) return false;
  if (e.repeat && (code === "Space" || key === " ")) return true;
  if (["Control", "Alt", "Shift"].includes(key)) {
    app.numberKeys(pressed(e, data.prefs.quick));
    return key === "Alt";
  }
  if (pressed(e, data.prefs.quick) && /^(Digit|Numpad)[1-9]$/.test(code)) {
    const first = Number(document.getElementById("rail")?.dataset.first || 0);
    const index = first + Number(code.at(-1)) - 1;
    if (ids[index] && !e.repeat) {
      app.pick(index, false, false, false);
      run(app.choose(true, pressed(e, data.prefs.plainKey), false, [ids[index]]));
    }
    return true;
  }
  const binding = combo(e);
  if (binding === data.prefs.nextBoard || binding === data.prefs.prevBoard) {
    run(app.stepBoard(binding === data.prefs.nextBoard ? 1 : -1));
    return true;
  }
  if (node.closest("button") && ["Enter", " ", "ArrowDown", "ArrowUp"].includes(key)) return false;
  if (key === "Enter") {
    if (!e.repeat) run(app.choose(true, pressed(e, data.prefs.plainKey)));
    return true;
  }
  const positions: Record<string, number> = {
    ArrowLeft: sel.index - 1,
    ArrowRight: sel.index + 1,
    Home: 0,
    End: ids.length - 1,
    PageUp: sel.index - 5,
    PageDown: sel.index + 5,
  };
  if (ctrl) {
    positions.ArrowUp = 0;
    positions.ArrowDown = ids.length - 1;
  }
  if (Object.hasOwn(positions, key)) {
    app.pick(positions[key], shift);
    return true;
  }
  if (e.repeat) return false;
  if (key === "ContextMenu" || (shift && key === "F10")) {
    const id = ids[sel.index],
      r = document.getElementById("clip-" + id)?.getBoundingClientRect();
    if (r) contextAt({ clientX: r.left + 30, clientY: r.top + 15, preventDefault: () => {} }, "item", id);
    return true;
  }
  if (code === "Space" || key === " ") {
    if (dialog) app.close();
    else if (ids[sel.index]) app.show({ kind: "quick", id: ids[sel.index] });
    return true;
  }
  if (ctrl && !alt) {
    const actions: Partial<Record<string, () => void>> = {
      KeyA: () => app.selectAll(),
      KeyC: () => run(app.choose(false)),
      KeyO: () => run(app.openItem(app.current)),
      KeyG: () => app.jump(),
      KeyT: () => {
        if (!data.recording) {
          run(app.pause(0));
          return;
        }
        const bounds = document.getElementById("more")?.getBoundingClientRect();
        if (bounds)
          contextAt(
            { clientX: Math.max(10, bounds.right - 204), clientY: bounds.bottom, preventDefault: () => {} },
            "pause",
            "",
          );
      },
      KeyQ: () => run(bridge.quit()),
      KeyR: () => {
        if (app.current) app.show({ kind: "rename", id: app.current.id });
      },
      KeyE: () => {
        if (app.current) app.show({ kind: "edit", id: app.current.id });
      },
      KeyN: () => app.show(shift ? { kind: "board" } : { kind: "edit", id: "" }),
      KeyZ: () => {
        if (data.undo) run(app.mutate({ op: "undo" }));
      },
      KeyL: () => {
        if (shift) run(bridge.lock());
      },
      KeyD: () => {
        if (!app.current) return;
        if (data.boards.length) run(app.pin(app.selected, app.current.board ? "" : data.boards[0].id));
        else app.show({ kind: "board", ids: app.selected });
      },
      Comma: () => app.settings(),
    };
    const action = actions[code];
    if (action) {
      action();
      return true;
    }
  }
  if (!ctrl && !alt && ["Delete", "Backspace"].includes(key)) {
    run(app.remove());
    return true;
  }
  if (key === "F2" && app.current) {
    app.show({ kind: "rename", id: app.current.id });
    return true;
  }
  if (!ctrl && !alt && !e.metaKey && !dialog) {
    if (key === "/") {
      app.search("");
      return true;
    }
    // The collapsed search input normally owns focus so Windows IMEs can
    // compose without dropping the first character. Recover after a menu.
    if (key.length === 1 && node.id !== "search-text") {
      app.search(query.text + key);
      return true;
    }
  }
  return false;
}
export function useKeyboard() {
  useEffect(() => {
    let composing = false;
    const start = () => {
      composing = true;
    };
    const end = () => {
      composing = false;
    };
    // The native controller has consumed this chord. Use the same routing as
    // the DOM path, including modal, field and shortcut-recording guards.
    const unlisten = bridge.listen<Pick<KeyboardEventInit, "code" | "ctrlKey" | "altKey" | "shiftKey">>(
      "panel-shortcut",
      ({ payload }) => {
        if (composing || !app.get().visible || !document.hasFocus()) return;
        const target = document.activeElement ?? document.body;
        const key =
          payload.code === "Comma" ? "," : payload.code?.replace(/^(Key|Digit)/, "").toLowerCase();
        target.dispatchEvent(
          new KeyboardEvent("keydown", { ...payload, key, bubbles: true, cancelable: true }),
        );
      },
    );
    const down = (e: KeyboardEvent) => {
      if (handle(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (!pressed(e, app.prefs.quick)) app.numberKeys(false);
    };
    const release = () => {
      end();
      app.numberKeys(false);
    };
    window.addEventListener("compositionstart", start, true);
    window.addEventListener("compositionend", end, true);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => {
      void unlisten.then(
        (off) => off(),
        () => {},
      );
      window.removeEventListener("compositionstart", start, true);
      window.removeEventListener("compositionend", end, true);
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
    };
  }, []);
}
