/**
 * Voice calls between two screens.
 *
 * A call normally belongs to its chat screen. On Android, the screen can go
 * away while the call has to go on, for example when Android destroys the
 * window while the screen is off. This module keeps that one call, hands it to
 * the next screen of the same chat, and ends it if none comes. It also keeps
 * the reason why a call ended while nobody was looking. All of it is in memory
 * only, so it is gone when the app's process ends, just like the call.
 */

import { AppState } from "react-native";
import type { UIMessage } from "ai";
import { note } from "@overtchat/shared/diagnostics";
import { i18n } from "@overtchat/shared/i18n";
import type { CallEndReason, MobileVoiceSession, VoiceState } from "./session";

/**
 * What a chat screen does with what its call brings: a new message, the whole
 * chat loaded again, a chat that is now saved on the server, and new speaking
 * times.
 */
export type VoiceScreen = {
  onMessage: (message: UIMessage) => void;
  onRefresh: (messages: UIMessage[]) => void;
  onPersisted: () => void;
  onSpeakingSaved: () => void;
};

/**
 * A call together with what is needed to move it from one screen to another.
 */
export type VoiceCall = {
  chatId: string;
  projectId: string | null;
  /**
   * The chat was not saved yet when its screen went away. The next screen needs
   * that to open it the right way.
   */
  isNew: boolean;
  session: MobileVoiceSession;
  /** Null while no screen shows the call. */
  screen: { readonly current: VoiceScreen } | null;
  /**
   * False once another server is in use. It is asked when a screen takes the
   * call over, when a kept reason is shown, and before the chat of a held call
   * is offered to be opened.
   */
  isCurrent: () => boolean;
  /** Stops hearing the End button of the notification. */
  stopListening: () => void;
};

/** What is needed to open the chat of a call again. */
export type HeldVoiceChat = { id: string; isNew: boolean; projectId: string | null };

/**
 * With the app in front, a call that no chat screen shows ends after this long,
 * in milliseconds. Otherwise the microphone would stay on with nothing on the
 * screen that says so.
 */
export const UNSEEN_CALL_LIMIT_MS = 30_000;

/**
 * The one call that goes on without a screen. With the app out of sight, a
 * chat screen can go away without anybody leaving the chat, for example when
 * Android destroys the window. The next screen of that chat takes the call over.
 */
let held: { call: VoiceCall; stopWatching: () => void } | null = null;
/** Who wants to hear of a call that lost its screen. */
const listeners = new Set<(chat: HeldVoiceChat) => void>();

/** Why a call ended that no screen showed. The next screen of its chat says it. */
let unseenEnd: { call: VoiceCall; chat: HeldVoiceChat; error: string } | null = null;

/**
 * Settled when every call that was closed so far has ended completely. The
 * sound closes early in that. With a connection, it also waits until the server
 * has let go of the session and the last answer is saved, which can take more
 * than 15 seconds. It never fails.
 */
let closing: Promise<unknown> = Promise.resolve();

/**
 * Ends a call for good and lets go of everything that listens to it.
 *
 * It returns at once; whoever needs the sound engine waits with
 * `voiceCallsClosed`. `end` is called here, before `dispose` does it too,
 * because `dispose` returns no promise to wait for. A failure to end is ignored
 * here, because the call itself has noted it and there is no screen to show it.
 *
 * @param reason - for the log, and to decide whether the person hears a signal.
 */
export function closeVoiceCall(call: VoiceCall, reason: CallEndReason): void {
  call.stopListening();
  // The session has noted what went wrong. The next call only has to wait until it is over.
  closing = Promise.all([closing, call.session.end(reason).catch(() => {})]);
  call.session.dispose(reason);
}

/**
 * Waits until all calls that were closed have ended completely, see `closing`.
 *
 * All calls share one sound engine, so a new one waits for the ones before it.
 * Otherwise the old one, which closes a little later, would close the new one's
 * microphone.
 */
export async function voiceCallsClosed(): Promise<void> {
  await closing;
}

/**
 * The chat of a call, as a screen needs it to open it. A chat that was new
 * counts as saved once something was said, because the server saves it with the
 * first message.
 */
const chatOf = ({ chatId, projectId, isNew, session }: VoiceCall): HeldVoiceChat =>
  ({ id: chatId, isNew: isNew && !session.hasSpoken, projectId });

/**
 * Tells every listener about the chat that should be opened now, if there is
 * one: the one of a call without a screen, or of a call that ended unseen.
 */
function announce(): void {
  const chat = heldVoiceChat();
  if (chat) for (const listener of listeners) listener(chat);
}

/**
 * Keeps what a call says about its end, for a call that ended out of sight, and
 * asks for its chat to be opened so that it can be read.
 *
 * Does nothing if the call ended without a reason to tell. A call that had
 * given up on its connection has no error text of its own, so it gets the one
 * for a lost connection. Only the newest reason is kept.
 */
export function keepVoiceCallError(call: VoiceCall): void {
  const { error, status } = call.session.getSnapshot();
  const reason = error ?? (status === "disconnected" ? i18n.t("chat.mobile.voice.lostConnection") : null);
  if (!reason) return;
  unseenEnd = { call, chat: chatOf(call), error: reason };
  announce();
}

/**
 * Hands the kept reason to a screen of that chat, once.
 *
 * @param chatId - the chat that is opened. For any other chat, the reason
 *   stays.
 * @returns the text for the person, or null if there is none, or if it belongs
 *   to another server. That one is dropped as well.
 */
export function takeVoiceCallError(chatId: string): string | null {
  if (unseenEnd?.chat.id !== chatId) return null;
  const { call, error } = unseenEnd;
  unseenEnd = null;
  return call.isCurrent() ? error : null;
}

/**
 * Lets a call go on without a screen.
 *
 * There is only one place, so a call that was held before is ended. This one
 * then goes on until it ends by itself, or something ends it: End in the
 * notification, another chat in front of the person, another call, signing out,
 * or another server. It also ends if the app is in front for
 * `UNSEEN_CALL_LIMIT_MS` and no screen takes it over. While the app is out of
 * sight there is no such limit, because a call with the screen off is what this
 * exists for. Each time the app goes out of sight, the limit starts anew.
 *
 * @param call - the call. It loses its screen here.
 * @param why - what happened to the screen, for the log.
 */
export function holdVoiceCall(call: VoiceCall, why: CallEndReason): void {
  endHeldVoiceCall("another call took its place");
  call.screen = null;
  note("voice", "the call goes on without its screen", { why });

  let timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Starts the time limit when the app is in front, and stops it when it isn't.
   * Called once at the beginning and with each change after that.
   */
  const watch = (state: string | null | undefined) => {
    clearTimeout(timer);
    if (state !== "active") return;
    timer = setTimeout(() => endHeldVoiceCall("no screen took the call over"), UNSEEN_CALL_LIMIT_MS);
  };
  const appState = AppState.addEventListener("change", watch);
  const unsubscribe = call.session.subscribe(() => {
    if (call.session.getSnapshot().status === "idle") endHeldVoiceCall("the call was over");
  });
  held = {
    call,
    stopWatching: () => {
      clearTimeout(timer);
      appState.remove();
      unsubscribe();
    },
  };
  watch(AppState.currentState);
  announce();
}

/**
 * The chat to open, so that its screen can take the call over or say why it
 * ended. A call that still runs goes before the reason of one that has ended.
 * Both count only if they belong to the server that is in use now, because their
 * chat would be missing on another one, or be somebody else's.
 *
 * @returns null if there is neither for this server.
 */
export function heldVoiceChat(): HeldVoiceChat | null {
  // A call on another server has no chat to open here. It ends by itself soon.
  if (held?.call.isCurrent()) return chatOf(held.call);
  return unseenEnd?.call.isCurrent() ? unseenEnd.chat : null;
}

/**
 * Calls back with the chat of a call that lost its screen, now or later. The
 * one who listens is the app's outer frame, which opens the chat. After a new
 * window was created, the call has been waiting already, hence the call back
 * right away.
 *
 * @returns a function that stops listening.
 */
export function onHeldVoiceChat(listener: (chat: HeldVoiceChat) => void): () => void {
  listeners.add(listener);
  const chat = heldVoiceChat();
  if (chat) listener(chat);
  return () => { listeners.delete(listener); };
}

/**
 * What the held call of a chat looks like now, without taking it over. A new
 * screen uses it for its first drawing, so that it doesn't show "no call" for a
 * moment.
 *
 * @returns null if no call of this chat is held.
 */
export function heldVoiceState(chatId: string): VoiceState | null {
  return held?.call.chatId === chatId ? held.call.session.getSnapshot() : null;
}

/**
 * Hands the call to a screen of its chat. From then on, the screen is
 * responsible for it again and this module forgets it.
 *
 * @param chatId - the chat that is on the screen.
 * @returns the running call; null if there is none for this chat, or if the
 *   server has changed. In that case the call is ended here.
 */
export function takeHeldVoiceCall(chatId: string): VoiceCall | null {
  if (held?.call.chatId !== chatId) return null;
  const { call, stopWatching } = held;
  if (!call.isCurrent()) {
    endHeldVoiceCall("the server changed");
    return null;
  }
  stopWatching();
  held = null;
  note("voice", "the chat took the call over", { status: call.session.getSnapshot().status });
  return call;
}

/**
 * Ends the held call, if there is one, and keeps what it says about its end.
 *
 * The place is emptied before the call is closed. Otherwise
 * `keepVoiceCallError`, which asks for a chat to be opened, would offer the
 * call that is just ending.
 *
 * @param reason - why, for the log. After signing out, a kept reason of an
 *   earlier call is dropped as well.
 */
export function endHeldVoiceCall(reason: CallEndReason): void {
  if (held) {
    const { call, stopWatching } = held;
    stopWatching();
    held = null;
    closeVoiceCall(call, reason);
    keepVoiceCallError(call);
  }
  // It is not for the next person who signs in.
  if (reason === "signed out") unseenEnd = null;
}
