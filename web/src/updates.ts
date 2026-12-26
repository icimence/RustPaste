import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type UpdatePhase =
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "downloading"
  | "ready"
  | "offline"
  | "rejected"
  | "installBlocked"
  | "installFailed"
  | "installing";
type Status = {
  phase: UpdatePhase;
  version: string;
  checkedAt: number;
  progress: number;
  portable: boolean;
};
let value: Status = { phase: "idle", version: "", checkedAt: 0, progress: 0, portable: false };
const changes = new Set<() => void>();
function subscribe(fn: () => void) {
  changes.add(fn);
  return () => {
    changes.delete(fn);
  };
}
function save(next: Status) {
  value = next;
  for (const notify of changes) notify();
}
// Keep update events isolated from the clip store. An offline check must not
// touch the selected item, search field, sound engine or any visible window.
export async function trackUpdates() {
  try {
    await listen<Status>("update-status", (event) => save(event.payload));
    const initial = value;
    const status = await invoke<Status>("update_status");
    if (status && initial === value) save(status);
  } catch {
    /* Updates are optional; the library can run entirely offline. */
  }
}
export const useUpdate = () => useSyncExternalStore(subscribe, () => value);
export const useUpdateHint = () =>
  useSyncExternalStore(subscribe, () =>
    ["ready", "available", "installBlocked"].includes(value.phase) ? value.version : "",
  );
export function requestUpdate(action: "check" | "download" | "install") {
  void invoke("update_action", { action }).catch(() => {
    save({ ...value, phase: action === "install" ? "installFailed" : "offline" });
  });
}
