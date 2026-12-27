import { expect, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import type { Snapshot, Entry, Board, Query, Stack, Change, Prefs, StackChange } from "../../web/src/types";

type Mode = "fresh" | "empty" | "library" | "stress" | "stack";
type Options = { mode?: Mode; lang?: "zh" | "en"; dark?: boolean; motion?: boolean };
export async function load(
  page: Page,
  { mode = "library", lang = "zh", dark = false, motion = false }: Options = {},
) {
  const fatal: string[] = [];
  page.on("pageerror", (error) => fatal.push(String(error)));
  await page.emulateMedia({
    reducedMotion: motion ? "no-preference" : "reduce",
    colorScheme: dark ? "dark" : "light",
  });
  const root = resolve("ui-dist");
  if (!existsSync(resolve(root, "index.html")))
    throw Error("Build the client with bun run build:web first.");
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "rustpaste.test") return route.abort();
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    if (!/^(index\.html|assets\/[\w.-]+)$/.test(file)) return route.abort();
    return route.fulfill({ path: resolve(root, file) });
  });
  await page.addInitScript(
    ({ mode, lang }) => {
      const isEmpty = mode === "fresh" || mode === "empty";
      const globals = window as unknown as Record<string, any>;
      globals.RUSTPASTE_STACK = mode === "stack";
      const appPrefs: Prefs = {
        lang,
        theme: "system",
        keep: 30,
        size: 0,
        direct: true,
        plain: false,
        screen: true,
        previews: false,
        webQuickLook: true,
        ocr: true,
        confidential: true,
        transient: true,
        ignored: ["1password.exe", "bitwarden.exe", "keepassxc.exe"],
        shortcut: "Ctrl+Alt+V",
        stackKey: "Ctrl+Alt+C",
        prevBoard: "Ctrl+ArrowLeft",
        nextBoard: "Ctrl+ArrowRight",
        quick: "Ctrl",
        plainKey: "Shift",
        startup: false,
        device: "PC",
        sound: true,
        volume: 26,
        captureSound: false,
        updates: "auto",
      };
      const board = (id: string, title: string, color: string): Board => ({
        id,
        title,
        color,
        locked: false,
      });
      const boards = isEmpty
        ? []
        : [
            board("project", "设计参考", "#ff383c"),
            board("notes", "重要笔记", "#f6b500"),
            board("code", "代码片段", "#0c86ff"),
          ];
      const data: Snapshot = {
        needsSetup: mode === "fresh",
        prefs: appPrefs,
        recording: mode !== "fresh",
        pausedUntil: 0,
        total: 0,
        boards,
        devices: ["PC"],
        apps: {
          browser: { label: "Browser", color: "#0088ff", icon: "" },
          photos: { label: "Photos", color: "#fa4147", icon: "" },
          editor: { label: "Studio", color: "#30b55d", icon: "" },
          notes: { label: "Notes", color: "#f3b505", icon: "" },
          rp: { label: "RustPaste", color: "#595dd9", icon: "rustpaste" },
        },
        unlocked: false,
        acrylic: true,
        roundedGlass: true,
        undo: false,
        target: "Notepad",
        listener: true,
        shortcut: true,
        stackShortcut: true,
        version: "1.0.3",
        error: "",
      };
      let rows: Entry[] = [];
      let counter = 0;
      const add = (text: string, app = "rp", opts: Partial<Entry> = {}) => {
        const id = String(++counter);
        const item: Entry = {
          id,
          app,
          text,
          time: Date.now() - (counter - 1) * 180000,
          modified: counter,
          device: "PC",
          kind: "text",
          history: true,
          board: "",
          title: "",
          html: "",
          ocr: "",
          caption: "",
          hasImage: false,
          count: Array.from(text).length,
          width: 0,
          height: 0,
          folder: false,
          localFile: true,
          truncated: false,
          ...opts,
        };
        rows.push(item);
        return item;
      };
      if (!isEmpty) {
        add("https://example.org/design", "browser", {
          kind: "link",
          caption: "Design",
          hasImage: true,
          board: "project",
        });
        add("会议安排\n\n周五下午三点，一号会议室。请带上新版界面和测试结果。", "notes", {
          board: "notes",
        });
        add("", "photos", { kind: "image", hasImage: true, width: 1600, height: 900, ocr: "Blue sky" });
        add("#FF754F", "editor", { kind: "color" });
        add('fn main() {\n   let text = "你好";\n   println!("{text}");\n}', "rp", { board: "code" });
        add("https://example.org/work", "browser", { kind: "link", caption: "Portfolio" });
        add("Document.pdf", "browser", { kind: "file", count: 1 });
        add("Test rich content", "notes", {
          html: '<b>Test rich content</b><img src=x onerror="window.bad=true"><script>window.bad=true</script>',
        });
        add("Last", "rp");
        if (mode === "stress") for (let i = 0; i < 10000; i++) add("stress " + i, "rp");
      }
      const row = (id: string) => rows.find((r) => r.id === id)!;
      const stack: Stack = {
        active: mode === "stack",
        plain: false,
        reverse: false,
        items: rows.slice(0, 4).map((r, i) => ({ ...r, key: "s" + i })),
        undo: false,
        hotkey: true,
      };
      const callbacks = new Map<number, Function>();
      const listeners = new Map<string, Set<number>>();
      const emit = (event: string, payload: unknown = null) => {
        for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, payload });
      };
      let call = 0;
      const log: { name: string; args: any }[] = [];
      globals.testHost = { emit, log, stack, rows, data, sounds: 0, playback: 0, frames: [] };
      const create = AudioContext.prototype.createOscillator;
      AudioContext.prototype.createOscillator = function () {
        globals.testHost.sounds++;
        return create.call(this);
      };
      const source = AudioContext.prototype.createBufferSource;
      AudioContext.prototype.createBufferSource = function () {
        globals.testHost.playback++;
        return source.call(this);
      };
      let undo: Entry[][] = [];
      const stackUndo: Stack[] = [];
      globals.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener: (event: string, eventId: number) => {
          listeners.get(event)?.delete(eventId);
          callbacks.delete(eventId);
        },
      };
      globals.__TAURI_INTERNALS__ = {
        transformCallback: (fn: Function) => {
          const id = ++call;
          callbacks.set(id, fn);
          return id;
        },
        invoke: async (name: string, args: any = {}) => {
          if (name === "plugin:event|unlisten") return;
          if (name === "plugin:event|listen") {
            if (!listeners.has(args.event)) listeners.set(args.event, new Set());
            listeners.get(args.event)!.add(args.handler);
            return args.handler;
          }
          if (name === "frame") {
            globals.testHost.frames = args.rects;
            globals.testHost.web = args.web;
            return true;
          }
          log.push({ name, args });
          if (name === "present") return true;
          if (name === "scroll_web_page") return;
          if (name === "backup_action") return 3;
          if (name === "update_status")
            return { phase: "idle", version: "", checkedAt: 0, progress: 0, portable: false };
          if (name === "update_action") return;
          if (name === "ready" || name === "startup_error" || name === "move_stack") return;
          if (name === "hide") {
            emit("closed");
            return;
          }
          if (name === "snapshot")
            return structuredClone({
              ...data,
              total: rows.filter((r) => r.history).length,
              undo: !!undo.length,
            });
          if (name === "browse") {
            const q: Query = args.q;
            const items = rows.filter((r) => {
              if (!q.search) return q.board ? r.board === q.board : r.history;
              if (
                ![r.text, r.title, r.caption, r.ocr].join(" ").toLowerCase().includes(q.text.toLowerCase())
              )
                return false;
              return q.tags.every((t) =>
                t.type === "type"
                  ? t.value === r.kind
                  : t.type === "date"
                    ? r.time >= t.after! && r.time < t.before!
                    : r[t.type] === t.value,
              );
            });
            return structuredClone({ ids: items.map((r) => r.id), items: items.slice(0, 24) });
          }
          if (name === "cards") return structuredClone(args.ids.map(row));
          if (name === "recognize") return row(args.id).ocr;
          if (name === "save_item") return true;
          if (name === "lock_all") {
            data.unlocked = false;
            emit("action", "locked");
            return;
          }
          if (name === "verify") return false;
          if (name === "detail") return structuredClone(row(args.id));
          if (name === "read_link")
            return { title: "Article title", host: "example.org", paragraphs: ["Read this safely."] };
          if (name === "file_view") {
            const c = document.createElement("canvas");
            c.width = 160;
            c.height = 230;
            const ctx = c.getContext("2d")!;
            ctx.fillStyle = "white";
            ctx.fillRect(0, 0, 160, 230);
            ctx.fillStyle = "black";
            ctx.fillText(String(args.page + 1), 60, 100);
            return { image: c.toDataURL(), pages: 2, text: "", truncated: false };
          }
          if (name === "picture") {
            const c = document.createElement("canvas");
            c.width = 480;
            c.height = 278;
            const g = c.getContext("2d")!;
            const gradient = g.createLinearGradient(0, 0, 480, 280);
            gradient.addColorStop(0, "#9fcbff");
            gradient.addColorStop(0.62, "#fff7e6");
            gradient.addColorStop(1, "#feac71");
            g.fillStyle = gradient;
            g.fillRect(0, 0, 480, 278);
            g.fillStyle = "#1978ce";
            g.beginPath();
            g.arc(80, 290, 181, 0, Math.PI * 2);
            g.fill();
            return new Promise((resolve) => c.toBlob((blob) => resolve(blob!.arrayBuffer()), "image/png"));
          }
          if (name === "preferences") {
            data.prefs = args.prefs;
            if (args.start) {
              data.needsSetup = false;
              data.recording = !!args.record;
            }
            return;
          }
          if (name === "pause") {
            data.recording = args.minutes === 0;
            emit("changed");
            return;
          }
          if (name === "choose") return args.paste ? "sent" : "copied";
          if (name === "stack_snapshot") return structuredClone(stack);
          if (name === "stack_action") {
            const a: StackChange = args.action;
            if (["remove", "paste", "order", "reverse", "add"].includes(a.op))
              stackUndo.push(structuredClone(stack));
            if (a.op === "undo" && stackUndo.length) {
              const prior = stackUndo.pop()!;
              stack.items = prior.items;
              stack.reverse = prior.reverse;
            }
            if (a.op === "plain") stack.plain = !stack.plain;
            if (a.op === "add" && a.text) {
              const entry = { ...add(a.text), key: "s" + counter };
              if (stack.reverse) stack.items.push(entry);
              else stack.items.unshift(entry);
            }
            if (a.op === "remove" || a.op === "paste")
              stack.items = stack.items.filter((r) => r.key !== a.key);
            if (a.op === "reverse") {
              stack.items.reverse();
              stack.reverse = !stack.reverse;
            }
            if (a.op === "close" || a.op === "all" || !stack.items.length) stack.active = false;
            if (a.op === "order") stack.items.sort((x, y) => a.ids!.indexOf(x.key) - a.ids!.indexOf(y.key));
            stack.undo = stackUndo.length > 0;
            emit("stack-changed");
            return;
          }
          if (name === "change") {
            const a: Change = args.action;
            let focus = "",
              boardId = "";
            if (a.op === "undo") rows = undo.pop() || rows;
            else {
              undo.push(structuredClone(rows));
              if (a.op === "board") {
                if (!a.board) {
                  boardId = "b" + ++counter;
                  boards.push(board(boardId, a.title, a.color));
                } else
                  Object.assign(
                    boards.find((b) => b.id === a.board)!,
                    { title: a.title, color: a.color },
                  );
              }
              if (a.op === "save") {
                const entry = a.id ? row(a.id) : add(a.text, "rp", { history: !a.board, board: a.board });
                entry.text = a.text;
                entry.html = a.html;
                focus = entry.id;
              }
              if (a.op === "remove")
                for (const id of a.ids) {
                  const i = row(id);
                  if (a.board) i.board = "";
                  else i.history = false;
                }
              if (a.op === "pin") for (const id of a.ids) row(id).board = a.board;
              if (a.op === "reorderBoards")
                boards.sort((x, y) => a.ids.indexOf(x.id) - a.ids.indexOf(y.id));
              if (a.op === "rename") row(a.id).title = a.title;
              if (a.op === "rotate") {
                const r = row(a.id);
                [r.width, r.height] = [r.height, r.width];
                r.modified++;
              }
              if (a.op === "erase")
                rows = rows.filter((r) => r.board).map((r) => ({ ...r, history: false }));
            }
            return { focus, board: boardId };
          }
          throw Error("unexpected test command " + name);
        },
      };
    },
    { mode, lang },
  );
  await page.goto("http://rustpaste.test/");
  await page.addStyleTag({
    content:
      "body{background:linear-gradient(125deg,#fba24a,#ffbd4f 37%,#ed6f21 37.3%,#ffce7c)}.acrylic .glass-base{backdrop-filter:blur(35px) saturate(145%)}",
  });
  await expect(
    page.locator(mode === "stack" ? "#stack" : mode === "fresh" ? '[role="dialog"]' : "#deck"),
  ).toBeVisible();
  return fatal;
}
export async function calls(page: Page, cmd: string) {
  return page.evaluate(
    (name) => (window as any).testHost.log.filter((c: any) => c.name === name).map((c: any) => c.args),
    cmd,
  );
}
