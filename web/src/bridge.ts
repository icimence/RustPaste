import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  Change,
  Entry,
  BackupAction,
  Page,
  Prefs,
  Query,
  Rect,
  Snapshot,
  Stack,
  StackChange,
} from "./types";

declare global {
  interface Window {
    RUSTPASTE_STACK?: boolean;
  }
}

export const isStack = Boolean(window.RUSTPASTE_STACK);
export const bridge = {
  listen,
  ready: () => invoke<void>("ready"),
  present: (ticket: number, fraction: number) => invoke<boolean>("present", { ticket, fraction }),
  failure: () => invoke<void>("startup_error"),
  snapshot: () => invoke<Snapshot>("snapshot"),
  browse: (q: Query) => invoke<Page>("browse", { q }),
  cards: (ids: string[]) => invoke<Entry[]>("cards", { ids }),
  detail: (id: string) => invoke<Entry>("detail", { id }),
  readLink: (id: string) =>
    invoke<{ title: string; host: string; paragraphs: string[] }>("read_link", { id }),
  scrollPage: (token: string, delta: number) =>
    invoke<void>("scroll_web_page", { token, delta: Math.round(delta) }),
  fileView: (id: string, page: number) =>
    invoke<{ pages: number; text: string; image: string; truncated: boolean } | null>("file_view", {
      id,
      page,
    }),
  picture: (id: string, full = false) => invoke<ArrayBuffer>("picture", { id, full }),
  change: (action: Change) => invoke<{ focus: string; board: string }>("change", { action }),
  choose: (ids: string[], paste: boolean, plain: boolean, asFile: boolean) =>
    invoke<"sent" | "copied" | "manual" | "changed">("choose", { ids, paste, plain, asFile }),
  frame: (rects: Rect[], web?: { id: string; token: string; bounds: Rect }) =>
    invoke<boolean>("frame", {
      rects,
      viewport: { width: innerWidth, height: innerHeight },
      web: web ?? null,
    }),
  hide: () => invoke<void>("hide"),
  quit: () => invoke<void>("quit"),
  preferences: (prefs: Prefs, start = false, record = false) =>
    invoke<void>("preferences", { prefs, start, record }),
  pause: (minutes: number) => invoke<void>("pause", { minutes }),
  recognize: (id: string) => invoke<string>("recognize", { id }),
  verify: (board: string, locked: boolean | null = null) => invoke<boolean>("verify", { board, locked }),
  lock: () => invoke<void>("lock_all"),
  pickApp: () => invoke<string | null>("pick_app"),
  save: (id: string) => invoke<boolean>("save_item", { id }),
  open: (id: string) => invoke<void>("open_item", { id }),
  drag: (ids: string[]) => invoke<boolean>("drag_files", { ids }),
  backup: (action: BackupAction) => invoke<number | null>("backup_action", { action }),
  stack: () => invoke<Stack>("stack_snapshot"),
  stackImage: (bytes: ArrayBuffer) => invoke<void>("stack_image", bytes),
  editStack: (action: StackChange) => invoke<void>("stack_action", { action }),
  moveStack: () => invoke<void>("move_stack"),
};
