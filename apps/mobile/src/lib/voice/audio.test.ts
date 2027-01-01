import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectNote, startLog } from "@/testing/notes";

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (event: { data: unknown }) => void>();
  return {
    appState: { currentState: "active", addEventListener: vi.fn() }, listeners,
    registerHeadlessTask: vi.fn(),
    native: {
      initialize: vi.fn(async () => true),
      getMicrophonePermissionsAsync: vi.fn(async () => ({ granted: true })),
      requestMicrophonePermissionsAsync: vi.fn(async () => ({ granted: true })),
      toggleRecording: vi.fn((enabled: boolean) => enabled),
      playPCMData: vi.fn(), stopPlayback: vi.fn(), tearDown: vi.fn(),
      startCallService: vi.fn((_title: string, _endLabel: string) => true),
      isCallServiceRunning: vi.fn(() => false),
      windowDestroyedAt: vi.fn(() => 0),
      phoneState: vi.fn((): Record<string, unknown> => ({ batterySaver: true, locked: true })),
      addListener: vi.fn((event: string, listener: (event: { data: unknown }) => void) => {
        listeners.set(event, listener);
        return { remove: () => listeners.delete(event) };
      }),
    },
  };
});
vi.mock("react-native", () => ({
  AppRegistry: { registerHeadlessTask: mocks.registerHeadlessTask },
  AppState: mocks.appState, Platform: { OS: "android" },
}));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => mocks.native }));
import {
  NativeVoiceAudio, onVoiceCallEndRequested, requestVoicePermission, voicePhoneState, voiceRunsInBackground,
  voiceWindowDestroyedSince, waitForVoiceForeground,
} from "./audio";

// The task is registered once, when the module loads, before beforeEach clears the mocks.
const registeredTasks = mocks.registerHeadlessTask.mock.calls.map(call => call[0]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listeners.clear();
  mocks.appState.currentState = "active";
});
/**
 * A call's sound on the mocked phone, with everything it can report recorded.
 * The test plays the part of the native module through `mocks.listeners`.
 */
function harness() {
  const callbacks = { onStatus: vi.fn(), onInputLevel: vi.fn(), onOutputLevel: vi.fn(), onError: vi.fn(), onWarning: vi.fn() };
  return { audio: new NativeVoiceAudio(callbacks), callbacks, onAudio: vi.fn() };
}

/**
 * What Android does to the sound of a call, and what the phone is like at that
 * moment. The call only sees that its sound is gone, so the note has to hold the
 * cause.
 */
describe("notes about the phone's sound", () => {
  beforeEach(startLog);
  type Interruption = { data: string; cause?: string };
  const interrupt = (event: Interruption) =>
    (mocks.listeners.get("onAudioInterruption") as unknown as (event: Interruption) => void)(event);

  /**
   * The person reads the same text whichever app took the sound, or when the
   * microphone broke. Only the cause tells them apart afterwards.
   */
  it.each<[Interruption, string, string]>([
    [{ data: "capture_paused", cause: "microphone silenced: true, sound taken: false" },
      "the sound or the microphone was taken for a while", "microphone silenced: true, sound taken: false"],
    [{ data: "capture_resumed", cause: "microphone silenced: false, sound taken: false" },
      "the sound and the microphone are back", "microphone silenced: false, sound taken: false"],
    [{ data: "blocked", cause: "another app took the sound for good" },
      "the sound was taken away for good", "another app took the sound for good"],
    // An iPhone, or an older build, gives no cause.
    [{ data: "began" }, "the sound was taken away for good", "began"],
  ])("tells %o from the others", async (event, what, cause) => {
    const h = harness();
    await h.audio.start(h.onAudio);
    interrupt(event);
    expectNote("voice", what, { cause, muted: false });
    await h.audio.close();
  });

  /**
   * The person reads that the microphone is in use, which is a guess. Catches:
   * dropping Android's own words, which tell the real reason.
   */
  it("notes a microphone that can't be opened, with Android's own words", async () => {
    mocks.native.toggleRecording.mockImplementationOnce(() => { throw new Error("Audio Record can't initialize!"); });
    const h = harness();
    await expect(h.audio.start(h.onAudio)).rejects.toThrow("microphone is in use");
    expectNote("voice", "could not open the microphone", { error: "Error: Audio Record can't initialize!" });
  });

  /** Such a call ends as soon as the screen goes off, which looks like a failure. */
  it("says in advance that a call will not outlive the screen", async () => {
    mocks.native.startCallService.mockReturnValueOnce(false);
    const h = harness();
    await h.audio.start(h.onAudio);
    expectNote("voice", "the call will end when the app leaves the screen", { batterySaver: true, appState: "active" });
    await h.audio.close();
  });

  /** The description is only an extra for the notes. Catches: an error in it that breaks the call. */
  it("describes the phone, and goes without that when Android fails", () => {
    expect(voicePhoneState()).toEqual({ appState: "active", batterySaver: true, locked: true });
    mocks.native.phoneState.mockImplementationOnce(() => { throw new Error("no service"); });
    expect(voicePhoneState()).toEqual({});
    expectNote("voice", "could not read the phone's state", { error: "Error: no service" });
  });
});

describe("native foreground audio", () => {
  it("does not launch Android's permission activity when already granted", async () => {
    await expect(requestVoicePermission()).resolves.toBe(false);
    expect(mocks.native.requestMicrophonePermissionsAsync).not.toHaveBeenCalled();
  });
  it("requests missing permission and waits for the Android permission activity to close", async () => {
    mocks.native.getMicrophonePermissionsAsync.mockResolvedValueOnce({ granted: false });
    await expect(requestVoicePermission()).resolves.toBe(true);
    mocks.appState.currentState = "background";
    let change!: (state: string) => void;
    const remove = vi.fn();
    mocks.appState.addEventListener.mockImplementation((_event, listener) => {
      change = listener;
      return { remove };
    });
    const ready = waitForVoiceForeground(true);
    change("active");
    await ready;
    expect(remove).toHaveBeenCalledOnce();
  });
  it("does not start if the app stays backgrounded after granting permission", async () => {
    vi.useFakeTimers();
    try {
      mocks.appState.currentState = "background";
      const remove = vi.fn();
      mocks.appState.addEventListener.mockReturnValue({ remove });
      const ready = expect(waitForVoiceForeground(true)).rejects.toThrow("Keep OvertChat open");
      await vi.advanceTimersByTimeAsync(5_000);
      await ready;
      expect(remove).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it("waits for permission dismissal but refuses a real background transition", async () => {
    mocks.appState.currentState = "inactive";
    let change!: (state: string) => void;
    const remove = vi.fn();
    mocks.appState.addEventListener.mockImplementation((_event, listener) => {
      change = listener;
      return { remove };
    });
    const ready = waitForVoiceForeground();
    change("active");
    await ready;
    expect(remove).toHaveBeenCalledOnce();
    const backgrounded = waitForVoiceForeground();
    change("background");
    await expect(backgrounded).rejects.toThrow("Keep OvertChat open");
  });
  it("forwards a bounded copy of mic bytes, with mute and close fences", async () => {
    const h = harness();
    await h.audio.start(h.onAudio);
    const mic = mocks.listeners.get("onMicrophoneData")!;
    mic({ data: new Uint8Array([1, 2, 3, 4]).subarray(1, 3) });
    expect(new Uint8Array(h.onAudio.mock.calls[0][0])).toEqual(new Uint8Array([2, 3]));
    h.audio.setMuted(true);
    mic({ data: new Uint8Array([5, 6]) });
    expect(h.onAudio).toHaveBeenCalledOnce();
    await h.audio.close();
    mic({ data: new Uint8Array([7, 8]) });
    h.audio.play(new ArrayBuffer(2));
    expect(h.onAudio).toHaveBeenCalledOnce();
    expect(mocks.native.playPCMData).not.toHaveBeenCalled();
    expect(mocks.native.tearDown).toHaveBeenCalledOnce();
    expect(mocks.listeners.size).toBe(0);
  });
  it("tears down initialization that completes after End without enabling capture", async () => {
    let resolve!: (value: boolean) => void;
    mocks.native.initialize.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const h = harness();
    const starting = h.audio.start(h.onAudio);
    await h.audio.close();
    resolve(true);
    await expect(starting).rejects.toThrow("Keep OvertChat open");
    expect(mocks.native.toggleRecording).not.toHaveBeenCalled();
    expect(mocks.native.tearDown).toHaveBeenCalledOnce();
  });
  it("rejects background startup and denied microphone permission", async () => {
    mocks.appState.currentState = "background";
    await expect(harness().audio.start(vi.fn())).rejects.toThrow("Keep OvertChat open");
    expect(mocks.native.initialize).not.toHaveBeenCalled();
    mocks.native.getMicrophonePermissionsAsync.mockResolvedValueOnce({ granted: false });
    mocks.native.requestMicrophonePermissionsAsync.mockResolvedValueOnce({ granted: false });
    await expect(requestVoicePermission()).rejects.toThrow("Allow microphone access");
  });
  /**
   * React Native stops timers when the screen goes off, unless a task runs. The
   * native side starts that task by its name, so a different name here would
   * break calls with the screen off, and only there. Nothing else in the app
   * would fail.
   */
  it("registers the task that keeps timers running with the screen off", () => {
    // Arrange and Act happened when the module was loaded. Assert: exactly this
    // one name, the same as `CALL_TASK` in ExpoTwoWayAudioModule.kt.
    expect(registeredTasks).toEqual(["OvertChatVoiceCall"]);
  });
  /**
   * Android refuses a service of the microphone kind to an app that isn't using
   * the microphone yet. In the wrong order, calls would work until the screen
   * goes off.
   */
  it("starts the call service only once the microphone is open", async () => {
    // Arrange and Act: an ordinary start on a phone that allows everything.
    const h = harness();
    await h.audio.start(h.onAudio);
    // Assert: started once, with the texts that the notification shows, and
    // later than the microphone. Checking only that both were called would miss
    // the order.
    expect(mocks.native.startCallService).toHaveBeenCalledExactlyOnceWith("Voice call in progress", "End");
    expect(mocks.native.startCallService.mock.invocationCallOrder[0])
      .toBeGreaterThan(mocks.native.toggleRecording.mock.invocationCallOrder[0]);
    await h.audio.close();
  });
  /**
   * A service without a call would leave a notification behind that says "Voice
   * call in progress".
   */
  it("does not start the call service when the microphone is in use", async () => {
    // Arrange: another app has the microphone, so opening it fails.
    mocks.native.toggleRecording.mockReturnValueOnce(false);
    const h = harness();
    // Act and Assert: the start fails with the words for the person, and the
    // service was never asked for.
    await expect(h.audio.start(h.onAudio)).rejects.toThrow("microphone is in use");
    expect(mocks.native.startCallService).not.toHaveBeenCalled();
    await h.audio.close();
  });
  /**
   * Without the service, a call only lasts while the app is in front, which is
   * still better than no call at all. A failed start would be the easy mistake
   * here.
   */
  it("still starts the call when Android refuses the call service", async () => {
    // Arrange: Android says no to the service.
    mocks.native.startCallService.mockReturnValueOnce(false);
    const h = harness();
    // Act and Assert: the start succeeds all the same.
    await expect(h.audio.start(h.onAudio)).resolves.toBeUndefined();
    await h.audio.close();
  });
  /**
   * When the screen goes off, this answer decides whether the call is ended or
   * goes on. It must be asked each time, because the service can stop during a
   * call.
   */
  it("reports whether the call may go on in the background", () => {
    // Arrange, Act and Assert: false without the service, and true as soon as
    // the native side says that it runs. A remembered answer would fail the
    // second time.
    expect(voiceRunsInBackground()).toBe(false);
    mocks.native.isCallServiceRunning.mockReturnValueOnce(true);
    expect(voiceRunsInBackground()).toBe(true);
  });
  /**
   * The screen of a destroyed window goes away like one that was left on
   * purpose. Only the two times tell them apart, and a comparison the wrong way
   * round would end calls whose window Android destroyed and keep those that
   * somebody left.
   */
  it("knows whether the window was destroyed since a screen was drawn", () => {
    // Assert: a window that was never destroyed (0) counts for no screen.
    expect(voiceWindowDestroyedSince(0)).toBe(false);
    // Arrange: destroyed at 100.
    mocks.native.windowDestroyedAt.mockReturnValue(100);
    // Act and Assert: a screen from before that lost its window, a later one
    // didn't.
    expect(voiceWindowDestroyedSince(99)).toBe(true);
    expect(voiceWindowDestroyedSince(101)).toBe(false);
  });
  /**
   * When a call stops with the screen off, the log is the place that can say
   * why. The native words must arrive as the right reason, since the reason
   * also decides whether a signal is played. A word that this version doesn't
   * know must still end the call.
   */
  it("says who asked to end the call from outside the app", () => {
    // Arrange: somebody who listens.
    const listener = vi.fn();
    const subscription = onVoiceCallEndRequested(listener);
    // Act: each cause of VoiceCallService.kt, and one without any words.
    for (const data of ["notification", "swiped away", "service stopped", undefined]) {
      mocks.listeners.get("onCallEndRequested")!({ data });
    }
    // Assert: four reasons in the same order, the last one general.
    expect(listener.mock.calls.flat()).toEqual([
      "pressed End in the notification", "the app was swiped away",
      "Android stopped the call service", "asked to end from outside the app",
    ]);
    // Act and Assert: after the end of the call nobody listens any more.
    // Otherwise an old call would answer to the next one's End button.
    subscription!.remove();
    expect(mocks.listeners.size).toBe(0);
  });
  /**
   * A phone call only borrows the microphone, so it must not end the voice
   * call. The call pauses, and the person can read why nothing happens.
   */
  it("keeps the call while another app has the microphone for a moment", async () => {
    // Arrange: a running call.
    const h = harness();
    await h.audio.start(h.onAudio);
    const interrupt = mocks.listeners.get("onAudioInterruption")!;
    // Act: a phone call takes the microphone.
    interrupt({ data: "capture_paused" });
    // Assert: a warning that names the reason, and the call knows that silence
    // is expected.
    expect(h.callbacks.onWarning).toHaveBeenLastCalledWith(expect.stringContaining("Another app is using the sound or the microphone"));
    expect(h.audio.isPaused()).toBe(true);
    // Act: the phone call ends.
    interrupt({ data: "capture_resumed" });
    // Assert: the warning is gone, and nothing was reported as an error or
    // closed.
    expect(h.callbacks.onWarning).toHaveBeenLastCalledWith(null);
    expect(h.audio.isPaused()).toBe(false);
    expect(h.callbacks.onError).not.toHaveBeenCalled();
    expect(mocks.native.tearDown).not.toHaveBeenCalled();
    await h.audio.close();
  });
  /**
   * The native side has two ways to say no: it throws at the start, or answers
   * false. Both mean that something else uses the microphone, and the person
   * should read that and not a message about the connection or Android's own
   * words.
   */
  it("explains a microphone that cannot be opened, at the start and after muting", async () => {
    // Arrange: opening it throws, as Android's recorder does.
    mocks.native.toggleRecording.mockImplementationOnce(() => { throw new Error("Audio Record can't initialize!"); });
    const failed = harness();
    // Act and Assert: the start fails with the words for the person.
    await expect(failed.audio.start(failed.onAudio)).rejects.toThrow("microphone is in use");
    await failed.audio.close();
    // Arrange: a second call that works, and is muted.
    const h = harness();
    await h.audio.start(h.onAudio);
    h.audio.setMuted(true);
    expect(h.callbacks.onError).not.toHaveBeenCalled();
    // Act: unmuting it is refused.
    mocks.native.toggleRecording.mockReturnValueOnce(false);
    h.audio.setMuted(false);
    // Assert: it is reported once, so that nobody talks to a call that looks
    // unmuted and hears nothing.
    expect(h.callbacks.onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringContaining("microphone is in use") }),
    );
    await h.audio.close();
  });
  /**
   * A muted call that gave up on its connection gets a new sound when somebody
   * presses Retry. It must not come back listening while the screen says
   * "muted".
   */
  it("starts with the microphone off when the call was muted before", async () => {
    // Arrange: muted before the start, as the call does it.
    const h = harness();
    h.audio.setMuted(true);
    // Act: start.
    await h.audio.start(h.onAudio);
    // Assert: the last thing the microphone was told is "off".
    expect(mocks.native.toggleRecording).toHaveBeenLastCalledWith(false);
    // Act and Assert: unmuting opens it, so the wish was only kept and the
    // microphone isn't lost.
    h.audio.setMuted(false);
    expect(mocks.native.toggleRecording).toHaveBeenLastCalledWith(true);
    await h.audio.close();
  });
  it("reports interruption without automatically restarting when it ends", async () => {
    const h = harness();
    await h.audio.start(h.onAudio);
    const interrupt = mocks.listeners.get("onAudioInterruption")!;
    interrupt({ data: "began" });
    interrupt({ data: "ended" });
    expect(h.callbacks.onError).toHaveBeenCalledOnce();
    expect(mocks.native.toggleRecording).toHaveBeenCalledOnce();
    await h.audio.close();
  });
});
