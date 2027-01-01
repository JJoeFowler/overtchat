import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { expectNote, startLog } from "@/testing/notes";

const mocks = vi.hoisted(() => ({
  appState: { currentState: "active", addEventListener: vi.fn() },
  platform: { OS: "android" },
  server: "http://test",
  permission: vi.fn(async () => false),
  foreground: vi.fn(async (_requested: boolean) => {}),
  start: vi.fn(async () => {}), end: vi.fn(async () => {}),
  runsInBackground: vi.fn(() => false), windowDestroyed: vi.fn(() => false),
  endRequested: { listener: null as ((reason: string) => void) | null, remove: vi.fn() },
  session: { status: "idle", error: null as string | null, showError: vi.fn(), hasSpoken: false, made: 0, changed: new Set<() => void>(), catchUp: vi.fn(async () => {}),
    deps: null as { onMessage(message: unknown): void } | null },
}));
vi.mock("react-native", () => ({ AppState: mocks.appState, Platform: mocks.platform }));
const focus = vi.hoisted(() => ({ first: true, set: (_focused: boolean) => {} }));
vi.mock("expo-router", async () => {
  const { useEffect, useState } = await import("react");
  return { useFocusEffect: (effect: () => (() => void)) => {
    const [focused, setFocused] = useState(focus.first);
    focus.set = setFocused;
    useEffect(() => (focused ? effect() : undefined), [effect, focused]);
  } };
});
vi.mock("@/lib/api", () => ({ getApiBase: () => mocks.server, authFetch: vi.fn() }));
vi.mock("@/lib/auth/client", () => { const client = {}; return { getAuthClient: () => client }; });
vi.mock("@overtchat/voice-client", () => ({ OvertChatVoiceClient: class {} }));
vi.mock("./audio", () => ({
  NativeVoiceAudio: class {}, nativeVoiceAvailable: true,
  requestVoicePermission: mocks.permission, waitForVoiceForeground: mocks.foreground,
  voiceRunsInBackground: mocks.runsInBackground, voicePhoneState: () => ({ batterySaver: true }),
  voiceWindowDestroyedSince: mocks.windowDestroyed,
  onVoiceCallEndRequested: (listener: (reason: string) => void) => {
    mocks.endRequested.listener = listener;
    return { remove: mocks.endRequested.remove };
  },
}));
vi.mock("./session", () => ({
  MobileVoiceSession: class {
    constructor(deps: typeof mocks.session.deps) { mocks.session.made++; mocks.session.deps = deps; }
    get hasSpoken() { return mocks.session.hasSpoken; }
    catchUp = mocks.session.catchUp;
    getSnapshot = () => ({ status: mocks.session.status, muted: false, error: mocks.session.error, warning: null,
      inputLevel: 0, outputLevel: 0, pendingText: null, cleanupPending: false });
    subscribe = (listener: () => void) => {
      mocks.session.changed.add(listener);
      return () => { mocks.session.changed.delete(listener); };
    };
    showError = mocks.session.showError;
    start = mocks.start;
    end = mocks.end;
    dispose = () => {};
  },
}));
import { endHeldVoiceCall, heldVoiceChat, onHeldVoiceChat } from "./heldCall";
import { useMobileVoice, type MobileVoiceController } from "./useMobileVoice";

let root: Root;
let voice: MobileVoiceController;
const watchers = new Set<(state: string) => void>();
/**
 * Tells everybody who watches the app's state about a new one. The list is
 * copied first, because a watcher may stop watching while it is told.
 */
const change = (state: string) => { for (const watcher of [...watchers]) watcher(state); };
const config = { chatId: "chat", projectId: null, modelConfigId: "model", webSearchEnabled: false,
  reasoningLevel: "default" as const, timeZone: "UTC" };
/**
 * A chat screen that only has its call. The newest controls are in `voice`, so
 * a test presses buttons by calling them. Its chat is new and in a project,
 * which a held call has to remember.
 */
function Harness({ chatId = "chat", onMessage = () => {} }: { chatId?: string; onMessage?: (message: unknown) => void }) {
  voice = useMobileVoice({ chatId, projectId: "project", isNew: true, onMessage, onRefresh: () => {}, onPersisted: () => {}, onSpeakingSaved: () => {} });
  return null;
}
function appState(state: string) { mocks.appState.currentState = state; change(state); }
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
beforeEach(async () => {
  startLog();
  vi.clearAllMocks();
  mocks.appState.currentState = "active";
  mocks.platform.OS = "android";
  mocks.appState.addEventListener.mockImplementation((_event, listener) => {
    watchers.add(listener);
    return { remove: () => watchers.delete(listener) };
  });
  Object.assign(mocks.session, { status: "idle", error: null, hasSpoken: false, made: 0 });
  focus.first = true;
  mocks.runsInBackground.mockReset().mockReturnValue(false);
  mocks.windowDestroyed.mockReset().mockReturnValue(false);
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", window.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(window.document.getElementById("root") as unknown as HTMLElement);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  endHeldVoiceCall("signed out");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("starts after Android's permission activity temporarily backgrounds the app", async () => {
  const permission = deferred<boolean>();
  mocks.permission.mockReturnValueOnce(permission.promise);
  let starting!: Promise<void>;
  await act(async () => { starting = voice.start(config); });
  await act(async () => { appState("background"); appState("active"); permission.resolve(true); await starting; });
  expect(mocks.start).toHaveBeenCalledOnce();
  expect(mocks.foreground).toHaveBeenCalledWith(true);
});

it("shows permission denial even when the dialog backgrounded the app", async () => {
  mocks.permission.mockImplementationOnce(async () => {
    appState("background"); appState("active");
    throw new Error("Allow microphone access");
  });
  await act(async () => { await voice.start(config); });
  expect(voice.error).toBe("Allow microphone access");
  expect(voice.busy).toBe(false);
  expect(mocks.start).not.toHaveBeenCalled();
});

/** The error on the screen goes away with a tap, so the log has to keep it. */
it("notes a call that could not even be prepared", async () => {
  mocks.foreground.mockRejectedValueOnce(new Error("Keep OvertChat open"));
  await act(async () => { await voice.start(config); });
  expectNote("voice", "could not prepare the call", { error: "Error: Keep OvertChat open", batterySaver: true });
  expect(voice.error).toBe("Keep OvertChat open");
});

/**
 * Between these notes a call has no screen. If it ends there, they say that it
 * was out of sight, and why.
 */
it("notes a call that goes on without its screen, and the chat that takes it over", async () => {
  // Arrange: a running call, with Android's call service.
  await act(async () => { await voice.start(config); });
  mocks.session.status = "listening";
  mocks.runsInBackground.mockReturnValue(true);

  // Act: the screen goes off, the chat loses focus, and Android destroys the window.
  await act(async () => { appState("background"); focus.set(false); });
  expectNote("voice", "the chat lost focus out of sight, and the call goes on");
  await act(async () => { root.render(null); });
  expectNote("voice", "the call goes on without its screen", { why: "the chat closed" });

  // Act: the chat is opened again.
  focus.first = false;
  await act(async () => { root.render(<Harness />); });
  expectNote("voice", "the chat took the call over", { status: "listening" });
});

it("does not start after End while permission is pending", async () => {
  const permission = deferred<boolean>();
  mocks.permission.mockReturnValueOnce(permission.promise);
  let starting!: Promise<void>;
  await act(async () => { starting = voice.start(config); });
  await act(async () => { await voice.end("pressed End in the chat"); permission.resolve(true); await starting; });
  expect(mocks.start).not.toHaveBeenCalled();
});

it("does not start after navigating away while permission is pending", async () => {
  const permission = deferred<boolean>();
  mocks.permission.mockReturnValueOnce(permission.promise);
  let starting!: Promise<void>;
  await act(async () => { starting = voice.start(config); });
  await act(async () => { root.render(null); });
  permission.resolve(true);
  await starting;
  expect(mocks.start).not.toHaveBeenCalled();
});

/**
 * A call is meant to go on with the screen off, but to the app that looks like
 * somebody leaving it.
 */
it("keeps an established call when the screen goes off while the call service runs", async () => {
  // Arrange: a running call, and Android's service behind it at the moment the
  // screen goes off.
  await act(async () => { await voice.start(config); });
  mocks.end.mockClear();
  mocks.runsInBackground.mockReturnValueOnce(true);
  // Act: the app goes out of sight and comes back.
  await act(async () => { appState("background"); appState("active"); });
  // Assert: not ended, and not started a second time on the way back.
  expect(mocks.end).not.toHaveBeenCalled();
  expect(mocks.start).toHaveBeenCalledOnce();
});

/**
 * On a locked phone, the notification's End button is the one within reach. It
 * must work without a chat screen doing anything.
 */
/**
 * What is drawn out of sight stays in the phone's memory until the app is back.
 * How the call is held back has tests of its own (shownCall.test.tsx); this one
 * is about the chat really using that. Catches: a way past it, for the state or
 * for the messages.
 */
it("draws nothing of the call while the app is out of sight, and catches up on return", async () => {
  // Arrange: a running call, and a chat that counts what it is given.
  mocks.runsInBackground.mockReturnValue(true);
  mocks.permission.mockResolvedValueOnce(false);
  const onMessage = vi.fn();
  await act(async () => root.render(<Harness onMessage={onMessage} />));
  await act(async () => { await voice.start(config); });
  await act(async () => { appState("background"); });
  const drawn = voice;

  // Act: the call goes on with the screen off.
  for (let i = 0; i < 100; i++) {
    await act(async () => {
      mocks.session.status = i % 2 ? "thinking" : "listening";
      for (const changed of mocks.session.changed) changed();
      mocks.session.deps!.onMessage({ id: "reply", parts: [i] });
    });
  }

  // Assert: the controls are still those of the last drawing.
  expect(voice).toBe(drawn);
  expect(onMessage).not.toHaveBeenCalled();

  // Act and assert: the person comes back.
  await act(async () => { appState("active"); });
  expect(voice.status).toBe("thinking");
  expect(onMessage).toHaveBeenCalledExactlyOnceWith({ id: "reply", parts: [99] });
});

it("ends the call when that is asked for outside the app, and stops listening afterwards", async () => {
  // Arrange: a running call.
  await act(async () => { await voice.start(config); });
  mocks.end.mockClear();
  // Act: End is pressed in the notification.
  await act(async () => { mocks.endRequested.listener!("pressed End in the notification"); });
  // Assert: ended once, with that reason for the log.
  expect(mocks.end).toHaveBeenCalledExactlyOnceWith("pressed End in the notification");
  // Act: the chat is closed afterwards.
  await act(async () => { root.render(null); });
  // Assert: nobody listens any more. Otherwise the next call's End button would
  // reach this old one too.
  expect(mocks.endRequested.remove).toHaveBeenCalledOnce();
});

it("ends an established call on background without the call service and does not restart on return", async () => {
  await act(async () => { await voice.start(config); });
  mocks.end.mockClear();
  await act(async () => { appState("background"); appState("active"); });
  expect(mocks.end).toHaveBeenCalledExactlyOnceWith("left the app without a background call");
  expect(mocks.start).toHaveBeenCalledOnce();
});

it("still cancels a real iOS background transition during permission", async () => {
  mocks.platform.OS = "ios";
  const permission = deferred<boolean>();
  mocks.permission.mockReturnValueOnce(permission.promise);
  let starting!: Promise<void>;
  await act(async () => { starting = voice.start(config); });
  await act(async () => { appState("background"); appState("active"); permission.resolve(true); await starting; });
  expect(mocks.start).not.toHaveBeenCalled();
});

/**
 * A call with Android's service behind it, and the app in front. The session is
 * mocked, so its state is set by hand. What was called on the way is forgotten,
 * and each test only sees what happens afterwards.
 */
async function runningCall() {
  await act(async () => { await voice.start(config); });
  mocks.session.status = "listening";
  mocks.runsInBackground.mockReturnValue(true);
  mocks.end.mockClear();
}

/**
 * Android can destroy the window while the screen is off. React then takes the
 * chat away exactly as if somebody had left it, and leaving a chat ends its
 * call. This follows one call through the whole way: out of its screen,
 * waiting, and into the next one.
 */
it("keeps the call when the chat goes away out of sight, and gives it to the next screen of that chat", async () => {
  // Arrange: a running call.
  await runningCall();
  // Act: the app is out of sight, and the chat screen goes away.
  await act(async () => { appState("background"); root.render(null); });
  // Assert: the call goes on, can still be ended from outside, and the app
  // knows which chat to open for it. The chat is still new, since nothing was
  // said.
  expect(mocks.end).not.toHaveBeenCalled();
  expect(mocks.endRequested.remove).not.toHaveBeenCalled();
  expect(heldVoiceChat()).toEqual({ id: "chat", isNew: true, projectId: "project" });
  // Act: something is said, and a message arrives while there is no screen.
  mocks.session.hasSpoken = true;
  // Assert: now the server has the chat, so it must be opened as an existing
  // one. The message without a screen causes no error.
  expect(heldVoiceChat()).toMatchObject({ isNew: false });
  mocks.session.deps!.onMessage({ id: "unseen" });

  // Act: the app comes back, and the chat is drawn again.
  const onMessage = vi.fn();
  await act(async () => { appState("active"); root.render(<Harness onMessage={onMessage} />); });
  // Assert: it is the same call, shown as running, and it brings what was
  // missed. A second one would leave the first without anybody who could end
  // it.
  expect(mocks.session.made).toBe(1);
  expect(voice).toMatchObject({ status: "listening", busy: true });
  expect(mocks.session.catchUp).toHaveBeenCalledOnce();
  // Act: another message arrives.
  mocks.session.deps!.onMessage({ id: "seen" });
  // Assert: it reaches the new screen, and the call isn't held for anybody any
  // more.
  expect(onMessage).toHaveBeenCalledExactlyOnceWith({ id: "seen" });
  expect(heldVoiceChat()).toBeNull();

  // Act: the chat is left, this time with the app in front.
  await act(async () => { root.render(null); });
  // Assert: that ends it as usual, so a call that was taken over is an ordinary
  // one.
  expect(mocks.end).toHaveBeenCalledWith("the chat closed");
});

/**
 * A screen that shows "no call" for a moment has its start button enabled for
 * that moment, and could do things that a running call forbids.
 */
it("shows the running call from the first drawing on, so that nothing else starts meanwhile", async () => {
  // Arrange: a call that has lost its screen.
  await runningCall();
  await act(async () => { appState("background"); root.render(null); });
  // Whether the call counted as busy in each drawing.
  const drawn: boolean[] = [];
  /**
   * A chat screen that remembers what it showed in every drawing, the first
   * included. The other tests only see the last one.
   */
  function First() {
    drawn.push(useMobileVoice({ chatId: "chat", projectId: null, isNew: false, onMessage() {}, onRefresh() {}, onPersisted() {}, onSpeakingSaved() {} }).busy);
    return null;
  }
  // Act: the chat is drawn again.
  await act(async () => { root.render(<First />); });
  // Assert: busy in the very first drawing, before any effect has run.
  expect(drawn[0]).toBe(true);
});

/**
 * Android can create the new window before the old one is gone. The app is then
 * already in front while the old screen goes away, so "in front means that
 * somebody left" would be wrong.
 */
it("keeps the call when a new window is in front before the old screen is gone", async () => {
  // Arrange: a running call whose window was destroyed.
  await runningCall();
  mocks.windowDestroyed.mockReturnValue(true);
  // Act: its screen goes away with the app in front.
  await act(async () => { root.render(null); });
  // Assert: the call waits for the next screen.
  expect(mocks.end).not.toHaveBeenCalled();
  expect(heldVoiceChat()).not.toBeNull();
});

/**
 * The counterpart: leaving a chat ends its call. A call that is kept too
 * eagerly would leave a microphone on that nobody knows of.
 */
it("ends the call when the chat is left with the app in front", async () => {
  // Arrange and Act: a running call, whose chat is left while the app is in
  // front and its window is fine.
  await runningCall();
  await act(async () => { root.render(null); });
  // Assert: ended, not held, and nobody listens any more.
  expect(mocks.end).toHaveBeenCalledWith("the chat closed");
  expect(heldVoiceChat()).toBeNull();
  expect(mocks.endRequested.remove).toHaveBeenCalledOnce();
});

/**
 * While no screen shows the call, it has to be ended from outside: with the
 * notification, or by swiping the app away.
 */
it("can still be ended from the notification while no screen shows it", async () => {
  // Arrange: a call without a screen.
  await runningCall();
  await act(async () => { appState("background"); root.render(null); });
  // Act: the app is swiped away.
  mocks.endRequested.listener!("the app was swiped away");
  // Assert: the call hears it, although no screen passed it on.
  expect(mocks.end).toHaveBeenCalledExactlyOnceWith("the app was swiped away");
  // Act: the call says that it is over, as it does after an end.
  mocks.session.status = "idle";
  for (const listener of [...mocks.session.changed]) listener();
  // Assert: its place is empty, so no chat is opened for a call that is gone.
  expect(heldVoiceChat()).toBeNull();
  expect(mocks.endRequested.remove).toHaveBeenCalledOnce();
});

/**
 * If the app comes back and nothing takes the call over, the microphone is on
 * with nothing on the screen that says so. With the screen off, though, there
 * must be no limit, since a long call is nothing unusual then.
 */
it("ends a call that no screen takes over once the app is in front, and not before", async () => {
  // Arrange: a call without a screen, out of sight.
  await runningCall();
  vi.useFakeTimers();
  await act(async () => { appState("background"); root.render(null); });
  // Act: one hour.
  await vi.advanceTimersByTimeAsync(3_600_000);
  // Assert: it goes on.
  expect(mocks.end).not.toHaveBeenCalled();
  // Act: the app comes to the front, and one second less than the limit passes.
  appState("active");
  await vi.advanceTimersByTimeAsync(29_000);
  // Assert: still there, so a slow start of the app doesn't end it.
  expect(mocks.end).not.toHaveBeenCalled();
  // Act: the last second.
  await vi.advanceTimersByTimeAsync(1_000);
  // Assert: ended, with a reason that says why.
  expect(mocks.end).toHaveBeenCalledWith("no screen took the call over");
});

/**
 * After Android created a new window, the app may draw some other chat first,
 * without anybody seeing it. That is no reason to end the call. Seeing another
 * chat in front of oneself is.
 */
it("leaves the call alone while another chat is drawn out of sight, and ends it once that chat is in front", async () => {
  // Arrange and Act: a call without a screen, and another chat that is drawn
  // out of sight.
  await runningCall();
  await act(async () => { appState("background"); root.render(null); });
  await act(async () => { root.render(<Harness chatId="other" />); });
  // Assert: the call goes on.
  expect(mocks.end).not.toHaveBeenCalled();
  // Act: the app comes to the front with that other chat.
  await act(async () => { appState("active"); });
  // Assert: ended, because the person is now somewhere else.
  expect(mocks.end).toHaveBeenCalledWith("another chat was opened");
});

/**
 * The app has to open the call's chat, or the call is never taken over. It can
 * start to listen before the call loses its screen, or, in a new window, after
 * it.
 */
it("tells the app which chat to open, also when the call lost its screen before", async () => {
  // Arrange: one listener from the beginning.
  await runningCall();
  const early = vi.fn(), late = vi.fn();
  const stop = [onHeldVoiceChat(early)];
  // Assert: nothing to tell while the call has its screen.
  expect(early).not.toHaveBeenCalled();
  // Act: the call loses its screen, and only then the second one begins to
  // listen.
  await act(async () => { appState("background"); root.render(null); });
  stop.push(onHeldVoiceChat(late));
  // Assert: both know the chat, each told once.
  expect(early).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "chat" }));
  expect(late).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "chat" }));
  for (const remove of stop) remove();
});

/**
 * Signing out must end everything of that account. No chat screen is there to
 * do it for a held call, and it would go on listening for somebody who has
 * left.
 */
it("ends with the session, also while no screen shows it", async () => {
  // Arrange: a call without a screen.
  await runningCall();
  await act(async () => { appState("background"); root.render(null); });
  // Act: sign out, as the app's outermost layout does it.
  endHeldVoiceCall("signed out");
  // Assert: ended, and there is nothing to open for the next account.
  expect(mocks.end).toHaveBeenCalledWith("signed out");
  expect(heldVoiceChat()).toBeNull();
});

/**
 * A screen can lose its focus without going away, for example when another page
 * opens above it. Out of sight nobody did that on purpose. But if the page is
 * still there when the person looks, the call is hidden behind it.
 */
it("goes on when the chat loses focus out of sight, and ends when something still covers it later", async () => {
  // Arrange and Act: a running call whose chat loses the focus out of sight.
  await runningCall();
  await act(async () => { appState("background"); focus.set(false); });
  // Assert: it goes on.
  expect(mocks.end).not.toHaveBeenCalled();
  // Act: the app comes to the front, and the chat stays covered for the whole
  // limit.
  vi.useFakeTimers();
  await act(async () => { appState("active"); });
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  // Assert: ended, with its own reason.
  expect(mocks.end).toHaveBeenCalledWith("something covered the chat too long");
});

/**
 * The counterpart: opening another page with the app in front is leaving the
 * chat.
 */
it("ends when the chat loses focus with the app in front", async () => {
  // Arrange and Act: a running call, and the focus goes elsewhere in front of
  // the person.
  await runningCall();
  await act(async () => { focus.set(false); });
  // Assert: ended once and at once, without the limit of the test above.
  expect(mocks.end).toHaveBeenCalledExactlyOnceWith("the screen lost focus");
});

/**
 * A chat can take over a call and be covered from its first moment, so it never
 * loses a focus that could start the limit. Without a limit from the beginning,
 * the call would go on behind the other page for as long as the app is open.
 */
it("ends a call that a covered chat took over with the app in front, and leaves it alone once the chat is seen", async () => {
  // Two runs that differ in one thing: whether the chat comes into sight just
  // before the limit.
  for (const seen of [false, true]) {
    // Arrange: a held call, and a chat that is drawn without focus.
    await runningCall();
    await act(async () => { appState("background"); root.render(null); });
    focus.first = false;
    // Act: the app comes to the front, and that chat takes the call over.
    vi.useFakeTimers();
    await act(async () => { appState("active"); root.render(<Harness />); });
    // Assert: taken over, and alive until just before the limit.
    expect(heldVoiceChat()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(29_000); });
    expect(mocks.end).not.toHaveBeenCalled();
    // Act: the chat is seen or not, and the last second passes.
    if (seen) await act(async () => { focus.set(true); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    // Assert: only the covered one was ended.
    if (seen) expect(mocks.end).not.toHaveBeenCalled();
    else expect(mocks.end).toHaveBeenCalledExactlyOnceWith("something covered the chat too long");
    // Put everything back for the second run: the time, the state, and a fresh
    // screen.
    vi.useRealTimers();
    mocks.session.status = "idle";
    focus.first = true;
    await act(async () => { root.render(null); });
    await act(async () => { root.render(<Harness />); });
  }
});

/**
 * The phone has one sound engine. If the new call opened it while the old one
 * is still closing, the old one would close it under the new one.
 */
it("starts only once a call held for another chat has ended", async () => {
  // Arrange: a held call, and another chat out of sight.
  await runningCall();
  await act(async () => { appState("background"); root.render(null); });
  await act(async () => { root.render(<Harness chatId="other" />); });
  mocks.start.mockClear();
  // The old call takes as long to end as the test likes.
  const ended = deferred<void>();
  mocks.end.mockReturnValueOnce(ended.promise);
  mocks.appState.currentState = "active";
  mocks.session.status = "idle";
  let starting!: Promise<void>;
  // Act: the person starts a call in the other chat.
  await act(async () => { starting = voice.start(config); });
  // Assert: the old one is being ended, and the new one waits.
  expect(mocks.end).toHaveBeenCalledWith("another chat was opened");
  expect(mocks.start).not.toHaveBeenCalled();
  // Act: the old one has ended.
  await act(async () => { ended.resolve(); await starting; });
  // Assert: now the new one starts, and it isn't forgotten because of the wait.
  expect(mocks.start).toHaveBeenCalledOnce();
});

/**
 * The same danger without anybody ending the call: it ended by itself, so it is
 * no longer held, but its sound may not be closed yet. Looking only for a held
 * call would miss it.
 */
it("starts only once a held call that ended by itself has let go of the sound", async () => {
  // Arrange: a held call that ends by itself and takes its time to close, and
  // then a new screen of its chat.
  await runningCall();
  await act(async () => { appState("background"); root.render(null); });
  const ended = deferred<void>();
  mocks.end.mockReturnValueOnce(ended.promise);
  mocks.session.status = "idle";
  for (const listener of [...mocks.session.changed]) listener();
  await act(async () => { appState("active"); root.render(<Harness />); });
  mocks.start.mockClear();
  // Act: the person starts a new call.
  let starting!: Promise<void>;
  await act(async () => { starting = voice.start(config); });
  // Assert: it waits.
  expect(mocks.start).not.toHaveBeenCalled();
  // Act: the old sound is closed.
  await act(async () => { ended.resolve(); await starting; });
  // Assert: it starts.
  expect(mocks.start).toHaveBeenCalledOnce();
});

/**
 * When a call fails with the screen off, nobody reads its error. Without this,
 * the person would open the app and find a chat without a call and without a
 * reason.
 */
it("says on the next screen of the chat, once, why a held call failed", async () => {
  // Arrange: a call without a screen fails.
  await runningCall();
  await act(async () => { appState("background"); root.render(null); });
  Object.assign(mocks.session, { status: "idle", error: "The microphone is in use." });
  for (const listener of [...mocks.session.changed]) listener();
  mocks.session.error = null;
  // Assert: its chat is still the one to open, although the call is over.
  expect(heldVoiceChat()).toMatchObject({ id: "chat" });
  // Act: a different chat is opened first.
  await act(async () => { appState("active"); root.render(<Harness chatId="other" />); });
  // Assert: the reason isn't shown in the wrong chat.
  expect(mocks.session.showError).not.toHaveBeenCalled();
  // Act: then the right chat.
  await act(async () => { root.render(<Harness />); });
  // Assert: it is shown there, once, and then forgotten.
  expect(mocks.session.showError).toHaveBeenCalledExactlyOnceWith("The microphone is in use.");
  expect(heldVoiceChat()).toBeNull();
});

/**
 * The order can also be the other way round: the call fails first, on its
 * screen but unseen, and then Android destroys the window. The error would be
 * gone with the screen.
 */
it("keeps the reason of a call that failed on its screen before Android destroyed the window", async () => {
  // Arrange: a call that has failed on its own screen, and an app that waits
  // for a chat to open.
  await runningCall();
  Object.assign(mocks.session, { status: "idle", error: "The microphone is in use." });
  const opened = vi.fn();
  const stop = onHeldVoiceChat(opened);
  // Act: the screen goes away out of sight.
  await act(async () => { appState("background"); root.render(null); });
  // Assert: the app is asked to open this chat.
  expect(opened).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "chat" }));
  // Act: the chat is drawn again, with a new call that has no error of its own.
  mocks.session.error = null;
  await act(async () => { root.render(<Harness />); });
  // Assert: the old reason is shown.
  expect(mocks.session.showError).toHaveBeenCalledExactlyOnceWith("The microphone is in use.");
  stop();
});

/**
 * The chat of a held call is opened by its id. On another server that is a
 * missing chat, or somebody else's. Catches: checking the server only for a
 * call that is already over.
 */
it("offers no chat of a held call that belongs to another server", async () => {
  await runningCall();
  await act(async () => { appState("background"); root.render(null); });
  expect(heldVoiceChat()).toMatchObject({ id: "chat" });
  mocks.server = "http://other";
  try {
    expect(heldVoiceChat()).toBeNull();
    const opened = vi.fn();
    onHeldVoiceChat(opened)();
    expect(opened).not.toHaveBeenCalled();
  } finally {
    mocks.server = "http://test";
  }
});

/**
 * A reason names a chat. After signing out, another account must neither read
 * it nor have that chat opened.
 */
it("does not keep the reason for the next person who signs in", async () => {
  // Arrange: a held call with an error to tell.
  await runningCall();
  mocks.session.error = "The microphone is in use.";
  await act(async () => { appState("background"); root.render(null); });
  // Act: sign out.
  endHeldVoiceCall("signed out");
  // Assert: nothing is left. Ending the call keeps its reason at first, so this
  // also shows that the reason is dropped after that and not before.
  expect(heldVoiceChat()).toBeNull();
});
