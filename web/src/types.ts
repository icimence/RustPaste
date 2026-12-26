export type Kind = "text" | "image" | "link" | "color" | "file";
export type Modifier = "Ctrl" | "Shift" | "Alt";
export type Theme = "system" | "dark" | "light";
export type Language = "zh" | "en";
export type Translate = (zh: string, en: string) => string;
export type Entry = {
  id: string;
  time: number;
  modified: number;
  app: string;
  device: string;
  board: string;
  history: boolean;
  kind: Kind;
  text: string;
  html: string;
  title: string;
  caption: string;
  ocr: string;
  count: number;
  width: number;
  height: number;
  folder: boolean;
  localFile: boolean;
  hasImage: boolean;
  truncated: boolean;
};

export type Source = { label: string; icon: string; color: string };
export type Board = { id: string; title: string; color: string; locked: boolean; shared: boolean };
export type Connection = {
  id: string;
  path: string;
  board: string;
  owner: boolean;
  writable: boolean;
  lastSync: number;
};
export type Prefs = {
  lang: Language;
  theme: Theme;
  keep: number;
  size: number;
  direct: boolean;
  plain: boolean;
  screen: boolean;
  previews: boolean;
  webQuickLook: boolean;
  ocr: boolean;
  confidential: boolean;
  transient: boolean;
  ignored: string[];
  shortcut: string;
  stackKey: string;
  nextBoard: string;
  prevBoard: string;
  quick: Modifier;
  plainKey: Modifier;
  startup: boolean;
  device: string;
  sound: boolean;
  volume: number;
  captureSound: boolean;
  updates: "auto" | "notify" | "manual";
};
export type Snapshot = {
  needsSetup: boolean;
  prefs: Prefs;
  recording: boolean;
  pausedUntil: number;
  total: number;
  apps: Record<string, Source>;
  boards: Board[];
  devices: string[];
  connections: Connection[];
  undo: boolean;
  target: string;
  listener: boolean;
  shortcut: boolean;
  stackShortcut: boolean;
  unlocked: boolean;
  acrylic: boolean;
  error: string;
  version: string;
};
export type Tag = {
  type: "type" | "app" | "device" | "board" | "date";
  value: string;
  label: string;
  after?: number;
  before?: number;
};
export type Query = { board: string; search: boolean; tags: Tag[]; text: string };
export type Page = { ids: string[]; items: Entry[] };
export type Change =
  | { op: "undo" | "erase" }
  | { op: "save"; id: string; text: string; html: string; board: string }
  | { op: "rename"; id: string; title: string }
  | { op: "rotate"; id: string }
  | { op: "pin"; ids: string[]; board: string; before?: string; keep?: boolean }
  | { op: "remove"; ids: string[]; board: string }
  | { op: "board"; board: string; title: string; color: string }
  | { op: "deleteBoard"; board: string }
  | { op: "reorderBoards"; ids: string[] };
export type StackItem = Entry & { key: string };
export type Stack = {
  active: boolean;
  items: StackItem[];
  reverse: boolean;
  plain: boolean;
  undo: boolean;
  hotkey: boolean;
};
export type StackChange = {
  op: "close" | "add" | "remove" | "move" | "order" | "reverse" | "plain" | "undo" | "paste" | "all";
  key?: string;
  ids?: string[];
  before?: string;
  text?: string;
};
export type SettingsTab = "general" | "privacy" | "keys" | "audio" | "sync" | "about";
export type VaultOp = "create" | "join" | "joinShared" | "backup" | "restore";
export type FileAction = {
  op: VaultOp | "disconnect" | "sync";
  id?: string;
  board?: string;
  password?: string;
  editable?: boolean;
};
export type Rect = { x: number; y: number; width: number; height: number; radius: number };
export type Dialog =
  | { kind: "settings"; tab: SettingsTab }
  | {
      kind: "prompt";
      label: string;
      body: string;
      accept: string;
      danger?: boolean;
      extra?: string;
      run: (extra: boolean) => Promise<void>;
    }
  | { kind: "transfer"; operation: VaultOp; board?: Board }
  | { kind: "dates" }
  | { kind: "board"; id?: string; ids?: string[] }
  | { kind: "quick" | "edit" | "rename"; id: string };
