import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ authorize: vi.fn(), ticket: vi.fn(), principal: vi.fn(), run: vi.fn(), publish: vi.fn(), why: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/voice/internal-auth", () => ({ authorizeVoiceService: mocks.authorize }));
vi.mock("@/lib/voice/ticket", () => ({ verifyVoiceTicket: mocks.ticket }));
vi.mock("@/lib/db/voiceSessions", () => ({ getVoicePrincipal: mocks.principal, whyVoiceSessionEnded: mocks.why }));
vi.mock("@/lib/voice/events", () => ({ publishVoiceEvent: mocks.publish }));
vi.mock("@/lib/chat/run", () => ({ runChat: mocks.run, chatErrorResponse: () => new Response("Error", { status: 500 }) }));
import { POST } from "./route";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";

const notes = collectNotes();
const request = (extra = {}) => new Request("http://app.test/api/internal/voice/v1/chat/completions", {
  method: "POST", body: JSON.stringify({ model: "ticket", overtchat_turn_id: "turn", messages: [
    { role: "system", content: "Client-controlled instructions" }, { role: "assistant", content: "Stale history" },
    { role: "user", content: "Speak now" },
  ], ...extra }),
});
describe("unified voice bridge", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authorize.mockReturnValue(true);
    mocks.ticket.mockReturnValue({ sessionId: "voice", userId: "user", chatId: "chat", projectId: null,
      modelConfigId: "model", webSearchEnabled: true, openuiEnabled: true, timeZone: "UTC", reasoningLevel: "high", expiresAt: Date.now() / 1000 + 600 });
    mocks.principal.mockReturnValue({ id: "user", role: "admin" });
    mocks.run.mockResolvedValue(new Response("Conflict", { status: 409 }));
  });
  /**
   * A spoken message must reach the chat like a typed one: with the settings
   * from the ticket, never from the request, and with the same abilities that a
   * typed one claims. If one of them were missing, the list of tools would
   * differ, and each switch between typing and talking would cost the whole
   * chat again.
   */
  it("passes only the latest user input and signed settings to the shared service", async () => {
    expect((await POST(request())).status).toBe(409);
    expect(mocks.run).toHaveBeenCalledWith(expect.any(Request), { id: "user", role: "admin" }, expect.objectContaining({
      messages: [{ id: "voice:voice:turn", role: "user", parts: [{ type: "text", text: "Speak now" }] }],
      clientRequestId: "voice:voice:turn", responseStyle: "voice", reasoningLevel: "high", webSearchEnabled: true,
      openuiSupported: true, openuiEnabled: true, documentsSupported: true, codeExecutionSupported: true,
      gmailComposeSupported: true, scheduledTasksSupported: true,
    }), expect.objectContaining({ voiceSessionId: "voice" }));
  });
  it("rejects expired leases and unauthenticated sidecars", async () => {
    mocks.principal.mockReturnValue(null);
    expect((await POST(request())).status).toBe(401);
    mocks.authorize.mockReturnValue(false);
    expect((await POST(request({ model: "overtchat" }))).status).toBe(401);
    expect(mocks.run).not.toHaveBeenCalled();
  });
  /** Catches: a call that hears no answer any more, with nothing here that says why. */
  it("notes why a spoken turn was refused", async () => {
    mocks.principal.mockReturnValue(null);
    mocks.why.mockReturnValue("the sign-in ended");
    await POST(request());
    expectNote(notes, "voice", "a spoken turn was refused", { sessionId: "voice", reason: "the sign-in ended" });
    mocks.ticket.mockReturnValue(null);
    await POST(request());
    expectNote(notes, "voice", "a spoken turn was refused", { reason: "the ticket is invalid" });
    expect(JSON.stringify(notes)).not.toContain("Speak now");
  });

  /**
   * The call is checked every second while its answer is written. Catches: an
   * answer cut off in the middle without a reason, more than one note for it,
   * and a busy database whose error leaves the timer and ends the server.
   */
  it("notes an answer that stops because its call is over, and survives a check that fails", async () => {
    vi.useFakeTimers();
    try {
      // Arrange: the first check fails, the second finds the call gone.
      let signal!: AbortSignal;
      mocks.run.mockImplementation(async (turn, _user, _parsed, options) => {
        signal = turn.signal;
        return options.respond(new ReadableStream({
          start(controller) { signal.addEventListener("abort", () => controller.error(new Error("private words"))); },
        }));
      });
      mocks.why.mockImplementationOnce(() => { throw new Error("database is locked"); }).mockReturnValue("a newer call took the chat");
      const response = await POST(request());

      // Act
      await vi.advanceTimersByTimeAsync(1_000);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(3_000);
      await response.text();

      // Assert
      expect(notes.map((entry) => entry.what)).toEqual([
        "could not check whether the call goes on", "an answer stops because its call is over", "an answer broke off",
      ]);
      expectNote(notes, "voice", "an answer stops because its call is over", { sessionId: "voice", reason: "a newer call took the chat" });
      expect(JSON.stringify(notes)).not.toContain("private words");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("streams only answer text to speech while publishing rich canonical messages", async () => {
    mocks.run.mockImplementation(async (_req, _user, _parsed, options) => options.respond(new ReadableStream({
      start(controller) {
        for (const chunk of [
          { type: "start", messageId: "answer" },
          { type: "text-start", id: "text" },
          { type: "text-delta", id: "text", delta: "Answer [1]." },
          { type: "text-end", id: "text" },
          { type: "finish", messageMetadata: { stats: { outputTokens: 5 } } },
        ]) controller.enqueue(chunk);
        controller.close();
      },
    })));
    const response = await POST(request());
    const body = await response.text();
    expect(body).toContain('"content":"Answer [1]."');
    expect(body).toContain("[DONE]");
    expect(mocks.publish).toHaveBeenCalledWith("voice", { type: "message", message: expect.objectContaining({
      id: "answer", metadata: { stats: { outputTokens: 5 } }, parts: expect.arrayContaining([expect.objectContaining({ text: "Answer [1]." })]),
    }) });
    expect(mocks.publish).toHaveBeenLastCalledWith("voice", { type: "settled" });
  });
  it("publishes the latest text even when the provider pauses after a fast first delta", async () => {
    let writer!: ReadableStreamDefaultController<import("ai").UIMessageChunk>;
    mocks.run.mockImplementation(async (_req, _user, _parsed, options) => options.respond(new ReadableStream({
      start(controller) { writer = controller; },
    })));
    const response = await POST(request());
    writer.enqueue({ type: "start", messageId: "answer" });
    writer.enqueue({ type: "text-start", id: "text" });
    writer.enqueue({ type: "text-delta", id: "text", delta: "Partial answer" });
    try {
      await vi.waitFor(() => expect(mocks.publish).toHaveBeenCalledWith("voice", { type: "message", message: expect.objectContaining({
        parts: expect.arrayContaining([expect.objectContaining({ text: "Partial answer" })]),
      }) }));
    } finally {
      writer.enqueue({ type: "text-end", id: "text" });
      writer.enqueue({ type: "finish" });
      writer.close();
      await response.text();
    }
  });

  /**
   * The engine drops a reply after 20 seconds of silence, and a search on the
   * web can take longer. So a sign of life is needed even before the reply has
   * begun, and it must stop when the reply is done: a timer that is left
   * running would write into a closed stream.
   */
  it("keeps the voice engine waiting while the model works without speaking", async () => {
    // Arrange: a model that is connected but says nothing yet.
    vi.useFakeTimers();
    try {
      let writer!: ReadableStreamDefaultController<import("ai").UIMessageChunk>;
      mocks.run.mockImplementation(async (_req, _user, _parsed, options) => options.respond(new ReadableStream({
        start(controller) { writer = controller; },
      })));
      const response = await POST(request());

      // Act: half a minute of silence, and then the reply ends.
      await vi.advanceTimersByTimeAsync(30_000);
      writer.enqueue({ type: "start", messageId: "answer" });
      writer.enqueue({ type: "finish" });
      writer.close();
      const body = await response.text();

      // Assert: one sign every five seconds, a proper end, and no timer left.
      expect(body.match(/^: keep-alive$/gm)).toHaveLength(6);
      expect(body.endsWith("data: [DONE]\n\n")).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * A model that hangs must not keep a call silent for good. But the ten
   * minutes count from the last progress and not from the start, or a long
   * search that goes well would be cut off.
   */
  it("stops keeping the voice engine waiting after ten minutes without progress", async () => {
    // Arrange: a model that is connected but says nothing yet.
    vi.useFakeTimers();
    try {
      let writer!: ReadableStreamDefaultController<import("ai").UIMessageChunk>;
      mocks.run.mockImplementation(async (_req, _user, _parsed, options) => options.respond(new ReadableStream({
        start(controller) { writer = controller; },
      })));
      const response = await POST(request());

      // Act: progress after 100 seconds starts the ten minutes again. Then the
      // model says nothing for a quarter of an hour.
      await vi.advanceTimersByTimeAsync(100_000);
      writer.enqueue({ type: "start", messageId: "answer" });
      await vi.advanceTimersByTimeAsync(900_000);
      writer.enqueue({ type: "finish" });
      writer.close();

      // Assert: the signs cover the 100 seconds and ten minutes more. One sign
      // more or less is allowed, because the timer and the limit meet at the
      // same moment.
      const seconds = (await response.text()).match(/^: keep-alive$/gm)!.length * 5;
      expect(seconds).toBeGreaterThanOrEqual(695);
      expect(seconds).toBeLessThanOrEqual(700);
    } finally {
      vi.useRealTimers();
    }
  });

  it("strips split citations only from speech while retaining canonical citation text", async () => {
    const text = "A fact.\\ue200\\ue202turn0search12\\ue201 More cited wordsturn1ref0.\\ue202turn2sea";
    mocks.run.mockImplementation(async (_req, _user, _parsed, options) => options.respond(new ReadableStream({
      start(controller) {
        controller.enqueue({ type: "start", messageId: "answer" });
        controller.enqueue({ type: "text-start", id: "text" });
        for (const delta of text) controller.enqueue({ type: "text-delta", id: "text", delta });
        controller.enqueue({ type: "text-end", id: "text" });
        controller.enqueue({ type: "finish" });
        controller.close();
      },
    })));
    const response = await POST(request());
    const speech = (await response.text()).split("\n").filter(line => line.startsWith("data: {")).map(line =>
      JSON.parse(line.slice(6)).choices?.[0]?.delta?.content ?? "").join("");
    expect(speech).toBe("A fact. More cited words.");
    expect(mocks.publish).toHaveBeenCalledWith("voice", { type: "message", message: expect.objectContaining({
      parts: expect.arrayContaining([expect.objectContaining({ text })]),
    }) });
  });

});
