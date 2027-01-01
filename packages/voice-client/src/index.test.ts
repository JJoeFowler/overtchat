import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepNotes, setFullErrors, type DiagnosticNote } from "@overtchat/shared/diagnostics";
import type { VoiceClientCallbacks } from "./index";
import { OvertChatVoiceClient } from "./index";

const callbacks: VoiceClientCallbacks = {
  onStatus: vi.fn(),
  onInputLevel: vi.fn(),
  onOutputLevel: vi.fn(),
  onError: vi.fn(),
  onWarning: vi.fn(),
};

function client() {
  return new OvertChatVoiceClient(
    {
      token: "ticket",
      sessionId: "session",
      chatId: "chat",
      endpoint: "/api/voice/realtime",
      voice: "af_heart",
    },
    callbacks,
    { audio: { start: async () => {}, close: async () => {}, clear: () => {}, play: () => {}, setMuted: () => {} },
      fetch: (path, init) => fetch(path, init), websocketUrl: path => path },
  ) as unknown as {
    onTransportEvent: (event: Record<string, unknown>) => void;
  };
}

describe("voice failures", () => {
  beforeEach(() => vi.clearAllMocks());

  it("recovers from a transcription failure and clears its notice on the next turn", () => {
    const voice = client();
    voice.onTransportEvent({ type: "input_audio_buffer.speech_stopped" });
    voice.onTransportEvent({ type: "conversation.item.input_audio_transcription.failed", item_id: "user" });
    expect(callbacks.onStatus).toHaveBeenLastCalledWith("listening");
    expect(callbacks.onWarning).toHaveBeenLastCalledWith(expect.stringContaining("could not be transcribed"));
    voice.onTransportEvent({ type: "input_audio_buffer.speech_started", item_id: "next" });
    expect(callbacks.onWarning).toHaveBeenLastCalledWith(null);
  });

  it("shows a failed response instead of silently returning to listening", () => {
    const voice = client();
    voice.onTransportEvent({ type: "response.created", response: { id: "response" } });
    voice.onTransportEvent({ type: "response.done", response: { id: "response", status: "failed" } });
    expect(callbacks.onStatus).toHaveBeenLastCalledWith("listening");
    expect(callbacks.onWarning).toHaveBeenLastCalledWith(expect.stringContaining("response failed"));
  });
});

/**
 * The clock's own tests cover the counting. This one covers the way to the
 * server: when the times are sent, and that they survive a failure.
 */
describe("speaking times", () => {
  /**
   * A call often ends because the network is gone, so the last request is the
   * one most likely to fail. If a failed one counted as sent, the last times of
   * the call would be missing.
   */
  it("sends the call's totals with each message, and again until one arrives", async () => {
    // Arrange: a server that is out of order at first (503, which is worth
    // another try, unlike a 404), and somebody who speaks from 2 to 9.5
    // seconds.
    const request = vi.fn(async (_path: string, _init: RequestInit) =>
      new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", request);
    const onSpeakingSaved = vi.fn();
    const voice = client() as unknown as {
      callbacks: VoiceClientCallbacks;
      setActiveTurn(id: string | null): void;
      onTransportEvent(event: Record<string, unknown>): void;
      close(): Promise<void>;
    };
    voice.callbacks = { ...callbacks, onSpeakingSaved };
    voice.onTransportEvent({ type: "input_audio_buffer.speech_started", audio_start_ms: 2_000 });
    voice.onTransportEvent({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 9_500 });
    // Act: the message is accepted, which sends the times at once.
    voice.setActiveTurn("voice:session:one");
    // Assert: it was tried, and the screen was not told that there is something
    // new.
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(onSpeakingSaved).not.toHaveBeenCalled();

    // Act: the server works again, and the call ends.
    request.mockResolvedValue(new Response(null, { status: 204 }));
    await voice.close();
    // Assert: the same times were sent again, with the ticket that proves which
    // call they belong to. 6,900 is 7,500 less the 600 that the engine adds
    // around speech. Exact equality shows that nothing else about the call is
    // sent with them.
    await vi.waitFor(() => expect(onSpeakingSaved).toHaveBeenCalledOnce());
    const [path, init] = request.mock.lastCall!;
    expect(path).toBe("/api/voice/speaking");
    expect(init.headers).toMatchObject({ "X-OvertChat-Voice-Ticket": "ticket" });
    expect(JSON.parse(init.body as string)).toEqual({
      userMs: 6_900, assistantMs: 0,
      turns: [{ id: "voice:session:one", userMs: 6_900, assistantMs: 0 }],
    });
    vi.unstubAllGlobals();
  });
});

describe("text interrupts voice", () => {
  function connected() {
    const voice = client() as unknown as {
      sendMessage(text: string): Promise<void>;
      setActiveTurn(id: string | null): void;
      close(): Promise<void>;
      onTransportEvent(event: Record<string, unknown>): void;
      onAudio(data: ArrayBuffer, responseId: string): void;
    };
    const playback = vi.fn();
    const send = vi.fn();
    const transport = vi.fn();
    Object.assign(voice, { session: { sendMessage: send, close: vi.fn() }, transport: { sendEvent: transport },
      platform: { audio: { clear: () => playback({ kind: "clear" }), play: playback, close: async () => {} },
        fetch: (path: string, init: RequestInit) => fetch(path, init) } });
    return { voice, playback, send, transport };
  }
  const created = (id: string) => ({ type: "response.created", response: { id } });
  const done = (id: string) => ({ type: "response.done", response: { id, status: "completed" } });
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

  it("clears audio immediately, waits for both cancellations, and drops late old audio", async () => {
    const { voice, playback, send, transport } = connected();
    let finish!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
    voice.onTransportEvent(created("old"));
    voice.setActiveTurn("voice:session:old");
    voice.onAudio(new ArrayBuffer(4), "old");
    const submitted = voice.sendMessage("Change the topic");
    expect(playback).toHaveBeenLastCalledWith({ kind: "clear" });
    await flush();
    expect(transport).toHaveBeenCalledWith({ type: "response.cancel" });
    expect(send).not.toHaveBeenCalled();
    voice.onTransportEvent(done("old"));
    await flush();
    expect(send).not.toHaveBeenCalled();
    voice.setActiveTurn(null);
    finish(new Response(null, { status: 204 }));
    await flush();
    expect(send).toHaveBeenCalledExactlyOnceWith("Change the topic");
    voice.onTransportEvent(created("new"));
    voice.setActiveTurn("voice:session:new");
    await submitted;
    playback.mockClear();
    voice.onAudio(new ArrayBuffer(4), "old");
    expect(playback).not.toHaveBeenCalled();
    voice.onAudio(new ArrayBuffer(4), "new");
    expect(playback).toHaveBeenCalledOnce();
    await voice.close();
    vi.unstubAllGlobals();
  });

  it("interrupts remaining playback even after generation and transport completion", async () => {
    const { voice, playback, send } = connected();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    voice.onTransportEvent(created("completed"));
    voice.onTransportEvent(done("completed"));
    voice.setActiveTurn(null);
    voice.onAudio(new ArrayBuffer(4), "completed");
    const submitted = voice.sendMessage("Next question");
    expect(playback).toHaveBeenLastCalledWith({ kind: "clear" });
    await flush();
    expect(fetch).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledExactlyOnceWith("Next question");
    voice.onTransportEvent(created("next"));
    voice.setActiveTurn("voice:session:next");
    await submitted;
    await voice.close();
    vi.unstubAllGlobals();
  });

  it("cancels before any audio and serializes two rapid submissions", async () => {
    const { voice, send } = connected();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    voice.onTransportEvent(created("thinking"));
    voice.setActiveTurn("voice:session:thinking");
    const first = voice.sendMessage("First correction");
    const second = voice.sendMessage("Second correction");
    await flush();
    expect(send).not.toHaveBeenCalled();
    voice.onTransportEvent(done("thinking"));
    await flush();
    expect(send).toHaveBeenCalledExactlyOnceWith("First correction");
    voice.onTransportEvent(created("first"));
    voice.setActiveTurn("voice:session:first");
    await first;
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    voice.onTransportEvent(done("first"));
    await flush();
    expect(send).toHaveBeenNthCalledWith(2, "Second correction");
    voice.onTransportEvent(created("second"));
    voice.setActiveTurn("voice:session:second");
    await second;
    await voice.close();
    vi.unstubAllGlobals();
  });

  it("does not submit a replacement if backend cancellation fails", async () => {
    const { voice, send } = connected();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 409 })));
    voice.setActiveTurn("voice:session:old");
    await expect(voice.sendMessage("Replacement")).rejects.toThrow("Could not stop");
    expect(send).not.toHaveBeenCalled();
    await voice.close();
    vi.unstubAllGlobals();
  });

  /**
   * Somebody who ends a call relies on the microphone being off. The library
   * that holds the connection can throw while it closes, and then nothing after
   * it would run.
   */
  it("closes the microphone even when the connection fails to close", async () => {
    // Arrange: a call whose connection throws when it is closed.
    const closeAudio = vi.fn(async () => {});
    const voice = new OvertChatVoiceClient(
      { token: "t", sessionId: "s", chatId: "c", endpoint: "/api/voice/realtime", voice: "v" } as never,
      { onStatus: vi.fn(), onInputLevel: vi.fn(), onOutputLevel: vi.fn(), onError: vi.fn() },
      { audio: { start: async () => {}, close: closeAudio, clear: () => {}, play: () => {}, setMuted: () => {} },
        websocketUrl: path => path, fetch: async () => new Response() },
    );
    Object.assign(voice, { session: { close: () => { throw new Error("cleanup failed"); } } });
    // Act: end the call. It must not throw either, since the caller would then
    // think that the call goes on.
    await voice.close();
    // Assert: the microphone was closed all the same.
    expect(closeAudio).toHaveBeenCalledOnce();
  });
  it("does not send pending text after End", async () => {
    const { voice, send } = connected();
    const submitted = voice.sendMessage("Do not send after closing");
    await voice.close();
    await expect(submitted).rejects.toThrow("ended");
    expect(send).not.toHaveBeenCalled();
  });
});

/**
 * A blocked microphone delivers zeros, and a call then looks as if it were
 * listening. The person must be told, but a wrong warning would make them look
 * for a fault that isn't there, so most of these tests are about when to stay
 * quiet. They use a controlled clock.
 */
describe("silent microphone", () => {
  /**
   * The private parts that these tests call directly, so that no connection is
   * needed.
   */
  type Internals = {
    watchForSilence(): void;
    onFirstSound(): void;
    setMuted(muted: boolean): void;
    session: unknown;
    close(): Promise<void>;
  };
  /**
   * A call that counts as connected, with the time under the test's control and
   * no warning from an earlier test. Each test gives the real time back at its
   * end.
   */
  const open = () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    const voice = client() as unknown as Internals;
    voice.session = { close: vi.fn(), sendAudio: vi.fn() };
    return voice;
  };
  // The beginning of the English text. The rest may be reworded.
  const warning = expect.stringContaining("Nothing has been heard from your microphone yet");

  /**
   * During a phone call, Android gives the voice call silence. A warning about
   * a broken microphone would then send the person looking for a fault that
   * isn't there.
   */
  it("waits while another app has the sound", () => {
    // Arrange: a phone that says that another app has the sound.
    const voice = open() as Internals & { platform: { audio: { isPaused?: () => boolean } } };
    let paused = true;
    voice.platform.audio.isPaused = () => paused;
    // Act: 20 seconds pass, more than two rounds of eight.
    voice.watchForSilence();
    vi.advanceTimersByTime(20_000);
    // Assert: no warning.
    expect(callbacks.onWarning).not.toHaveBeenCalled();
    // Act: the phone call ends, and the microphone stays silent for a whole
    // round.
    paused = false;
    vi.advanceTimersByTime(8_000);
    // Assert: now it is said. A watch that gave up during the pause would stay
    // quiet here.
    expect(callbacks.onWarning).toHaveBeenLastCalledWith(warning);
    vi.useRealTimers();
  });

  /**
   * The ordinary case: a microphone that is switched off, and is then switched
   * on.
   */
  it("says so after eight seconds of nothing, and takes it back at the first sound", () => {
    // Arrange and Act: a connected call that hears nothing until just before
    // the limit.
    const voice = open();
    voice.watchForSilence();
    vi.advanceTimersByTime(7_999);
    // Assert: quiet up to the last millisecond, then the warning. This fixes
    // the limit at eight seconds from both sides.
    expect(callbacks.onWarning).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callbacks.onWarning).toHaveBeenLastCalledWith(warning);
    // Act: the microphone delivers a sound.
    voice.onFirstSound();
    // Assert: the warning goes away by itself, as it is no longer true.
    expect(callbacks.onWarning).toHaveBeenLastCalledWith(null);
    vi.useRealTimers();
  });

  /**
   * Three cases where zeros or silence are fine. In the first, the person has
   * chosen it; in the second, the microphone has shown that it works, and
   * someone who just says nothing must not be warned; in the third there is no
   * call any more.
   */
  it("does not take a muted, closed or once working microphone for a silent one", async () => {
    // Arrange and Act: the watch runs, and the person mutes for a minute.
    const muted = open();
    muted.watchForSilence();
    muted.setMuted(true);
    vi.advanceTimersByTime(60_000);
    // Assert: no warning.
    expect(callbacks.onWarning).not.toHaveBeenCalled();
    // Act: unmuted again, and still nothing is heard.
    muted.setMuted(false);
    vi.advanceTimersByTime(8_000);
    // Assert: the watch has begun again, so muting once doesn't switch it off
    // for the rest of the call.
    expect(callbacks.onWarning).toHaveBeenCalledWith(warning);

    // Arrange and Act: one call that has heard something, and one that is
    // closed right after its watch began. Then a minute of silence for both.
    const working = open();
    working.onFirstSound();
    working.watchForSilence();
    const closed = client() as unknown as Internals;
    closed.watchForSilence();
    await closed.close();
    vi.advanceTimersByTime(60_000);
    // Assert: neither warns. `open` has cleared the warnings of the first part.
    expect(callbacks.onWarning).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

/**
 * What this side of a call can say about its end. Each failure is caused for
 * real, and the errors carry words that must not get into the log.
 */
describe("notes", () => {
  const notes: DiagnosticNote[] = [];
  const found = (what: string) => notes.filter((note) => note.what === what).map((note) => note.details);
  const refused = async () => new Response("private words", { status: 503 });
  const fails = async () => { throw new Error("private words"); };

  beforeEach(() => {
    vi.clearAllMocks();
    notes.length = 0;
    keepNotes((note) => void notes.push(note));
  });
  afterEach(() => {
    keepNotes(null);
    setFullErrors(false);
    vi.useRealTimers();
    expect(JSON.stringify(notes)).not.toContain("private words");
  });

  /**
   * A client whose server and socket are the test's own.
   *
   * @param answer - What the server says to each request.
   * @returns The client, its socket, and the same client with its private parts,
   *   to cause what normally only the voice engine causes.
   */
  function withServer(answer: (path: string) => Promise<Response>) {
    const socket = Object.assign(new EventTarget(), { readyState: 0, send: () => {}, close: () => {} });
    const voice = new OvertChatVoiceClient(
      { token: "ticket", sessionId: "session", chatId: "chat", endpoint: "/api/voice/realtime", voice: "af_heart" },
      callbacks,
      { audio: { start: async () => {}, close: async () => {}, clear: () => {}, play: () => {}, setMuted: () => {} },
        fetch: answer, websocketUrl: () => "wss://chat.test/voice",
        createWebSocket: async () => socket as unknown as WebSocket },
    );
    return { voice, socket, inside: voice as unknown as {
      onTransportEvent(event: Record<string, unknown>): void;
      setActiveTurn(id: string | null): void;
      session: unknown;
      watchForSilence(): void;
    } };
  }

  /**
   * The library only says that the connection is gone. Without the code, a
   * network that vanished looks the same as a voice server that hung up.
   */
  it.each([[false, {}], [true, { reason: "server restarts" }]])(
    "says with which code the sound connection closed (whole errors: %s)", async (whole, more) => {
      setFullErrors(whole);
      const { voice, socket } = withServer(refused);
      const connecting = voice.connect().catch(() => {});
      // The socket exists once the library has been given it.
      await new Promise((resolve) => setTimeout(resolve));

      socket.dispatchEvent(Object.assign(new Event("close"), { code: 1012, wasClean: true, reason: "server restarts" }));
      await connecting;

      expect(found("the sound connection closed")).toEqual(
        [{ sessionId: "session", code: 1012, clean: true, byUs: false, seconds: 0, ...more }]);
      expect(callbacks.onError).toHaveBeenCalled();
      await voice.close();
    });

  /**
   * A network that goes away sends two events, first "error" and then "close",
   * and this side ends the call after the first. `byUs` is what tells the
   * person's own end from a lost connection. Catches: a lost connection that
   * looks as if we had closed it, and an end of our own that looks like a loss.
   */
  it.each([["lost", false], ["ended here", true]])("says who closed the sound connection: %s", async (how, byUs) => {
    // Arrange: a connection that is open.
    const { voice, socket } = withServer(refused);
    const connecting = voice.connect().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve));
    socket.dispatchEvent(new Event("open"));
    await new Promise((resolve) => setTimeout(resolve));

    // Act
    if (how === "lost") socket.dispatchEvent(Object.assign(new Event("error"), { message: "private words" }));
    else void voice.close();
    await new Promise((resolve) => setTimeout(resolve));
    socket.dispatchEvent(Object.assign(new Event("close"), { code: 1006, wasClean: false, reason: "private words" }));
    await connecting;

    // Assert
    expect(found("the sound connection closed")).toMatchObject([{ code: 1006, byUs }]);
    await voice.close();
  });

  /** The engine's words can repeat a request. Catches: a note with them, or one without the names. */
  it("keeps only the names of an error from the voice engine", async () => {
    const { voice, inside } = withServer(refused);
    const connecting = voice.connect().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve));
    const session = inside.session as { emit(type: "error", event: unknown): void };

    session.emit("error", { type: "error", error: { type: "error",
      error: { type: "invalid_request_error", code: "too_long", message: "private words" } } });

    expect(found("the voice engine reported an error")).toEqual(
      [expect.objectContaining({ sessionId: "session", type: "invalid_request_error", code: "too_long" })]);
    expect(callbacks.onWarning).toHaveBeenLastCalledWith(expect.stringContaining("voice response failed"));
    await voice.close();
    void connecting;
  });

  /** The call goes on after both. Catches: a failure that leaves no trace once its message is gone. */
  it("notes speech that was not understood and an answer that failed", () => {
    const { inside } = withServer(refused);
    inside.onTransportEvent({ type: "conversation.item.input_audio_transcription.failed", item_id: "one" });
    inside.onTransportEvent({ type: "response.created", response: { id: "answer" } });
    inside.onTransportEvent({ type: "response.done", response: { id: "answer", status: "failed" } });
    expect(found("speech could not be transcribed")).toEqual([{ sessionId: "session" }]);
    expect(found("an answer failed")).toEqual([{ sessionId: "session", responseId: "answer" }]);
  });

  /** The person sees the same warning both times. Catches: one note for two causes. */
  it("tells a server that refuses a new thinking level from one that never answers", async () => {
    expect(await withServer(refused).voice.setReasoningLevel("high")).toBe(false);
    expect(await withServer(fails).voice.setReasoningLevel("high")).toBe(false);
    expect(found("the server refused the thinking level")).toEqual([{ sessionId: "session", status: 503 }]);
    expect(found("changing the thinking level got no answer")).toEqual(
      [expect.objectContaining({ sessionId: "session", error: "Error" })]);
  });

  /** The person hears silence, but the answer is written on. Catches: that nobody ever learns of it. */
  it.each([
    ["the server did not stop an answer", refused, { status: 503 }],
    ["stopping an answer got no answer", fails, { error: "Error" }],
  ])("notes that %s", async (what, answer, details) => {
    const { voice, inside } = withServer(answer);
    inside.session = { close: () => {}, interrupt: () => {} };
    inside.setActiveTurn("voice:session:one");
    voice.interrupt();
    await vi.waitFor(() => expect(found(what)).toEqual([expect.objectContaining({ sessionId: "session", ...details })]));
  });

  /** Eight seconds of complete silence mean a microphone that doesn't work, not a quiet person. */
  it("notes a microphone that brings nothing", () => {
    vi.useFakeTimers();
    withServer(refused).inside.watchForSilence();
    vi.advanceTimersByTime(8_000);
    expect(found("the microphone brings no sound")).toEqual([{ sessionId: "session" }]);
  });

  /**
   * Nothing waits for these two after the call. Catches: an error without an
   * owner, and a note for every try instead of one after the last.
   */
  it("notes a connection that can't be closed, and once that the last times are lost", async () => {
    vi.useFakeTimers();
    const { voice, inside } = withServer(refused);
    inside.setActiveTurn("voice:session:one");
    inside.session = { close: () => { throw new RangeError("the socket is gone"); } };

    await voice.close();
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);

    expect(found("could not close the sound connection")).toHaveLength(1);
    expect(found("the last speaking times were never saved")).toEqual([{ sessionId: "session" }]);
  });
});

/**
 * Somebody who moves the slider from low to high passes medium. Requests that
 * run at the same time can overtake each other, and the call would then think
 * at a level that the screen doesn't show.
 */
it("sends a changed level one at a time, and ends with the last one", async () => {
  // Arrange: a server that answers only when the test says so, which keeps the
  // first request open while more choices come in.
  const sent: string[] = [];
  const answers: (() => void)[] = [];
  const voice = new OvertChatVoiceClient(
    { token: "ticket", sessionId: "session", chatId: "chat", endpoint: "/api/voice/realtime", voice: "af_heart" },
    callbacks,
    { audio: { start: async () => {}, close: async () => {}, clear: () => {}, play: () => {}, setMuted: () => {} },
      fetch: (_path, init) => {
        sent.push(JSON.parse(init!.body as string).reasoningLevel);
        return new Promise(resolve => answers.push(() => resolve(new Response(null, { status: 204 }))));
      }, websocketUrl: path => path },
  );
  // Act: three choices, one right after the other.
  const first = voice.setReasoningLevel("low");
  void voice.setReasoningLevel("medium");
  const last = voice.setReasoningLevel("high");
  // Assert: only the first is on its way.
  expect(sent).toEqual(["low"]);
  // Act: the server answers it.
  answers[0]!();
  // Assert: the last choice follows, and the one in between is left out.
  await vi.waitFor(() => expect(sent).toEqual(["low", "high"]));
  // Act: the server answers that one too.
  answers[1]!();
  // Assert: everybody who asked hears that their wish is settled, including the
  // one whose request was replaced by a newer choice.
  expect(await Promise.all([first, last])).toEqual([true, true]);
});
