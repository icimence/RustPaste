import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  BookOpen,
  Bold,
  Check,
  ClipboardCopy,
  Download,
  Eye,
  Italic,
  Layers,
  LockKeyhole,
  Pencil,
  Pin,
  RotateCw,
  ScanText,
  Strikethrough,
  Underline,
  X,
} from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/motion/popover";
import {
  ColorPicker,
  ColorPickerArea,
  ColorPickerHue,
  ColorPickerSwatch,
  ColorPickerHexInput,
} from "@/components/motion/color-picker";
import { Loader } from "@/components/motion/loader";
import { PinButton } from "@/components/motion/pin-button";
import { toast } from "@/components/motion/animated-toast-stack";
import { Button, Field, Colors, Modal, IconButton, ConfirmButton, BoardMark } from "./Kit";
import { app, report, run, useModel } from "./controller";
import { bridge } from "./bridge";
import { cue } from "./audio";
import { countText, colorCode, ink, names, defaultBoardColor, clamp, shortcutCode } from "./domain";
import { cleanRich } from "./content";
import { BodyText, Picture } from "./Clips";
import { Settings, BackupDialog } from "./Settings";
import { WebPage } from "./WebPage";
import type { Dialog, Entry } from "./types";

function BoardDialog({ id, ids }: { id?: string; ids?: string[] }) {
  const { data } = useModel(),
    t = app.t;
  const board = app.boardById(id || "");
  const [title, setTitle] = useState(board?.title || "");
  const [color, setColor] = useState(board?.color || defaultBoardColor(data!.boards));
  const label = board ? t("编辑收藏板", "Edit Pinboard") : t("新建收藏板", "New Pinboard");
  const save = () => app.makeBoard(title.trim(), color, id, ids);
  return (
    <Modal className="form-dialog board-dialog" title={label}>
      <div className="form-symbol" style={{ color, backgroundColor: color + "1c" }}>
        <Pin />
      </div>
      <h2>{label}</h2>
      <Field
        value={title}
        autoFocus
        maxLength={48}
        placeholder={t("收藏板名称", "Pinboard name")}
        aria-label={t("收藏板名称", "Pinboard name")}
        onFocus={(e) => e.target.select()}
        onChange={setTitle}
        onKeyDown={(e) => {
          if (e.key === "Enter" && title.trim() && !e.nativeEvent.isComposing) run(save());
        }}
      />
      <Colors value={color} onChange={setColor} />
      <div className="form-actions">
        <Button onClick={() => app.close()}>{t("取消", "Cancel")}</Button>
        <ConfirmButton action={save} disabled={!title.trim()}>
          {board ? t("保存", "Save") : t("创建", "Create")}
        </ConfirmButton>
      </div>
    </Modal>
  );
}
function DateDialog() {
  const [start, setStart] = useState(""),
    [end, setEnd] = useState("");
  const t = app.t,
    title = t("日期范围", "Date range");
  function submit() {
    const from = new Date(start + "T00:00:00"),
      until = new Date(end + "T00:00:00");
    if (!start || !end || from > until) return;
    until.setDate(until.getDate() + 1);
    app.close();
    app.toggleTag({
      type: "date",
      label: start + " – " + end,
      value: start + "/" + end,
      after: +from,
      before: +until,
    });
  }
  return (
    <Modal title={title} className="form-dialog">
      <h2>{title}</h2>
      <Field type="date" label={t("开始", "From")} value={start} onChange={setStart} />
      <Field type="date" label={t("结束", "To")} min={start} value={end} onChange={setEnd} />
      <div className="form-actions">
        <Button onClick={() => app.close()}>{t("取消", "Cancel")}</Button>
        <Button variant="primary" disabled={!start || !end || start > end} onClick={submit}>
          {t("应用", "Apply")}
        </Button>
      </div>
    </Modal>
  );
}
function Prompt({ dialog }: { dialog: Extract<Dialog, { kind: "prompt" }> }) {
  const t = app.t;
  const [busy, setBusy] = useState(false);
  const invoke = async (extra: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await dialog.run(extra);
      if (app.get().dialog === dialog) app.close();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={dialog.label} className="form-dialog" dismissible={!busy}>
      <span className={"form-symbol" + (dialog.danger ? " danger-symbol" : "")}>
        {dialog.danger ? <AlertCircle /> : <LockKeyhole />}
      </span>
      <h2>{dialog.label}</h2>
      <p className="prompt-body">{dialog.body}</p>
      <div className="form-actions">
        <Button disabled={busy} onClick={() => app.close()}>
          {t("取消", "Cancel")}
        </Button>
        {dialog.extra && (
          <Button disabled={busy} onClick={() => run(invoke(true))}>
            {dialog.extra}
          </Button>
        )}
        <ConfirmButton disabled={busy} danger={dialog.danger} action={() => invoke(false)}>
          {dialog.accept}
        </ConfirmButton>
      </div>
    </Modal>
  );
}
function Bubble({ id, children, mode }: { id: string; children: ReactNode; mode: string }) {
  const spot = () => {
    const r = document.getElementById("clip-" + id)?.getBoundingClientRect();
    const shelf = document.getElementById("deck")?.getBoundingClientRect();
    const y = r?.top ?? (shelf?.top ?? innerHeight) + 44;
    return {
      left: clamp(r ? r.left + r.width / 2 : innerWidth / 2, 15, innerWidth - 15),
      top: clamp(y, 12, innerHeight - 12),
    };
  };
  const [pos, place] = useState(spot);
  useLayoutEffect(() => {
    const recalc = () => place(spot());
    recalc();
    const rail = document.getElementById("rail");
    rail?.addEventListener("scroll", recalc);
    window.addEventListener("resize", recalc);
    return () => {
      rail?.removeEventListener("scroll", recalc);
      window.removeEventListener("resize", recalc);
    };
  }, [id]);
  return (
    <Popover
      open
      side="top"
      align="center"
      sideOffset={9}
      panelRadius={21}
      gooStrength={3}
      onOpenChange={(open) => {
        if (!open && app.get().dialog?.kind === mode) app.close();
      }}
    >
      <PopoverTrigger>
        <Button
          className="point-anchor"
          tabIndex={-1}
          style={pos}
          aria-label={app.t("当前记录", "Current clip")}
        />
      </PopoverTrigger>
      <PopoverContent collisionPadding={12} className={"entry-bubble max-w-none p-0 " + mode + "-bubble"}>
        {children}
      </PopoverContent>
    </Popover>
  );
}
// The popover measures itself while hidden, including under reduced motion.
// Focus only when the actual field can receive keys, without stealing focus
// from a control the user already chose in the meantime.
function focusWhenVisible(field: HTMLElement) {
  const active = document.activeElement;
  let frame = 0;
  const until = performance.now() + 1000;
  const focus = () => {
    if (!field.isConnected || document.activeElement === field || performance.now() > until) return;
    if (document.activeElement !== active && document.activeElement !== document.body) return;
    if (
      getComputedStyle(field).visibility === "visible" &&
      field.offsetWidth &&
      !field.closest("[inert]")
    ) {
      field.focus({ preventScroll: true });
      return;
    }
    frame = requestAnimationFrame(focus);
  };
  frame = requestAnimationFrame(focus);
  return () => cancelAnimationFrame(frame);
}
function Rename({ item }: { item: Entry }) {
  const t = app.t;
  const name = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => focusWhenVisible(name.current!), []);
  const [title, setTitle] = useState(item.title);
  const save = async () => {
    await app.mutate({ op: "rename", id: item.id, title });
    app.close();
  };
  return (
    <div className="name-entry">
      <Field
        ref={name}
        value={title}
        aria-label={t("标题", "Title")}
        placeholder={names(t)[item.kind]}
        maxLength={120}
        onChange={setTitle}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) run(save());
        }}
      />
      <ConfirmButton action={save}>{t("完成", "Done")}</ConfirmButton>
    </div>
  );
}
function TextEditor({ item, initial = "" }: { item?: Entry; initial?: string }) {
  const dirty = useRef(false);
  const t = app.t;
  const box = useRef<HTMLDivElement>(null);
  const [, sync] = useState(0);
  const formats = [
    ["bold", Bold, t("粗体", "Bold")],
    ["italic", Italic, t("斜体", "Italic")],
    ["underline", Underline, t("下划线", "Underline")],
    ["strikeThrough", Strikethrough, t("删除线", "Strikethrough")],
  ] as const;
  useLayoutEffect(() => {
    const editor = box.current!;
    if (item?.html) editor.innerHTML = cleanRich(item.html);
    else editor.textContent = item?.text || initial;
    const cancelFocus = focusWhenVisible(editor);
    const onSelection = () => sync((n) => n + 1);
    document.addEventListener("selectionchange", onSelection);
    return () => {
      cancelFocus();
      document.removeEventListener("selectionchange", onSelection);
    };
  }, [item, initial]);
  const save = async () => {
    const root = box.current!;
    if (item && !dirty.current) {
      // Do not flatten RTF or replace the source HTML on an untouched edit.
      app.close();
      return;
    }
    const text = root.innerText.replace(/\r\n/g, "\n");
    if (!text.trim()) {
      root.focus();
      return report(t("请输入文本", "Enter some text"));
    }
    const html = root.querySelector("b,strong,i,em,u,s,strike,pre,ol,ul,h1,h2,h3,code,[style]")
      ? cleanRich(root.innerHTML)
      : "";
    await app.save(item?.id || "", text, html);
  };
  return (
    <>
      <div className="editor-bar">
        <Button onClick={() => app.close()} variant="ghost">
          {t("取消", "Cancel")}
        </Button>
        <div className="format-row">
          {formats.map(([cmd, Icon, label]) => (
            <IconButton
              key={cmd}
              label={label}
              onPointerDown={(e) => e.preventDefault()}
              aria-pressed={document.queryCommandState(cmd)}
              onClick={() => {
                box.current?.focus();
                document.execCommand(cmd);
                sync((n) => n + 1);
              }}
            >
              <Icon />
            </IconButton>
          ))}
        </div>
        <ConfirmButton action={save}>{t("保存", "Save")}</ConfirmButton>
      </div>
      <div
        ref={box}
        className="editor-area rich"
        contentEditable
        onInput={() => {
          dirty.current = true;
        }}
        suppressContentEditableWarning
        role="textbox"
        aria-multiline
        aria-label={t("正文", "Content")}
        spellCheck={false}
        onPaste={(e) => {
          e.preventDefault();
          document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
        }}
        onDrop={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (!e.nativeEvent.isComposing && e.ctrlKey && ["KeyS", "Enter"].includes(shortcutCode(e))) {
            e.preventDefault();
            run(save());
          }
        }}
      />
    </>
  );
}
function ColorEditor({ item }: { item: Entry }) {
  const t = app.t;
  const [color, setColor] = useState(colorCode(item.text));
  return (
    <>
      <div className="editor-bar">
        <Button onClick={() => app.close()} variant="ghost">
          {t("取消", "Cancel")}
        </Button>
        <strong>{t("编辑颜色", "Edit color")}</strong>
        <ConfirmButton action={() => app.save(item.id, colorCode(color), "")}>
          {t("保存", "Save")}
        </ConfirmButton>
      </div>
      <ColorPicker className="color-studio" alpha={false} value={color} onValueChange={setColor}>
        <ColorPickerArea label={t("饱和度与亮度", "Saturation and brightness")} />
        <ColorPickerHue label={t("色调", "Hue")} />
        <div className="flex items-center gap-2">
          <ColorPickerSwatch />
          <ColorPickerHexInput aria-label={t("十六进制色值", "Hex color")} />
        </div>
      </ColorPicker>
    </>
  );
}
function LocalFile({ item }: { item: Entry }) {
  const [page, setPage] = useState(0);
  const [file, setFile] = useState<Awaited<ReturnType<typeof bridge.fileView>>>();
  const [bad, setBad] = useState(false);
  const t = app.t;
  useEffect(() => {
    if (!item.localFile || item.count !== 1 || item.hasImage || item.folder) return;
    let active = true;
    setFile(undefined);
    bridge.fileView(item.id, page).then(
      (value) => {
        if (active) setFile(value);
      },
      () => {
        if (active) setBad(true);
      },
    );
    return () => {
      active = false;
    };
  }, [item.id, page, item.localFile, item.count, item.hasImage, item.folder]);
  if (item.hasImage || item.folder || !item.localFile || item.count !== 1 || bad || file === null)
    return <Picture item={item} full />;
  if (file === undefined) return <Loader size={22} />;
  if (!file.image)
    return (
      <pre className="file-text">
        {file.text}
        {file.truncated ? "\n…" : ""}
      </pre>
    );
  return (
    <div className="document-view">
      <img draggable={false} src={file.image} alt={t("第 " + (page + 1) + " 页", "Page " + (page + 1))} />
      {file.pages > 1 && (
        <div className="document-controls">
          <IconButton
            label={t("上一页", "Previous page")}
            disabled={page === 0}
            onClick={() => setPage((v) => v - 1)}
          >
            <ChevronLeft />
          </IconButton>
          <span>
            {page + 1} / {file.pages}
          </span>
          <IconButton
            label={t("下一页", "Next page")}
            disabled={page + 1 === file.pages}
            onClick={() => setPage((v) => v + 1)}
          >
            <ChevronRight />
          </IconButton>
        </div>
      )}
    </div>
  );
}
function linkHost(item: Entry) {
  if (item.kind !== "link") return "";
  try {
    return new URL(item.text.trim()).hostname;
  } catch {
    return "";
  }
}
function QuickLook({ item, onChanged }: { item: Entry; onChanged: () => void }) {
  const { data } = useModel();
  const [article, setArticle] = useState<Awaited<ReturnType<typeof bridge.readLink>>>();
  const [choosing, setChoosing] = useState(false);
  const [reading, read] = useState(false);
  const [extracted, showText] = useState("");
  const t = app.t;
  const locked = app.boardById(item.board)?.locked;
  const web = !locked && item.kind === "link" && data!.prefs.webQuickLook;
  const host = linkHost(item);
  const header = item.title || host || names(t)[item.kind];
  const readLink = async () => {
    if (article) {
      setArticle(undefined);
      return;
    }
    read(true);
    try {
      setArticle(await bridge.readLink(item.id));
    } finally {
      read(false);
    }
  };
  const ocr = async () => {
    if (reading) return;
    read(true);
    try {
      const result = await bridge.recognize(item.id);
      if (result) showText(result);
      else toast.info(t("图像中未识别到文字", "No text recognized"));
    } finally {
      read(false);
    }
  };
  if (extracted) return <TextEditor initial={extracted} />;
  return (
    <>
      <div className="editor-bar quick-bar">
        <Button
          variant="ghost"
          className="entry-name"
          onClick={() => app.show({ kind: "rename", id: item.id })}
        >
          <span>{header}</span>
        </Button>
        <div className="format-row">
          {item.kind === "image" ? (
            <>
              <IconButton
                label={t("向右旋转", "Rotate Right")}
                onClick={() => run(app.mutate({ op: "rotate", id: item.id }).then(onChanged))}
              >
                <RotateCw />
              </IconButton>
              <IconButton
                label={t("提取文字", "Extract text")}
                disabled={reading}
                onClick={() => run(ocr())}
              >
                {reading ? <Loader size={15} /> : <ScanText />}
              </IconButton>
            </>
          ) : (
            item.kind !== "file" && (
              <IconButton label={t("编辑", "Edit")} onClick={() => app.show({ kind: "edit", id: item.id })}>
                <Pencil />
              </IconButton>
            )
          )}
          {!locked && (
            <>
              <IconButton
                label={t("保存到文件", "Save to file")}
                onClick={() =>
                  run(
                    bridge.save(item.id).then((saved) => {
                      if (saved) toast.success(t("已保存", "Saved"));
                    }),
                  )
                }
              >
                <Download />
              </IconButton>
              <PinButton
                pinned={!!item.board}
                sound
                showLabel={false}
                className="quick-pin"
                labels={{
                  pin: t("固定", "Pin"),
                  pinned: t("已固定", "Pinned"),
                  pinName: t("固定 {name}", "Pin {name}"),
                }}
                onPinnedChange={(v) => {
                  if (!v) run(app.pin([item.id], "").then(onChanged));
                  else if (data!.boards.length === 1)
                    run(app.pin([item.id], data!.boards[0].id).then(onChanged));
                  else if (data!.boards.length) setChoosing((v) => !v);
                  else app.show({ kind: "board", ids: [item.id] });
                }}
              />
            </>
          )}
          <IconButton label={t("关闭", "Close")} onClick={() => app.close()}>
            <X />
          </IconButton>
        </div>
      </div>
      {choosing && (
        <div className="pin-choices">
          {data!.boards.map((b) => (
            <Button
              key={b.id}
              size="sm"
              variant="ghost"
              onClick={() => {
                setChoosing(false);
                run(app.pin([item.id], b.id).then(onChanged));
              }}
            >
              <BoardMark board={b} />
              {b.title}
            </Button>
          ))}
          <Button size="sm" onClick={() => app.show({ kind: "board", ids: [item.id] })}>
            {t("新建收藏板", "Create Pinboard")}
          </Button>
        </div>
      )}
      <div className={"quick-content " + item.kind}>
        {article ? (
          <article className="reading-view">
            <small>{article.host}</small>
            <h3>{article.title}</h3>
            {article.paragraphs.map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </article>
        ) : web ? (
          <WebPage id={item.id} host={host} />
        ) : item.kind === "text" ? (
          <div className="quick-text">
            <BodyText item={item} full />
          </div>
        ) : item.kind === "color" ? (
          <div className="swatch" style={{ color: ink(item.text), backgroundColor: colorCode(item.text) }}>
            {colorCode(item.text)}
          </div>
        ) : item.kind === "file" ? (
          <LocalFile item={item} />
        ) : (
          <Picture item={item} full />
        )}
      </div>
      <div className="quick-foot">
        <span>
          {item.kind === "text"
            ? countText(item.count, t)
            : item.kind === "image"
              ? item.width + " × " + item.height
              : item.text}
        </span>
        {!locked && item.kind === "link" && item.text.trim().toLowerCase().startsWith("https://") && (
          <Button
            disabled={reading}
            title={t("联网读取网页正文", "Request article text from this URL")}
            onClick={() => run(readLink())}
          >
            {reading ? <Loader size={13} /> : <BookOpen size={13} />}
            {article ? t("返回", "Back") : t("阅读模式", "Reader")}
          </Button>
        )}
        {(item.kind === "link" || (item.kind === "file" && item.localFile && item.count === 1)) && (
          <Button onClick={() => run(app.openItem(item))}>
            {t("打开", "Open")}
            <ArrowUpRight size={14} />
          </Button>
        )}
        <IconButton
          label={t("复制", "Copy")}
          sound={false}
          onClick={() => run(app.choose(false, false, false, [item.id]))}
        >
          <ClipboardCopy />
        </IconButton>
      </div>
    </>
  );
}
function EntryDialog({ mode, id }: { mode: "quick" | "edit" | "rename"; id: string }) {
  const [item, setItem] = useState<Entry>();
  const [version, bump] = useState(0);
  useEffect(() => {
    let live = true;
    if (id)
      bridge.detail(id).then(
        (row) => {
          if (live) setItem(row);
        },
        (error) => {
          if (live) {
            app.close();
            report(error);
          }
        },
      );
    return () => {
      live = false;
    };
  }, [id, version]);
  // A placeholder would resize the native host twice. Wait for the actual surface.
  if (id && !item) return null;
  return (
    <Bubble mode={mode} id={item?.id ?? id}>
      {!item ? (
        <TextEditor />
      ) : mode === "rename" ? (
        <Rename item={item} />
      ) : mode === "edit" && item.kind === "color" ? (
        <ColorEditor item={item} />
      ) : mode === "edit" && !["image", "file"].includes(item.kind) ? (
        <TextEditor item={item} />
      ) : (
        // Keep the host in place until the next detail arrives. The previous
        // item must no longer accept input or expose a live web surface.
        <div className="contents" inert={item.id !== id}>
          <QuickLook key={item.id} item={item} onChanged={() => bump((n) => n + 1)} />
        </div>
      )}
    </Bubble>
  );
}
export function Dialogs() {
  const { dialog } = useModel();
  if (!dialog) return null;
  switch (dialog.kind) {
    case "settings":
      return <Settings tab={dialog.tab} />;
    case "dates":
      return <DateDialog />;
    case "prompt":
      return <Prompt dialog={dialog} />;
    case "board":
      return <BoardDialog id={dialog.id} ids={dialog.ids} />;
    case "transfer":
      return <BackupDialog operation={dialog.operation} />;
    default:
      return (
        <EntryDialog
          mode={dialog.kind}
          key={dialog.kind === "quick" ? "quick" : dialog.id + dialog.kind}
          id={dialog.id}
        />
      );
  }
}
