import { beforeEach, describe, expect, it, vi } from "vitest";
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

describe("speaking times", () => {
  it("sends the call's totals with each message, and again until one arrives", async () => {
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
    voice.setActiveTurn("voice:session:one");
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(onSpeakingSaved).not.toHaveBeenCalled();

    request.mockResolvedValue(new Response(null, { status: 204 }));
    await voice.close();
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

  it("closes the microphone even when the connection fails to close", async () => {
    const closeAudio = vi.fn(async () => {});
    const voice = new OvertChatVoiceClient(
      { token: "t", sessionId: "s", chatId: "c", endpoint: "/api/voice/realtime", voice: "v" } as never,
      { onStatus: vi.fn(), onInputLevel: vi.fn(), onOutputLevel: vi.fn(), onError: vi.fn() },
      { audio: { start: async () => {}, close: closeAudio, clear: () => {}, play: () => {}, setMuted: () => {} },
        websocketUrl: path => path, fetch: async () => new Response() },
    );
    Object.assign(voice, { session: { close: () => { throw new Error("cleanup failed"); } } });
    await voice.close();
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

describe("silent microphone", () => {
  type Internals = {
    watchForSilence(): void;
    onFirstSound(): void;
    setMuted(muted: boolean): void;
    session: unknown;
    close(): Promise<void>;
  };
  const open = () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    const voice = client() as unknown as Internals;
    voice.session = { close: vi.fn(), sendAudio: vi.fn() };
    return voice;
  };
  const warning = expect.stringContaining("Nothing has been heard from your microphone yet");

  it("waits while another app has the sound", () => {
    const voice = open() as Internals & { platform: { audio: { isPaused?: () => boolean } } };
    let paused = true;
    voice.platform.audio.isPaused = () => paused;
    voice.watchForSilence();
    vi.advanceTimersByTime(20_000);
    expect(callbacks.onWarning).not.toHaveBeenCalled();
    paused = false;
    vi.advanceTimersByTime(8_000);
    expect(callbacks.onWarning).toHaveBeenLastCalledWith(warning);
    vi.useRealTimers();
  });

  it("says so after eight seconds of nothing, and takes it back at the first sound", () => {
    const voice = open();
    voice.watchForSilence();
    vi.advanceTimersByTime(7_999);
    expect(callbacks.onWarning).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callbacks.onWarning).toHaveBeenLastCalledWith(warning);
    voice.onFirstSound();
    expect(callbacks.onWarning).toHaveBeenLastCalledWith(null);
    vi.useRealTimers();
  });

  it("does not take a muted, closed or once working microphone for a silent one", async () => {
    const muted = open();
    muted.watchForSilence();
    muted.setMuted(true);
    vi.advanceTimersByTime(60_000);
    expect(callbacks.onWarning).not.toHaveBeenCalled();
    muted.setMuted(false);
    vi.advanceTimersByTime(8_000);
    expect(callbacks.onWarning).toHaveBeenCalledWith(warning);

    const working = open();
    working.onFirstSound();
    working.watchForSilence();
    const closed = client() as unknown as Internals;
    closed.watchForSilence();
    await closed.close();
    vi.advanceTimersByTime(60_000);
    expect(callbacks.onWarning).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
