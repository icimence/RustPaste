import { useEffect, useRef, useState } from "react";
import {
  ArrowDownUp,
  ClipboardPaste,
  MoreHorizontal,
  Text,
  Trash2,
  Undo2,
  X,
  AlertCircle,
} from "lucide-react";
import {
  SortableList,
  SortableListGroup,
  SortableListHandle,
  SortableListItem,
} from "@/components/motion/sortable-list";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  ContextMenuItem,
} from "@/components/motion/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/motion/dropdown-menu";
import { AnimatedBadge } from "@/components/motion/animated-badge";
import { Action } from "./Menus";
import { Brand, IconButton } from "./Kit";
import { Picture } from "./Clips";
import { app, report, run, useModel } from "./controller";
import { bridge } from "./bridge";
import { cue } from "./audio";
import type { StackItem } from "./types";
import { names, colorCode } from "./domain";

function StackRow({ clip }: { clip: StackItem }) {
  const t = app.t;
  const paste = () => run(app.queue({ op: "paste", key: clip.key }));
  const remove = () => run(app.queue({ op: "remove", key: clip.key }));
  const label = clip.text.trim().replace(/^https?:\/\//i, "") || clip.title || names(t)[clip.kind];
  const image = clip.kind === "image";
  return (
    <SortableListItem id={clip.key} className="stack-row">
      <SortableListHandle className="handle" aria-label={t("调整顺序", "Reorder")} />
      <ContextMenu
        onOpenChange={(v) => {
          if (v) cue("open");
        }}
      >
        <ContextMenuTrigger>
          <div
            className="stack-entry"
            onDoubleClick={paste}
            draggable
            onDragStart={(e) => {
              if (["image", "file"].includes(clip.kind)) {
                e.preventDefault();
                run(
                  bridge.drag([clip.id]).then((done) => {
                    if (done) remove();
                  }),
                );
              } else {
                if (clip.truncated) {
                  e.preventDefault();
                  return;
                }
                e.dataTransfer.setData("text/plain", clip.text);
                e.dataTransfer.effectAllowed = "copy";
              }
            }}
            onDragEnd={(e) => {
              if (e.dataTransfer.dropEffect === "copy") remove();
            }}
          >
            {!image && <span>{label}</span>}
            {clip.hasImage && (
              <div className={image ? "stack-image" : "stack-thumb"}>
                <Picture item={clip} />
              </div>
            )}
            {clip.kind === "color" && (
              <span className="stack-swatch" style={{ background: colorCode(clip.text) }} />
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="popup-menu">
          <ContextMenuItem className="menu-option" onSelect={paste}>
            <ClipboardPaste size={15} />
            {t("粘贴", "Paste")}
          </ContextMenuItem>
          <ContextMenuItem className="menu-option" onSelect={remove}>
            <Trash2 size={15} />
            {t("移除", "Remove")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <IconButton
        label={t("移除此项", "Remove item")}
        className="stack-remove"
        tip={false}
        onClick={remove}
        sound={false}
      >
        <X />
      </IconButton>
    </SortableListItem>
  );
}
type SortItem = { id: string; clip: StackItem };
export function StackWindow() {
  const { stack: state, data } = useModel();
  const t = app.t;
  const [items, setItems] = useState<SortItem[]>([]);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!state) return;
    clearTimeout(timer.current);
    setItems(state.items.map((clip) => ({ id: clip.key, clip })));
  }, [state]);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!state?.active) return null;
  function order(next: SortItem[]) {
    setItems(next);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(
      () =>
        run(
          app.queue({ op: "order", ids: next.map((it) => it.id) }).catch((e) => {
            report(e);
            run(app.refresh());
          }),
        ),
      135,
    );
  }
  return (
    <main
      className="stack-window glass-base"
      id="stack"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("text/plain") || e.dataTransfer.types.includes("Files"))
          e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        const text = e.dataTransfer.getData("text/plain");
        const file = e.dataTransfer.files[0];
        if (file && /^image\/(png|jpeg|bmp)$/.test(file.type) && file.size <= 32 * 1024 * 1024)
          run(file.arrayBuffer().then((bytes) => bridge.stackImage(bytes)));
        else if (text.trim()) run(app.queue({ op: "add", text }));
        else
          report(t("可拖入文字、链接、PNG、JPEG 或 BMP 图像", "Drop text, links, PNG, JPEG or BMP images"));
      }}
    >
      <header
        onPointerDown={(e) => {
          if (e.button === 0 && !(e.target as Element).closest("button")) run(bridge.moveStack());
        }}
      >
        <Brand />
        <strong>{t("粘贴栈", "Stack")}</strong>
        {!state.hotkey && items.length > 0 && data!.prefs.direct ? (
          <AlertCircle size={15} aria-label={t("请双击粘贴", "Double-click to paste")} />
        ) : (
          <AnimatedBadge showIcon={false} size="sm">
            {items.length}
          </AnimatedBadge>
        )}
        <IconButton
          label={t("撤销", "Undo")}
          tip={false}
          sound={false}
          disabled={!state.undo}
          onClick={() => run(app.queue({ op: "undo" }))}
        >
          <Undo2 />
        </IconButton>
        <DropdownMenu sound>
          <DropdownMenuTrigger>
            <IconButton label={t("更多", "More")} sound={false} tip={false}>
              <MoreHorizontal />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="popup-menu stack-menu">
            <Action
              icon={ClipboardPaste}
              label={t("全部粘贴", "Paste All")}
              disabled={!items.length}
              action={() => app.queue({ op: "all" })}
            />
            <Action
              icon={ArrowDownUp}
              label={t("反转顺序", "Reverse Order")}
              checked={state.reverse}
              action={() => app.queue({ op: "reverse" })}
            />
            <Action
              icon={Text}
              label={t("纯文本模式", "Paste as Plain Text")}
              checked={state.plain}
              action={() => app.queue({ op: "plain" })}
            />
          </DropdownMenuContent>
        </DropdownMenu>
        <IconButton
          label={t("关闭并清空", "Close and clear")}
          tip={false}
          sound={false}
          onClick={() => run(app.queue({ op: "close" }))}
        >
          <X />
        </IconButton>
      </header>
      {items.length ? (
        <SortableList<SortItem>
          items={items}
          className="stack-list"
          getItemLabel={(i) => i.clip.title || names(t)[i.clip.kind]}
          onItemsChange={order}
          label={t("粘贴顺序", "Paste order")}
          showUndo={false}
        >
          {(rows) => (
            <SortableListGroup className="stack-group">
              {rows.map((row) => (
                <StackRow key={row.id} clip={row.clip} />
              ))}
            </SortableListGroup>
          )}
        </SortableList>
      ) : (
        <p className="stack-empty">
          {t(
            "复制内容或拖到这里，按 Ctrl + V 依次粘贴。",
            "Copy or drop items here, then press Ctrl + V one at a time.",
          )}
        </p>
      )}
    </main>
  );
}
