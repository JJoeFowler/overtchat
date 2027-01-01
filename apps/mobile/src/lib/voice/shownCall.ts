/**
 * What stands between a call and the screen that shows it.
 *
 * A call reports its sound levels almost fifty times a second, and it goes on
 * with the screen off. Each report that is drawn moves many views. In front of
 * the person that is more than anybody can see, and out of sight it would pile
 * up in memory, see onScreen.ts. So this module lets through only as much as the
 * screen can use. The call itself goes on in any case, since nothing of it
 * depends on being drawn.
 */

import type { UIMessage } from "ai";
import { forgetDrawing, isOnScreen, whenOnScreen } from "@/lib/onScreen";
import type { VoiceScreen } from "./heldCall";
import type { MobileVoiceSession, VoiceState } from "./session";

/** The shortest time between two drawings of the levels, about 12 a second. */
export const LEVELS_EVERY_MS = 80;

/** The parts of the state that only move the orb. */
const LEVELS = new Set<keyof VoiceState>(["inputLevel", "outputLevel"]);

/**
 * Which parts of the state have changed since it was last shown.
 *
 * @returns "nothing", "levels" if only those differ, otherwise "more".
 */
function difference(shown: VoiceState, now: VoiceState): "nothing" | "levels" | "more" {
  const changed = (Object.keys(now) as (keyof VoiceState)[]).filter((key) => shown[key] !== now[key]);
  if (!changed.length) return "nothing";
  return changed.every((key) => LEVELS.has(key)) ? "levels" : "more";
}

/**
 * Keeps a screen up to date with the state of a call.
 *
 * In front of the person, every change is shown at once, except for the levels:
 * they are shown every `LEVELS_EVERY_MS` at most, and the last one is always
 * shown in the end, so that the orb doesn't stop halfway. Out of sight nothing
 * is shown. When the app is back, the state of that moment is shown once.
 *
 * @param session - the call.
 * @param show - draws a state. Called once right away.
 * @returns a function that ends it.
 */
export function showCall(
  session: Pick<MobileVoiceSession, "getSnapshot" | "subscribe">,
  show: (state: VoiceState) => void,
): () => void {
  let shown = session.getSnapshot();
  let shownAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** Shows the state of now, whatever it was asked for. */
  const draw = () => {
    clearTimeout(timer);
    timer = undefined;
    shown = session.getSnapshot();
    shownAt = Date.now();
    show(shown);
  };

  const unsubscribe = session.subscribe(() => {
    const changed = difference(shown, session.getSnapshot());
    if (changed === "nothing") return;
    const wait = shownAt + LEVELS_EVERY_MS - Date.now();
    if (changed === "more" || !isOnScreen() || wait <= 0) {
      whenOnScreen(draw);
      return;
    }
    // Not longer than one turn, should somebody set the phone's clock back.
    timer ??= setTimeout(() => whenOnScreen(draw), Math.min(wait, LEVELS_EVERY_MS));
  });
  draw();

  return () => {
    unsubscribe();
    clearTimeout(timer);
    forgetDrawing(draw);
  };
}

/**
 * Stands in for the screen of a call and passes on what the call brings, but not
 * while the app is out of sight.
 *
 * Meanwhile it keeps only what is needed to catch up: the whole chat as it was
 * loaded last, and the newest form of each message that came after that. A
 * reply grows word by word under the same id, so it takes up one place however
 * long the call is. On return, the chat comes first and the messages after it,
 * then the word that something was saved.
 *
 * It isn't stopped with its screen. What a call saves after its screen has gone
 * still has to reach the lists of chats.
 *
 * @param screen - the screen, whose newest functions are used at that moment.
 */
export function screenInSight(screen: { readonly current: VoiceScreen }): { readonly current: VoiceScreen } {
  let chat: UIMessage[] | null = null;
  const messages = new Map<string, UIMessage>();
  let persisted = false;
  let speakingSaved = false;

  /** Passes on everything that was kept, and keeps nothing any more. */
  const pass = () => {
    const kept = { chat, messages: [...messages.values()], persisted, speakingSaved };
    chat = null;
    messages.clear();
    persisted = false;
    speakingSaved = false;
    if (kept.chat) screen.current.onRefresh(kept.chat);
    for (const message of kept.messages) screen.current.onMessage(message);
    if (kept.persisted) screen.current.onPersisted();
    if (kept.speakingSaved) screen.current.onSpeakingSaved();
  };

  return {
    current: {
      onMessage: (message) => {
        messages.set(message.id, message);
        whenOnScreen(pass);
      },
      onRefresh: (loaded) => {
        chat = loaded;
        // The call only loads the chat for the screen if it holds all of these.
        messages.clear();
        whenOnScreen(pass);
      },
      onPersisted: () => {
        persisted = true;
        whenOnScreen(pass);
      },
      onSpeakingSaved: () => {
        speakingSaved = true;
        whenOnScreen(pass);
      },
    },
  };
}
