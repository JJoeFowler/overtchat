/**
 * Connects a chat screen with its voice call.
 *
 * The call itself is `MobileVoiceSession`, and calls without a screen are in
 * heldCall.ts. This module makes a call for a screen, asks for the microphone,
 * and decides what happens to the call when its screen, or the whole app, goes
 * out of sight.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { useFocusEffect } from "expo-router";
import { note, noteError } from "@overtchat/shared/diagnostics";
import { CallAudio, OvertChatVoiceClient } from "@overtchat/voice-client";
import { authFetch, getApiBase } from "@/lib/api";
import { getAuthClient } from "@/lib/auth/client";
import {
  NativeVoiceAudio, nativeVoiceAvailable, onVoiceCallEndRequested, requestVoicePermission,
  voicePhoneState, voiceRunsInBackground, voiceWindowDestroyedSince, waitForVoiceForeground,
} from "./audio";
import {
  closeVoiceCall, endHeldVoiceCall, heldVoiceState, holdVoiceCall, keepVoiceCallError, takeHeldVoiceCall,
  takeVoiceCallError, UNSEEN_CALL_LIMIT_MS, voiceCallsClosed, type VoiceCall, type VoiceScreen,
} from "./heldCall";
import { screenInSight, showCall } from "./shownCall";
import { MobileVoiceSession, type CallEndReason, type VoiceOptions, type VoiceState } from "./session";

/**
 * What a chat screen gets: the state of its call and what the person can do
 * with it. None of these functions throws.
 */
export interface MobileVoiceController extends VoiceState {
  available: boolean;
  busy: boolean;
  start: (config: VoiceOptions) => Promise<void>;
  /**
   * Ends the call. True once it is over, false if it isn't known to have ended,
   * because the server refused or the screen let go of the call meanwhile.
   * Ending can then be tried again.
   */
  end: (reason: CallEndReason) => Promise<boolean>;
  /** Tries again after the call gave up on reconnecting. */
  retry: () => void;
  toggleMute: () => void;
  interrupt: () => void;
  sendMessage: (text: string) => Promise<boolean>;
  /** From the next answer on. The call goes on. */
  setReasoningLevel: (level: VoiceOptions["reasoningLevel"]) => Promise<void>;
  dismissError: () => void;
  dismissWarning: () => void;
}

/**
 * Makes a call for a chat, without starting it, and ties it to the server that
 * is in use now.
 *
 * Every HTTP request of the call goes through `request`, which refuses as soon
 * as another server is in use, so that a call can't reach into the wrong one.
 * The WebSocket for the sound is opened directly, at the address that the call
 * began with. What the call brings goes to whichever screen shows it at that
 * moment, and nowhere if there is none. From the beginning, it also hears when
 * it is ended from outside the app.
 *
 * @param chatId - the chat the call belongs to, for its whole life.
 * @returns the call without a screen. The caller sets `screen`, and later
 *   either holds the call, which goes on listening, or closes it, which ends
 *   the listening.
 */
function createCall(chatId: string): VoiceCall {
  const base = getApiBase();
  const auth = getAuthClient();
  /**
   * Whether the app still uses the server the call was made for. The sign-in
   * client is compared as an object as well, since the app makes a new one when
   * somebody changes the server, even if the address is the same afterwards.
   */
  const isCurrent = () => base === getApiBase() && auth === getAuthClient();
  /**
   * Sends a request to the call's own server, with a limit of 15 seconds until
   * the answer begins. Reading the answer has no limit, because the event
   * stream lasts as long as the call.
   *
   * A request takes one signal, and the time limit needs its own, so the
   * caller's signal is passed on to that by hand. Once the answer has begun,
   * this goes on only for the event stream. Stopping any other request then has
   * no effect.
   *
   * @param path - on the server, beginning with a slash.
   * @throws Error if the server has changed, if there is no answer in time, or
   *   if the caller stops it.
   */
  const request = async (path: string, init: RequestInit = {}) => {
    if (!isCurrent()) throw new Error("Server changed");
    const abort = new AbortController();
    /**
     * Stops this request when the caller stops theirs. Named, so that it can be
     * taken off the caller's signal again.
     */
    const forwardAbort = () => abort.abort();
    init.signal?.addEventListener("abort", forwardAbort, { once: true });
    if (init.signal?.aborted) abort.abort();
    // Bound the request handshake. The voice event body is a long-lived stream.
    const timeout = setTimeout(() => abort.abort(), 15_000);
    try {
      return await authFetch(`${base}${path}`, { ...init, signal: abort.signal } as Parameters<typeof authFetch>[1]) as unknown as Response;
    } finally {
      clearTimeout(timeout);
      // Keep the parent abort connected for the event reader's lifetime.
      if (path !== "/api/voice/events") init.signal?.removeEventListener("abort", forwardAbort);
    }
  };
  /**
   * What the screen that shows the call now wants to hear, or nothing if there
   * is none. Asked anew each time, since it can be another screen than at the
   * start.
   */
  const screen = () => call.screen?.current;
  const session = new MobileVoiceSession({
    request,
    createAudio: callbacks => new CallAudio(new NativeVoiceAudio(callbacks)),
    createClient: (grant, callbacks, audio) => new OvertChatVoiceClient(grant, {
      ...callbacks,
      onSpeakingSaved: () => screen()?.onSpeakingSaved(),
    }, {
      audio,
      websocketUrl: path => `${base.replace(/^http/, "ws")}${path}`,
      fetch: request,
      createWebSocket: async ({ url, apiKey }) => new WebSocket(url, ["realtime", `openai-insecure-api-key.${apiKey}`]) as unknown as globalThis.WebSocket,
    }),
    onMessage: message => screen()?.onMessage(message),
    onRefresh: messages => screen()?.onRefresh(messages),
    onPersisted: () => screen()?.onPersisted(),
    describePhone: voicePhoneState,
  });
  // Here and below, `end` itself notes what goes wrong, and shows it on the screen of the call.
  const endRequested = onVoiceCallEndRequested(reason => void session.end(reason).catch(() => {}));
  const call: VoiceCall = {
    chatId, projectId: null, isNew: false, session, screen: null, isCurrent,
    stopListening: () => endRequested?.remove(),
  };
  return call;
}

/**
 * Whether a screen goes away without anybody having left it.
 *
 * With the app out of sight nobody can have left the chat on purpose. A new
 * window can be in front before the screen of the destroyed one is gone, so the
 * app being in front proves nothing by itself: a window that was destroyed
 * since the screen appeared counts as unseen as well.
 *
 * @param shownSince - when the screen appeared, in milliseconds since 1970.
 */
function goesUnseen(shownSince: number): boolean {
  return AppState.currentState === "background" || voiceWindowDestroyedSince(shownSince);
}

/**
 * Whether a call goes on when its screen goes away or loses focus.
 *
 * There must be a call that is worth keeping, so not one that is over, is
 * ending or has given up. Android's service must be running, since the
 * microphone would fall silent without it. And nobody may have left the chat on
 * purpose, because leaving a chat ends its call.
 */
function outlivesScreen(session: MobileVoiceSession, shownSince: number): boolean {
  const { status } = session.getSnapshot();
  if (status === "idle" || status === "ending" || status === "disconnected") return false;
  return voiceRunsInBackground() && goesUnseen(shownSince);
}

/**
 * The voice call of a chat screen.
 *
 * **Taking over.** When the screen appears, it takes over a call of its chat
 * that lost its screen, or makes a new one that waits for `start`. If such a
 * call has ended meanwhile, its reason is shown here. A held call of another
 * chat ends as soon as this one is really in front of the person.
 *
 * **Letting go.** When the screen goes away, the call goes on without it if
 * nobody left the chat on purpose (`outlivesScreen`); otherwise it ends. The
 * same question is asked when the screen only loses its focus, for example to a
 * page above it. A call that keeps going under something else ends after
 * `UNSEEN_CALL_LIMIT_MS` with the app in front, so that the microphone doesn't
 * stay on with nothing on the screen that says so.
 *
 * **The app leaves the screen.** With Android's service, nothing happens.
 * Without it, and on iOS, the call ends, as its microphone would be silent. Any
 * state of the app but "active" counts, so also "inactive", which iOS reports
 * for a moment when something covers the app. A call that has given up stays,
 * so that Retry is still there afterwards. A start that is still being prepared
 * is cancelled only by "background". While Android asks for the permission, the
 * app is in the background as well, and that must not cancel the start.
 *
 * **The controls.** They pass on to the session, and do nothing without one.
 * `start` is the only one with steps of its own. A thinking level is also
 * remembered here, for a call that is only being prepared.
 *
 * **What is kept where.** The state of the call is copied from the session into
 * React's state, since the session lives longer than the screen. That copy, and
 * the messages for the chat, wait while the app is out of sight, see
 * shownCall.ts. Decisions about the call therefore ask the session and not the
 * copy. The rest are refs, because the effects have to read the newest value
 * without running again: running again would let go of the call.
 * `permissionAttempt` changes whenever a start that is still preparing should no
 * longer count.
 *
 * @param options - the chat, and what the screen does with what the call
 *   brings. It may be a new object with each drawing; the newest one is used.
 * @returns the state of the call and its controls. `busy` is true from the
 *   moment the button is pressed until the call is over, so that nothing else
 *   starts meanwhile.
 */
export function useMobileVoice(options: VoiceScreen & {
  chatId: string;
  projectId: string | null;
  /** The server does not have the chat yet. */
  isNew: boolean;
}): MobileVoiceController {
  const latest = useRef(options);
  latest.current = options;
  const controller = useRef<MobileVoiceSession | null>(null);
  const shownSince = useRef(0);
  const focused = useRef(false);
  const covered = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const permissionAttempt = useRef(0);
  const preparingPermission = useRef<number | null>(null);
  /**
   * The thinking level that was chosen last. `start` forgets it at its
   * beginning, and gives the call the one that was chosen since then, while
   * Android asked for the microphone.
   */
  const chosenLevel = useRef<VoiceOptions["reasoningLevel"] | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [state, setState] = useState<VoiceState>(() => heldVoiceState(options.chatId)
    ?? { status: "idle", muted: false, error: null, warning: null, inputLevel: 0, outputLevel: 0, pendingText: null, cleanupPending: false });

  /**
   * With the app in front, a call ends when something else covers its chat for
   * long.
   *
   * Called when the chat appears, when the app's state changes, and when the
   * focus is lost out of sight. Each time, the wait begins anew, or stops if
   * the app isn't in front. Whether the chat is really covered is only checked
   * at the end, because it can come back into sight without any call of this.
   */
  const limitCovered = useCallback((session: MobileVoiceSession, appState: string | null | undefined) => {
    clearTimeout(covered.current);
    if (appState !== "active") return;
    covered.current = setTimeout(() => {
      if (!focused.current) void session.end("something covered the chat too long").catch(() => {});
    }, UNSEEN_CALL_LIMIT_MS);
  }, []);

  useEffect(() => {
    shownSince.current = Date.now();
    const adopted = takeHeldVoiceCall(options.chatId);
    const call = adopted ?? createCall(options.chatId);
    call.screen = screenInSight(latest);
    const current = call.session;
    controller.current = current;
    if (adopted) void current.catchUp();
    const unseenError = takeVoiceCallError(options.chatId);
    if (unseenError && !adopted) current.showError(unseenError);

    /**
     * Ends a held call of another chat, once this chat is really in front.
     *
     * In front of the person is another chat than the call's, so they have left
     * that one. While the app is out of sight, a chat can be drawn without
     * anybody seeing it, and that proves nothing.
     */
    const leaveOtherChat = () => {
      if (AppState.currentState === "active") endHeldVoiceCall("another chat was opened");
    };
    leaveOtherChat();
    const stopShowing = showCall(current, setState);
    // The chat can be drawn, or come back into sight, under something else.
    limitCovered(current, AppState.currentState);
    const appState = AppState.addEventListener("change", next => {
      limitCovered(current, next);
      if (next === "active") {
        leaveOtherChat();
        return;
      }
      // Android keeps a call going behind its notification, for example with the screen off.
      if (next === "background" && voiceRunsInBackground()) return;
      // Nothing is running any more, and Retry should still be there afterwards.
      if (current.getSnapshot().status === "disconnected") return;

      // Android's permission activity pauses this activity. No call exists yet;
      // let the permission result settle before enforcing foreground startup.
      if (next === "background" && (Platform.OS !== "android" || preparingPermission.current === null)) {
        permissionAttempt.current++;
        setPreparing(false);
      }
      void current.end("left the app without a background call").catch(() => {});
    });
    return () => {
      permissionAttempt.current++;
      clearTimeout(covered.current);
      stopShowing();
      appState.remove();
      if (controller.current === current) controller.current = null;
      // Whoever opens the chat again needs to know these, and only the screen
      // does.
      call.projectId = latest.current.projectId;
      call.isNew = latest.current.isNew;
      if (outlivesScreen(current, shownSince.current)) {
        holdVoiceCall(call, "the chat closed");
        return;
      }
      // It is about to be closed, so its reason would be lost with the screen.
      if (goesUnseen(shownSince.current)) keepVoiceCallError(call);
      closeVoiceCall(call, "the chat closed");
    };
  }, [options.chatId, limitCovered]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => {
      focused.current = false;
      permissionAttempt.current++;
      setPreparing(false);
      const current = controller.current;
      if (!current) return;
      if (outlivesScreen(current, shownSince.current)) {
        note("voice", "the chat lost focus out of sight, and the call goes on");
        limitCovered(current, AppState.currentState);
        return;
      }
      void current.end("the screen lost focus").catch(() => {});
    };
  }, [limitCovered]));

  /**
   * Starts the call after the person has pressed the button.
   *
   * Does nothing, without a message, if a start is being prepared already, if
   * the chat isn't in focus, or if there is a call.
   *
   * First a call that is held without a screen is ended, and it waits until
   * every earlier call has ended completely. Then Android asks for the
   * microphone if it has to, which puts the app out of sight for a moment, so
   * this waits until it is back in front. Only then the call starts. Whether
   * the person has ended it or gone away meanwhile is checked twice: before
   * Android is asked, and once the app is back in front.
   *
   * A thinking level that was chosen while Android was asking replaces the one
   * in the settings. Errors on the way are noted and shown on the screen, and not
   * thrown. If the person has moved on meanwhile, they are only noted.
   */
  const start = async (config: VoiceOptions) => {
    if (preparing || !focused.current || controller.current?.getSnapshot().status !== "idle") return;
    const attempt = ++permissionAttempt.current;
    const current = controller.current;
    setPreparing(true);
    chosenLevel.current = null;
    setPermissionError(null);
    try {
      endHeldVoiceCall("another chat was opened");
      await voiceCallsClosed();
      if (attempt !== permissionAttempt.current) return;
      preparingPermission.current = attempt;
      const requested = await requestVoicePermission();
      await waitForVoiceForeground(requested);
      if (preparingPermission.current === attempt) preparingPermission.current = null;
      if (attempt === permissionAttempt.current && current === controller.current && focused.current && AppState.currentState === "active") {
        await current?.start(chosenLevel.current ? { ...config, reasoningLevel: chosenLevel.current } : config);
      }
    } catch (error) {
      // Also when the person has moved on, because then nothing shows it.
      noteError("voice", "could not prepare the call", error, voicePhoneState());
      if (attempt === permissionAttempt.current) setPermissionError((error as Error).message);
    } finally {
      if (preparingPermission.current === attempt) preparingPermission.current = null;
      if (attempt === permissionAttempt.current) setPreparing(false);
    }
  };
  const status = preparing && state.status === "idle" ? ("connecting" as const) : state.status;
  return {
    ...state,
    status,
    error: permissionError ?? state.error,
    available: nativeVoiceAvailable,
    busy: preparing || state.status !== "idle",
    start,
    end: async (reason): Promise<boolean> => {
      permissionAttempt.current++;
      setPreparing(false);
      if (!controller.current) return true;
      try {
        await controller.current.end(reason);
        return controller.current.getSnapshot().status === "idle";
      } catch {
        return false;
      }
    },
    retry: () => controller.current?.retry(),
    toggleMute: () => controller.current?.toggleMute(),
    interrupt: () => controller.current?.interrupt(),
    sendMessage: (text: string) => controller.current?.sendMessage(text) ?? Promise.resolve(false),
    setReasoningLevel: (level) => {
      chosenLevel.current = level;
      return controller.current?.setReasoningLevel(level) ?? Promise.resolve();
    },
    dismissWarning: () => controller.current?.dismissWarning(),
    dismissError: () => { setPermissionError(null); controller.current?.dismissError(); },
  };
}
