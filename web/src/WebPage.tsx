import { useEffect, useRef, useState } from "react";
import { AlertCircle, Globe2, RotateCw } from "lucide-react";
import { Loader } from "@/components/motion/loader";
import { Button } from "./Kit";
import { bridge } from "./bridge";
import { app } from "./controller";

type Phase = "loading" | "ready" | "failed" | "blocked";
let sequence = 0;
export function WebPage({ id, host }: { id: string; host: string }) {
  const [attempt, retry] = useState(0);
  return <Page key={id + "-" + attempt} id={id} host={host} retry={() => retry((n) => n + 1)} />;
}
function Page({ id, host, retry }: { id: string; host: string; retry: () => void }) {
  const t = app.t;
  const node = useRef<HTMLDivElement>(null);
  const [token] = useState(() => "web-" + ++sequence);
  const [active, setActive] = useState(false);
  const [phase, setPhase] = useState<Phase>("loading");
  useEffect(() => {
    let live = true;
    let mount = 0,
      timeout = 0;
    const activate = () => {
      // Fast arrow navigation should not contact all intervening sites.
      mount = window.setTimeout(() => {
        if (!live) return;
        setActive(true);
        timeout = window.setTimeout(() => {
          if (live) setPhase("failed");
        }, 18000);
      }, 155);
    };
    const listener = bridge.listen<{ token: string; phase: Phase }>("web-page", ({ payload }) => {
      if (!live || payload.token !== token) return;
      clearTimeout(timeout);
      setPhase(payload.phase);
    });
    void listener.then(
      () => {
        if (live) activate();
      },
      () => {
        if (live) setPhase("failed");
      },
    );
    return () => {
      live = false;
      clearTimeout(mount);
      clearTimeout(timeout);
      void listener.then(
        (unlisten) => unlisten(),
        () => {},
      );
    };
  }, [token]);
  useEffect(() => {
    if (phase !== "ready") return;
    let delta = 0,
      frame = 0;
    const scroll = (amount: number) => {
      delta += amount;
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          void bridge.scrollPage(token, delta).catch(() => {});
          delta = 0;
        });
    };
    const keys = (event: KeyboardEvent) => {
      if (
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing ||
        event.defaultPrevented
      )
        return;
      const el = node.current;
      if (!el) return;
      const page = Math.max(100, el.clientHeight - 55);
      const step: Record<string, number> = { ArrowDown: 72, ArrowUp: -72, PageDown: page, PageUp: -page };
      if (Object.hasOwn(step, event.key)) {
        event.preventDefault();
        event.stopPropagation();
        scroll(step[event.key]);
      }
    };
    const wheel = (event: WheelEvent) => {
      const box = node.current?.getBoundingClientRect();
      if (
        !box ||
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom ||
        !event.deltaY
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      scroll(event.deltaY * (event.deltaMode === 1 ? 26 : event.deltaMode === 2 ? box.height * 0.82 : 1));
    };
    window.addEventListener("keydown", keys, true);
    window.addEventListener("wheel", wheel, { capture: true, passive: false });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", keys, true);
      window.removeEventListener("wheel", wheel, true);
    };
  }, [phase, token]);
  const show = active && (phase === "loading" || phase === "ready");
  return (
    <div
      className="web-page"
      ref={node}
      data-web-id={show ? id : undefined}
      data-web-token={show ? token : undefined}
      data-phase={phase}
      aria-label={t("网页预览", "Web preview") + " · " + host}
      aria-busy={phase === "loading"}
    >
      {phase === "loading" ? (
        <div className="web-message" role="status">
          <Loader size={24} />
          <strong>{t("正在打开 ", "Opening ") + host}</strong>
        </div>
      ) : phase !== "ready" ? (
        <div className="web-message" role="status">
          {phase === "blocked" ? <Globe2 size={26} /> : <AlertCircle size={26} />}
          <strong>
            {phase === "blocked"
              ? t("此地址不支持内嵌预览", "This address cannot be previewed here")
              : t("无法加载网页", "Page unavailable")}
          </strong>
          <span>{t("可以用默认浏览器打开此链接。", "You can open the link in your browser.")}</span>
          {phase === "failed" && (
            <Button onClick={retry}>
              <RotateCw size={13} />
              {t("重新加载", "Reload")}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
