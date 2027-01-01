/**
 * The phone's own sound for a voice call: the microphone, the speaker, the
 * permission, and the Android service that keeps a call going with the screen
 * off.
 *
 * It is the only file that uses the native module "ExpoTwoWayAudio" for calls.
 * Reading aloud and the app's log use other functions of it. Functions of that
 * module that only Android has are marked as optional, so everything here also
 * works on iOS and with an older build of the app.
 */

import { AppRegistry, AppState, Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import type { VoiceAudio, VoiceClientCallbacks } from "@overtchat/voice-client";
import { note, noteError, type NoteDetails } from "@overtchat/shared/diagnostics";
import { i18n } from "@overtchat/shared/i18n";
import { VoiceAudioError } from "./errors";
import type { CallEndReason } from "./session";

type Subscription = { remove(): void };
type NativeAudio = {
  initialize(): Promise<boolean>;
  getMicrophonePermissionsAsync(): Promise<{ granted: boolean }>;
  requestMicrophonePermissionsAsync(): Promise<{ granted: boolean }>;
  toggleRecording(enabled: boolean): boolean;
  playPCMData(data: Uint8Array): void;
  stopPlayback(): void;
  tearDown(): void;
  /**
   * Android only: keeps the call running while the screen is off. The texts are
   * for its notification. False means that Android refused.
   */
  startCallService?(title: string, endLabel: string): boolean;
  /** Android only: whether that service really runs now. */
  isCallServiceRunning?(): boolean;
  /**
   * Android only: when the window was last destroyed, in milliseconds since
   * 1970, or 0.
   */
  windowDestroyedAt?(): number;
  /** Android only: battery, memory, and who has the sound. */
  phoneState?(): NoteDetails;
  /** `cause` only comes with "onAudioInterruption", and only on Android. */
  addListener(event: string, listener: (event: { data: Uint8Array | number | string; cause?: string }) => void): Subscription;
};
const native = requireOptionalNativeModule<NativeAudio>("ExpoTwoWayAudio");
export const nativeVoiceAvailable = native !== null;

// The native module runs this task for the length of a call and finishes it
// itself. While it runs, Android keeps JavaScript timers going with the screen off.
if (Platform.OS === "android") {
  AppRegistry.registerHeadlessTask("OvertChatVoiceCall", () => () => new Promise<void>(() => {}));
}

/**
 * Whether the current call may go on while the app is out of sight.
 *
 * That is so while Android's call service runs. It is asked each time and not
 * remembered, since Android can refuse the service a moment after it was
 * started, or stop it later.
 *
 * @returns always false on iOS, and without the native module.
 */
export function voiceRunsInBackground(): boolean {
  return native?.isCallServiceRunning?.() ?? false;
}

/**
 * Whether Android has destroyed the app's window since then. The app itself can
 * go on without one.
 *
 * A chat screen that goes away uses this to tell "Android took the window" from
 * "the person left the chat", which look the same to React.
 *
 * @param time - in milliseconds since 1970, such as when the screen appeared.
 * @returns always false on iOS and with an older build of the app.
 */
export function voiceWindowDestroyedSince(time: number): boolean {
  return (native?.windowDestroyedAt?.() ?? 0) > time;
}

/**
 * What the phone does right now that can end or silence a call: saving battery,
 * running out of memory, refusing the service that keeps the call alive, or
 * giving the microphone or the sound to another app. For the notes about a call.
 *
 * @returns Whether the app is in front (`appState`), and what `phoneState` in
 *   ExpoTwoWayAudioModule.kt gives. On an iPhone or with an older build only
 *   `appState`, and nothing when Android fails to answer. A note without these
 *   details is better than a call that fails over them, so that error is noted
 *   here and goes no further.
 */
export function voicePhoneState(): NoteDetails {
  try {
    return { appState: AppState.currentState, ...native?.phoneState?.() };
  } catch (error) {
    noteError("voice", "could not read the phone's state", error);
    return {};
  }
}

/**
 * The words of VoiceCallService.kt for what ended a call, and what they are
 * called in the log.
 */
const END_REASONS: Record<string, CallEndReason> = {
  notification: "pressed End in the notification",
  "swiped away": "the app was swiped away",
  "service stopped": "Android stopped the call service",
};

/**
 * Listens for a call that has to end for a reason outside the app's own
 * screens: the End button of the notification, the app being swiped away, or
 * Android stopping the service.
 *
 * The native side has already closed the microphone by then, so the listener
 * only has to end the rest of the call. A cause that this version doesn't know
 * is still passed on, under a general name, because the call is over either
 * way.
 *
 * @param listener - gets the reason, for the log and to decide on a signal.
 * @returns the subscription, to be removed when the call is over, or undefined
 *   where no such end exists (iOS, or no native module).
 */
export function onVoiceCallEndRequested(listener: (reason: CallEndReason) => void): Subscription | undefined {
  if (!native?.startCallService) return undefined;
  return native.addListener("onCallEndRequested", event =>
    listener(END_REASONS[String(event?.data)] ?? "asked to end from outside the app"));
}

/**
 * Waits until the app is in front, which a call needs for its start.
 *
 * After Android's permission question, the answer can arrive before the app is
 * active again. So being in the background is no failure then, and this waits
 * up to five seconds. Without the question, or on iOS, the background is a
 * failure at once, and only "inactive" is waited for.
 *
 * @param permissionRequested - whether the question was really shown, as
 *   `requestVoicePermission` returns it.
 * @throws Error with a text for the person, to keep the app open, if the app is
 *   or goes into the background, or isn't in front after five seconds.
 */
export async function waitForVoiceForeground(permissionRequested = false): Promise<void> {
  const permissionActivity = permissionRequested && Platform.OS === "android";
  if (AppState.currentState === "active") return;
  if (AppState.currentState === "background" && !permissionActivity) throw new Error(i18n.t("chat.mobile.voice.keepOpen"));
  await new Promise<void>((resolve, reject) => {
    const finish = (active: boolean) => {
      clearTimeout(timeout);
      subscription.remove();
      if (active) resolve();
      else reject(new Error(i18n.t("chat.mobile.voice.keepOpen")));
    };
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active" || (state === "background" && !permissionActivity)) finish(state === "active");
    });
    const timeout = setTimeout(() => finish(false), 5_000);
  });
}

/**
 * Makes sure that the app may use the microphone, and asks the person if it
 * hasn't been allowed yet.
 *
 * It looks first and asks only if needed, because Android puts a window of its
 * own in front for the question even when everything is allowed already.
 *
 * @returns true if the question was shown and answered with yes, which
 *   `waitForVoiceForeground` needs to know; false if the permission was there
 *   already.
 * @throws Error with a text for the person, if the permission is refused or
 *   this build has no native module.
 */
export async function requestVoicePermission(): Promise<boolean> {
  if (!native) throw new Error(i18n.t("chat.mobile.voice.requiresUpdateSentence"));
  // Android launches its permission activity even when every permission is granted.
  if ((await native.getMicrophonePermissionsAsync()).granted) return false;
  if (!(await native.requestMicrophonePermissionsAsync()).granted) {
    throw new Error(i18n.t("chat.mobile.voice.allowMicrophone"));
  }
  return true;
}

/**
 * What the native module reports about its sound, in the words of the log. These
 * two leave the call running. Every other report ends it, except "ended", which
 * is ignored.
 */
const INTERRUPTIONS: Record<string, string> = {
  capture_paused: "the sound or the microphone was taken for a while",
  capture_resumed: "the sound and the microphone are back",
};

/**
 * The microphone and speaker of one call.
 *
 * The module owns both halves of the audio session so speaker output is
 * echo-cancelled. An instance is used once: after `close` it stays closed, and
 * the next call makes a new one. The engine behind it is shared, so a second
 * call must wait until the first one is closed.
 */
export class NativeVoiceAudio implements VoiceAudio {
  private closed = false;
  private initialized = false;
  private muted = false;
  private paused = false;
  private subscriptions: Subscription[] = [];
  constructor(private readonly callbacks: VoiceClientCallbacks) {}

  /**
   * Opens the microphone, and lets the call go on with the screen off.
   *
   * The listeners come first, so that nothing is missed. Then the engine
   * starts, the microphone opens, and last comes Android's call service, which
   * is only allowed while the app is visible and once there is a microphone to
   * use. If Android refuses the service, that is noted, and the call still works
   * until the app leaves the screen.
   *
   * An interruption that Android will end by itself, such as a phone call, only
   * shows a warning until it is over. "ended", the news that an earlier one is
   * over, is ignored. Any other one ends the call with an error. All but
   * "ended" are noted with their cause, because several causes lead to the same
   * text on the screen.
   *
   * @param onAudio - gets each piece the microphone hears, as its own copy, but
   *   nothing while muted.
   * @throws Error if there is no native module, if the app is not in front,
   *   before or after the engine started, or if this was closed. Its text is
   *   meant for the person as well.
   * @throws VoiceAudioError if the phone's sound cannot be started or something
   *   else uses the microphone. Its text is meant for the person. The caller
   *   then has to call `close`.
   */
  async start(onAudio: (data: ArrayBuffer) => void): Promise<void> {
    if (!native) throw new Error(i18n.t("chat.mobile.voice.requiresUpdateSentence"));
    if (this.closed || AppState.currentState !== "active") throw new Error(i18n.t("chat.mobile.voice.keepOpen"));
    this.subscriptions = [
      native.addListener("onMicrophoneData", ({ data }) => {
        if (this.closed || this.muted || !(data instanceof Uint8Array)) return;
        onAudio(data.slice().buffer as ArrayBuffer);
      }),
      native.addListener("onInputVolumeLevelData", ({ data }) => {
        if (!this.closed) this.callbacks.onInputLevel(this.muted ? 0 : Number(data));
      }),
      native.addListener("onOutputVolumeLevelData", ({ data }) => {
        if (!this.closed) this.callbacks.onOutputLevel(Number(data));
      }),
      native.addListener("onAudioInterruption", ({ data, cause }) => {
        if (this.closed || data === "ended") return;
        // Several causes lead to the same text on the screen. The log keeps them apart.
        note("voice", INTERRUPTIONS[String(data)] ?? "the sound was taken away for good", { cause: cause ?? String(data), muted: this.muted });
        // Another app, such as a phone call, has the sound or the microphone. Android gives it back afterwards.
        this.paused = data === "capture_paused";
        if (this.paused) {
          this.callbacks.onWarning?.(i18n.t("chat.mobile.voice.microphonePaused"));
          return;
        }
        if (data === "capture_resumed") {
          this.callbacks.onWarning?.(null);
          return;
        }
        this.callbacks.onError(new VoiceAudioError(i18n.t("chat.mobile.voice.audioInterrupted")));
      }),
    ];
    if (!(await native.initialize())) throw new VoiceAudioError(i18n.t("chat.mobile.voice.initAudioFailed"));
    this.initialized = true;
    // Starting takes a moment, and the person may have left or ended the call.
    if (this.closed || AppState.currentState !== "active") {
      await this.close();
      throw new Error(i18n.t("chat.mobile.voice.keepOpen"));
    }
    if (!this.openMicrophone()) throw new VoiceAudioError(i18n.t("chat.mobile.voice.microphoneInUse"));

    // Android only allows this while the app is visible. If it refuses, the call
    // still works and ends when the app leaves the screen.
    const outlivesScreen = native.startCallService?.(
      i18n.t("chat.mobile.voice.callNotification"),
      i18n.t("chat.mobile.voice.callNotificationEnd"),
    );
    if (outlivesScreen === false) note("voice", "the call will end when the app leaves the screen", { ...voicePhoneState() });
    // A call can start muted, when it goes on after it was lost.
    if (this.muted) native.toggleRecording(false);
  }
  /**
   * Whether another app has the sound or the microphone right now. The call
   * then expects silence and doesn't warn about the microphone.
   */
  isPaused() {
    return this.paused;
  }
  /**
   * Switches the microphone on.
   *
   * The native side throws if Android has no recorder for us, and says false if
   * the sound was refused. Both mean the same to the person, that something
   * else is using the microphone, so both are false here. What was thrown is
   * noted.
   */
  private openMicrophone(): boolean {
    try {
      return native?.toggleRecording(true) ?? false;
    } catch (error) {
      noteError("voice", "could not open the microphone", error);
      return false;
    }
  }
  /**
   * Mutes or unmutes the call by closing or opening the real microphone.
   * Nothing is recorded while muted.
   *
   * Opening it again can fail, for example because another app has taken it.
   * That ends the call through `onError`, since a call that looks unmuted and
   * hears nothing would be worse. Before the call has started, the wish is only
   * kept, and `start` follows it.
   *
   * @param muted - true to switch the microphone off.
   */
  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.initialized && !this.closed) {
      if (muted) native?.toggleRecording(false);
      else if (!this.openMicrophone()) {
        this.callbacks.onError(new VoiceAudioError(i18n.t("chat.mobile.voice.microphoneInUse")));
      }
    }
    if (muted) this.callbacks.onInputLevel(0);
  }
  play(data: ArrayBuffer) {
    if (!this.closed && this.initialized) native?.playPCMData(new Uint8Array(data));
  }
  clear() {
    if (this.initialized) native?.stopPlayback();
  }
  async close() {
    this.closed = true;
    for (const subscription of this.subscriptions) subscription.remove();
    this.subscriptions = [];
    if (this.initialized) {
      native?.tearDown();
      this.initialized = false;
    }
  }
}
