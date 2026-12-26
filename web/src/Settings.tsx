import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  Settings2,
  ShieldCheck,
  Keyboard,
  Cloud,
  Info,
  Volume2,
  Clipboard,
  Command,
  Pin,
  History,
  X,
  Copy,
  PanelBottomOpen,
  ArrowDownToLine,
  Trash2,
  Plus,
  Minus,
  FolderOpen,
  RefreshCcw,
  Monitor,
  ChevronRight,
  LockKeyhole,
  type LucideIcon,
} from "lucide-react";
import { AnimatedBadge } from "@/components/motion/animated-badge";
import { InlineSlider } from "@/components/motion/range-slider-inline";
import { MuteToggle } from "@/components/motion/mute-toggle";
import { EASE_OUT, SPRING_PRESS } from "@/lib/ease";
import { cn } from "@/lib/utils";
import { app, report, run, useModel } from "./controller";
import { requestUpdate, useUpdate } from "./updates";
import notices from "../NOTICE.txt?raw";
import { bridge } from "./bridge";
import { cue } from "./audio";
import { combo } from "./domain";
import {
  Button,
  Brand,
  Field,
  Toggle,
  Choice,
  Steps,
  Kbd,
  Group,
  Row,
  IconButton,
  Modal,
  ConfirmButton,
  AppIcon,
} from "./Kit";
import type { Prefs, Translate, SettingsTab, Connection, Modifier, Board, VaultOp } from "./types";

const durations = (t: Translate) =>
  [
    [1, t("1 天", "1 Day")],
    [7, t("1 周", "1 Week")],
    [30, t("1 个月", "1 Month")],
    [365, t("1 年", "1 Year")],
    [0, t("永久", "Forever")],
  ] as const;

function UpdateMode({
  value,
  onChange,
}: {
  value: Prefs["updates"];
  onChange: (value: Prefs["updates"]) => void | Promise<void>;
}) {
  const t = app.t;
  return (
    <Choice
      label={t("自动更新", "Automatic updates")}
      value={value}
      values={[
        ["auto", t("自动下载", "Auto-download")],
        ["notify", t("仅检查", "Check only")],
        ["manual", t("手动", "Manual")],
      ]}
      onChange={onChange}
    />
  );
}

export function Welcome() {
  const { data } = useModel();
  const t = app.t;
  const [keep, setKeep] = useState(data!.prefs.keep);
  const [updates, setUpdates] = useState(data!.prefs.updates);
  const [saving, setSaving] = useState(false);
  const finish = async (record: boolean) => {
    if (saving) return;
    setSaving(true);
    try {
      await app.configure({ keep, updates }, record);
    } finally {
      setSaving(false);
    }
  };
  const label = t("欢迎使用 RustPaste", "Welcome to RustPaste");
  return (
    <Modal className="welcome" title={label} dismissible={false}>
      <div className="welcome-top">
        <div className="app-bloom">
          <Brand />
        </div>
        <div>
          <h1>{label}</h1>
          <p>{t("在任何应用里，找回刚才复制的内容。", "Return to anything you copied, in any app.")}</p>
        </div>
      </div>
      <Steps
        steps={[
          [
            Clipboard,
            t("照常复制", "Copy as usual"),
            t("保存文字、链接、图像、颜色和文件路径。", "Save text, links, images, colors and file paths."),
          ],
          [
            Keyboard,
            t("随时打开剪贴板", "Open your clipboard"),
            data!.shortcut ? (
              <span className="shortcut-line">
                <Kbd keys={app.prefs.shortcut} />
                {t("唤起面板，键入搜索，回车粘贴。", "Type to search, Enter to paste.")}
              </span>
            ) : (
              t(
                "单击托盘图标打开面板，在设置中更换快捷键。",
                "Click the tray icon and choose a free shortcut in Settings.",
              )
            ),
          ],
          [
            Pin,
            t("固定常用内容", "Pin what you reuse"),
            t(
              "点击 + 新建收藏板，把卡片拖到板名上。",
              "Create a pinboard with +, then drag cards onto it.",
            ),
          ],
        ]}
      />
      <Group>
        <Row title={t("历史保留时间", "Keep history")} icon={History}>
          <Choice
            label={t("历史保留时间", "Keep history")}
            value={keep}
            values={durations(t)}
            onChange={setKeep}
          />
        </Row>
        <Row title={t("从 GitHub 更新", "Updates from GitHub")} icon={RefreshCcw}>
          <UpdateMode value={updates} onChange={setUpdates} />
        </Row>
      </Group>
      <p className="small-print">
        <ShieldCheck size={16} />
        {t(
          "记录在本机加密保存。部分密码可能无法自动识别，可在隐私设置中排除指定应用。",
          "History is encrypted locally. Some passwords cannot be detected. Exclude apps in Privacy.",
        )}
      </p>
      {!data!.listener && (
        <p className="error">
          {t(
            "暂时无法订阅剪贴板变化，请稍后重启。",
            "Clipboard notifications are unavailable. Restart to try again.",
          )}
        </p>
      )}
      <div className="form-actions">
        <Button disabled={saving} onClick={() => run(finish(false))}>
          {t("暂不记录", "Keep Paused")}
        </Button>
        <ConfirmButton action={() => finish(true)} disabled={saving || !data!.listener}>
          {t("开始记录", "Start Recording")}
          <ChevronRight size={15} />
        </ConfirmButton>
      </div>
    </Modal>
  );
}

type Flag =
  | "direct"
  | "plain"
  | "startup"
  | "screen"
  | "previews"
  | "webQuickLook"
  | "ocr"
  | "confidential"
  | "transient"
  | "captureSound";
function Preference({ field, title, help }: { field: Flag; title: string; help?: string }) {
  const { data } = useModel();
  return (
    <Row title={title} description={help}>
      <Toggle
        label={title}
        checked={data!.prefs[field]}
        onChange={(value) => app.configure({ [field]: value })}
      />
    </Row>
  );
}
function General() {
  const t = app.t,
    p = app.prefs;
  const { data } = useModel();
  const keep = (value: number) => {
    if (value > 0 && (p.keep === 0 || value < p.keep) && data!.total) {
      app.show({
        kind: "prompt",
        label: t("缩短保留时间？", "Shorten history retention?"),
        body: t(
          "新期限之前的历史将被清除。已固定的内容不受影响。此操作无法撤销。",
          "Older history will be erased. Pinned items stay. This cannot be undone.",
        ),
        accept: t("清除并应用", "Erase and Apply"),
        danger: true,
        run: () => app.configure({ keep: value }),
      });
    } else return app.configure({ keep: value });
  };
  return (
    <>
      <Group>
        <Row title={t("语言", "Language")}>
          <Choice
            label={t("语言", "Language")}
            value={p.lang}
            values={[
              ["zh", "简体中文"],
              ["en", "English"],
            ]}
            onChange={(lang) => app.configure({ lang })}
          />
        </Row>
        <Row title={t("外观", "Appearance")}>
          <Choice
            label={t("外观", "Appearance")}
            value={p.theme}
            values={[
              ["system", t("跟随系统", "System")],
              ["light", t("浅色", "Light")],
              ["dark", t("深色", "Dark")],
            ]}
            onChange={(theme) => app.configure({ theme })}
          />
        </Row>
        <Row
          title={t("面板高度", "Panel height")}
          description={t(
            "拖动面板顶边，向下缩小进入紧凑模式。",
            "Drag the top edge down for compact mode.",
          )}
        >
          <Button onClick={() => run(app.configure({ size: 0 }))} disabled={!p.size}>
            {t("恢复默认", "Reset")}
          </Button>
        </Row>
      </Group>
      <Group>
        <Preference field="startup" title={t("登录时启动", "Launch at sign-in")} />
        <Preference
          field="direct"
          title={t("直接粘贴到应用", "Paste directly to apps")}
          help={t("关闭后只更新系统剪贴板。", "When off, selections are copied only.")}
        />
        <Preference field="plain" title={t("总是以纯文本粘贴", "Always paste as plain text")} />
      </Group>
      <Group>
        <Row
          title={t("历史保留时间", "Keep history")}
          description={t("固定到收藏板的内容永不过期。", "Pinned items do not expire.")}
        >
          <Choice
            label={t("历史保留时间", "Keep history")}
            values={durations(t)}
            value={p.keep}
            onChange={keep}
          />
        </Row>
        <Row
          title={t("剪贴板历史", "Clipboard history")}
          description={data!.total.toLocaleString() + t(" 条记录", " items")}
        >
          <Button onClick={() => app.erase()} disabled={!data!.total}>
            {t("清空历史…", "Erase History…")}
          </Button>
        </Row>
      </Group>
    </>
  );
}
function Privacy() {
  const t = app.t;
  const { data } = useModel();
  const [name, setName] = useState("");
  const ignored = data!.prefs.ignored;
  const add = async (value: string) => {
    const next = value.trim().toLowerCase();
    if (!next) return;
    if (/[\\/:*?"<>|]/.test(next)) throw t("请输入程序文件名", "Use the executable name");
    const key = next.endsWith(".exe") ? next : next + ".exe";
    if (!ignored.includes(key)) await app.configure({ ignored: [...ignored, key] });
    setName("");
  };
  return (
    <>
      <Group>
        <Preference
          field="screen"
          title={t("共享屏幕时显示", "Show during screen sharing")}
          help={t(
            "关闭后，请求 Windows 在支持的录屏与截图工具中隐藏内容。",
            "When off, ask Windows to hide the panel in supported capture tools.",
          )}
        />
        <Preference
          field="previews"
          title={t("复制时生成链接缩略图", "Fetch link thumbnails on copy")}
          help={t(
            "访问复制的公开 HTTPS 链接。可能触发一次性链接或网站统计。",
            "Visits public HTTPS links. May activate one-time links or website analytics.",
          )}
        />
        <Preference
          field="webQuickLook"
          title={t("空格预览网页", "Web pages in Quick Look")}
          help={t(
            "在快速查看中用独立的 WebView2 加载所选网址。访问页面可能触发一次性链接。",
            "Load the selected URL in a separate WebView2 when previewing it. This can activate one-time links.",
          )}
        />
        <Preference
          field="ocr"
          title={t("搜索图像中的文字", "Search text in images")}
          help={t("使用设备上的 Windows 文字识别组件。", "Uses local Windows text recognition.")}
        />
      </Group>
      <Group>
        <Preference
          field="confidential"
          title={t("忽略机密内容", "Ignore confidential content")}
          help={t(
            "跳过被标为敏感的内容。部分应用不会标记密码。",
            "Skip marked sensitive items. Some apps do not mark passwords.",
          )}
        />
        <Preference field="transient" title={t("忽略临时内容", "Ignore transient content")} />
      </Group>
      <Group>
        <Row
          title={t("忽略应用", "Ignore Applications")}
          description={t("此后从下列应用复制的内容不会被保存。", "Ignore future copies from these apps.")}
        />
        <div className="ignored-list">
          <AnimatePresence initial={false}>
            {ignored.map((item) => (
              <motion.div
                layout
                key={item}
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 36 }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.16 }}
              >
                <span className="small-source">
                  <AppIcon source={data!.apps[item] || { icon: "", color: "#9298a5", label: item }} />
                </span>
                <span className="exe-name">{item}</span>
                <IconButton
                  label={t("移除 ", "Remove ") + item}
                  onClick={() => run(app.configure({ ignored: ignored.filter((k) => k !== item) }))}
                >
                  <Minus />
                </IconButton>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
        <form
          className="apps-form"
          onSubmit={(e) => {
            e.preventDefault();
            run(add(name));
          }}
        >
          <Field
            placeholder={t("输入程序名，如 app.exe", "App name, e.g. app.exe")}
            aria-label={t("程序文件名", "Executable")}
            className="grow min-w-0"
            value={name}
            maxLength={128}
            onChange={setName}
          />
          <IconButton label={t("添加", "Add")} type="submit" disabled={!name.trim()}>
            <Plus />
          </IconButton>
          <IconButton
            label={t("选择应用", "Choose App")}
            onClick={() => run(bridge.pickApp().then((key) => add(key || "")))}
          >
            <FolderOpen />
          </IconButton>
        </form>
      </Group>
    </>
  );
}
function Audio() {
  const t = app.t,
    p = app.prefs;
  const [volume, setVolume] = useState(p.volume);
  const [playing, listen] = useState("");
  const clear = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(clear.current), []);
  const delay = useRef<number | undefined>(undefined);
  const change = (n: number) => {
    setVolume(n);
    clearTimeout(delay.current);
    delay.current = window.setTimeout(
      () =>
        run(
          app.configure({ volume: Math.round(n) }).then(() => {
            if (n) cue("tap");
          }),
        ),
      110,
    );
  };
  return (
    <>
      <Group>
        <Row
          title={t("界面音效", "Interface sounds")}
          description={t(
            "由 beUI 在设备上合成，音量独立于系统设置。",
            "beUI synthesizes these cues locally. Volume is app-specific.",
          )}
        >
          <MuteToggle
            muted={!p.sound}
            sound
            onMutedChange={(v) => run(app.configure({ sound: !v }))}
            labels={{ mute: t("静音", "Mute") }}
            className="mute-toggle"
          />
        </Row>
        <div className="volume-row">
          <InlineSlider
            label={t("音量", "Volume")}
            min={0}
            max={100}
            value={volume}
            format={(n) => Math.round(n) + "%"}
            onValueChange={change}
            disabled={!p.sound}
            sound
            showTicks={false}
          />
        </div>
        <Preference
          field="captureSound"
          title={t("复制时提示", "Sound on capture")}
          help={t("每次保存新的剪贴板内容时播放提示。", "Play a cue when a new clip is recorded.")}
        />
      </Group>
      <h3>{t("试听音效", "Listen to cues")}</h3>
      <div className="sound-tiles">
        {(
          [
            ["open", PanelBottomOpen, t("呼出面板", "Open panel"), "#0088ff"],
            ["copy", Copy, t("复制", "Copy"), "#5856d6"],
            ["dock", Pin, t("固定", "Pin"), "#dc771d"],
            ["drop", ArrowDownToLine, t("放置", "Drop"), "#18a176"],
            ["lock", LockKeyhole, t("锁定", "Lock"), "#748299"],
            ["delete", Trash2, t("删除", "Delete"), "#ef4b58"],
          ] as const
        ).map(([name, Icon, title, color]) => (
          <Button
            aria-label={title}
            className="sound-tile"
            key={name}
            disabled={!p.sound || volume === 0}
            sound={false}
            onClick={() => {
              cue(name);
              listen(name);
              clearTimeout(clear.current);
              clear.current = window.setTimeout(() => listen(""), 650);
            }}
          >
            <span className="note-glyph" style={{ color, background: color + "18" }}>
              <Icon size={17} />
            </span>
            <span>{title}</span>
            {playing === name ? (
              <span className="bars" style={{ color }}>
                {[0, 1, 2, 3].map((n) => (
                  <motion.span
                    key={n}
                    initial={{ scaleY: 0.3 }}
                    animate={{ scaleY: [0.22, 1, 0.44, 0.86, 0.2] }}
                    transition={{ duration: 0.48, delay: n * 0.035 }}
                  />
                ))}
              </span>
            ) : (
              <Volume2 className="listen-icon" size={14} />
            )}
          </Button>
        ))}
      </div>
    </>
  );
}
type Hotkey = "shortcut" | "stackKey" | "nextBoard" | "prevBoard";
const defaults = {
  shortcut: "Ctrl+Alt+V",
  stackKey: "Ctrl+Alt+C",
  nextBoard: "Ctrl+ArrowRight",
  prevBoard: "Ctrl+ArrowLeft",
  quick: "Ctrl" as const,
  plainKey: "Shift" as const,
};
function Recorder({ field, title }: { field: Hotkey; title: string }) {
  const t = app.t;
  const [active, setActive] = useState(false);
  return (
    <Button
      className={cn("key-recorder", active && "active")}
      aria-label={title}
      onClick={() => setActive(true)}
      onBlur={() => setActive(false)}
      onKeyDown={(e) => {
        if (!active) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") {
          setActive(false);
          return;
        }
        const value = combo(e.nativeEvent);
        if (!value) return;
        if (!(e.ctrlKey || e.altKey)) return report(t("请按住 Ctrl 或 Alt", "Include Ctrl or Alt"));
        setActive(false);
        run(app.configure({ [field]: value }));
      }}
    >
      {active ? t("按下快捷键…", "Press keys…") : <Kbd keys={app.prefs[field]} />}
    </Button>
  );
}
function Shortcuts() {
  const { data } = useModel();
  const t = app.t,
    p = data!.prefs;
  const modifier = (field: "quick" | "plainKey", value: Modifier) => {
    const other = field === "quick" ? "plainKey" : "quick";
    return app.configure(p[other] === value ? { [field]: value, [other]: p[field] } : { [field]: value });
  };
  const mods = [
    ["Ctrl", "Ctrl"],
    ["Alt", "Alt"],
    ["Shift", "Shift"],
  ] as const;
  const hotkeys: [Hotkey, string, boolean][] = [
    ["shortcut", t("唤起 RustPaste", "Activate RustPaste"), data!.shortcut],
    ["stackKey", t("唤起粘贴栈", "Activate Paste Stack"), data!.stackShortcut],
    ["prevBoard", t("上一个收藏板", "Previous pinboard"), true],
    ["nextBoard", t("下一个收藏板", "Next pinboard"), true],
  ];
  return (
    <>
      <Group>
        {hotkeys.map(([field, label, ok]) => (
          <Row
            key={field}
            title={label}
            description={
              ok ? undefined : t("未能注册，请选择其他组合。", "Unavailable. Choose another combination.")
            }
          >
            <Recorder title={label} field={field} />
          </Row>
        ))}
      </Group>
      <Group>
        <Row
          title={t("快速粘贴", "Quick paste")}
          description={t("按住并配合数字 1 至 9。", "Hold with a number from 1 to 9.")}
        >
          <Choice
            label={t("快速粘贴修饰键", "Quick paste modifier")}
            values={mods}
            value={p.quick}
            onChange={(v) => modifier("quick", v)}
          />
        </Row>
        <Row
          title={t("纯文本模式", "Plain text mode")}
          description={t("按住后回车或双击。", "Hold with Enter or double-click.")}
        >
          <Choice
            label={t("纯文本修饰键", "Plain text modifier")}
            values={mods}
            value={p.plainKey}
            onChange={(v) => modifier("plainKey", v)}
          />
        </Row>
      </Group>
      <Button className="self-start" onClick={() => run(app.configure(defaults))}>
        {t("恢复默认快捷键", "Restore defaults")}
      </Button>
      <Group>
        {[
          ["快速查看", "Quick Look", "Space"],
          ["粘贴", "Paste", "Enter"],
          ["编辑", "Edit", "Ctrl+E"],
          ["重命名", "Rename", "Ctrl+R"],
          ["新建文本", "New text", "Ctrl+N"],
          ["搜索和筛选", "Search and filters", "Ctrl+F"],
          ["跳转到原列表", "Show in list", "Ctrl+G"],
          ["新建收藏板", "New pinboard", "Ctrl+Shift+N"],
          ["暂停或继续", "Pause or resume", "Ctrl+T"],
          ["粘贴整个栈", "Paste all", "Ctrl+Alt+Shift+V"],
          ["撤销", "Undo", "Ctrl+Z"],
          ["锁定收藏板", "Lock pinboards", "Ctrl+Shift+L"],
        ].map(([zh, en, keys]) => (
          <Row key={keys} title={t(zh, en)}>
            <Kbd keys={keys} />
          </Row>
        ))}
      </Group>
    </>
  );
}

function ConnectionRow({ channel }: { channel: Connection }) {
  const { id, board, owner, writable, path, lastSync } = channel;
  const t = app.t;
  const label = board ? app.boardById(board)?.title : t("个人同步", "Personal sync");
  const role = board
    ? owner
      ? t("所有者", "Owner")
      : writable
        ? t("可编辑", "Can edit")
        : t("只读", "Read only")
    : t("个人历史和普通收藏板", "Private history and regular pinboards");
  function disconnect() {
    app.show({
      kind: "prompt",
      label: t("断开同步？", "Disconnect sync?"),
      body: t(
        "本机副本与文件夹里的文件都会保留。要阻止他人访问，请另行调整文件夹权限。",
        "Local copies and sync files will remain. To revoke access, change folder permissions with the storage provider.",
      ),
      accept: t("断开", "Disconnect"),
      run: async () => {
        await app.sync({ op: "disconnect", id });
        app.settings("sync");
      },
    });
  }
  return (
    <Group className="connection">
      <Row title={label} description={role}>
        <ConfirmButton action={() => app.sync({ op: "sync", id })}>
          <RefreshCcw size={14} />
          {t("同步", "Sync")}
        </ConfirmButton>
        <Button onClick={disconnect}>{t("断开", "Disconnect")}</Button>
      </Row>
      <div className="path">{path}\Connect.rpsync</div>
      <small>
        {t("上次同步  ", "Last sync  ")}
        {new Date(lastSync).toLocaleString()}
      </small>
    </Group>
  );
}
function Sync() {
  const { data } = useModel();
  const t = app.t;
  const [name, setName] = useState(app.prefs.device);
  const connected = data!.connections.some((c) => !c.board);
  const action = (operation: VaultOp, label: string) => (
    <Button onClick={() => app.show({ kind: "transfer", operation })}>{label}</Button>
  );
  return (
    <>
      <Group>
        <Row
          title={t("设备名称", "Device name")}
          icon={Monitor}
          description={t("用于标记此后复制的内容。", "Applies to future copies.")}
        >
          <Field
            value={name}
            onChange={setName}
            maxLength={60}
            aria-label={t("设备名称", "Device name")}
            className="device-name"
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            onBlur={() => {
              if (name.trim()) run(app.configure({ device: name.trim() }));
              else setName(app.prefs.device);
            }}
          />
        </Row>
      </Group>
      <p className="small-print">
        {t(
          "选择 OneDrive 等已同步的个人文件夹，在另一台电脑上用 RustPaste 打开同一份 Connect.rpsync。每分钟检查一次更改。",
          "Choose a folder synced by OneDrive or another provider. Open its Connect.rpsync in RustPaste on the other PC. Changes are checked once a minute.",
        )}
      </p>
      {data!.connections.map((c) => (
        <ConnectionRow key={c.id} channel={c} />
      ))}
      <Group>
        {!connected && (
          <>
            <Row
              title={t("个人同步", "Personal sync")}
              description={t("不包含锁定板和共享板。", "Excludes locked and shared pinboards.")}
            >
              {action("create", t("新建…", "Create…"))}
            </Row>
            <Row title={t("连接个人资料库", "Connect library")}>
              {action("join", t("连接…", "Connect…"))}
            </Row>
          </>
        )}
        <Row
          title={t("加入共享收藏板", "Join a shared pinboard")}
          description={t("右键点击收藏板可以共享。", "Right-click a pinboard to share it.")}
        >
          {action("joinShared", t("加入…", "Join…"))}
        </Row>
      </Group>
      <Group>
        <Row
          title={t("加密备份", "Encrypted backup")}
          description={t(
            "导出历史和未锁定的收藏板。文件仅保存路径。",
            "Includes history and unlocked boards. Files are kept as paths.",
          )}
        >
          {action("backup", t("导出…", "Export…"))}
        </Row>
        <Row
          title={t("恢复备份", "Restore backup")}
          description={t("只导入本地缺失的记录。", "Only missing items are imported.")}
        >
          {action("restore", t("导入…", "Import…"))}
        </Row>
      </Group>
    </>
  );
}
export function VaultDialog({ operation: op, board }: { operation: VaultOp; board?: Board }) {
  const t = app.t;
  const title = {
    backup: t("导出加密备份", "Export encrypted backup"),
    restore: t("恢复备份", "Restore backup"),
    join: t("连接个人同步", "Connect library"),
    joinShared: t("加入共享收藏板", "Join a shared pinboard"),
    create: board
      ? t("共享“" + board.title + "”", "Share “" + board.title + "”")
      : t("开启个人同步", "Enable personal sync"),
  }[op];
  const info = {
    backup: t(
      "保管好密码，遗失后无法恢复。锁定的收藏板不参与备份。",
      "Keep your password safe. Locked pinboards are excluded. A lost password cannot be recovered.",
    ),
    restore: t(
      "从 RustPaste 备份文件恢复记录，不会替换已有内容。",
      "Restore a RustPaste backup. Items already on this PC are not replaced.",
    ),
    join: t(
      "选择其他电脑的 Connect.rpsync。两边的历史和普通收藏板会合并，后续编辑与删除也会同步。",
      "Choose Connect.rpsync from your other PC. Your histories and regular pinboards will merge. Changes and deletions will sync.",
    ),
    joinShared: t(
      "在信任的共享文件夹中选择 Connect.rpsync。对可编辑收藏板的修改和删除也会同步。",
      "Choose Connect.rpsync from a trusted shared folder. Edits and deletions will sync for writable boards.",
    ),
    create: board
      ? t(
          "在所选目录中新建加密文件夹，只包含此板。请在存储服务上配置访问权限，并单独向成员提供密码。",
          "Create an encrypted subfolder containing only this board. Set permissions through your storage provider and share the password separately.",
        )
      : t(
          "请选择个人目录。能访问同步目录且知道密码的人可以读取和修改你的历史与普通收藏板。",
          "Choose a private folder. Anyone with access to it and the password can read and change your history and regular pinboards.",
        ),
  }[op];
  const [secret, setSecret] = useState(""),
    [confirm, setConfirm] = useState("");
  const [edit, setEdit] = useState("read");
  const [error, setError] = useState("");
  const creating = op === "create" || op === "backup";
  const submit = async () => {
    if (Array.from(secret).length < 10) {
      setError(t("密码请至少输入 10 个字符", "Use 10 or more characters."));
      return;
    }
    if (creating && secret !== confirm) {
      setError(t("两次输入的密码不一致", "Passwords do not match."));
      return;
    }
    setError("");
    const password = secret;
    setSecret("");
    setConfirm("");
    const result = await app.sync({ op, board: board?.id, password, editable: edit === "edit" });
    if (result !== null) app.settings("sync");
  };
  return (
    <Modal title={title} className="form-dialog">
      <span className="form-symbol">
        <LockKeyhole />
      </span>
      <h2>{title}</h2>
      <p>{info}</p>
      <Field
        autoFocus
        type="password"
        autoComplete="new-password"
        maxLength={1024}
        label={t("独立密码", "Password")}
        placeholder={t("至少 10 个字符", "At least 10 characters")}
        value={secret}
        onChange={setSecret}
      />
      {creating && (
        <Field
          type="password"
          autoComplete="new-password"
          label={t("确认密码", "Confirm password")}
          value={confirm}
          maxLength={1024}
          onChange={setConfirm}
        />
      )}
      {board && (
        <Row title={t("其他成员", "Other members")}>
          <Choice
            label={t("其他成员权限", "Access")}
            value={edit}
            values={[
              ["read", t("只读", "Read only")],
              ["edit", t("可编辑", "Can edit")],
            ]}
            onChange={setEdit}
          />
        </Row>
      )}
      {error && <p className="error">{error}</p>}
      <div className="form-actions">
        <Button onClick={() => app.settings("sync")}>{t("取消", "Cancel")}</Button>
        <ConfirmButton action={submit}>
          {op === "create" ? t("选择文件夹…", "Choose folder…") : t("选择文件…", "Choose file…")}
        </ConfirmButton>
      </div>
    </Modal>
  );
}
function UpdatePanel() {
  const t = app.t;
  const update = useUpdate();
  const { phase, version, progress, checkedAt } = update;
  const mode = app.prefs.updates;
  const busy = ["checking", "downloading", "installing"].includes(phase);
  const ready = phase === "ready" || phase === "installBlocked" || phase === "installFailed";
  const action = ready ? "install" : phase === "available" ? "download" : "check";
  const label = busy
    ? phase === "checking"
      ? t("检查中", "Checking")
      : phase === "installing"
        ? t("正在安装", "Installing")
        : t("下载中", "Downloading")
    : ready
      ? t("安装并重启", "Install & restart")
      : phase === "available"
        ? t("下载更新", "Download")
        : t("检查更新", "Check now");
  const detail = {
    idle:
      mode === "manual"
        ? t("仅在你点击检查时连接 GitHub。", "Only check GitHub on request.")
        : t("从 GitHub 检查稳定版。", "Checks stable releases on GitHub."),
    checking: t("正在连接 GitHub…", "Checking GitHub…"),
    current:
      t("已是最新版本", "Up to date") +
      (checkedAt
        ? " · " + new Date(checkedAt).toLocaleDateString(app.prefs.lang === "zh" ? "zh-CN" : "en-US")
        : ""),
    available: t("有新版本 ", "New version ") + version,
    downloading: t("正在后台下载 ", "Downloading ") + version + (progress ? " · " + progress + "%" : ""),
    ready: t("已验证版本 ", "Verified version ") + version,
    offline:
      t("暂时无法检查或下载更新。", "Could not reach GitHub.") +
      (mode === "manual" ? "" : t("稍后自动重试。", " Retrying later.")),
    rejected: t("更新验证未通过，已保留当前版本。", "Update verification failed. Current version kept."),
    installBlocked: t(
      "请先完成粘贴或同步，关闭粘贴栈后再试。",
      "Finish pasting or syncing and close the stack first.",
    ),
    installFailed: t("暂时无法安装，请稍后重试。", "Could not install. Try again later."),
    installing: t("完成后会重新启动。", "Restarting after installation."),
  }[phase];
  return (
    <Group className="update-panel">
      <Row
        title={t("软件更新", "Software update")}
        description={<span data-testid="update-detail">{detail}</span>}
      >
        <Button
          disabled={busy}
          sound={false}
          variant={ready || phase === "available" ? "primary" : "secondary"}
          onClick={() => requestUpdate(action)}
        >
          {busy && <RefreshCcw size={14} className="motion-safe:animate-spin" />}
          {label}
        </Button>
      </Row>
      <Row
        title={t("自动更新", "Automatic updates")}
        description={t("安装前由你确认，不会自动重启。", "You decide when to install and restart.")}
      >
        <UpdateMode value={mode} onChange={(updates) => app.configure({ updates })} />
      </Row>
    </Group>
  );
}
function About() {
  const t = app.t;
  const [open, setOpen] = useState(false);
  if (open)
    return (
      <>
        <Button className="self-start" onClick={() => setOpen(false)}>
          {t("返回", "Back")}
        </Button>
        <pre className="license-copy">{notices}</pre>
      </>
    );
  return (
    <div className="about">
      <Brand />
      <h1>RustPaste</h1>
      <AnimatedBadge status="info" showIcon={false}>
        {app.get().data!.version} · Windows
      </AnimatedBadge>
      <code>github.com/icimence/RustPaste</code>
      <UpdatePanel />
      <div className="licenses">
        <strong>MIT License</strong>
        <p>
          RustPaste © 2026 icimence and RustPaste contributors
          <br />
          beUI © 2026 Saurabh Chauhan
        </p>
        <Button onClick={() => setOpen(true)}>{t("查看开源许可", "Open-source notices")}</Button>
      </div>
    </div>
  );
}
export function Settings({ tab }: { tab: SettingsTab }) {
  useModel();
  const t = app.t,
    reduce = useReducedMotion();
  const panes: [SettingsTab, LucideIcon, string, () => React.ReactNode][] = [
    ["general", Settings2, t("通用", "General"), General],
    ["privacy", ShieldCheck, t("隐私", "Privacy"), Privacy],
    ["keys", Keyboard, t("快捷键", "Shortcuts"), Shortcuts],
    ["audio", Volume2, t("声音", "Sounds"), Audio],
    ["sync", Cloud, t("同步与备份", "Sync & Backup"), Sync],
    ["about", Info, t("关于", "About"), About],
  ];
  const [, , label, Page] = panes.find((p) => p[0] === tab)!;
  const title = t("设置", "Settings");
  return (
    <Modal title={title} className="settings-window">
      <nav className="preferences-nav">
        <div className="sidebar-heading">
          <Brand />
          <strong>RustPaste</strong>
        </div>
        {panes.map(([k, Icon, name]) => (
          <Button
            sound={false}
            variant="ghost"
            key={k}
            className="nav-button"
            aria-pressed={k === tab}
            onClick={() => {
              if (k !== tab) {
                cue("navigate", 0.65);
                app.settings(k);
              }
            }}
          >
            {k === tab && (
              <motion.span layoutId="sidebar-marker" className="sidebar-marker" transition={SPRING_PRESS} />
            )}
            <Icon size={17} />
            <span>{name}</span>
          </Button>
        ))}
      </nav>
      <section className="preferences-content">
        <header>
          <h2>{label}</h2>
          <IconButton label={t("关闭设置", "Close settings")} onClick={() => app.close()}>
            <X />
          </IconButton>
        </header>
        <AnimatePresence initial={false} mode="wait">
          <motion.div
            key={tab}
            className="preferences-pane"
            initial={{ opacity: 0, y: reduce ? 0 : 5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12, ease: EASE_OUT }}
          >
            <Page />
          </motion.div>
        </AnimatePresence>
      </section>
    </Modal>
  );
}
