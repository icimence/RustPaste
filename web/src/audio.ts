// Every cue uses the local beUI Sound Kit and its shared master gain.
import { copySound } from "@/lib/sounds/copy";
import { closeSound } from "@/lib/sounds/close";
import { openSound } from "@/lib/sounds/open";
import { dropSound } from "@/lib/sounds/drop";
import { liftSound } from "@/lib/sounds/lift";
import { errorSound } from "@/lib/sounds/error";
import { successSound } from "@/lib/sounds/success";
import { deleteSound } from "@/lib/sounds/delete";
import { selectSound } from "@/lib/sounds/select";
import { lockSound } from "@/lib/sounds/lock";
import { unlockSound } from "@/lib/sounds/unlock";
import { tickSound } from "@/lib/sounds/tick";
import { dockSound } from "@/lib/sounds/dock";
import { snapSound } from "@/lib/sounds/snap";
import { revealSound } from "@/lib/sounds/reveal";
import { navigateSound } from "@/lib/sounds/navigate";
import { expandSound } from "@/lib/sounds/expand";
import { collapseSound } from "@/lib/sounds/collapse";
import { swipeSound } from "@/lib/sounds/swipe";
import { checkSound } from "@/lib/sounds/check";
import { dismissSound } from "@/lib/sounds/dismiss";
import { tapSound } from "@/lib/sounds/tap";
import { switchSound } from "@/lib/sounds/switch";
import { trashSound } from "@/lib/sounds/trash";

const effects = {
  copy: copySound,
  close: closeSound,
  open: openSound,
  drop: dropSound,
  lift: liftSound,
  error: errorSound,
  success: successSound,
  delete: deleteSound,
  select: selectSound,
  lock: lockSound,
  unlock: unlockSound,
  tick: tickSound,
  dock: dockSound,
  snap: snapSound,
  reveal: revealSound,
  navigate: navigateSound,
  expand: expandSound,
  collapse: collapseSound,
  swipe: swipeSound,
  check: checkSound,
  dismiss: dismissSound,
  tap: tapSound,
  switch: switchSound,
  trash: trashSound,
};
let last = 0;
export function cue(name: keyof typeof effects, volume = 0.84) {
  // Arrow-key repeats should not create a backlog of tick sounds.
  const now = performance.now();
  if (name === "tick" && now - last < 60) return;
  if (name === "tick") last = now;
  try {
    effects[name].play({ volume });
  } catch {
    /* Audio devices are optional. */
  }
}
