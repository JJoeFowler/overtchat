/**
 * Tests how much of a call reaches the screen. The call is a real one, with a
 * server and a sound that only exist here, because the question is what happens
 * between the microphone and React.
 */

import React, { act } from "react";
import type { UIMessage } from "ai";
import type { VoiceClientCallbacks } from "@overtchat/voice-client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reset, show } from "@/testing/fakes";
import { LEVELS_EVERY_MS, screenInSight, showCall } from "./shownCall";
import { MobileVoiceSession, type VoiceState } from "./session";

const phone = vi.hoisted(() => ({ currentState: "active", listeners: new Set<() => void>() }));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() { return phone.currentState; },
    addEventListener: (_: string, listener: () => void) => {
      phone.listeners.add(listener);
      return { remove: () => phone.listeners.delete(listener) };
    },
  },
}));
const app = (state: string) => {
  phone.currentState = state;
  for (const listener of [...phone.listeners]) listener();
};

/** What a screen does with the news of a call. */
const screen = { onMessage: vi.fn(), onRefresh: vi.fn(), onPersisted: vi.fn(), onSpeakingSaved: vi.fn() };
const message = (id: string, text: string) =>
  ({ id, role: "assistant", parts: [{ type: "text", text }] }) as UIMessage;

/** How often React has drawn the call, and what it drew last. */
let draws = 0;
let shown: VoiceState;

/**
 * Starts a call and shows it as the chat does.
 *
 * @returns the call; `heard`, which reports a level as the microphone does;
 *   `event`, which sends something through the server's stream; and `status`.
 */
async function running() {
  let sound!: VoiceClientCallbacks;
  let line!: VoiceClientCallbacks;
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const session = new MobileVoiceSession({
    request: async (path, init) => {
      if (path === "/api/voice/session") {
        return init?.method === "DELETE" ? new Response(null, { status: 204 })
          : Response.json({ token: "t", sessionId: "s", chatId: "chat", endpoint: "/api/voice/realtime", voice: "v" });
      }
      if (path === "/api/voice/events") return new Response(new ReadableStream<Uint8Array>({ start(c) { stream = c; } }));
      return Response.json({ active: false, messages: [] });
    },
    createAudio: (callbacks) => {
      sound = callbacks;
      return { forConnection: () => ({}) as never, signal() {}, close: async () => {} };
    },
    createClient: (_grant, callbacks) => {
      line = callbacks;
      return { connect: async () => {}, close: async () => {}, setMuted() {}, sendMessage: async () => {},
        setActiveTurn() {}, interrupt() {}, setReasoningLevel: async () => true } as never;
    },
    ...screenInSight({ current: screen }).current,
  });
  function Call() {
    const [state, setState] = React.useState(session.getSnapshot());
    React.useEffect(() => showCall(session, setState), []);
    draws++;
    shown = state;
    return null;
  }
  await show(<Call />);
  await act(async () => {
    await session.start({ chatId: "chat", projectId: null, modelConfigId: "m", webSearchEnabled: false,
      reasoningLevel: "default", timeZone: "UTC" });
  });
  await act(async () => line.onStatus("listening"));
  return {
    session,
    heard: (level: number) => sound.onInputLevel(level),
    status: (status: "listening" | "thinking") => line.onStatus(status),
    event: (event: object) => stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  phone.currentState = "active";
});
afterEach(async () => {
  await reset();
  app("active");
  vi.useRealTimers();
});

/**
 * Twenty-seven minutes with the screen off, as long as a call that Android
 * ended. Each drawing of it would stay in memory until the app is in front.
 *
 * Catches: any level, word or status that is drawn out of sight; a screen that
 * is old after the return; and a call that stops hearing because it isn't drawn.
 */
it("draws nothing for a long call out of sight, and all of it on return", async () => {
  const call = await running();
  app("background");
  draws = 0;

  // Act: 47 levels a second as on a phone, and a reply that grows word by word.
  const seconds = 27 * 60;
  for (let second = 0; second < seconds; second++) {
    await act(async () => {
      for (let i = 0; i < 47; i++) call.heard(0.1 + (i % 10) / 100);
      call.status(second % 2 ? "thinking" : "listening");
      call.event({ type: "message", message: message("reply", `${second} words`) });
      if (second % 5 === 0) call.event({ type: "heartbeat" });
      await vi.advanceTimersByTimeAsync(1_000);
    });
  }

  // Assert: not a single drawing, while the call knows what goes on.
  expect(draws).toBe(0);
  expect(screen.onMessage).not.toHaveBeenCalled();
  expect(call.session.getSnapshot()).toMatchObject({ status: "thinking", inputLevel: 0.16 });

  // Act: the person comes back.
  await act(async () => app("active"));

  // Assert: one drawing with the state of now, and the reply once, whole.
  expect(draws).toBe(1);
  expect(shown).toMatchObject({ status: "thinking", inputLevel: 0.16 });
  expect(screen.onMessage).toHaveBeenCalledExactlyOnceWith(message("reply", `${seconds - 1} words`));
  await act(() => call.session.end("pressed End in the chat"));
}, 60_000);

/**
 * In front, the orb follows the voice, but nobody sees more than some steps a
 * second. Catches: every report drawn, a status that has to wait for the next
 * step, and an orb that stops at an old level.
 */
it("moves the orb about twelve times a second in front, and shows the rest at once", async () => {
  const call = await running();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  draws = 0;

  // Act: ten seconds of levels, one every 20 milliseconds.
  for (let i = 0; i < 500; i++) {
    await act(async () => {
      call.heard(0.1 + (i % 7) / 100);
      await vi.advanceTimersByTimeAsync(20);
    });
  }
  expect(draws).toBeGreaterThanOrEqual(100);
  expect(draws).toBeLessThanOrEqual(150);

  // Act and assert: the last level arrives although nothing comes after it.
  await act(async () => { call.heard(0.5); call.heard(0.9); });
  await act(() => vi.advanceTimersByTimeAsync(LEVELS_EVERY_MS));
  expect(shown.inputLevel).toBe(0.9);
  await act(async () => { call.heard(0.4); call.status("thinking"); });
  expect(shown.status).toBe("thinking");
  await act(() => call.session.end("pressed End in the chat"));
});

/**
 * The end of a call loads the whole chat, and new messages can come after that.
 * Catches: the older list written over the newer message, and a list of chats
 * that never hears that something was saved.
 */
it("passes on what came out of sight in the right order", () => {
  const { current } = screenInSight({ current: screen });
  const order: string[] = [];
  screen.onRefresh.mockImplementation((chat: UIMessage[]) => order.push(`chat of ${chat.length}`));
  screen.onMessage.mockImplementation(({ id }: UIMessage) => order.push(id));
  screen.onPersisted.mockImplementation(() => order.push("saved"));

  app("background");
  current.onMessage(message("before", "x"));
  current.onPersisted();
  current.onRefresh([message("before", "x")]);
  current.onMessage(message("after", "x"));
  current.onPersisted();
  expect(order).toEqual([]);
  app("active");

  expect(order).toEqual(["chat of 1", "after", "saved"]);
  // In front, everything goes straight on.
  current.onMessage(message("later", "x"));
  expect(order.at(-1)).toBe("later");
});
