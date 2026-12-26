import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  memo,
  type CSSProperties,
  type DragEvent,
} from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  File,
  FileArchive,
  FileText,
  Folder,
  Globe2,
  Image as ImageIcon,
  LockKeyhole,
  FileSpreadsheet,
  Presentation,
  FileCode2,
  ImageOff,
} from "lucide-react";
import { Card, CardHeader, CardContent } from "@/components/motion/card";
import { AnimatedBadge } from "@/components/motion/animated-badge";
import { Loader } from "@/components/motion/loader";
import { cn } from "@/lib/utils";
import { AppIcon } from "./Kit";
import { app, run, useModel } from "./controller";
import { age, colorCode, countText, ink, isCode, names, pressed, sliceAt, type geometry } from "./domain";
import { bridge } from "./bridge";
import { cue } from "./audio";
import type { Entry, Source } from "./types";
import { contextAt } from "./Menus";
import { cleanRich } from "./content";

type Layout = ReturnType<typeof geometry>;
export const moving: { ids: string[]; board: string } = { ids: [], board: "" };
export function clearDrag() {
  moving.ids = [];
  moving.board = "";
  document
    .querySelectorAll(".dragging,.over,.edge")
    .forEach((n) => n.classList.remove("dragging", "over", "edge"));
}
export function BodyText({ item, full = false }: { item: Entry; full?: boolean }) {
  const rich = useMemo(() => (item.html ? cleanRich(item.html) : ""), [item.html]);
  if (rich) return <div className="rich" dangerouslySetInnerHTML={{ __html: rich }} />;
  if (!isCode(item.text) || full) return <>{item.text}</>;
  const words = item.text
    .slice(0, 1536)
    .split(
      /("(?:[^"\\]|\\.)*"|'[^'\n]*'|\b(?:let|mut|fn|pub|const|function|async|await|struct|if|else|return|true|false|use|import|export|class|def|var|impl|enum|type)\b)/g,
    );
  return (
    <>
      {words.map((word, i) =>
        i % 2 ? (
          <span key={i} className={/^["']/.test(word) ? "literal" : "keyword"}>
            {word}
          </span>
        ) : (
          word
        ),
      )}
    </>
  );
}
function FileTile({ item }: { item: Entry }) {
  const name = item.text.split(/\r?\n/)[0].split(/[\\/]/).at(-1) || "";
  const ext = name.includes(".") ? name.split(".").at(-1)?.slice(0, 7).toUpperCase() || "" : "";
  const Sym = item.folder
    ? Folder
    : /^(ZIP|RAR|GZ|7Z|TAR)$/.test(ext)
      ? FileArchive
      : /^(JPG|PNG|JPEG|GIF|WEBP|BMP|SVG)$/.test(ext)
        ? ImageIcon
        : /^(PPTX?|KEY)$/.test(ext)
          ? Presentation
          : /^(XLSX?|CSV)$/.test(ext)
            ? FileSpreadsheet
            : /^(PDF|DOCX?|TXT|RTF|LOG)$/.test(ext)
              ? FileText
              : /^(RS|JS|TS|HTML|CSS|PY)$/.test(ext)
                ? FileCode2
                : File;
  return (
    <div className="file-tile">
      <div className={cn("file-icon", item.folder && "folder")}>
        <Sym />
        {!item.folder && <span>{ext}</span>}
      </div>
      <span>{item.count > 1 ? item.count + app.t(" 个文件", " files") : name}</span>
    </div>
  );
}
export const Picture = memo(function Picture({ item, full = false }: { item: Entry; full?: boolean }) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  const { id, modified, hasImage } = item;
  useEffect(() => {
    if (!hasImage) return;
    let active = true,
      url = "";
    setFailed(false);
    bridge
      .picture(id, full)
      .then((bytes) => {
        if (!active) return;
        if (!bytes.byteLength) {
          setFailed(true);
          return;
        }
        url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
        setSrc(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, modified, hasImage, full]);
  if (src && hasImage && !failed)
    return (
      <img
        draggable={false}
        className={cn("image-pixels", (full || item.kind === "file") && "fit")}
        src={src}
        alt={item.title || ""}
        onError={() => setFailed(true)}
      />
    );
  if (hasImage && !failed) return <Loader size={19} />;
  if (item.kind === "file") return <FileTile item={item} />;
  if (item.kind === "link")
    return (
      <div className="link-symbol">
        <Globe2 />
      </div>
    );
  return <ImageOff size={24} className="opacity-50" />;
});
function Content({ item }: { item: Entry }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = body.current;
    if (!box) return;
    const apply = () => box.classList.toggle("faded", box.scrollHeight > box.clientHeight + 1);
    apply();
    const watcher = new ResizeObserver(apply);
    watcher.observe(box);
    return () => watcher.disconnect();
  }, [item]);
  if (item.kind === "color") {
    const c = colorCode(item.text);
    return (
      <div className="swatch" style={{ color: ink(c), backgroundColor: c }}>
        {c}
      </div>
    );
  }
  if (item.kind === "text")
    return (
      <>
        <div className="excerpt" ref={body}>
          <BodyText item={item} />
        </div>
        <div className="character-count">{countText(item.count, app.t)}</div>
      </>
    );
  const url = item.text
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/$/, "");
  return (
    <>
      <div className="picture">
        <Picture item={item} />
      </div>
      {item.kind === "link" && (
        <div className="link-title">
          <strong>{item.caption || url.split("/")[0]}</strong>
          <span>{url}</span>
        </div>
      )}
      {!!item.width && !!item.height && (
        <div className="dimensions">
          {item.width} × {item.height}
        </div>
      )}
    </>
  );
}
type CardProps = {
  item: Entry;
  source?: Source;
  index: number;
  count: number;
  selected: boolean;
  boardColor?: string;
  number: number;
  compact: boolean;
  left: number;
  clock: number;
};
const Clip = memo(function Clip({
  item,
  index,
  count,
  source,
  selected,
  boardColor,
  number,
  compact,
  left,
  clock,
}: CardProps) {
  const clickTimer = useRef<number | undefined>(undefined);
  const titleRef = useRef<HTMLSpanElement>(null);
  const name = item.title || names(app.t)[item.kind];
  const code = item.kind === "text" && isCode(item.text) && !item.html;
  useEffect(() => () => clearTimeout(clickTimer.current), []);
  function dragStart(e: DragEvent<HTMLDivElement>) {
    if (!selected) app.pick(index, false, false, false);
    const ids = app.selected,
      cache = app.get().cache;
    if (e.altKey && ["file", "image"].includes(item.kind)) {
      e.preventDefault();
      run(bridge.drag(ids));
      return;
    }
    moving.ids = ids;
    e.dataTransfer.effectAllowed = "copyMove";
    e.dataTransfer.setData("application/x-rustpaste", JSON.stringify(ids));
    if (
      !ids.some((id) => {
        const it = cache.get(id);
        return !it || it.truncated || app.boardById(it.board)?.locked || it.kind === "image";
      })
    ) {
      e.dataTransfer.setData("text/plain", ids.map((id) => cache.get(id)?.text).join("\r\n"));
      if (ids.length === 1 && item.kind === "link") e.dataTransfer.setData("text/uri-list", item.text);
    }
    e.currentTarget.classList.add("dragging");
    cue("lift");
  }
  return (
    <div
      id={"clip-" + item.id}
      data-entry={item.id}
      role="option"
      aria-posinset={index + 1}
      aria-setsize={count}
      aria-selected={selected}
      className="clip-cell"
      style={{ left, "--head": boardColor || source?.color || "#0088ff" } as CSSProperties}
      draggable
      onDragStart={dragStart}
      onDragEnd={clearDrag}
      onClick={(event) => {
        const already = selected && app.get().sel.selected.size === 1;
        app.pick(index, event.shiftKey, event.ctrlKey, false);
        app.focus();
        if (
          already &&
          event.target === titleRef.current &&
          event.detail === 1 &&
          !event.ctrlKey &&
          !event.shiftKey
        ) {
          clickTimer.current = window.setTimeout(() => {
            if (app.current?.id === item.id && !app.get().dialog) app.show({ kind: "rename", id: item.id });
          }, 320);
        }
      }}
      onDoubleClick={(e) => {
        clearTimeout(clickTimer.current);
        if (!e.ctrlKey) run(app.choose(true, pressed(e, app.prefs.plainKey)));
      }}
      onContextMenu={(e) => {
        if (!selected) app.pick(index, false, false, false);
        contextAt(e, "item", item.id);
      }}
    >
      <Card
        interactive
        selected={selected}
        className={cn(
          "clip",
          item.kind + "-clip",
          code && "code",
          boardColor && "pinned-card",
          compact && "small",
        )}
      >
        <CardHeader
          className="clip-header"
          style={compact && item.kind === "color" ? { color: ink(item.text) } : undefined}
        >
          <span className="clip-name" ref={titleRef}>
            {name}
          </span>
          {!boardColor && (
            <>
              <time title={new Date(item.time).toLocaleString()}>
                {age(item.time, compact, app.t, clock)}
              </time>
              <span className="clip-source" title={source?.label}>
                <AppIcon source={source} />
              </span>
            </>
          )}
        </CardHeader>
        <CardContent className="clip-body">
          <Content item={item} />
        </CardContent>
        <AnimatePresence>
          {!!number && (
            <motion.div
              className="quick-number"
              initial={{ opacity: 0, scale: 0.82, y: 4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.88 }}
              transition={{ duration: 0.12 }}
            >
              <AnimatedBadge status="neutral" showIcon={false} contentKey={number}>
                {number}
              </AnimatedBadge>
            </motion.div>
          )}
        </AnimatePresence>
        {boardColor && app.board?.locked && <LockKeyhole className="private-mark" size={14} />}
      </Card>
    </div>
  );
});

export function Rail({ layout }: { layout: Layout }) {
  const { data, ids, cache, revision, sel, numbers, query } = useModel();
  const board = app.board,
    rail = useRef<HTMLDivElement>(null);
  const [moveBefore, setMoveBefore] = useState<number | null>(null);
  const [x, setX] = useState(0);
  const [clock, setClock] = useState(Date.now);
  const { side, gap, step, compact } = layout;
  const width = rail.current?.clientWidth || innerWidth;
  const [start, end] = sliceAt(x, width, step, ids.length);
  const visible = useMemo(() => ids.slice(start, end), [ids, start, end]);
  const freeTimer = useRef<number | undefined>(undefined);
  const seed = Math.max(0, Math.floor((x + side * 0.5) / step));
  useEffect(() => {
    const id = setInterval(() => setClock(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    run(app.fetch(visible));
  }, [revision, visible]);
  const reveal = useCallback(
    (i: number, instant: boolean) => {
      const host = rail.current;
      if (!host || i < 0) return;
      const from = i * step,
        to = from + step + gap;
      const behavior =
        instant || matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
      if (host.scrollLeft > from + 1) host.scrollTo({ left: from, behavior });
      else if (to > host.scrollLeft + host.clientWidth + 1)
        host.scrollTo({ left: to - host.clientWidth, behavior });
    },
    [step, gap],
  );
  useLayoutEffect(() => {
    const host = rail.current!;
    const scroll = () => {
      setX(host.scrollLeft);
    };
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX) || !e.deltaY) return;
      e.preventDefault();
      const delta = e.deltaY * (e.deltaMode === 1 ? 22 : e.deltaMode === 2 ? host.clientWidth : 1);
      host.style.scrollSnapType = "none";
      host.scrollLeft += Math.abs(delta) >= 90 ? Math.sign(delta) * step : delta;
      clearTimeout(freeTimer.current);
      freeTimer.current = window.setTimeout(() => host.style.removeProperty("scroll-snap-type"), 210);
    };
    const to = (e: Event) => {
      const { index, instant } = (e as CustomEvent).detail;
      reveal(index, instant);
      requestAnimationFrame(() => {
        reveal(index, instant);
        scroll();
      });
    };
    host.addEventListener("scroll", scroll, { passive: true });
    host.addEventListener("wheel", wheel, { passive: false });
    document.addEventListener("rustpaste:reveal", to);
    scroll();
    return () => {
      clearTimeout(freeTimer.current);
      host.removeEventListener("wheel", wheel);
      host.removeEventListener("scroll", scroll);
      document.removeEventListener("rustpaste:reveal", to);
    };
  }, [reveal, step]);
  useLayoutEffect(() => {
    reveal(app.get().sel.index, true);
  }, [reveal]);
  return (
    <div
      id="rail"
      ref={rail}
      role="listbox"
      aria-label={
        query.search ? app.t("搜索结果", "Results") : board?.title || app.t("剪贴板", "Clipboard")
      }
      aria-multiselectable="true"
      aria-activedescendant={ids[sel.index] ? "clip-" + ids[sel.index] : undefined}
      tabIndex={0}
      data-first={seed}
      onDragOver={(e) => {
        if (!board || !moving.ids.length) return;
        e.preventDefault();
        const host = e.currentTarget;
        const rect = host.getBoundingClientRect();
        if (e.clientX < rect.left + 52) host.scrollLeft -= 22;
        if (e.clientX > rect.right - 52) host.scrollLeft += 22;
        let i = Math.max(
          0,
          Math.min(ids.length, Math.floor((e.clientX - rect.left + host.scrollLeft + side * 0.5) / step)),
        );
        while (moving.ids.includes(ids[i])) i++;
        setMoveBefore(i);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMoveBefore(null);
      }}
      onDrop={(e) => {
        if (!board || !moving.ids.length) return;
        e.preventDefault();
        const before = moveBefore === null ? "" : ids[moveBefore] || "";
        run(app.pin(moving.ids, board.id, before));
        clearDrag();
        setMoveBefore(null);
      }}
    >
      <div className="lane" style={{ width: step * ids.length + gap }}>
        {visible.map((id, offset) => {
          const index = offset + start,
            item = cache.get(id);
          const left = gap + step * index;
          if (!item) return <Card key={id} className="pending-card" style={{ left }} />;
          return (
            <Clip
              key={id}
              item={item}
              left={left}
              source={data!.apps[item.app]}
              boardColor={board?.color}
              compact={compact}
              count={ids.length}
              index={index}
              number={numbers && index >= seed && index < seed + 9 ? index - seed + 1 : 0}
              selected={sel.selected.has(id)}
              clock={clock}
            />
          );
        })}
        {moveBefore !== null && (
          <motion.div className="drop-marker" animate={{ left: moveBefore * step + gap / 2 }} />
        )}
      </div>
    </div>
  );
}
