import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import {
  CircleX,
  History,
  Search,
  Pin,
  Plus,
  Clipboard,
  Pause,
  ScanFace,
  AlertCircle,
  SearchX,
  Play,
  ChevronRight,
} from "lucide-react";
import { Card } from "@/components/motion/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { AnimatedBadge } from "@/components/motion/animated-badge";
import { cn } from "@/lib/utils";
import { SPRING_PRESS, EASE_OUT } from "@/lib/ease";
import { app, run, useModel } from "./controller";
import { cue } from "./audio";
import { BoardMark, Button, IconButton, Field, TagIcon } from "./Kit";
import { geometry, options, suggest, clamp } from "./domain";
import type { Board, Tag } from "./types";
import { Rail, clearDrag, moving } from "./Clips";
import { contextAt, ContextPopup, FilterMenu, MoreMenu } from "./Menus";
import { useKeyboard } from "./keys";

const barSpring = { type: "spring", stiffness: 520, damping: 42, mass: 0.86 } as const;
function SearchBar() {
  const { data, query } = useModel();
  const reduce = useReducedMotion();
  const { tags, text, search } = query;
  const t = app.t;
  const [focused, setFocused] = useState(false);
  const [index, setIndex] = useState(-1);
  const [ime, setIME] = useState(false);
  const [wide, setWide] = useState(window.innerWidth >= 800);
  const track = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const filters = useMemo(() => options(data!, app.t), [data]);
  const found = useMemo(
    () => (!ime && focused ? suggest(filters, query) : []),
    [filters, query, focused, ime],
  );
  useEffect(() => {
    const adjust = () => setWide(innerWidth >= 800);
    window.addEventListener("resize", adjust);
    return () => window.removeEventListener("resize", adjust);
  }, []);
  useEffect(() => {
    setIndex(found.length && found[0].label.toLowerCase() === text.toLowerCase() ? 0 : -1);
  }, [found, text]);
  useLayoutEffect(() => {
    if (track.current) track.current.scrollLeft = track.current.scrollWidth;
  }, [tags]);
  function keyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (!search || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Backspace" && !text && tags.length) app.toggleTag(tags[tags.length - 1]);
    else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && found.length) {
      const dir = e.key === "ArrowDown" ? 1 : -1;
      setIndex((i) =>
        i === -1 ? (dir === 1 ? 0 : found.length - 1) : (i + dir + found.length) % found.length,
      );
      cue("tick", 0.45);
    } else if (e.key === "Enter" && found[index]) app.toggleTag(found[index]);
    else if (
      e.key === "Enter" ||
      e.key === "ArrowDown" ||
      (e.key === "ArrowRight" && e.currentTarget.selectionStart === text.length)
    ) {
      app.focus();
    } else return;
    e.stopPropagation();
    e.preventDefault();
  }
  return (
    <motion.div
      className={cn("search-slot", search && "opened")}
      initial={false}
      animate={{ width: search ? (wide ? 410 : Math.min(340, innerWidth - 144)) : 32 }}
      transition={reduce ? { duration: 0 } : barSpring}
    >
      <motion.div
        className="search-wrap"
        animate={{ opacity: search ? 1 : 0 }}
        initial={false}
        transition={{ duration: 0.14 }}
      >
        <Search size={16} className="search-glyph" />
        <div className="tag-track" ref={track}>
          <AnimatePresence initial={false}>
            {tags.map((tag: Tag) => (
              <motion.span
                key={tag.type + tag.value}
                initial={{ opacity: 0, scale: 0.82 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.87 }}
                transition={SPRING_PRESS}
              >
                <Button
                  className="filter-tag"
                  variant="ghost"
                  sound={false}
                  onClick={() => app.toggleTag(tag)}
                  aria-label={t("移除", "Remove ") + tag.label}
                >
                  <TagIcon tag={tag} />
                  {tag.label}
                </Button>
              </motion.span>
            ))}
          </AnimatePresence>
        </div>
        <div className="query-text">
          <Field
            ref={input}
            id="search-text"
            value={text}
            placeholder={t("搜索", "Search")}
            aria-label={t("搜索历史和收藏板", "Search history and pinboards")}
            onChange={(value) => app.search(value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onCompositionStart={() => {
              setIME(true);
              if (!search) app.search("");
            }}
            onCompositionEnd={() => setIME(false)}
            onKeyDown={keyDown}
            classNames={{ field: "search-input" }}
          />
          <AnimatePresence>
            {!!found.length && search && (
              <motion.div
                key="suggestions"
                data-frame
                className="suggestions"
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.13 }}
              >
                <Card className="suggestion-list">
                  {found.map((tag, i) => (
                    <Button
                      size="sm"
                      variant="ghost"
                      className={cn("suggestion", index === i && "hovered")}
                      sound={false}
                      key={tag.type + tag.value}
                      onPointerEnter={() => setIndex(i)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => app.toggleTag(tag)}
                    >
                      <TagIcon tag={tag} />
                      <span>
                        <strong>{tag.label.slice(0, text.length)}</strong>
                        {tag.label.slice(text.length)}
                      </span>
                    </Button>
                  ))}
                </Card>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        {search && (
          <>
            {(tags.length > 0 || text) && (
              <IconButton
                sound={false}
                label={t("清除搜索", "Clear search")}
                tip={false}
                onClick={() => {
                  app.search("", []);
                  cue("dismiss");
                }}
              >
                <CircleX />
              </IconButton>
            )}
            <FilterMenu />
          </>
        )}
      </motion.div>
      {!search && (
        <IconButton
          id="begin-search"
          label={t("搜索", "Search") + "  Ctrl F"}
          onClick={() => app.search("")}
          sound={false}
        >
          <Search />
        </IconButton>
      )}
    </motion.div>
  );
}
function BoardTabs() {
  const { data, query } = useModel();
  const { boards } = data!;
  const t = app.t;
  const dragProps = (board: Board) => ({
    draggable: true,
    onDragStart: (e: DragEvent<HTMLButtonElement>) => {
      moving.board = board.id;
      e.dataTransfer.setData("application/x-rustpaste-board", board.id);
      e.dataTransfer.effectAllowed = "move";
      e.currentTarget.classList.add("dragging");
      cue("lift");
    },
    onDragEnd: clearDrag,
    onDragOver: (e: DragEvent<HTMLButtonElement>) => {
      if ((!moving.board && !moving.ids.length) || moving.board === board.id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      e.currentTarget.classList.add(moving.ids.length ? "over" : "edge");
    },
    onDragLeave: (e: DragEvent<HTMLButtonElement>) => e.currentTarget.classList.remove("over", "edge"),
    onDrop: (e: DragEvent<HTMLButtonElement>) => {
      e.preventDefault();
      if (moving.ids.length) run(app.pin(moving.ids, board.id));
      else if (moving.board && moving.board !== board.id) {
        const r = e.currentTarget.getBoundingClientRect();
        const ids = boards.map((b) => b.id).filter((id) => id !== moving.board);
        ids.splice(ids.indexOf(board.id) + (e.clientX > r.left + r.width / 2 ? 1 : 0), 0, moving.board);
        run(app.mutate({ op: "reorderBoards", ids }));
      }
      clearDrag();
    },
  });
  return (
    <Tabs
      className="board-tabs"
      variant="pill"
      sound
      value={query.search ? "search" : query.board || "history"}
      onValueChange={(v: string) => run(app.switchTo(v === "history" ? "" : v))}
      labels={{ scrollLeft: t("向左滚动", "Scroll left"), scrollRight: t("向右滚动", "Scroll right") }}
    >
      <TabsList
        className="board-list"
        wrapperClassName="board-viewport"
        aria-label={t("收藏板", "Pinboards")}
        onWheel={(e) => {
          const host = e.currentTarget.parentElement;
          if (host && Math.abs(e.deltaY) > Math.abs(e.deltaX)) host.scrollLeft += e.deltaY;
        }}
      >
        <TabsTrigger
          value="history"
          data-board=""
          indicatorClassName="board-indicator"
          className="board-tab clipboard-tab"
          aria-label={t("剪贴板", "Clipboard")}
          icon={<History size={16} />}
          onContextMenu={(e) => contextAt(e, "board", "")}
        >
          <span className="tab-name">{t("剪贴板", "Clipboard")}</span>
        </TabsTrigger>
        {boards.map((board) => (
          <TabsTrigger
            value={board.id}
            key={board.id}
            className="board-tab"
            indicatorClassName="board-indicator"
            aria-label={board.title}
            data-board={board.id}
            title={board.title}
            icon={<BoardMark board={board} />}
            onContextMenu={(e) => contextAt(e, "board", board.id)}
            {...dragProps(board)}
          >
            <span className="tab-name">{board.title}</span>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
function Toolbar() {
  const { query, data } = useModel();
  const t = app.t;
  return (
    <header className={cn("bar", query.search && "is-searching", !data!.recording && "paused")}>
      <div className="tools">
        <SearchBar />
        <BoardTabs />
        {!query.search && (
          <div
            className="add-pinboard"
            onDragOver={(e) => {
              if (moving.ids.length) {
                e.preventDefault();
                e.currentTarget.classList.add("over");
              }
            }}
            onDragLeave={(e) => e.currentTarget.classList.remove("over")}
            onDrop={(e) => {
              if (moving.ids.length) {
                e.preventDefault();
                app.show({ kind: "board", ids: moving.ids });
                clearDrag();
              }
            }}
          >
            <IconButton
              id="new-board"
              label={t("新建收藏板", "New Pinboard") + "  Ctrl ⇧ N"}
              onClick={() => app.show({ kind: "board" })}
            >
              <Plus />
            </IconButton>
          </div>
        )}
      </div>
      <div className="end-tools">
        {data!.recording && (!data!.shortcut || !data!.listener) && (
          <IconButton
            label={t("检查快捷键和系统权限", "Review shortcuts and permissions")}
            onClick={() => app.settings("keys")}
          >
            <AlertCircle />
          </IconButton>
        )}
        {!data!.recording && (
          <Button className="paused-status" variant="ghost" onClick={() => run(app.pause(0))}>
            <AnimatedBadge status="warning" size="sm" icon={<Pause size={11} fill="currentColor" />}>
              {t("已暂停", "Paused")}
            </AnimatedBadge>
          </Button>
        )}
        <MoreMenu />
      </div>
    </header>
  );
}
function Empty() {
  const { data, query } = useModel();
  const t = app.t,
    board = app.board;
  const locked = !app.canView;
  const Symbol = locked
    ? ScanFace
    : query.search
      ? SearchX
      : board
        ? Pin
        : !data!.recording
          ? Pause
          : Clipboard;
  const title = locked
    ? t("“" + board?.title + "”已锁定", "“" + board?.title + "” is locked")
    : query.search
      ? t("没有匹配的内容", "No results")
      : board
        ? t("空收藏板", "Empty pinboard")
        : !data!.recording
          ? t("记录已暂停", "Recording paused")
          : t("剪贴板历史为空", "Your clipboard is empty");
  return (
    <motion.div
      key={title}
      className="empty"
      initial={{ opacity: 0, y: 5 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22 }}
    >
      <span className={cn("empty-symbol", locked && "locked")}>
        <Symbol size={31} strokeWidth={1.55} />
      </span>
      <strong>{title}</strong>
      {locked ? (
        <Button onClick={() => run(app.verify(board!.id))}>
          {t("使用 Windows Hello 解锁", "Unlock with Windows Hello")}
          <ChevronRight size={14} />
        </Button>
      ) : query.search ? (
        <p>{t("更换关键词或移除筛选条件。", "Try another search or remove a filter.")}</p>
      ) : board ? (
        <Button onClick={() => app.show({ kind: "edit", id: "" })}>
          <Plus size={14} />
          {t("新建文本", "New text item")}
        </Button>
      ) : !data!.recording ? (
        <Button onClick={() => run(app.pause(0))}>
          <Play size={13} />
          {t("继续记录", "Resume recording")}
        </Button>
      ) : (
        <p>
          {t(
            "复制文字、链接、图像或文件后，会显示在这里。",
            "Copy text, links, images or files to see them here.",
          )}
        </p>
      )}
    </motion.div>
  );
}
export function Panel() {
  const { data, visible, ids, dialog } = useModel();
  const reduced = useReducedMotion();
  const [viewport, setViewport] = useState([innerWidth, innerHeight]);
  const [sizing, resize] = useState<number | null>(null);
  const drag = useRef<{ y: number; h: number } | null>(null);
  useEffect(() => {
    const onResize = () => setViewport([innerWidth, innerHeight]);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useKeyboard();
  const metrics = geometry(viewport[0], viewport[1], sizing ?? data!.prefs.size);
  const { side, step, gap, inset, toolbar, height } = metrics;
  return (
    <>
      <AnimatePresence>
        {visible && dialog?.kind !== "settings" && dialog?.kind !== "transfer" && (
          <motion.main
            id="deck"
            aria-label="RustPaste"
            key="deck"
            initial={reduced ? false : { opacity: 0, y: height * 0.72, scale: 0.992 }}
            animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: 0.245, ease: EASE_OUT } }}
            exit={{ opacity: 0, y: height * 0.48, transition: { duration: reduced ? 0 : 0.12 } }}
            className={cn("glass-base", sizing !== null && "resizing", metrics.compact && "compact")}
            style={
              {
                height,
                left: inset,
                right: inset,
                bottom: inset,
                "--side": side + "px",
                "--step": step + "px",
                "--gap": gap + "px",
                "--bar": toolbar + "px",
                "--ring": clamp(side * 0.0165, 3, 5) + "px",
                "--clip-radius": clamp(side * 0.0625, 12, 24) + "px",
              } as CSSProperties
            }
          >
            <div
              role="separator"
              aria-label={app.t("拖动改变面板高度，双击复原", "Drag to resize. Double-click to reset.")}
              aria-orientation="horizontal"
              id="grip"
              onPointerDown={(e) => {
                if (e.button === 0) {
                  drag.current = { y: e.screenY, h: side };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }
              }}
              onPointerMove={(e) => {
                if (drag.current) {
                  const { y, h } = drag.current;
                  resize(clamp(Math.round(h + (y - e.screenY) * 0.82), 100, 520));
                }
              }}
              onLostPointerCapture={() => {
                drag.current = null;
                if (sizing !== null) run(app.configure({ size: side }).finally(() => resize(null)));
              }}
              onDoubleClick={() => {
                cue("snap");
                resize(null);
                run(app.configure({ size: 0 }));
              }}
            />
            <Toolbar />
            <Rail layout={metrics} />
            {!ids.length && <Empty />}
          </motion.main>
        )}
      </AnimatePresence>
      <ContextPopup />
    </>
  );
}
