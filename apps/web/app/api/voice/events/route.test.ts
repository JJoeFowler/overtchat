import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), ticket: vi.fn(), principal: vi.fn(), renew: vi.fn(), end: vi.fn(), why: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/voice/ticket", () => ({ verifyVoiceTicket: mocks.ticket }));
vi.mock("@/lib/voice/events", () => ({ subscribeVoiceEvents: mocks.subscribe, VOICE_HEARTBEAT_MS: 10_000 }));
vi.mock("@/lib/db/voiceSessions", () => ({
  getVoicePrincipal: mocks.principal, renewVoiceSession: mocks.renew, endVoiceSession: mocks.end, whyVoiceSessionEnded: mocks.why,
}));
import { GET } from "./route";

const notes = collectNotes();
const ids = { callId: "call", sessionId: "voice" };
let publish: (event: unknown) => void;
let hangUp: AbortController;
/** Asks for the stream of the call, as its client does. `hangUp` ends the request. */
const open = () => GET(new Request("http://app.test/api/voice/events", { headers: { "x-overtchat-voice-ticket": "ticket" }, signal: hangUp.signal }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  hangUp = new AbortController();
  mocks.session.mockResolvedValue({ user: { id: "user" } });
  mocks.ticket.mockReturnValue({ ...ids, userId: "user", chatId: "chat", expiresAt: 1 });
  mocks.principal.mockReturnValue({ id: "user" });
  mocks.why.mockReturnValue(null);
  mocks.subscribe.mockImplementation((_id, listener) => {
    publish = listener;
    return mocks.unsubscribe;
  });
});
afterEach(() => vi.useRealTimers());

/**
 * Whatever ends a call on this server ends this stream, so its one note is the
 * place to look. Catches: an end without a note, with a second one, or with the
 * reason of another end.
 */
it.each<[string, () => unknown]>([
  ["the client disconnected", () => hangUp.abort()],
  ["the sign-in ended", () => mocks.why.mockReturnValue("the sign-in ended")],
  ["the client reads too slowly", () => { for (let sent = 0; sent < 40; sent++) publish({ type: "message", text: "private words" }); }],
])("notes once why a call's stream ended: %s", async (reason, end) => {
  // Arrange
  await open();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(notes).toEqual([]);

  // Act
  end();
  await vi.advanceTimersByTimeAsync(20_000);
  hangUp.abort();

  // Assert
  expect(notes).toHaveLength(1);
  expectNote(notes, "voice", "event stream closed", { ...ids, reason });
  expect(notes[0]!.details!.seconds).toBeGreaterThanOrEqual(20);
  expect(JSON.stringify(notes)).not.toContain("private words");
  expect(mocks.end).toHaveBeenCalledExactlyOnceWith("voice", "user");
  expect(mocks.unsubscribe).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

/**
 * Nobody waits for the timer of the heartbeat, so an error in it would end the
 * server. Catches: that, and a call that ends because the database was busy once.
 */
it("notes a heartbeat that failed, and the call goes on", async () => {
  await open();
  mocks.renew.mockImplementationOnce(() => { throw new Error("database is locked"); });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(notes).toHaveLength(1);
  expectNote(notes, "voice", "a heartbeat of a call failed", ids);
  expect(mocks.renew).toHaveBeenCalledTimes(2);
  expect(mocks.end).not.toHaveBeenCalled();
  hangUp.abort();
});

/** Catches: a call that never starts to listen, with nothing here that says why. */
it("notes a stream it refuses", async () => {
  mocks.principal.mockReturnValue(null);
  mocks.why.mockReturnValue("the call was released");
  expect((await open()).status).toBe(401);
  expectNote(notes, "voice", "event stream refused", { ...ids, reason: "the call was released" });
  mocks.ticket.mockReturnValue(null);
  expect((await open()).status).toBe(401);
  expectNote(notes, "voice", "event stream refused", { reason: "the ticket is invalid" });
});

/** Catches: a second stream for the same call that ends the first, which still works. */
it("notes a second stream for the same call, and leaves the first alone", async () => {
  mocks.subscribe.mockImplementation(() => { throw new Error("Voice events already connected"); });
  const response = await open();
  await expect(response.text()).rejects.toThrow();
  expectNote(notes, "voice", "a second event stream was refused", ids);
  expect(mocks.end).not.toHaveBeenCalled();
});
