import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNote, log, startLog } from "@/testing/notes";
import { CALL_SIGNAL_MS } from "@overtchat/voice-client";
import { VoiceAudioError } from "./errors";
import { MobileVoiceSession, type CallEndReason, type VoiceOptions } from "./session";

const options: VoiceOptions = { chatId: "chat", projectId: null, modelConfigId: "model", webSearchEnabled: true, reasoningLevel: "default", timeZone: "UTC" };
const grant = { token: "test-ticket", sessionId: "session", chatId: "chat", endpoint: "/api/voice/realtime", voice: "test" };
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
/**
 * A call with a server, a sound and a voice client that only exist in the test.
 *
 * Every request is answered as a healthy server would: a grant, an open event
 * stream, no reply in progress, an empty chat. A test changes one of these
 * answers for what it wants to go wrong. `event` sends something through the
 * event stream, `disconnect` ends that stream as a server that goes away would,
 * and `callbacks` are those of the newest connection.
 */
function harness() {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let callbacks!: Parameters<import("./session").VoiceDependencies["createClient"]>[1];
  const client = { connect: vi.fn(async () => {}), close: vi.fn(async () => {}), setMuted: vi.fn(), sendMessage: vi.fn(async () => {}), setActiveTurn: vi.fn(), interrupt: vi.fn(), setReasoningLevel: vi.fn(async () => true) };
  const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    if (path === "/api/voice/session") return init?.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json(grant);
    if (path === "/api/voice/events") return new Response(new ReadableStream<Uint8Array>({ start(c) { stream = c; } }));
    if (path.endsWith("/stream/status")) return Response.json({ active: false });
    return Response.json({ messages: [] });
  });
  const onMessage = vi.fn(), onRefresh = vi.fn(), onPersisted = vi.fn();
  const createClient = vi.fn((_grant, cb) => { callbacks = cb; return client; });
  const audio = { forConnection: vi.fn(() => ({} as never)), signal: vi.fn(), close: vi.fn(async () => {}) };
  const createAudio = vi.fn(() => audio);
  const session = new MobileVoiceSession({ request, createAudio, createClient, onMessage, onRefresh, onPersisted,
    describePhone: () => ({ batterySaver: true }) });
  return { session, client, request, audio, createAudio, createClient, onMessage, onRefresh, onPersisted,
    callbacks: () => callbacks,
    event: (event: unknown) => stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)),
    disconnect: () => stream.close() };
}
afterEach(() => vi.useRealTimers());

describe("foreground voice lifecycle", () => {
  it("ignores delayed audio callbacks from a previous call", async () => {
    const h = harness();
    await h.session.start(options);
    const stale = h.callbacks();
    await h.session.end("pressed End in the chat");
    await h.session.start(options);
    h.callbacks().onStatus("listening");
    stale.onStatus("assistant-speaking");
    stale.onError(new Error("Old socket closed"));
    expect(h.session.getSnapshot().status).toBe("listening");
    expect(h.session.getSnapshot().error).toBeNull();
    await h.session.end("pressed End in the chat");
  });
  /**
   * Somebody who wants the model to think harder in the middle of a call must
   * not lose the call for it.
   */
  it("changes the level of thinking without ending the call", async () => {
    // Arrange: a call that listens.
    const h = harness();
    await h.session.start(options);
    h.callbacks().onStatus("listening");
    // Act: another level.
    await h.session.setReasoningLevel("high");
    // Assert: it was sent to the running call, and nothing on the screen
    // changed.
    expect(h.client.setReasoningLevel).toHaveBeenCalledWith("high");
    expect(h.client.close).not.toHaveBeenCalled();
    expect(h.session.getSnapshot()).toMatchObject({ status: "listening", warning: null });

    // Act: a server that doesn't take it, such as an older one.
    h.client.setReasoningLevel.mockResolvedValueOnce(false);
    await h.session.setReasoningLevel("low");
    // Assert: the person is told, because the call would otherwise go on at the
    // old level without a word.
    expect(h.session.getSnapshot().warning).toBeTruthy();
    await h.session.end("pressed End in the chat");
  });
  /**
   * Setting up a call can take a moment, and the level can be changed on the
   * screen meanwhile. The request with the old level is already on its way by
   * then, and there is no client yet that could take the new one.
   */
  it("keeps a level that was chosen while the call was being set up", async () => {
    // Arrange: a server whose answer to the first request waits for the test.
    const h = harness();
    let answer!: (response: Response) => void;
    h.request.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const starting = h.session.start(options);
    await vi.waitFor(() => expect(h.request).toHaveBeenCalled());
    // Act: the level changes before the answer comes.
    await h.session.setReasoningLevel("high");
    answer(Response.json({ ...grant }));
    await starting;
    // Assert: it is sent once, as soon as there is a client. Without that, the
    // call would run at a level that the screen doesn't show.
    expect(h.client.setReasoningLevel).toHaveBeenCalledExactlyOnceWith("high");
    await h.session.end("pressed End in the chat");
  });
  it("releases a lease when the realtime socket never connects", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.client.connect.mockImplementationOnce(() => new Promise(() => {}));
    const starting = h.session.start(options);
    await flush();
    await vi.advanceTimersByTimeAsync(30_000);
    await starting;
    await flush();
    expect(h.client.close).toHaveBeenCalled();
    expect(h.session.getSnapshot().status).toBe("idle");
    expect(h.request.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(true);
  });
  it("subscribes to canonical history before opening audio and refuses typed input during startup", async () => {
    const h = harness();
    const gate = deferred<Response>();
    h.request.mockImplementationOnce(() => gate.promise);
    const starting = h.session.start(options);
    expect(await h.session.sendMessage("keep this draft")).toBe(false);
    expect(h.client.connect).not.toHaveBeenCalled();
    gate.resolve(Response.json(grant));
    await starting;
    expect(h.request.mock.calls.map(([path]) => path)).toEqual(["/api/voice/session", "/api/voice/events"]);
    expect(h.client.connect).toHaveBeenCalledOnce();
    await h.session.end("pressed End in the chat");
  });
  it("releases a late grant after End without ever opening the microphone", async () => {
    const h = harness();
    const gate = deferred<Response>();
    h.request.mockImplementationOnce(() => gate.promise);
    void h.session.start(options);
    const ending = h.session.end("pressed End in the chat");
    gate.resolve(Response.json(grant));
    await ending;
    expect(h.createClient).not.toHaveBeenCalled();
    expect(h.request.mock.calls.filter(([,init]) => init?.method === "DELETE")).toHaveLength(1);
    expect(h.session.getSnapshot().status).toBe("idle");
  });
  it("does not acquire another lease on repeated starts and coalesces End", async () => {
    const h = harness();
    await Promise.all([h.session.start(options), h.session.start(options)]);
    const first = h.session.end("pressed End in the chat");
    expect(h.session.end("pressed End in the chat")).toBe(first);
    await first;
    expect(h.createClient).toHaveBeenCalledOnce();
    expect(h.request.mock.calls.filter(([,init]) => init?.method === "DELETE")).toHaveLength(1);
  });
  it("closes devices immediately while session release is still pending", async () => {
    const h = harness();
    await h.session.start(options);
    const gate = deferred<Response>();
    h.request.mockImplementationOnce(() => gate.promise);
    const ending = h.session.end("pressed End in the chat");
    expect(h.client.close).toHaveBeenCalled();
    expect(h.session.getSnapshot().status).toBe("ending");
    expect(await h.session.sendMessage("keep draft")).toBe(false);
    gate.resolve(new Response(null, { status: 204 }));
    await ending;
  });
  it("retains the ending gate on failed cleanup and allows retry", async () => {
    const h = harness();
    await h.session.start(options);
    h.request.mockImplementationOnce(async () => new Response(null, { status: 503 }));
    await expect(h.session.end("pressed End in the chat")).rejects.toThrow();
    expect(h.session.getSnapshot().status).toBe("ending");
    expect(h.session.getSnapshot().error).toContain("End again");
    await h.session.start(options);
    expect(h.createClient).toHaveBeenCalledOnce();
    await h.session.end("pressed End in the chat");
    expect(h.session.getSnapshot().status).toBe("idle");
    expect(h.session.getSnapshot().error).toBeNull();
  });
  it("upserts canonical messages and targets the active voice turn", async () => {
    const h = harness();
    await h.session.start(options);
    const message = { id: "voice:session:turn", role: "user", parts: [{ type: "text", text: "hello" }] };
    h.event({ type: "message", message });
    await flush();
    expect(h.onMessage).toHaveBeenCalledWith(message);
    expect(h.client.setActiveTurn).toHaveBeenCalledWith(message.id, "hello");
    h.event({ type: "settled" });
    await flush();
    expect(h.client.setActiveTurn).toHaveBeenLastCalledWith(null);
    expect(h.onRefresh).toHaveBeenCalled();
    await h.session.end("pressed End in the chat");
  });
  /**
   * Two kinds of errors arrive in the same place. The phone's own are written
   * for the person and help them. All others are technical, and could hold
   * details that nobody should have to read.
   */
  it("shows what is wrong with the phone's audio, and nothing internal", async () => {
    // Arrange and Act: the microphone is taken while the call starts.
    const h = harness();
    h.client.connect.mockRejectedValueOnce(new VoiceAudioError("The microphone is in use."));
    await h.session.start(options);
    await flush();
    // Assert: the call is over, and its own words are there to read.
    expect(h.session.getSnapshot()).toMatchObject({ status: "idle", error: "The microphone is in use." });
    // Arrange and Act: an error with a technical message.
    h.client.connect.mockRejectedValueOnce(new Error("internal detail"));
    await h.session.start(options);
    await flush();
    // Assert: a general text instead.
    expect(h.session.getSnapshot().error).toContain("Could not start voice");
    // Arrange and Act: a call that works at first, and then loses the sound.
    await h.session.start(options);
    h.callbacks().onError(new VoiceAudioError("Voice ended because audio was interrupted."));
    await flush();
    // Assert: the phone's words are shown for a running call as well.
    expect(h.session.getSnapshot().error).toBe("Voice ended because audio was interrupted.");
  });
  it("does not drop a draft when submission fails", async () => {
    const h = harness();
    await h.session.start(options);
    h.callbacks().onStatus("listening");
    h.client.sendMessage.mockRejectedValueOnce(new Error("unconfirmed"));
    expect(await h.session.sendMessage("hello")).toBe(false);
    expect(h.session.getSnapshot().warning).toContain("not confirmed");
    expect(await h.session.sendMessage("hello")).toBe(true);
    await h.session.end("pressed End in the chat");
  });
  it("keeps cleanup retry available after dismissing an unrelated warning", async () => {
    const h = harness();
    await h.session.start(options);
    h.callbacks().onStatus("listening");
    h.client.sendMessage.mockRejectedValueOnce(new Error("unconfirmed"));
    await h.session.sendMessage("keep draft");
    const release = deferred<Response>();
    h.request.mockImplementationOnce(() => release.promise);
    const ending = h.session.end("pressed End in the chat");
    expect(h.session.getSnapshot().cleanupPending).toBe(true);
    release.resolve(new Response(null, { status: 503 }));
    await expect(ending).rejects.toThrow();
    expect(h.session.getSnapshot().cleanupPending).toBe(false);
    h.session.dismissWarning();
    expect(h.session.getSnapshot().warning).toBeNull();
    expect(h.session.getSnapshot().error).toContain("End again");
    // Even dismissing the error cannot masquerade as an in-flight cleanup.
    h.session.dismissError();
    expect(h.session.getSnapshot().cleanupPending).toBe(false);
    expect(h.session.getSnapshot().status).toBe("ending");
    await h.session.end("pressed End in the chat");
    expect(h.session.getSnapshot().status).toBe("idle");
    expect(h.session.getSnapshot().cleanupPending).toBe(false);
  });
  it("keeps an unconfirmed-send warning across unrelated assistant updates", async () => {
    const h = harness();
    await h.session.start(options);
    h.callbacks().onStatus("listening");
    h.client.sendMessage.mockRejectedValueOnce(new Error("unconfirmed"));
    await h.session.sendMessage("keep draft");
    h.event({ type: "message", message: { id: "previous-answer", role: "assistant", parts: [{ type: "text", text: "Still responding" }] } });
    await flush();
    expect(h.session.getSnapshot().warning).toContain("not confirmed");
    h.session.dismissWarning();
    expect(h.session.getSnapshot().warning).toBeNull();
    await h.session.end("pressed End in the chat");
  });
  it("reports a session conflict and leaves text available", async () => {
    const h = harness();
    h.request.mockImplementationOnce(async () => new Response(null, { status: 409 }));
    await h.session.start(options);
    await h.session.end("pressed End in the chat");
    expect(h.session.getSnapshot().status).toBe("idle");
    expect(h.session.getSnapshot().error).toContain("already has an active");
    expect(h.createClient).not.toHaveBeenCalled();
  });
});

/**
 * When a call has stopped with the screen off, nobody saw what happened. The
 * log has to name the reason, because the server only sees that the phone hung
 * up.
 */
describe("the log", () => {
  beforeEach(startLog);

  /** The reason that the caller gives must arrive in the log as it is. */
  it("says why a call ended", async () => {
    // Arrange and Act: a call that a screen ends for its own reason.
    const h = harness();
    await h.session.start(options);
    await h.session.end("the screen lost focus");
    // Assert: the note has that reason. Without it, every end would look the
    // same.
    expectNote("voice", "call ends", { reason: "the screen lost focus" });
  });
  /** Here nobody gives a reason, since the call ends itself. */
  it("says that a call failed", async () => {
    // Arrange and Act: a running call loses its microphone.
    const h = harness();
    await h.session.start(options);
    h.callbacks().onError(new VoiceAudioError("The microphone is in use."));
    await flush();
    // Assert: it is told apart from an end that somebody chose.
    expectNote("voice", "call ends", { reason: "failed" });
  });
});

/**
 * A call that ends by itself can only be explained by its notes. So the ways in
 * which a call can end, stall or lose something are caused here, and each has to
 * leave a note that differs from the others. The words "private words" stand for
 * whatever an error says, and "hello there" for what a person says. The second
 * must never be in the log.
 */
describe("what the log says about a call that goes wrong", () => {
  type Harness = ReturnType<typeof harness>;
  const broken = () => new Error("private words");
  const offline = async () => { throw new TypeError("Network request failed"); };
  /** Everything that the notes about an end hold, so that they explain it alone. */
  const whole = { callId: "session", sessionId: "session", batterySaver: true, muted: false };

  beforeEach(() => { startLog(); vi.useFakeTimers(); });
  afterEach(() => expect(JSON.stringify(log())).not.toContain("hello there"));

  /** Starts a call, and gives back the microphone's and the player's callbacks too. */
  async function running() {
    const h = harness();
    await h.session.start(options);
    const sound = (h.createAudio.mock.calls as unknown as [import("@overtchat/voice-client").VoiceClientCallbacks][])[0][0];
    return { ...h, sound };
  }

  /**
   * A call that went quiet long before its end has another cause than one that
   * was cut off in the middle of a sentence. Catches: ages that are missing, or
   * that count silence as sound.
   */
  it("says how long each side was silent when a call ends", async () => {
    // Arrange: the phone hears something for a minute, and plays something once.
    const h = await running();
    h.sound.onInputLevel(0.2);
    h.sound.onOutputLevel(0.3);
    await vi.advanceTimersByTimeAsync(10_000);
    h.sound.onInputLevel(0.2);
    // Digital silence is no sound. Android sends it when another app has the microphone.
    await vi.advanceTimersByTimeAsync(5_000);
    h.sound.onInputLevel(0);

    // Act: Android stops the service that keeps the call alive.
    void h.session.end("Android stopped the call service");

    // Assert: both ages are there, next to the ids and the state of the phone.
    expectNote("voice", "call connected", whole);
    expectNote("voice", "call ends", { ...whole, reason: "Android stopped the call service",
      callSeconds: 15, secondsSinceMicrophone: 5, secondsSinceSpeaker: 15 });
  });

  /**
   * The microphone stays on while the phone tries to reconnect. Catches: levels
   * that go on moving just after the connection was lost, as if somebody listened.
   */
  it("shows no sound level while the connection is gone, and still knows the phone hears", async () => {
    const h = await running();
    h.sound.onInputLevel(0.2);
    expect(h.session.getSnapshot().inputLevel).toBe(0.2);
    h.disconnect();
    await flush();
    expect(h.session.getSnapshot()).toMatchObject({ status: "reconnecting", inputLevel: 0 });
    await vi.advanceTimersByTimeAsync(100);
    h.sound.onInputLevel(0.4);
    h.sound.onOutputLevel(0.4);
    expect(h.session.getSnapshot()).toMatchObject({ inputLevel: 0, outputLevel: 0 });
    void h.session.end("pressed End in the chat");
    expectNote("voice", "call ends", { ...whole, reason: "pressed End in the chat", secondsSinceMicrophone: 0 });
  });

  /** A killed app can't say goodbye, so its last sign of life has to be recent. */
  it("says every minute that the call goes on, and stops with the call", async () => {
    const pulses = () => log().filter(({ what }) => what === "the call goes on");
    // The heartbeat of the server would end this call, which has none.
    const h = await running();
    h.request.mockClear();
    const beat = setInterval(() => h.event({ type: "heartbeat" }), 5_000);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(pulses()).toHaveLength(2);
    expect(pulses()[0].details).toMatchObject({ ...whole, status: expect.any(String), lateSeconds: 0, callSeconds: 60 });

    clearInterval(beat);
    await h.session.end("pressed End in the chat");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pulses()).toHaveLength(2);
  });

  /** Android can freeze an app behind a dark screen. Only the clock shows it afterwards. */
  it("says for how long the app was frozen", async () => {
    await running();
    // Act: the clock goes on for ten minutes in which no timer runs.
    vi.setSystemTime(Date.now() + 600_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(log().find(({ what }) => what === "the call goes on")?.details).toMatchObject({ lateSeconds: 600 });
  });

  /**
   * For the person, all three look the same: the call reconnects. Catches: two
   * causes that share one note.
   */
  it.each<[string, (h: Harness) => void, string]>([
    ["the server closes the stream", h => h.disconnect(), "the event stream ended"],
    ["the sound connection closes", h => h.callbacks().onError(broken()), "the sound connection closed"],
    ["the server sends no heartbeat", () => void vi.advanceTimersByTime(46_000), "the server went silent"],
  ])("names what was lost when %s", async (_, cause, reason) => {
    const h = await running();
    cause(h);
    await flush();
    expectNote("voice", "connection lost", { ...whole, reason, wasConnected: true });
    if (reason === "the event stream ended") expectNote("voice", "event stream ended", { error: "Error: Voice stream ended" });
  });

  /**
   * Each reconnection gets a new session from the server. Catches: notes that
   * can't be put together as one call, and a wrong number of tries.
   */
  it("notes a way back with every try that failed, under the name of the same call", async () => {
    const h = await running();
    // Arrange: the next try fails, and the one after it gets a new session.
    h.request.mockImplementationOnce(offline)
      .mockImplementationOnce(async () => Response.json({ ...grant, sessionId: "second" }));

    // Act
    h.disconnect();
    await vi.advanceTimersByTimeAsync(3_000);

    // Assert: the session is another one, and the call is the same.
    expectNote("voice", "could not reconnect", { callId: "session", tries: 1 });
    expectNote("voice", "reconnected", { ...whole, sessionId: "second", tries: 2 });
  });

  /** Catches: a call that stops trying without a word, and a tap on "Retry" that leaves no trace. */
  it("notes that it gave up after five minutes, and that the person tried again", async () => {
    const h = await running();
    h.request.mockImplementation(offline);
    h.disconnect();
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 6_000);
    expectNote("voice", "gave up reconnecting", { ...whole, tries: expect.any(Number) });
    expect(h.session.getSnapshot().status).toBe("disconnected");

    // Nothing goes on any more, so the note of every minute has ended as well.
    const pulses = () => log().filter(({ what }) => what === "the call goes on").length;
    const before = pulses();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(pulses()).toBe(before);

    h.session.retry();
    expectNote("voice", "retry pressed");
    h.session.dispose("the screen closed" as CallEndReason);
  });

  /**
   * These end the call for good, without another try. The text on the screen goes
   * away, so the log has to keep the cause. Catches: a cause without a note, or
   * one that the person doesn't see.
   */
  it.each<[string, string, (h: Harness) => void]>([
    ["the phone's sound", "The microphone is in use.",
      h => h.callbacks().onError(new VoiceAudioError("The microphone is in use."))],
    ["the server refused to go on", "Could not start voice", h => {
      h.request.mockImplementationOnce(async () => new Response(null, { status: 401 }));
      h.disconnect();
    }],
    ["the server no longer has the chat", "Voice", h => {
      h.event({ type: "message", message: { id: "one", role: "user", parts: [{ type: "text", text: "hello there" }] } });
      const online = h.request.getMockImplementation()!;
      h.request.mockImplementation(async (path, init) =>
        path.includes("/messages") ? new Response(null, { status: 404 }) : online(path, init));
      void flush().then(() => h.disconnect());
    }],
  ])("tells a call that failed because of %s from the others, and shows it", async (cause, shown, act) => {
    const h = await running();
    act(h);
    await vi.advanceTimersByTimeAsync(1_000);
    expectNote("voice", "call failed", { cause, callId: "session" });
    expectNote("voice", "call ends", { ...whole, reason: "failed" });
    expect(h.session.getSnapshot().error).toContain(shown);
  });

  /** Catches: a failed start that only the screen shows. */
  it("notes a call that could not start", async () => {
    const h = harness();
    h.request.mockImplementation(offline);
    await h.session.start(options);
    expectNote("voice", "call could not start", { error: "TypeError: ", batterySaver: true });
    expect(h.session.getSnapshot().error).toContain("Could not start voice");
  });

  /** None of these ends the call, so without a note nobody would know of them. */
  it.each<[string, (h: Harness) => unknown]>([
    ["could not load the finished reply", h => {
      h.request.mockImplementationOnce(offline);
      h.event({ type: "settled" });
    }],
    ["could not load what was said meanwhile", async h => {
      h.event({ type: "message", message: { id: "one", role: "user", parts: [{ type: "text", text: "hello there" }] } });
      await flush();
      h.request.mockImplementationOnce(offline);
      await h.session.catchUp();
    }],
    ["a typed message was not confirmed", async h => {
      h.callbacks().onStatus("listening");
      h.client.sendMessage.mockRejectedValueOnce(broken());
      expect(await h.session.sendMessage("hello there")).toBe(false);
    }],
    ["could not close a connection", h => {
      h.client.close.mockRejectedValueOnce(broken());
      h.disconnect();
    }],
  ])("notes that it %s, and the call goes on", async (what, act) => {
    const h = await running();
    await act(h);
    await flush();
    expectNote("voice", what, { error: expect.any(String) });
    expect(["idle", "ending"]).not.toContain(h.session.getSnapshot().status);
  });

  /** The signal is only an extra. Catches: its failure keeping the call open. */
  it("notes a signal and a sound that failed while ending, and ends all the same", async () => {
    const h = await running();
    h.audio.signal.mockImplementationOnce(() => { throw broken(); });
    await h.session.end("no screen took the call over");
    expectNote("voice", "could not play the signal", { error: "Error: private words" });
    expect(h.session.getSnapshot().status).toBe("idle");
  });

  /** Catches: an error without an owner, because this close runs beside the end of the call. */
  it("notes a sound that can't be closed without a network, where nothing waits for it", async () => {
    const h = await running();
    h.request.mockImplementation(offline);
    h.disconnect();
    await flush();
    h.audio.close.mockRejectedValueOnce(broken());
    await h.session.end("pressed End in the chat");
    expectNote("voice", "could not close the sound", { callId: "session" });
    expect(h.session.getSnapshot().status).toBe("idle");
  });

  /** The server still holds the chat then, so the person must be able to try again. */
  it("notes an end that the server refused, and leaves End to be pressed again", async () => {
    const h = await running();
    h.request.mockImplementationOnce(async () => new Response(null, { status: 503 }));
    await expect(h.session.end("pressed End in the chat")).rejects.toThrow();
    expectNote("voice", "could not end the call", { callId: "session", sessionId: "session" });
    expect(h.session.getSnapshot().error).toContain("End again");
  });

  /** The call is over all the same, and only its last messages may be missing on the screen. */
  it("notes that the chat could not be loaded after the call", async () => {
    const h = await running();
    const online = h.request.getMockImplementation()!;
    h.request.mockImplementation(async (path, init) => path.includes("/messages") ? offline() : online(path, init));
    await h.session.end("pressed End in the chat");
    expectNote("voice", "could not load the chat after the call", { error: "TypeError: " });
  });

  /**
   * On Android, the message of a request that failed names the server, its
   * address and the phone's own. The log leaves the phone, so it may only say
   * what kind of error it was. What the app says itself has to stay, since it
   * tells the causes apart.
   *
   * Catches: such a message in any note of a call, also behind an error of our
   * own, and a log that no longer says why.
   */
  it("keeps the server's name and all addresses out of the log", async () => {
    const lost = () => Promise.reject(new Error(
      "failed to connect to chat.home.example/192.168.1.23 (port 3000) from /10.0.0.4 (port 51234)"));

    // Arrange and Act: a start, an end and a way back that all find no server.
    const unstarted = harness();
    unstarted.request.mockImplementation(lost);
    await unstarted.session.start(options);
    const ended = await running();
    ended.request.mockImplementation(lost);
    await ended.session.end("pressed End in the chat");
    const h = await running();
    h.event({ type: "message", message: { id: "one", role: "user", parts: [{ type: "text", text: "hello there" }] } });
    await flush();
    h.request.mockImplementation(lost);
    await h.session.catchUp();
    h.event({ type: "settled" });
    await flush();
    h.client.sendMessage.mockImplementationOnce(lost);
    h.callbacks().onStatus("listening");
    await h.session.sendMessage("hello there");
    h.disconnect();
    await vi.advanceTimersByTimeAsync(4_000);
    await h.session.end("pressed End in the chat");

    // Assert: every one of them is there, and none says where the server is.
    for (const what of ["call could not start", "could not load what was said meanwhile", "could not load the finished reply",
      "a typed message was not confirmed", "event stream ended", "could not reconnect", "could not end the call"]) {
      expect(log().map((entry) => entry.what)).toContain(what);
    }
    expect(JSON.stringify(log())).not.toMatch(/home\.example|192\.168|10\.0\.0/);
    expectNote("voice", "event stream ended", { error: "Error: Voice stream ended" });
    expect(log().findLast(({ what }) => what === "could not end the call")?.details)
      .toMatchObject({ error: expect.stringMatching(/^Error: (No answer|Ending)/), cause: "Error" });
  });

  /**
   * Without a network the app goes on telling the server for a while after the
   * call. Catches: giving up in silence, which leaves a locked chat unexplained.
   */
  it("notes once, after the last try, that the server never heard of the end", async () => {
    const h = await running();
    h.request.mockImplementation(offline);
    await h.session.end("pressed End in the chat");
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expectNote("voice", "the server never heard that the call ended", { sessionId: "session" });
  });

  /** Without the reason, the server can't tell a failed call from an ended one. */
  it("tells the server why the call ends", async () => {
    const h = await running();
    await h.session.end("pressed End in the notification");
    const [, init] = h.request.mock.calls.find(([, sent]) => sent?.method === "DELETE")!;
    expect(JSON.parse(init!.body as string)).toEqual({ sessionId: "session", reason: "pressed End in the notification" });
  });

  /**
   * A grant can come when its try has been given up. Nobody would use it, and
   * the server would keep the chat locked for it.
   */
  it("gives back a session that was granted too late", async () => {
    // Arrange: the answer to the first try of coming back is on its way for 20 seconds.
    const h = await running();
    const late = deferred<Response>();
    h.request.mockImplementationOnce(() => late.promise)
      .mockImplementationOnce(async () => Response.json({ ...grant, sessionId: "second" }));
    h.disconnect();
    await vi.advanceTimersByTimeAsync(20_000);

    // Act: it arrives when the second try has already worked.
    late.resolve(Response.json({ ...grant, sessionId: "late" }));
    await flush();

    // Assert: only the late one is let go, and the running call keeps its own.
    const released = h.request.mock.calls.filter(([, init]) => init?.method === "DELETE")
      .map(([, init]) => JSON.parse(init!.body as string).sessionId);
    expect(released).toEqual(["late"]);
    // The note of coming back carries both ids, so the server's log can be matched.
    expectNote("voice", "reconnected", { callId: "session", sessionId: "second", tries: expect.any(Number) });
    await h.session.end("pressed End in the chat");
    expectNote("voice", "call ends", { callId: "session", sessionId: "second" });
  });

  /** Catches: a chat that the server keeps locked, with nothing that explains it. */
  it("notes a late session that it could not give back", async () => {
    const h = await running();
    const online = h.request.getMockImplementation()!;
    const late = deferred<Response>();
    h.request.mockImplementationOnce(() => late.promise)
      .mockImplementationOnce(async () => Response.json({ ...grant, sessionId: "second" }));
    h.disconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    h.request.mockImplementation(async (path, init) => init?.method === "DELETE" ? offline() : online(path, init));
    late.resolve(Response.json({ ...grant, sessionId: "late" }));
    await flush();
    expectNote("voice", "could not give back a late session", { callId: "session", sessionId: "late" });
    expect(["idle", "ending"]).not.toContain(h.session.getSnapshot().status);
    h.request.mockImplementation(online);
    await h.session.end("pressed End in the chat");
  });
});

/**
 * With the screen off, somebody would go on talking to a call that has ended.
 * So an end that nobody chose is heard. The signal needs the sound engine to
 * stay open a little longer, which must not keep the microphone listening, the
 * server waiting, or the next call from starting. The tests control the time.
 */
describe("the signal that a call is over", () => {
  /**
   * Whether the call is completely over. While the signal of a failed call
   * still plays, it isn't, because the sound engine is in use until then.
   */
  const isIdle = (h: ReturnType<typeof harness>) => h.session.getSnapshot().status === "idle";
  /**
   * A connected call, with the time under the test's control from its start on,
   * so that the length of the signal can be waited for exactly.
   */
  async function runningCall() {
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    return h;
  }

  /**
   * Closing the sound at once, as a normal end does, would cut the signal off
   * before anybody hears it.
   */
  it("is heard when a call fails, before the sound closes, and the server isn't kept waiting", async () => {
    // Arrange and Act: a running call loses its microphone.
    const h = await runningCall();
    h.callbacks().onError(new VoiceAudioError("The microphone is in use."));
    // Assert: nothing is sent from now on, and the signal begins.
    expect(h.client.close).toHaveBeenCalled();
    expect(h.audio.signal).toHaveBeenCalledExactlyOnceWith("over");
    // Act: wait until just before the signal is over.
    await vi.advanceTimersByTimeAsync(CALL_SIGNAL_MS - 1);
    // Assert: the server already knows about the end, while the sound is still
    // open. Waiting with both would keep the chat locked for longer than
    // needed.
    expect(h.request.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(true);
    expect(h.audio.close).not.toHaveBeenCalled();
    expect(isIdle(h)).toBe(false);
    // Act: the last millisecond.
    await vi.advanceTimersByTimeAsync(1);
    // Assert: the sound is closed once, and the reason can be read.
    expect(h.audio.close).toHaveBeenCalledOnce();
    expect(h.session.getSnapshot()).toMatchObject({ status: "idle", error: "The microphone is in use." });
  });

  /**
   * The sound can be the very thing that failed. An error while playing the
   * signal must not leave the microphone on.
   */
  it("does not keep the microphone on when it can't be played", async () => {
    // Arrange: a player that throws.
    const h = await runningCall();
    h.audio.signal.mockImplementationOnce(() => { throw new Error("the player is gone"); });
    // Act: an end that would play the signal.
    await h.session.end("no screen took the call over");
    // Assert: closed all the same, without any wait: the test's clock never
    // moved.
    expect(h.audio.close).toHaveBeenCalledOnce();
    expect(isIdle(h)).toBe(true);
  });

  /**
   * Ends that nobody chose. In all of them the phone is probably out of sight,
   * so there must be a signal now and a text for later. "failed" has its own
   * test above.
   */
  it.each<CallEndReason>(["no screen took the call over", "something covered the chat too long", "Android stopped the call service"])(
    "is heard, and a reason is left to read, when %s", async reason => {
      // Arrange and Act: a running call ends for this reason.
      const h = await runningCall();
      const ending = h.session.end(reason);
      // Assert: the signal is played.
      expect(h.audio.signal).toHaveBeenCalledExactlyOnceWith("over");
      // Act: let it play to its end.
      await vi.advanceTimersByTimeAsync(CALL_SIGNAL_MS);
      await ending;
      // Assert: the sound is closed, and the screen has something to show.
      expect(h.audio.close).toHaveBeenCalledOnce();
      expect(h.session.getSnapshot().error).toContain("Voice disconnected");
    });

  /**
   * The counterpart: here a person ended the call, or left the chat, and knows
   * it. A signal would only annoy, and the microphone has to go off at once.
   */
  it.each<CallEndReason>(["pressed End in the chat", "pressed End in the notification", "the app was swiped away", "signed out", "another chat was opened"])(
    "is left out, and the sound closes at once, when %s", async reason => {
      // Arrange and Act: a running call ends for this reason. It isn't awaited,
      // so that the next lines see the very first moment.
      const h = await runningCall();
      void h.session.end(reason);
      // Assert: closed already, without a signal.
      expect(h.audio.close).toHaveBeenCalledOnce();
      expect(h.audio.signal).not.toHaveBeenCalled();
      await flush();
      // Assert: and no error is left on the screen.
      expect(h.session.getSnapshot()).toMatchObject({ status: "idle", error: null });
    });

  /**
   * The phone has one sound engine. If the old call closed it after its signal
   * while the new call is already using it, the new call would lose its
   * microphone.
   */
  it("is cut short by the next call, which needs the same sound engine", async () => {
    // Arrange: a call without a network that ends while its signal plays.
    // Without a network it is over at once, so a new call can begin during the
    // signal.
    const h = await runningCall();
    h.request.mockImplementation(async () => { throw new TypeError("Network request failed"); });
    h.disconnect();
    await vi.advanceTimersByTimeAsync(100);
    // Act: the call ends.
    const ending = h.session.end("no screen took the call over");
    // Assert: over for the screen, but the sound is still open for the signal.
    expect(isIdle(h)).toBe(true);
    expect(h.audio.close).not.toHaveBeenCalled();
    // Act: the person starts another call right away.
    void h.session.start(options);
    // Assert: the old sound is closed now, before the new one opens.
    expect(h.audio.close).toHaveBeenCalledOnce();
    // Act: the time passes at which the signal would have ended.
    await ending;
    await vi.advanceTimersByTimeAsync(CALL_SIGNAL_MS);
    // Assert: still closed only once, so the new call keeps its sound.
    expect(h.audio.close).toHaveBeenCalledOnce();
  });
});

/**
 * With the screen off, messages arrive while no screen is there to take them.
 * The next screen would show a chat with holes.
 */
it("brings what was said meanwhile to a screen that takes the call over", async () => {
  // Arrange: a call in which nothing was said.
  const h = harness();
  await h.session.start(options);
  // Act and Assert: nothing is loaded, since a new chat doesn't exist on the
  // server yet, and loading it would look like an error.
  await h.session.catchUp();
  expect(h.onRefresh).not.toHaveBeenCalled();
  // Arrange: something is said.
  h.event({ type: "message", message: { id: "one", role: "assistant", parts: [] } });
  await flush();
  expect(h.session.hasSpoken).toBe(true);
  // Act and Assert: now the whole chat is loaded once.
  await h.session.catchUp();
  expect(h.onRefresh).toHaveBeenCalledOnce();
  await h.session.end("pressed End in the chat");
});

/**
 * The network can come and go during a call. The call then has to go on with a
 * new connection, and these tests take the network away in different ways: the
 * stream ends, the connection closes, or everything simply falls silent.
 *
 * Waiting times come from the pauses in session.ts: the first try is after half
 * a second, so 600 milliseconds are enough for it.
 */
describe("a call that loses its connection", () => {
  /**
   * What the call has sent each time it asked for a session, oldest first.
   * Shows how often it tried, and which old session it wanted to replace.
   */
  const posts = (h: ReturnType<typeof harness>) => h.request.mock.calls
    .filter(([path, init]) => path === "/api/voice/session" && init?.method === "POST")
    .map(([, init]) => JSON.parse(init!.body as string));
  /**
   * The state that the screen shows. What a person sees is what counts here,
   * and not how the call keeps track of its connections.
   */
  const status = (h: ReturnType<typeof harness>) => h.session.getSnapshot().status;
  /**
   * From now on, nothing reaches the server: every request fails at once, as in
   * airplane mode. The function that comes back restores the network.
   */
  function cutNetwork(h: ReturnType<typeof harness>) {
    const online = h.request.getMockImplementation()!;
    h.request.mockImplementation(async () => { throw new TypeError("Network request failed"); });
    return () => h.request.mockImplementation(online);
  }

  /**
   * The main case. With the screen off, Android may refuse to open the
   * microphone a second time, so it has to stay open in between.
   */
  it("goes on by itself, with the microphone left on", async () => {
    // Arrange: a running call.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    // Act: its event stream ends.
    h.disconnect();
    await flush();
    // Assert: it says so, and the microphone stays on.
    expect(status(h)).toBe("reconnecting");
    expect(h.audio.close).not.toHaveBeenCalled();

    // Act: the first try, on a network that works.
    await vi.advanceTimersByTimeAsync(600);
    // Assert: listening again, with the same sound as before.
    expect(status(h)).toBe("listening");
    expect(h.createAudio).toHaveBeenCalledOnce();
    expect(h.audio.close).not.toHaveBeenCalled();
    // The new connection takes the place of the lost one.
    expect(posts(h)).toMatchObject([options, { ...options, callId: grant.sessionId, replacesSessionId: "session" }]);
    // Assert: what was saved meanwhile is loaded.
    expect(h.onRefresh).toHaveBeenCalled();
    // Act and Assert: at the end of the call the sound does close.
    await h.session.end("pressed End in the chat");
    expect(h.audio.close).toHaveBeenCalled();
  });

  /**
   * A call has two connections, one for events and one for sound, and either
   * can go first. The old client may still report things afterwards, which must
   * not disturb the new one.
   */
  it("also goes on when the voice connection itself closes, and ignores the old one", async () => {
    // Arrange: a running call, of which the test keeps the first connection.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    const old = h.callbacks();
    // Act: the sound connection closes.
    old.onError(new Error("The voice connection closed unexpectedly."));
    await vi.advanceTimersByTimeAsync(600);
    // Assert: replaced, like after the loss of the event stream.
    expect(status(h)).toBe("listening");
    // Act: the old connection reports a state and another error.
    old.onStatus("assistant-speaking");
    old.onError(new Error("late"));
    // Assert: ignored. Otherwise the call would drop a working connection.
    expect(status(h)).toBe("listening");
    await h.session.end("pressed End in the chat");
  });

  /**
   * When a phone leaves the network, often no error comes: everything just
   * falls silent, as if nobody were talking. Only the missing signs of life
   * show it.
   */
  it("notices a dead connection after three missed heartbeats", async () => {
    // Arrange: a server that promises a sign every five seconds, and then sends
    // none.
    vi.useFakeTimers();
    const h = harness();
    h.request.mockImplementationOnce(async () => Response.json({ ...grant, heartbeatMs: 5_000 }));
    await h.session.start(options);
    // Act and Assert: just under three of them, the call still counts as
    // connected. One late sign must not break it.
    await vi.advanceTimersByTimeAsync(14_900);
    expect(status(h)).not.toBe("reconnecting");
    // Act: past the third. Without a network, it can't reconnect at once, so
    // the state stays visible.
    cutNetwork(h);
    await vi.advanceTimersByTimeAsync(200);
    // Assert: the loss is noticed.
    expect(status(h)).toBe("reconnecting");
    await h.session.end("pressed End in the chat");
  });

  /**
   * A long gap, still within the five minutes. The person should not have to
   * take the phone out.
   */
  it("survives four minutes without a network", async () => {
    // Arrange: a running call.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    // Act: no network for four minutes.
    const restore = cutNetwork(h);
    h.disconnect();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    // Assert: still trying.
    expect(status(h)).toBe("reconnecting");
    // Act: the network is back. The longest pause between two tries is five
    // seconds.
    restore();
    await vi.advanceTimersByTimeAsync(6_000);
    // Assert: the call goes on by itself.
    expect(status(h)).toBe("listening");
    await h.session.end("pressed End in the chat");
  });

  /**
   * Trying forever would keep the microphone on for nobody and empty the
   * battery. But the call must not be lost: the person can ask for another try.
   */
  it("gives up after five minutes, lets go of the microphone, and tries again when asked", async () => {
    // Arrange: a running call.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    // Act: no network for longer than the limit, with room for one last pause.
    const restore = cutNetwork(h);
    h.disconnect();
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 6_000);
    // Assert: it has stopped, and says so by sound.
    expect(status(h)).toBe("disconnected");
    expect(h.audio.signal).toHaveBeenLastCalledWith("over");
    // Act: the signal ends.
    await vi.advanceTimersByTimeAsync(2_000);
    // Assert: the microphone is off.
    expect(h.audio.close).toHaveBeenCalledOnce();
    // Act: another minute.
    const asked = h.request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    // Assert: nothing is asked any more, so "disconnected" is true and not only
    // shown.
    expect(h.request.mock.calls.length).toBe(asked);

    // Act: the network is back, and the person presses Retry.
    restore();
    h.session.retry();
    await vi.advanceTimersByTimeAsync(600);
    // Assert: the call goes on, with a new sound, as the old one was closed.
    expect(status(h)).toBe("listening");
    expect(h.createAudio).toHaveBeenCalledTimes(2);
    await h.session.end("pressed End in the chat");
  });

  /**
   * The connection can be accepted and dropped again and again, for example
   * when the voice server has no free place. If each short success reset the
   * count, the call would try forever and never tell anybody.
   */
  it("does not start its time over when a connection drops at once again", async () => {
    // Arrange: a server that grants each session and then refuses the
    // connection.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    h.client.connect.mockRejectedValue(new Error("All session slots are in use"));
    // Act: five minutes of that.
    h.disconnect();
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 6_000);
    // Assert: it gives up at the same time as without a network.
    expect(status(h)).toBe("disconnected");
  });

  /**
   * Right after a loss, the server may still be busy with the last answer and
   * refuses the chat (409). At the start of a call that means "somebody else is
   * using it" and is final. Here it is our own old connection and goes away.
   */
  it("waits while the server still finishes the old reply", async () => {
    // Arrange: the first try gets a 409, later ones work.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    h.request.mockImplementationOnce(async () => new Response(null, { status: 409 }));
    // Act: the first try.
    h.disconnect();
    await vi.advanceTimersByTimeAsync(600);
    // Assert: still trying, and no error that would alarm the person.
    expect(status(h)).toBe("reconnecting");
    expect(h.session.getSnapshot().error).toBeNull();
    // Act: the second try, after a pause of one second.
    await vi.advanceTimersByTimeAsync(1_100);
    // Assert: the call goes on.
    expect(status(h)).toBe("listening");
    await h.session.end("pressed End in the chat");
  });

  /**
   * Somebody who was signed out, or whose access ended, would be refused each
   * time. Trying for five minutes would only delay the news.
   */
  it("stops when the server refuses the person", async () => {
    // Arrange: a server that answers the first try with a 401.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    h.request.mockImplementationOnce(async () => new Response(null, { status: 401 }));
    // Act: the first try.
    h.disconnect();
    await vi.advanceTimersByTimeAsync(600);
    // Assert: the call has ended at once, with a text to read.
    expect(status(h)).toBe("idle");
    expect(h.session.getSnapshot().error).toContain("Could not start voice");
  });

  /**
   * Ending normally waits for the server. Without a network, the person would
   * stare at "ending" while the call can't be closed. But the server still
   * holds the old session, and a new call would be refused as "already active".
   */
  it("ends at once without a network, and a new call replaces the one left behind", async () => {
    // Arrange: a call that has lost its network.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    const restore = cutNetwork(h);
    h.disconnect();
    await vi.advanceTimersByTimeAsync(3_000);
    // Act: the person ends it.
    await h.session.end("pressed End in the chat");
    // Assert: over right away, with the microphone off.
    expect(status(h)).toBe("idle");
    expect(h.audio.close).toHaveBeenCalled();

    // Act: the network comes back, and later a new call starts.
    restore();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(status(h)).toBe("idle");
    await h.session.start(options);
    // Assert: the new call names the old session, so that the server lets go of
    // it.
    expect(posts(h).at(-1)).toMatchObject({ replacesSessionId: "session" });
    await h.session.end("pressed End in the chat");
  });

  /**
   * The sessions that the server was asked to end, one entry for each request,
   * also for those that never reached it.
   */
  const deletes = (h: ReturnType<typeof harness>) => h.request.mock.calls
    .filter(([, init]) => init?.method === "DELETE")
    .map(([, init]) => JSON.parse(init!.body as string).sessionId);

  /**
   * The hardest moment to press End: the network has just gone, and the call
   * still believes that it is connected. Requests may not fail then, but never
   * come back.
   */
  it("ends when the network is gone and nobody has noticed yet", async () => {
    // Arrange: a server that never answers again.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    const online = h.request.getMockImplementation()!;
    h.request.mockImplementation(() => new Promise(() => {}));
    // Act: the person ends the call.
    const ending = h.session.end("pressed End in the chat");
    // Assert: the microphone is off at once, whatever the server does.
    expect(status(h)).toBe("ending");
    expect(h.audio.close).toHaveBeenCalled();
    // Act: the four seconds pass that the call waits for the server.
    await vi.advanceTimersByTimeAsync(4_000);
    await ending;
    // Assert: over, and the End button isn't waiting for anything.
    expect(status(h)).toBe("idle");
    expect(h.session.getSnapshot().cleanupPending).toBe(false);

    // Act: the server answers again, and a new call starts.
    h.request.mockImplementation(online);
    await h.session.start(options);
    // Assert: it replaces the old session.
    expect(posts(h).at(-1)).toMatchObject({ replacesSessionId: "session" });
    await h.session.end("pressed End in the chat");
  });

  /**
   * If the server never hears of the end, the chat stays locked for a while,
   * also for other devices. So the phone goes on telling it in the background.
   */
  it("tells the server again that the call is over, until it hears it", async () => {
    // Arrange and Act: a call that ends without a network, and ten seconds
    // after it.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    const restore = cutNetwork(h);
    h.disconnect();
    await flush();
    await h.session.end("pressed End in the chat");
    await vi.advanceTimersByTimeAsync(10_000);
    // Assert: two tries so far, at once and after five seconds.
    const unheard = deletes(h).length;
    expect(unheard).toBe(2);

    // Act: the network is back, and a whole hour passes.
    restore();
    await vi.advanceTimersByTimeAsync(3_600_000);
    // Assert: exactly one more, which was heard, and then no others. Always for
    // the old session, so that a newer call could not be ended by mistake.
    expect(deletes(h)).toHaveLength(unheard + 1);
    expect(new Set(deletes(h))).toEqual(new Set(["session"]));
  });

  /**
   * An answer can begin and then stop halfway when the network goes away again.
   * Waiting for the rest cannot be stopped from outside, so a call that only
   * waited for its own request would hang there forever.
   */
  it("does not say it is back when the server's answer stops halfway", async () => {
    // Arrange: the first try gets an answer whose content never arrives.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    h.request.mockImplementationOnce(async () => {
      const answer = Response.json(grant);
      answer.json = () => new Promise(() => {});
      return answer;
    });
    // Act: just before the ten seconds of this try are over.
    h.disconnect();
    await vi.advanceTimersByTimeAsync(10_400);
    // Assert: no "back" too early. The person would start to talk to nobody.
    expect(status(h)).toBe("reconnecting");
    expect(h.audio.signal).not.toHaveBeenCalledWith("back");
    // Act: the try runs out, and the next one works.
    await vi.advanceTimersByTimeAsync(5_000);
    // Assert: connected with the third request: the call itself, the one that
    // hung, and the good one.
    expect(status(h)).toBe("listening");
    expect(posts(h)).toHaveLength(3);
    await h.session.end("pressed End in the chat");
  });

  /**
   * After each answer, the chat is loaded again. That is only for the screen,
   * so its failure must not touch the call. The second case matters because the
   * reader of the event stream could be the one who waits for it, and would
   * then miss the signs of life.
   */
  it.each([
    ["fails", async () => { throw new TypeError("Network request failed"); }],
    ["never answers", () => new Promise<Response>(() => {})],
  ])("keeps a working call when loading the finished reply %s", async (_, answer) => {
    // Arrange: loading the chat goes wrong in this way.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start({ ...options });
    h.request.mockImplementationOnce(answer);
    // Act: an answer is finished, and a minute passes in which the server goes
    // on giving signs of life. That is longer than any limit for silence.
    h.event({ type: "settled" });
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(5_000);
      h.event({ type: "heartbeat" });
    }
    await flush();
    // Assert: the same connection is still in use.
    expect(status(h)).not.toBe("reconnecting");
    expect(h.createClient).toHaveBeenCalledOnce();
    await h.session.end("pressed End in the chat");
  });

  /**
   * A list of messages is already old when it arrives. If a message came in
   * meanwhile, putting the list on the screen would make that message
   * disappear.
   */
  it("does not lose a new message to an older list of messages", async () => {
    // Arrange: a list that is on its way for as long as the test likes.
    const h = harness();
    await h.session.start(options);
    const old = deferred<Response>();
    h.request.mockImplementationOnce(() => old.promise);
    h.event({ type: "settled" });
    await flush();
    // Act: a message overtakes the list.
    h.event({ type: "message", message: { id: "new", role: "user", parts: [{ type: "text", text: "hello" }] } });
    await flush();
    old.resolve(Response.json({ messages: [] }));
    await flush();
    // Assert: the old list was not used.
    expect(h.onRefresh).not.toHaveBeenCalled();
    // Act: the next answer is finished, and nothing overtakes that list.
    h.event({ type: "settled" });
    await flush();
    // Assert: it is used, so later lists aren't blocked by the earlier case.
    expect(h.onRefresh).toHaveBeenCalledOnce();
    await h.session.end("pressed End in the chat");
  });

  /**
   * With the screen off, nobody sees that the connection is gone. One signal at
   * the loss could be missed, so it is repeated.
   */
  it("can be heard: when it drops, now and then while it is gone, and when it is back", async () => {
    // Arrange: a running call.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    // Act: 45 seconds without a network.
    const restore = cutNetwork(h);
    h.disconnect();
    await vi.advanceTimersByTimeAsync(45_000);
    // Assert: at once, after 20 and after 40 seconds.
    expect(h.audio.signal.mock.calls).toEqual([["lost"], ["lost"], ["lost"]]);
    // Act: the network comes back.
    restore();
    await vi.advanceTimersByTimeAsync(5_000);
    // Assert: a different signal says so.
    expect(h.audio.signal).toHaveBeenLastCalledWith("back");
    // Act: half a minute of normal talking.
    await vi.advanceTimersByTimeAsync(30_000);
    // Assert: the three and the one. A reminder that goes on after the return
    // would add another.
    expect(h.audio.signal).toHaveBeenCalledTimes(4);
    await h.session.end("pressed End in the chat");
  });

  /**
   * Whoever muted the call has a reason. A new connection starts unmuted by
   * itself, so it has to be told, or somebody would be overheard without
   * knowing.
   */
  it("stays muted on the new connection", async () => {
    // Arrange: a muted call. What the old connection was told is forgotten, so
    // that only the new one counts.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    h.session.toggleMute();
    h.client.setMuted.mockClear();
    // Act: the connection is replaced.
    h.disconnect();
    await vi.advanceTimersByTimeAsync(600);
    // Assert: the new one is muted, and the screen still says so.
    expect(h.client.setMuted).toHaveBeenCalledWith(true);
    expect(h.session.getSnapshot().muted).toBe(true);
    await h.session.end("pressed End in the chat");
  });

  /**
   * A chat can be deleted on another device while the call is without a
   * connection. Going on would save new messages into a chat that somebody
   * wanted gone.
   */
  it("does not bring back a chat that was deleted meanwhile", async () => {
    // Arrange: something was said, so the chat existed. Then the server doesn't
    // know it any more.
    vi.useFakeTimers();
    const h = harness();
    await h.session.start(options);
    h.event({ type: "message", message: { id: "one", role: "user", parts: [] } });
    await flush();
    const online = h.request.getMockImplementation()!;
    h.request.mockImplementation(async (path, init) =>
      path.includes("/messages") ? new Response(null, { status: 404 }) : online(path, init));
    // Act: the call reconnects and loads the chat.
    h.disconnect();
    await vi.advanceTimersByTimeAsync(600);
    await flush();
    // Assert: it ends itself.
    expect(status(h)).toBe("ending");
    // Act and Assert: after the signal, it is over completely.
    await vi.advanceTimersByTimeAsync(CALL_SIGNAL_MS);
    expect(status(h)).toBe("idle");
  });
});
