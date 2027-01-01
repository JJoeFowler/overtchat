import { act, createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@overtchat/shared/i18n";
import { RealtimeVoiceSession, type RealtimeVoiceSessionHandle } from "@/components/chat/RealtimeVoiceSession";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";
import { reset, show, shownText } from "@/lib/testing/fakes";

// A call on the web page, with the server and the sound standing in. Each test
// lets one of them fail, and looks at the notes, at what the server is told and
// at what the person sees.
const voice = vi.hoisted(() => ({
  callbacks: undefined as unknown as { onError(error: Error): void; onStatus(status: string): void },
  connect: vi.fn(async () => {}), close: vi.fn(async () => {}), sendMessage: vi.fn(async () => {}), setReasoningLevel: vi.fn(async () => true),
}));
vi.mock("@/components/ui/button", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/voice/client", () => ({
  textOf: () => "",
  OvertChatVoiceClient: class {
    constructor(_grant: unknown, callbacks: typeof voice.callbacks) {
      voice.callbacks = callbacks;
      Object.assign(this, { connect: voice.connect, close: voice.close, sendMessage: voice.sendMessage, setReasoningLevel: voice.setReasoningLevel, setActiveTurn() {} });
    }
  },
}));
vi.mock("@/lib/queries/chats", () => ({ fetchChatMessagesPage: vi.fn(async () => null) }));

const notes = collectNotes();
/** What the server answers, by method and path. */
let answers: Record<string, () => Promise<Response>>;
/** The server's end of the stream of events. Closing it is a lost connection. */
let events: ReadableStreamDefaultController<Uint8Array>;
/** What each request that gives a call back has told the server. */
const released: { sessionId: string; reason?: string }[] = [];
const handle = createRef<RealtimeVoiceSessionHandle>();
const failure = new TypeError("Failed to fetch");

beforeEach(() => {
  vi.clearAllMocks();
  voice.connect.mockImplementation(async () => voice.callbacks.onStatus("listening"));
  released.length = 0;
  answers = {
    "POST /api/voice/session": async () => Response.json({ token: "ticket", sessionId: "voice" }),
    "GET /api/voice/events": async () => new Response(new ReadableStream({ start(controller) { events = controller; } })),
    "DELETE /api/voice/session": async () => new Response(null, { status: 204 }),
    "GET /api/chat/chat/stream/status": async () => Response.json({ active: false }),
  };
});
afterEach(reset);

/** Waits 20 milliseconds, in which the server's answers arrive and are drawn. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
/** Opens the page and starts a call with the answers above. */
async function call(level = "high") {
  await show(null);
  Object.assign(window, { isSecureContext: true, location: { hostname: "localhost" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const route = `${init.method ?? "GET"} ${new URL(url, "http://localhost").pathname}`;
    if (route.startsWith("DELETE")) released.push(JSON.parse(init.body as string));
    return answers[route]!();
  });
  await draw(level);
}
/** Draws the call, or draws it again with another level of thinking. */
const draw = async (level: string) => {
  await show(<RealtimeVoiceSession ref={handle} chatId="chat" projectId={null} modelConfigId="model" modelLabel="Model" webSearchEnabled={false}
    openuiEnabled={false} reasoningLevel={level as never} onMessages={() => {}} onPersisted={() => {}} onSpeakingSaved={() => {}} />);
  await settle();
};

/**
 * Three ways a running or starting call fails. Catches: a failure that only the
 * screen shows, one noted twice, and a server that isn't told the reason.
 */
it.each<[string, () => Promise<void>]>([
  ["call could not start", async () => {
    voice.connect.mockRejectedValueOnce(failure);
    await call();
  }],
  ["event stream ended", async () => {
    await call();
    events.close();
    await settle();
  }],
  ["the call broke off", async () => {
    await call();
    await act(async () => voice.callbacks.onError(failure));
    await settle();
  }],
])("notes, shows and tells the server: %s", async (what, fail) => {
  await fail();
  expect(notes.filter((entry) => entry.what !== "call connected").map((entry) => entry.what)).toEqual([what]);
  expectNote(notes, "voice", what, { sessionId: "voice" });
  expect(released).toEqual([{ sessionId: "voice", reason: "it failed" }]);
  expect(shownText()).not.toContain(i18n.t("chat.voice.status.listening"));
});

/** Catches: an end by hand that looks like a failure in the server's log, or the other way round. */
it("tells the server whether a call was ended by hand or by leaving the page", async () => {
  await call();
  expectNote(notes, "voice", "call connected", { sessionId: "voice" });
  await act(async () => handle.current!.end());
  expect(released).toEqual([{ sessionId: "voice", reason: "ended by hand" }]);
  await show(null);

  released.length = 0;
  await call();
  await show(null);
  await settle();
  expect(released).toEqual([{ sessionId: "voice", reason: "the page was left" }]);
  expect(notes.every((entry) => entry.what === "call connected")).toBe(true);
});

/** Catches: a call the server still thinks is running, so the chat stays busy, without a trace here. */
it("notes a call it could not give back", async () => {
  answers["DELETE /api/voice/session"] = async () => new Response(null, { status: 500 });
  await call();
  await show(null);
  await settle();
  expectNote(notes, "voice", "could not end the call", { sessionId: "voice", status: 500 });
});

/** Catches: the typed words in the log instead of their number. */
it("notes a typed message that was not confirmed, by its length", async () => {
  await call();
  voice.sendMessage.mockRejectedValueOnce(failure);
  await act(async () => void handle.current!.sendMessage("private words"));
  await settle();
  expectNote(notes, "voice", "a typed message was not confirmed", { length: 13 });
  expect(JSON.stringify(notes)).not.toContain("private words");
  expect(shownText()).toContain(i18n.t("chat.voice.notConfirmedSent"));
});

/**
 * A level changed while the call is being set up goes to the new call. If that
 * refuses it, the person has to know. Catches: sending it without looking at
 * the answer.
 */
it("says that a level chosen while the call starts counts from the next one", async () => {
  // Arrange: the server takes its time with the session.
  let grant!: () => void;
  answers["POST /api/voice/session"] = () => new Promise((resolve) => (grant = () => resolve(Response.json({ token: "ticket", sessionId: "voice" }))));
  voice.setReasoningLevel.mockResolvedValue(false);
  await call("high");
  // Act
  await draw("low");
  grant();
  await settle();
  // Assert
  expect(voice.setReasoningLevel).toHaveBeenCalledExactlyOnceWith("low");
  expect(shownText()).toContain(i18n.t("chat.effort.nextCall"));
});
