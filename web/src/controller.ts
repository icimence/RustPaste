import { useSyncExternalStore } from "react";
import { toast } from "@/components/motion/animated-toast-stack";
import { bridge, isStack } from "./bridge";
import { slidePanel } from "./frame";
import { cue } from "./audio";
import { initialQuery, language, pick, resetSelection, sameTag, type Selection } from "./domain";
import type {
  Board,
  Change,
  Dialog,
  Entry,
  BackupAction,
  Prefs,
  Query,
  SettingsTab,
  Snapshot,
  Stack,
  StackChange,
  Tag,
} from "./types";

type View = {
  data: Snapshot | null;
  query: Query;
  ids: string[];
  cache: ReadonlyMap<string, Entry>;
  sel: Selection;
  dialog: Dialog | null;
  stack: Stack | null;
  numbers: boolean;
  revision: number;
  visible: boolean;
};
export function report(e: unknown) {
  const text = typeof e === "string" ? e : e instanceof Error ? e.message : "操作失败，请重试";
  cue("error");
  toast.error(text.slice(0, 260), { id: "error", duration: 4300 });
}
export function run(task: Promise<unknown>) {
  void task.catch(report);
}
const fresh: View = {
  data: null,
  query: initialQuery(),
  ids: [],
  cache: new Map(),
  sel: resetSelection([]),
  dialog: null,
  stack: null,
  numbers: false,
  revision: 0,
  visible: true,
};

class ClipboardController {
  private value: View = fresh;
  private subscribers = new Set<() => void>();
  private revision = 0;
  private requests = 0;
  private changingPrefs: Promise<void> = Promise.resolve();
  private writing = false;
  private uiReady = false;
  private requestFrame = 0;
  private ticket = 0;
  private motion = 0;
  get = () => this.value;
  subscribe = (notify: () => void) => {
    this.subscribers.add(notify);
    return () => {
      this.subscribers.delete(notify);
    };
  };
  private set(update: Partial<View>) {
    this.value = { ...this.value, ...update };
    for (const fn of this.subscribers) fn();
  }
  get prefs() {
    return this.value.data!.prefs;
  }
  get current() {
    return this.value.cache.get(this.value.ids[this.value.sel.index]);
  }
  get selected() {
    return this.value.ids.filter((id) => this.value.sel.selected.has(id));
  }
  get t() {
    return language(this.value.data?.prefs.lang === "en");
  }
  get board() {
    return this.value.query.search ? undefined : this.boardById(this.value.query.board);
  }
  boardById(id: string) {
    return this.value.data?.boards.find((b) => b.id === id);
  }
  get canView() {
    return !this.board?.locked || !!this.value.data?.unlocked;
  }
  private async load(query: Query, reset = false, focus?: string, data = this.value.data) {
    const seq = ++this.revision;
    if (!data || isStack) return;
    const locked = !query.search && data.boards.find((b) => b.id === query.board)?.locked && !data.unlocked;
    if (locked) this.set({ cache: new Map(), ids: [], sel: resetSelection([]), data, query });
    const page = locked || data.needsSetup ? { ids: [], items: [] } : await bridge.browse(query);
    if (seq !== this.revision) return;
    const sel = resetSelection(
      page.ids,
      reset ? undefined : { ids: this.value.ids, sel: this.value.sel },
      focus,
    );
    const cache = new Map(page.items.map((it) => [it.id, it]));
    this.set({ data, query, ids: page.ids, cache, sel, revision: seq });
    if (reset || focus) this.locate(sel.index, true);
  }
  async refresh(reset = false, focus?: string) {
    const ticket = ++this.requests;
    const data = await bridge.snapshot();
    if (ticket !== this.requests) return;
    if (isStack) {
      const stack = await bridge.stack();
      if (ticket === this.requests) this.set({ data, stack });
      return;
    }
    let q = reset ? initialQuery() : this.value.query;
    if (q.board && !data.boards.some((b) => b.id === q.board)) q = { ...q, board: "" };
    if (data.error) toast.warning(data.error, { id: "native-warning" });
    await this.load(q, reset, focus, data);
  }
  async fetch(ids: string[]) {
    const rev = this.revision;
    const requested = ids.filter((id) => !this.value.cache.has(id));
    if (!requested.length) return;
    const items = await bridge.cards(requested);
    if (rev !== this.revision) return;
    const cache = new Map(this.value.cache);
    for (const it of items) cache.set(it.id, it);
    if (cache.size > 144) {
      const stay = new Set(ids);
      stay.add(this.value.ids[this.value.sel.index]);
      for (const id of cache.keys()) if (!stay.has(id)) cache.delete(id);
    }
    this.set({ cache });
  }
  async start() {
    await Promise.all([
      bridge.listen<number>("opened", ({ payload }) => run(this.open(payload))),
      bridge.listen("closed", () => this.closed()),
      bridge.listen("stack-changed", () => {
        if (isStack) run(this.refresh());
      }),
      bridge.listen("changed", () => {
        if (this.value.visible && !isStack) run(this.refresh());
      }),
      bridge.listen("captured", () => {
        if (!isStack && this.value.data?.prefs.captureSound) cue("copy", 0.55);
      }),
      bridge.listen<string>("alert", (event) => {
        if (this.value.visible) report(event.payload);
      }),
      bridge.listen<string>("action", (event) => run(this.command(event.payload))),
    ]);
    await this.refresh(true);
  }
  async ready() {
    if (this.uiReady || isStack) return;
    this.uiReady = true;
    await bridge.ready();
    this.focus();
  }
  async open(ticket = 0) {
    this.ticket = ticket;
    const motion = ++this.motion;
    this.set({ visible: true, dialog: null, numbers: false });
    try {
      await this.refresh(true);
    } finally {
      if (ticket && this.motion === motion) run(slidePanel(ticket, true, () => motion === this.motion));
    }
    if (motion !== this.motion) return;
    if (!this.value.data?.needsSetup) {
      this.focus();
      cue("open", 0.62);
    }
  }
  closed() {
    this.ticket = 0;
    ++this.motion;
    ++this.requests;
    ++this.revision;
    toast.dismiss();
    this.set({
      visible: false,
      dialog: null,
      ids: [],
      cache: new Map(),
      sel: resetSelection([]),
      query: initialQuery(),
      numbers: false,
    });
  }
  async hide() {
    if (!this.value.visible) return;
    cue("close", 0.64);
    const motion = ++this.motion;
    try {
      if (this.ticket) await slidePanel(this.ticket, false, () => motion === this.motion);
    } finally {
      if (motion === this.motion) await bridge.hide();
    }
  }
  async command(cmd: string) {
    if (cmd === "locked") {
      this.set({ dialog: null, cache: new Map(), ids: [], sel: resetSelection([]) });
      if (this.value.visible) await this.refresh();
      return;
    }
    if (this.value.data?.needsSetup || isStack) return;
    if (cmd === "settings") this.settings();
    if (cmd === "new") this.show({ kind: "edit", id: "" });
    if (cmd === "stack") await this.queue({ op: "add", ids: this.selected });
    if (cmd === "pause") await this.pause(this.value.data?.recording ? -1 : 0);
  }
  focus(search = false) {
    cancelAnimationFrame(this.requestFrame);
    this.requestFrame = requestAnimationFrame(() => {
      if (this.value.dialog || !this.value.visible || this.value.data?.needsSetup) return;
      const node = document.getElementById(search || !this.value.query.search ? "search-text" : "rail");
      node?.focus({ preventScroll: true });
    });
  }
  locate(index: number, instant = false) {
    document.dispatchEvent(new CustomEvent("rustpaste:reveal", { detail: { index, instant } }));
  }
  pick(to: number, extend = false, toggle = false, scroll = true) {
    const s = pick(this.value.ids, this.value.sel, to, extend, toggle);
    const changed = s.index !== this.value.sel.index;
    const dialog =
      this.value.dialog?.kind === "quick" && s.index !== -1
        ? { kind: "quick" as const, id: this.value.ids[s.index] }
        : this.value.dialog;
    this.set({ sel: s, dialog });
    if (scroll) this.locate(s.index);
    if (changed) cue("tick", 0.58);
  }
  selectAll() {
    this.set({ sel: { ...this.value.sel, selected: new Set(this.value.ids) } });
    cue("check", 0.75);
  }
  numberKeys(on: boolean) {
    if (on !== this.value.numbers) this.set({ numbers: on });
  }
  async switchTo(board: string, focus?: string) {
    const q = { ...initialQuery(), board };
    this.set({ dialog: null, query: q });
    await this.load(q, true, focus);
    this.focus();
  }
  stepBoard(dir: number) {
    const ids = ["", ...this.value.data!.boards.map((b) => b.id)];
    const at = ids.indexOf(this.value.query.board);
    cue("navigate");
    return this.switchTo(ids[(at + dir + ids.length) % ids.length]);
  }
  jump() {
    const row = this.current;
    if (!row || this.value.sel.selected.size !== 1) return;
    const dest =
      row.board && (this.value.query.search || row.board !== this.value.query.board)
        ? row.board
        : row.history
          ? ""
          : row.board;
    cue("navigate");
    run(this.switchTo(dest, row.id));
  }
  search(text: string, tags = this.value.query.tags) {
    const query = { ...this.value.query, search: true, text, tags };
    if (!this.value.query.search) cue("expand", 0.55);
    this.set({ query });
    run(this.load(query, true));
    this.focus(true);
  }
  toggleTag(tag: Tag) {
    const { tags, text } = this.value.query;
    const next = tags.some((x) => sameTag(x, tag)) ? tags.filter((x) => !sameTag(x, tag)) : [...tags, tag];
    this.search(tag.label.toLowerCase().startsWith(text.trim().toLowerCase()) ? "" : text, next);
    cue("snap", 0.66);
  }
  endSearch() {
    cue("collapse", 0.7);
    run(this.switchTo(this.value.query.board));
  }
  show(dialog: Dialog) {
    const previous = this.value.dialog;
    this.set({ dialog, numbers: false });
    if (dialog.kind === "quick") cue("reveal", 0.66);
    else if (dialog.kind !== "settings" || previous?.kind !== "settings") cue("open", 0.65);
  }
  close() {
    this.set({ dialog: null });
    this.focus();
    cue("dismiss", 0.58);
  }
  settings(tab: SettingsTab = "general") {
    this.show({ kind: "settings", tab });
  }
  async mutate(action: Change, reset = false) {
    const result = await bridge.change(action);
    if (action.op === "pin") cue("dock");
    else if (action.op === "remove") cue("delete");
    else if (action.op === "erase" || action.op === "deleteBoard") cue("trash");
    else if (action.op === "undo") cue("swipe");
    else if (action.op === "reorderBoards") cue("drop");
    else cue("check");
    await this.refresh(reset, result.focus || undefined);
    return result;
  }
  async makeBoard(title: string, color: string, id = "", ids: string[] = []) {
    const result = await this.mutate({ op: "board", title, color, board: id });
    if (result.board) {
      if (ids.length) await this.pin(ids, result.board);
      await this.switchTo(result.board);
    }
    this.close();
  }
  async pin(ids: string[], board: string, before = "") {
    if (!ids.length) return;
    const target = this.boardById(board);
    const perform = async (keep: boolean) => {
      await this.mutate({ op: "pin", board, ids, before, keep });
      if (target && target.id !== this.value.query.board)
        toast.success(this.t("已固定到“" + target.title + "”", "Pinned to " + target.title));
      this.focus();
    };
    if (target?.locked && target.id !== this.value.query.board) {
      if (!this.value.data?.unlocked && !(await this.verify(board))) return;
      this.show({
        kind: "prompt",
        label: this.t("加入锁定的收藏板", "Pin to a locked board"),
        body: this.t(
          "移动后只能在锁定板内查看，复制则保留原始记录。",
          "Move hides the original from history. Copy leaves the original in place.",
        ),
        accept: this.t("移动", "Move"),
        extra: this.t("复制", "Copy"),
        run: perform,
      });
    } else await perform(false);
  }
  async save(id: string, text: string, html: string) {
    const result = await this.mutate({
      op: "save",
      id,
      text,
      html,
      board: this.value.query.search ? "" : this.value.query.board,
    });
    this.close();
    if (result.focus && !this.value.ids.includes(result.focus)) await this.switchTo("", result.focus);
  }
  async remove(ids = this.selected) {
    if (!ids.length) return;
    const board = this.value.query.search ? "" : this.value.query.board;
    const perform = async () => {
      await this.mutate({ op: "remove", ids, board });
      this.focus();
    };
    if (ids.length > 1) {
      this.show({
        kind: "prompt",
        label: this.t("删除所选的 " + ids.length + " 条记录？", "Delete " + ids.length + " items?"),
        body: this.t("删除后可以按 Ctrl + Z 撤销。", "Use Ctrl + Z to undo."),
        accept: this.t("删除", "Delete"),
        danger: true,
        run: perform,
      });
    } else await perform();
  }
  erase() {
    this.show({
      kind: "prompt",
      label: this.t("清空历史记录？", "Erase clipboard history?"),
      body: this.t(
        "收藏板和固定内容将保留。清空后无法撤销，系统剪贴板保持不变。",
        "Pinned content will remain. This cannot be undone. The system clipboard will not change.",
      ),
      accept: this.t("清空历史", "Erase History"),
      danger: true,
      run: async () => {
        await this.mutate({ op: "erase" });
      },
    });
  }
  deleteBoard(board: Board) {
    this.show({
      kind: "prompt",
      label: this.t("删除“" + board.title + "”？", "Delete “" + board.title + "”?"),
      body: this.t(
        "仅在此板内的内容也会被删除。无法撤销。",
        "Items kept only on this pinboard will be deleted too. This cannot be undone.",
      ),
      accept: this.t("删除", "Delete"),
      danger: true,
      run: async () => {
        if (board.locked && !this.value.data?.unlocked && !(await this.verify(board.id))) return;
        await this.mutate({ op: "deleteBoard", board: board.id });
      },
    });
  }
  async choose(paste = true, plain = false, asFile = false, ids = this.selected) {
    if (!ids.length || this.writing) return;
    this.writing = true;
    try {
      const result = await bridge.choose(ids, paste, plain, asFile);
      if (result === "copied") {
        cue("copy");
        toast.success(this.t("已复制", "Copied"), { id: "copy", duration: 1300 });
      }
      if (result === "sent") cue("snap");
      if (result === "manual")
        toast.info(this.t("已复制，请在原应用按 Ctrl + V", "Copied. Press Ctrl + V in the original app."));
      if (result === "changed")
        toast.warning(this.t("剪贴板已变更，取消粘贴", "Clipboard changed. Paste cancelled."));
    } finally {
      this.writing = false;
    }
  }
  async openItem(item?: Entry) {
    if (!item || !["link", "file"].includes(item.kind)) return;
    if (item.kind === "file" && (!item.localFile || item.count !== 1)) {
      toast.info(this.t("请选择单个本地文件", "Choose a single file from this device"));
      return;
    }
    this.show({
      kind: "prompt",
      label: this.t("用默认应用打开？", "Open with the default app?"),
      body: item.text,
      accept: this.t("打开", "Open"),
      run: () => bridge.open(item.id),
    });
  }
  async verify(id: string, locked: boolean | null = null) {
    const result = await bridge.verify(id, locked);
    if (result) {
      cue(locked ? "lock" : "unlock");
      await this.refresh();
    }
    return result;
  }
  toggleLock(board: Board) {
    this.show({
      kind: "prompt",
      label: board.locked ? this.t("移除锁定？", "Remove lock?") : this.t("锁定收藏板？", "Lock pinboard?"),
      body: board.locked
        ? this.t("板内内容会重新出现在历史和搜索中。", "The contents will reappear in history and search.")
        : this.t(
            "内容会从历史和搜索隐藏。用 Windows Hello 解锁后可查看。离开三分钟、锁屏或睡眠会重新锁定。",
            "Content will be hidden from history and search. Unlock with Windows Hello. Locks again after three minutes away, screen lock or sleep.",
          ),
      accept: this.t("继续", "Continue"),
      run: async () => {
        await this.verify(board.id, !board.locked);
      },
    });
  }
  async pause(minutes: number) {
    await bridge.pause(minutes);
    await this.refresh();
    cue("switch");
    toast(
      this.value.data?.recording
        ? this.t("已继续记录", "Recording resumed")
        : this.t("已暂停记录", "Recording paused"),
      { id: "pause" },
    );
  }
  configure(partial: Partial<Prefs>, record?: boolean) {
    const work = async () => {
      await bridge.preferences({ ...this.prefs, ...partial }, record !== undefined, record);
      await this.refresh(record !== undefined);
      if (record !== undefined) {
        this.focus();
        cue("success");
      }
    };
    const task = this.changingPrefs.then(work);
    this.changingPrefs = task.catch(() => {});
    return task;
  }
  async backup(action: BackupAction) {
    const count = await bridge.backup(action);
    if (count !== null) {
      await this.refresh();
      cue("success");
      toast.success(
        action.op === "backup"
          ? this.t("已备份 " + count + " 条记录", "Backed up " + count + " items")
          : this.t("已恢复 " + count + " 条记录", "Restored " + count + " items"),
      );
    }
    return count;
  }
  async queue(action: StackChange) {
    await bridge.editStack(action);
    if (action.op === "remove") cue("delete");
    else if (action.op === "move" || action.op === "order") cue("drop");
    else if (action.op === "close") cue("close");
    else cue("snap");
  }
}
export const app = new ClipboardController();
export const useModel = () => useSyncExternalStore(app.subscribe, app.get);
