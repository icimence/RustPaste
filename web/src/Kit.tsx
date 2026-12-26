import { forwardRef, type ReactNode, type ComponentProps, type CSSProperties, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import {
  Clipboard,
  LockKeyhole,
  Users,
  Image,
  File,
  SwatchBook,
  Link,
  Text,
  CalendarDays,
  Monitor,
  type LucideIcon,
} from "lucide-react";
import { Button as MotionButton, type ButtonProps } from "@/components/motion/button/base";
import { Switch } from "@/components/motion/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/motion/select";
import { ColorSelector, ColorSelectorList, ColorSelectorItem } from "@/components/motion/color-selector";
import { Tooltip } from "@/components/motion/tooltip";
import { Input } from "@/components/motion/input";
import { Card } from "@/components/motion/card";
import { Loader } from "@/components/motion/loader";
import { CenterMorphModal, CenterMorphModalContent } from "@/components/motion/center-morph-modal";
import { cn } from "@/lib/utils";
import { app, report, run } from "./controller";
import { keyLabel, palette } from "./domain";
import type { Board, Kind, Source, Tag } from "./types";
import { cue } from "./audio";

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(props, ref) {
  return (
    <MotionButton
      size="sm"
      variant="secondary"
      sound
      ref={ref}
      {...props}
      className={cn("app-button", props.className)}
    />
  );
});
export const IconButton = forwardRef<HTMLButtonElement, ButtonProps & { label: string; tip?: boolean }>(
  function IconButton({ label, tip = true, className, ...props }, ref) {
    const b = (
      <Button
        ref={ref}
        size="icon"
        variant="ghost"
        aria-label={label}
        {...props}
        className={cn("icon-button", className)}
      />
    );
    return tip ? (
      <Tooltip content={label} side="top" className="desktop-tooltip">
        {b}
      </Tooltip>
    ) : (
      b
    );
  },
);
export const Field = forwardRef<HTMLInputElement, ComponentProps<typeof Input>>(function Field(
  { classNames, ...props },
  ref,
) {
  return (
    <Input
      ref={ref}
      spellCheck={false}
      autoComplete="off"
      {...props}
      classNames={{ ...classNames, field: cn("text-field", classNames?.field) }}
    />
  );
});
export function Toggle({
  label,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void | Promise<void>;
  disabled?: boolean;
}) {
  return (
    <Switch
      className="app-switch"
      ariaLabel={label}
      checked={checked}
      onCheckedChange={(v) => run(Promise.resolve(onChange(v)))}
      disabled={disabled}
      sound
    />
  );
}
export function Choice<V extends string | number>({
  value,
  values,
  onChange,
  label,
  disabled = false,
}: {
  value: V;
  values: readonly (readonly [V, string])[];
  onChange: (v: V) => void | Promise<void>;
  label: string;
  disabled?: boolean;
}) {
  return (
    <Select
      sound
      className="app-select"
      value={String(value)}
      disabled={disabled}
      onValueChange={(next) => {
        const choice = values.find(([v]) => String(v) === next);
        if (choice) run(Promise.resolve(onChange(choice[0])));
      }}
    >
      <SelectTrigger className="choice-button">
        <span className="sr-only">{label}</span>
        <SelectValue placeholder={values.find(([v]) => value === v)?.[1]} />
      </SelectTrigger>
      <SelectContent className="choice-menu">
        {values.map(([k, v]) => (
          <SelectItem className="choice-option" key={k} value={String(k)}>
            {v}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
export function Colors({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const labels =
    app.prefs.lang === "en"
      ? ["Red", "Orange", "Yellow", "Green", "Blue", "Purple", "Pink", "Gray"]
      : ["红色", "橙色", "黄色", "绿色", "蓝色", "紫色", "粉色", "灰色"];
  return (
    <ColorSelector
      value={value}
      onValueChange={(color) => {
        cue("select");
        onChange(color);
      }}
    >
      <ColorSelectorList className="color-strip">
        {palette.map((c, i) => (
          <ColorSelectorItem key={c} value={c} color={c} label={labels[i]} className="paint" />
        ))}
      </ColorSelectorList>
    </ColorSelector>
  );
}
export function BoardMark({ board }: { board: Board }) {
  return (
    <span className="board-mark" style={{ "--dot": board.color } as CSSProperties}>
      {board.locked ? (
        <LockKeyhole size={10} strokeWidth={2.7} />
      ) : board.shared ? (
        <Users size={11} strokeWidth={2.6} />
      ) : null}
    </span>
  );
}
export function Brand({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={cn("brand", className)}>
      <rect width="64" height="64" rx="15" fill="#5057de" />
      <rect x="12" y="12" width="30" height="34" rx="5" fill="#aebfff" />
      <rect
        x="22"
        y="21"
        width="30"
        height="34"
        rx="5"
        fill="#fff"
        stroke="#5057de"
        strokeWidth="5"
        paintOrder="stroke"
      />
      <path d="M30 33h14m-14 9h8" stroke="#5057de" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}
export function AppIcon({ source }: { source?: Source }) {
  if (source?.icon === "rustpaste") return <Brand />;
  if (source?.icon?.startsWith("data:image/png;base64,"))
    return <img alt="" src={source.icon} draggable={false} />;
  return (
    <span className="app-letter" style={{ background: source?.color }}>
      {source?.label?.[0] ?? <Clipboard size="60%" />}
    </span>
  );
}
const kindIcons: Record<Kind, LucideIcon> = {
  text: Text,
  link: Link,
  file: File,
  color: SwatchBook,
  image: Image,
};
export function TagIcon({ tag }: { tag: Tag }) {
  if (tag.type === "board") {
    const board = app.boardById(tag.value);
    return board ? <BoardMark board={board} /> : null;
  }
  if (tag.type === "app")
    return (
      <span className="small-source">
        <AppIcon source={app.get().data!.apps[tag.value]} />
      </span>
    );
  const Symbol =
    tag.type === "date"
      ? CalendarDays
      : tag.type === "device"
        ? Monitor
        : kindIcons[tag.value as Kind] || Text;
  return <Symbol size={15} />;
}
export function Kbd({ keys }: { keys: string }) {
  return (
    <span className="keys">
      {keyLabel(keys)
        .split("+")
        .map((k) => (
          <kbd key={k}>{k}</kbd>
        ))}
    </span>
  );
}
export function Group({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <Card size="compact" variant="muted" className={cn("settings-group", className)}>
      {children}
    </Card>
  );
}
export function Row({
  title,
  description,
  children,
  icon: Svg,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  icon?: LucideIcon;
}) {
  return (
    <div className="setting-row">
      {Svg && <Svg aria-hidden size={17} />}
      <div className="row-copy">
        <div>{title}</div>
        {description && <p>{description}</p>}
      </div>
      {children}
    </div>
  );
}
export function Modal({
  title,
  className,
  children,
  onClose = () => app.close(),
  dismissible = true,
}: {
  title: string;
  className?: string;
  children: ReactNode;
  onClose?: () => void;
  dismissible?: boolean;
}) {
  return (
    <CenterMorphModal
      open
      onOpenChange={(v) => {
        if (!v && dismissible) onClose();
      }}
      labels={{ dismiss: app.t("关闭", "Dismiss"), close: app.t("关闭", "Close") }}
    >
      <CenterMorphModalContent
        ariaLabel={title}
        showCloseButton={false}
        dismissible={dismissible}
        className={cn("os-dialog max-w-none", className)}
        backdropClassName="app-backdrop"
      >
        {children}
      </CenterMorphModalContent>
    </CenterMorphModal>
  );
}
export function ConfirmButton({
  action,
  disabled,
  children,
  danger,
  className,
}: {
  action: () => Promise<unknown>;
  children: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  className?: string;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <Button
      className={cn(danger && "danger", className)}
      variant="primary"
      disabled={disabled || saving}
      onClick={async () => {
        if (saving) return;
        setSaving(true);
        try {
          await action();
        } catch (e) {
          report(e);
        } finally {
          setSaving(false);
        }
      }}
    >
      {saving ? <Loader size={16} /> : null}
      {children}
    </Button>
  );
}
export function Steps({ steps }: { steps: [LucideIcon, string, ReactNode][] }) {
  const reduced = useReducedMotion();
  return (
    <div className="getting-started">
      {steps.map(([Sym, title, body], i) => (
        <motion.div
          key={title}
          initial={reduced ? false : { opacity: 0, y: 7 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.09 + i * 0.055, duration: 0.21 }}
        >
          <span className="step-icon">
            <Sym size={18} />
          </span>
          <div>
            <strong>{title}</strong>
            <p>{body}</p>
          </div>
        </motion.div>
      ))}
    </div>
  );
}
