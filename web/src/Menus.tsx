import { useEffect, useState, type ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/motion/dropdown-menu";
import {
  ArrowUpRight,
  ClipboardPaste,
  Clipboard,
  Copy,
  Eye,
  FileDown,
  FileImage,
  History,
  Import,
  Keyboard,
  Layers,
  ListFilter,
  LockKeyhole,
  MoreHorizontal,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Power,
  Settings,
  Share2,
  SquarePen,
  Text,
  Trash2,
  Undo2,
  UnlockKeyhole,
  ScanText,
  Type,
  Calendar,
  Monitor,
  LayoutGrid,
  Check,
  PauseCircle,
  RotateCw,
  Volume2,
  VolumeOff,
  type LucideIcon,
} from "lucide-react";
import { toast } from "@/components/motion/animated-toast-stack";
import { app, run, useModel } from "./controller";
import { useUpdateHint } from "./updates";
import { bridge } from "./bridge";
import { BoardMark, Button, Colors, IconButton, TagIcon } from "./Kit";
import { isPlain, keyLabel, options, sameTag } from "./domain";
import { cue } from "./audio";
import type { Board, Entry, Tag } from "./types";

type Task = () => unknown;
type ActionProps = {
  icon?: LucideIcon;
  label: ReactNode;
  hotkey?: string;
  action: Task;
  danger?: boolean;
  mark?: ReactNode;
  disabled?: boolean;
  checked?: boolean;
};
export function Action({
  icon: Icon,
  label,
  hotkey,
  action,
  danger,
  disabled,
  mark,
  checked,
}: ActionProps) {
  return (
    <DropdownMenuItem
      className="menu-option"
      disabled={disabled}
      tone={danger ? "destructive" : "default"}
      onSelect={() => {
        run(Promise.resolve().then(action));
      }}
    >
      {mark ?? (Icon ? <Icon size={16} /> : null)}
      <span className="menu-copy">{label}</span>
      {checked && <Check size={15} />}
      {hotkey && <DropdownMenuShortcut className="key-hint">{hotkey}</DropdownMenuShortcut>}
    </DropdownMenuItem>
  );
}
export const Separator = () => <DropdownMenuSeparator className="menu-divider" />;
function Submenu({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: string;
  children: ReactNode;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="menu-option">
        <Icon size={16} />
        <span className="menu-copy">{label}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="popup-menu">{children}</DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
function PinOptions({ ids, item }: { ids: string[]; item: Entry }) {
  const { data } = useModel();
  const t = app.t;
  return (
    <>
      {data?.boards.map((b) => (
        <Action
          key={b.id}
          mark={<BoardMark board={b} />}
          label={b.title}
          checked={ids.length === 1 && b.id === item.board}
          action={() => app.pin(ids, b.id)}
        />
      ))}
      {!!data?.boards.length && <Separator />}
      {!app.board && item.board && (
        <Action icon={PinOff} label={t("取消固定", "Unpin")} action={() => app.pin(ids, "")} />
      )}
      <Action
        icon={Plus}
        label={t("新建收藏板", "Create Pinboard")}
        action={() => app.show({ kind: "board", ids })}
      />
    </>
  );
}
function Items({ id }: { id: string }) {
  const { data, cache, query } = useModel();
  const item = cache.get(id),
    ids = app.selected;
  if (!data || !item) return null;
  const one = ids.length === 1,
    t = app.t;
  const board = app.boardById(item.board);
  const showBoard = one && !!board && (query.search || query.board !== item.board);
  const showHistory = one && item.history && (query.search || !!query.board);
  const direct = data.target && data.prefs.direct;
  const open =
    one && (item.kind === "link" || (item.kind === "file" && item.localFile && item.count === 1));
  const readOnly = !!board && data.connections.some((c) => c.board === board.id && !c.writable && !c.owner);
  return (
    <>
      {showBoard && (
        <Action
          icon={History}
          label={t("在“" + board.title + "”中显示", "Show in " + board.title)}
          action={() => app.switchTo(board.id, id)}
          hotkey="Ctrl G"
        />
      )}
      {showHistory && (
        <Action
          icon={History}
          label={t("在剪贴板中显示", "Show in Clipboard")}
          action={() => app.switchTo("", id)}
          hotkey={showBoard ? "" : "Ctrl G"}
        />
      )}
      {open && (
        <Action
          icon={ArrowUpRight}
          label={t("打开", "Open")}
          action={() => app.openItem(item)}
          hotkey="Ctrl O"
        />
      )}
      {(open || showBoard || showHistory) && <Separator />}
      <Action
        icon={ClipboardPaste}
        label={direct ? t("粘贴至 ", "Paste to ") + data.target : t("复制到剪贴板", "Copy to Clipboard")}
        action={() => app.choose(true)}
        hotkey="↵"
      />
      {(isPlain(item) || !one) && (
        <Action
          icon={Text}
          label={
            direct ? t("以纯文本粘贴", "Paste as Plain Text") : t("复制为纯文本", "Copy as Plain Text")
          }
          action={() => app.choose(true, true)}
          hotkey={data.prefs.plainKey + " ↵"}
        />
      )}
      {one && item.kind === "image" && !board?.locked && (
        <Action
          icon={FileImage}
          label={t("作为文件粘贴", "Paste as File")}
          action={() => app.choose(true, false, true)}
        />
      )}
      {direct && (
        <Action icon={Copy} label={t("复制", "Copy")} action={() => app.choose(false)} hotkey="Ctrl C" />
      )}
      {!board?.locked && (
        <Action
          icon={Layers}
          label={t("创建粘贴栈", "Create Stack")}
          action={() => app.queue({ op: "add", ids })}
          hotkey={keyLabel(data.prefs.stackKey)}
        />
      )}
      <Separator />
      {one && item.kind !== "file" && (
        <Action
          icon={Pencil}
          label={t("编辑", "Edit")}
          action={() => app.show({ kind: "edit", id })}
          hotkey="Ctrl E"
          disabled={readOnly}
        />
      )}
      {one && (
        <Action
          icon={SquarePen}
          label={t("重命名", "Rename")}
          action={() => app.show({ kind: "rename", id })}
          hotkey="Ctrl R"
          disabled={readOnly}
        />
      )}
      <Action
        icon={Trash2}
        label={t("删除", "Delete")}
        action={() => app.remove(ids)}
        hotkey="Del"
        disabled={readOnly && !!app.board}
      />
      <Separator />
      {!readOnly && (
        <Submenu label={t("固定到", "Pin")} icon={Pin}>
          <PinOptions ids={ids} item={item} />
        </Submenu>
      )}
      {one && (
        <Action
          icon={Eye}
          label={t("快速查看", "Quick Look")}
          action={() => app.show({ kind: "quick", id })}
          hotkey={t("空格", "Space")}
        />
      )}
      {one && item.kind === "image" && (
        <Action
          icon={RotateCw}
          label={t("向右旋转", "Rotate Right")}
          action={() => app.mutate({ op: "rotate", id })}
          disabled={readOnly}
        />
      )}
      {one && !board?.locked && (
        <Submenu label={t("分享", "Share")} icon={Share2}>
          <Action icon={Copy} label={t("复制", "Copy")} action={() => app.choose(false)} />
          <Action
            icon={FileDown}
            label={t("存储到文件…", "Save to File…")}
            action={async () => {
              if (await bridge.save(id)) toast.success(t("已保存", "Saved"));
            }}
          />
          {["file", "image"].includes(item.kind) && (
            <Action
              icon={Import}
              label={t("按住 Alt 拖出文件", "Alt-drag as a file")}
              action={() => toast(t("按住 Alt 并向外拖动卡片", "Hold Alt and drag the card out"))}
            />
          )}
        </Submenu>
      )}
    </>
  );
}
function BoardActions({ board }: { board?: Board }) {
  const { data } = useModel();
  const t = app.t;
  if (!board)
    return (
      <Action
        icon={Trash2}
        danger
        label={t("清空历史记录…", "Erase History…")}
        action={() => app.erase()}
      />
    );
  return (
    <>
      <Action
        icon={SquarePen}
        label={t("重命名", "Rename")}
        action={() => app.show({ kind: "board", id: board.id })}
      />
      {!board.locked && (
        <Action
          icon={Share2}
          label={board.shared ? t("管理共享…", "Manage Sharing…") : t("共享收藏板…", "Share Pinboard…")}
          action={() =>
            board.shared ? app.settings("sync") : app.show({ kind: "transfer", operation: "create", board })
          }
        />
      )}
      {!board.shared && (
        <Action
          icon={board.locked ? UnlockKeyhole : LockKeyhole}
          label={
            board.locked
              ? t("移除锁定…", "Remove Lock…")
              : t("使用 Windows Hello 锁定…", "Lock with Windows Hello…")
          }
          action={() => app.toggleLock(board)}
        />
      )}
      {board.locked && data?.unlocked && (
        <Action
          icon={LockKeyhole}
          label={t("立即锁定", "Lock Now")}
          action={() => bridge.lock()}
          hotkey="Ctrl ⇧ L"
        />
      )}
      <Separator />
      <Action
        danger
        icon={Trash2}
        label={t("删除收藏板…", "Delete Pinboard…")}
        action={() => app.deleteBoard(board)}
      />
      <Separator />
      <Colors
        value={board.color}
        onChange={(color) => run(app.mutate({ op: "board", board: board.id, title: board.title, color }))}
      />
    </>
  );
}
type Popup = { x: number; y: number; type: "item" | "board" | "pause"; id: string };
export function contextAt(
  e: { clientX: number; clientY: number; preventDefault(): void },
  type: Popup["type"],
  id: string,
) {
  e.preventDefault();
  document.dispatchEvent(
    new CustomEvent<Popup>("rustpaste:menu", { detail: { x: e.clientX, y: e.clientY, type, id } }),
  );
}
export function ContextPopup() {
  const [at, setAt] = useState<Popup | null>(null);
  const { query, visible, dialog } = useModel();
  useEffect(() => {
    const open = (e: Event) => {
      setAt((e as CustomEvent<Popup>).detail);
      cue("open", 0.6);
    };
    document.addEventListener("rustpaste:menu", open);
    return () => document.removeEventListener("rustpaste:menu", open);
  }, []);
  useEffect(() => setAt(null), [query.board, visible, dialog]);
  if (!at) return null;
  return (
    <DropdownMenu
      key={at.id + ":" + at.x + ":" + at.y}
      open
      onOpenChange={(open) => {
        if (!open) {
          setAt(null);
          app.focus();
        }
      }}
      sound
    >
      <DropdownMenuTrigger>
        <Button
          tabIndex={-1}
          className="context-anchor"
          aria-label={app.t("上下文菜单", "Context menu")}
          style={{ left: at.x, top: at.y }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="popup-menu" sideOffset={0}>
        {at.type === "pause" ? (
          <PauseItems />
        ) : at.type === "item" ? (
          <Items id={at.id} />
        ) : (
          <BoardActions board={app.boardById(at.id)} />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export function PauseItems() {
  const { data } = useModel();
  const t = app.t;
  return (
    <>
      {!data?.recording && (
        <Action icon={Play} label={t("继续记录", "Resume")} action={() => app.pause(0)} hotkey="Ctrl T" />
      )}
      {[
        [15, t("15 分钟", "15 minutes")],
        [30, t("30 分钟", "30 minutes")],
        [60, t("1 小时", "1 hour")],
        [180, t("3 小时", "3 hours")],
        [-1, t("手动恢复", "Until resumed")],
      ].map(([minutes, label]) => (
        <Action key={minutes} icon={PauseCircle} label={label} action={() => app.pause(Number(minutes))} />
      ))}
    </>
  );
}
export function MoreMenu() {
  const { data } = useModel();
  const update = useUpdateHint();
  if (!data) return null;
  const t = app.t;
  return (
    <DropdownMenu sound>
      <DropdownMenuTrigger>
        <IconButton
          id="more"
          className={update ? "has-update" : ""}
          label={t("更多", "More")}
          sound={false}
          tip={false}
        >
          <MoreHorizontal />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="popup-menu" align="end">
        <DropdownMenuLabel className="menu-heading">RustPaste</DropdownMenuLabel>
        {update && (
          <>
            <Action
              icon={FileDown}
              label={t("发现新版本 ", "New version ") + update}
              action={() => app.settings("about")}
            />
            <Separator />
          </>
        )}
        <Action
          icon={SquarePen}
          label={t("新建文本", "New Text Item")}
          action={() => app.show({ kind: "edit", id: "" })}
          hotkey="Ctrl N"
        />
        <Action
          icon={Plus}
          label={t("新建收藏板", "New Pinboard")}
          action={() => app.show({ kind: "board" })}
          hotkey="Ctrl ⇧ N"
        />
        <Action
          icon={Layers}
          label={t("创建粘贴栈", "Create Stack")}
          action={() => app.queue({ op: "add", ids: app.selected })}
          hotkey={keyLabel(data.prefs.stackKey)}
        />
        <Action
          icon={Undo2}
          label={t("撤销", "Undo")}
          disabled={!data.undo}
          action={() => app.mutate({ op: "undo" })}
          hotkey="Ctrl Z"
        />
        <Separator />
        <Submenu icon={Pause} label={data.recording ? t("暂停记录", "Pause") : t("已暂停", "Paused")}>
          <PauseItems />
        </Submenu>
        {data.unlocked && (
          <Action
            icon={LockKeyhole}
            label={t("立即锁定", "Lock Now")}
            action={() => bridge.lock()}
            hotkey="Ctrl ⇧ L"
          />
        )}
        <Action
          icon={data.prefs.sound ? Volume2 : VolumeOff}
          label={data.prefs.sound ? t("静音", "Mute sounds") : t("开启音效", "Enable sounds")}
          action={() => app.configure({ sound: !data.prefs.sound })}
        />
        <Separator />
        <Action
          icon={Settings}
          label={t("设置…", "Settings…")}
          action={() => app.settings()}
          hotkey="Ctrl ,"
        />
        <Action
          icon={Keyboard}
          label={t("键盘快捷键", "Keyboard Shortcuts")}
          action={() => app.settings("keys")}
        />
        <Action
          icon={Power}
          label={t("退出 RustPaste", "Quit RustPaste")}
          action={bridge.quit}
          hotkey="Ctrl Q"
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export function FilterMenu() {
  const { data, query } = useModel();
  if (!data) return null;
  const t = app.t,
    groups: [Tag["type"], LucideIcon, string][] = [
      ["type", Type, t("类型", "Type")],
      ["app", LayoutGrid, t("应用", "App")],
      ["board", Clipboard, t("收藏板", "Pinboard")],
      ["date", Calendar, t("日期", "Date")],
      ["device", Monitor, t("设备", "Device")],
    ];
  const all = options(data, t);
  return (
    <DropdownMenu
      sound
      onOpenChange={(isOpen) => {
        if (!isOpen) app.focus(true);
      }}
    >
      <DropdownMenuTrigger>
        <IconButton id="filter" sound={false} tip={false} label={t("筛选条件", "Filters")}>
          <ListFilter />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="popup-menu filters" align="end">
        {groups.map(([key, icon, label]) => {
          const tags = all.filter((x) => x.type === key);
          return tags.length ? (
            <Submenu key={key} label={label} icon={icon}>
              {tags.map((tag) => (
                <Action
                  key={tag.value}
                  label={tag.label}
                  mark={<TagIcon tag={tag} />}
                  checked={query.tags.some((x) => sameTag(x, tag))}
                  action={() => app.toggleTag(tag)}
                />
              ))}
              {key === "date" && (
                <>
                  <Separator />
                  <Action
                    icon={ScanText}
                    label={t("日期范围…", "Date Range…")}
                    action={() => app.show({ kind: "dates" })}
                  />
                </>
              )}
            </Submenu>
          ) : null;
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
