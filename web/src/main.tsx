import { lazy, Suspense, useEffect, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "motion/react";
import { Toaster } from "@/components/motion/animated-toast-stack";
import { TooltipProvider } from "@/components/motion/tooltip";
import { SoundProvider } from "@/lib/sound";
import { retainAudioContext } from "@/lib/audio-context";
import { app, report, run, useModel } from "./controller";
import { bridge, isStack } from "./bridge";
import { trackFrames } from "./frame";
import { trackUpdates } from "./updates";
import { Panel } from "./Panel";
import "./theme.css";
import "./panel.css";
import "./windows.css";

const Dialogs = lazy(() => import("./Editors").then((m) => ({ default: m.Dialogs })));
const StackWindow = lazy(() => import("./Stack").then((m) => ({ default: m.StackWindow })));
const Welcome = lazy(() => import("./Settings").then((m) => ({ default: m.Welcome })));

function Ready() {
  useEffect(() => {
    run(app.ready());
  }, []);
  return null;
}

function Desktop() {
  const { data, visible, dialog } = useModel();
  const prefs = data!.prefs;
  const t = app.t;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const auto = matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      root.lang = prefs.lang === "en" ? "en" : "zh-CN";
      root.classList.toggle("dark", prefs.theme === "dark" || (prefs.theme === "system" && auto.matches));
      root.classList.toggle("acrylic", data!.acrylic);
      root.classList.toggle("rounded-glass", data!.roundedGlass);
      root.classList.toggle("stack-view", isStack);
    };
    sync();
    auto.addEventListener("change", sync);
    return () => auto.removeEventListener("change", sync);
  }, [data!.acrylic, data!.roundedGlass, prefs.lang, prefs.theme]);
  useEffect(() => retainAudioContext(), []);
  return (
    <MotionConfig reducedMotion="user">
      <SoundProvider enabled={prefs.sound} volume={prefs.volume / 100}>
        <TooltipProvider delay={480}>
          <Suspense fallback={null}>
            {isStack ? (
              <StackWindow />
            ) : data!.needsSetup ? (
              visible ? (
                <Welcome />
              ) : null
            ) : (
              <>
                <Panel />
                {dialog && (
                  <Suspense fallback={null}>
                    <Dialogs />
                  </Suspense>
                )}
              </>
            )}
            <Ready />
          </Suspense>
          <Toaster
            position={isStack ? "bottom-center" : "bottom-right"}
            duration={2600}
            maxVisible={2}
            offset={isStack ? 8 : 34}
            labels={{ dismiss: t("关闭提示", "Dismiss"), region: t("通知", "Notifications") }}
            classNames={{ surface: "notice-surface", root: "toast-layer" }}
          />
        </TooltipProvider>
      </SoundProvider>
    </MotionConfig>
  );
}

window.addEventListener("unhandledrejection", (event) => {
  report(event.reason);
});
document.addEventListener("contextmenu", (e) => {
  if (!(e.target as HTMLElement).closest("input,textarea,[contenteditable]")) e.preventDefault();
});
trackFrames();
if (!isStack) void trackUpdates();
app
  .start()
  .then(() => {
    createRoot(document.getElementById("root")!).render(<Desktop />);
  })
  .catch(() => {
    void bridge.failure();
  });
