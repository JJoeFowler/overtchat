import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  claim: vi.fn(),
  end: vi.fn(),
  release: vi.fn(),
  getSession: vi.fn(),
  getChat: vi.fn(),
  getLatestMessageRowId: vi.fn(),
  modelConfigForUser: vi.fn((row: unknown) => row),
  getModelConfig: vi.fn(),
  getProject: vi.fn(),
  getServerCapability: vi.fn(),
  getVoiceCapability: vi.fn(),
  issueVoiceTicket: vi.fn(),
  verifyVoiceTicket: vi.fn(),
  getPrincipal: vi.fn(),
  setLevel: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@/lib/db/chats", () => ({
  getChat: mocks.getChat,
  getLatestMessageRowId: mocks.getLatestMessageRowId,
}));
vi.mock("@/lib/db/modelConfigs", () => ({
  getModelConfig: mocks.getModelConfig,
  modelConfigForUser: mocks.modelConfigForUser,
}));
vi.mock("@/lib/db/projects", () => ({ getProject: mocks.getProject }));
vi.mock("@/lib/db/serverCapabilities", () => ({
  getServerCapability: mocks.getServerCapability,
}));
vi.mock("@/lib/voice/capability", () => ({
  getVoiceCapability: mocks.getVoiceCapability,
}));
vi.mock("@/lib/voice/ticket", () => ({
  issueVoiceTicket: mocks.issueVoiceTicket,
  verifyVoiceTicket: mocks.verifyVoiceTicket,
}));

vi.mock("@/lib/db/voiceSessions", () => ({ claimVoiceSession: mocks.claim, endVoiceSession: mocks.end, releaseLostVoiceSession: mocks.release, getVoicePrincipal: mocks.getPrincipal, setVoiceReasoningLevel: mocks.setLevel }));

import { DELETE, PATCH, POST } from "./route";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";

const notes = collectNotes();

function request() {
  return new Request("http://app.test/api/voice/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chatId: "chat-1",
      projectId: null,
      modelConfigId: "model-1",
      webSearchEnabled: true,
      timeZone: "UTC",
    }),
  });
}

describe("voice session", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: "user-1" }, session: { id: "auth-1" } });
    mocks.claim.mockReturnValue("voice-1");
    mocks.getVoiceCapability.mockReturnValue({
      available: true,
      installed: true,
      unavailableReason: null,
    });
    mocks.getModelConfig.mockResolvedValue({
      id: "model-1",
      enabled: true,
      toolCallingEnabled: true,
    });
    mocks.getServerCapability.mockImplementation((id: string) =>
      id === "search"
        ? { provider: "bundled" }
        : { provider: "bundled", voice: "af_heart" },
    );
    mocks.getChat.mockResolvedValue(null);
    mocks.getLatestMessageRowId.mockResolvedValue(null);
    mocks.issueVoiceTicket.mockReturnValue({ token: "ticket" });
  });

  it("binds a new voice session to the requested empty chat", async () => {
    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.issueVoiceTicket).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        chatId: "chat-1",
        projectId: null,
        sessionId: "voice-1",
      }),
    );
    await expect(response.json()).resolves.toMatchObject({
      token: "ticket",
      chatId: "chat-1",
      voice: "af_heart",
    });
  });

  it("binds existing voice chats to their project", async () => {
    mocks.getChat.mockResolvedValue({
      id: "chat-1",
      userId: "user-1",
      projectId: "project-1",
      kind: "voice",
    });
    mocks.getLatestMessageRowId.mockResolvedValue(42);

    expect((await POST(request())).status).toBe(200);
    expect(mocks.issueVoiceTicket).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-1",
        sessionId: "voice-1",
      }),
    );
  });

  it("allows voice in existing text chats", async () => {
    mocks.getChat.mockResolvedValue({
      id: "chat-1",
      userId: "user-1",
      projectId: null,
      kind: "text",
    });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.claim).toHaveBeenCalledWith("chat-1", "user-1", "auth-1");
    expect((await response.json()).tools).toBeUndefined();
  });
  /**
   * A call is looked up in three logs. That needs one id for all sessions of a
   * call, and the difference between two clocks. Catches: a call that gets a
   * new id with each reconnection, or a clock difference with the wrong sign.
   */
  it("notes a call so that the phone's notes can be laid beside it", async () => {
    // Arrange: the phone's clock is a minute behind, and its call was lost once.
    const body = await request().json();
    const send = (more: object) => POST(new Request("http://app.test/api/voice/session", { method: "POST", body: JSON.stringify({ ...body, ...more }) }));

    // Act and assert: the first session is the call's id, and stays it.
    await send({ clientTime: Date.now() - 60_000 });
    expectNote(notes, "voice", "call starts", { callId: "voice-1", sessionId: "voice-1" });
    const behind = notes[0]!.details!.clientClockBehindMs as number;
    expect(behind).toBeGreaterThanOrEqual(60_000);
    expect(behind).toBeLessThan(61_000);

    mocks.claim.mockReturnValue("voice-2");
    await send({ callId: "voice-1", replacesSessionId: "voice-1" });
    expectNote(notes, "voice", "call starts", { callId: "voice-1", sessionId: "voice-2", replaces: "voice-1" });
    expect(mocks.issueVoiceTicket).toHaveBeenLastCalledWith(expect.objectContaining({ callId: "voice-1", sessionId: "voice-2" }));

    mocks.claim.mockReturnValue(null);
    expect((await send({ callId: "voice-1" })).status).toBe(409);
    expectNote(notes, "voice", "call refused, the chat is busy", { callId: "voice-1", sessionId: null });
  });

  /** Catches: an end without its reason, and a client that can fill the log with a long one. */
  it.each([
    ["the event stream ended", "the event stream ended"],
    ["x".repeat(101), undefined],
    [undefined, undefined],
  ])("notes why the client ended a call: %s", async (reason, noted) => {
    const response = await DELETE(new Request("http://app.test/api/voice/session", { method: "DELETE", body: JSON.stringify({ sessionId: "voice-1", reason }) }));
    expect(response.status).toBe(204);
    expect(notes).toEqual([expect.objectContaining({ area: "voice", what: "the client ended the call" })]);
    expect(notes[0]!.details?.reason).toBe(noted);
    expect(mocks.end).toHaveBeenCalledWith("voice-1", "user-1");
  });

  /**
   * A lost session still holds the chat for up to a minute and a half. If the
   * call came back without letting go of it, or only after claiming, it would
   * be refused by itself. An ordinary call must not touch any session.
   */
  it("lets go of the session that a reconnecting call lost, before claiming a new one", async () => {
    // Arrange: the usual request, which also names the session that was lost.
    const body = await request().json();
    const again = new Request("http://app.test/api/voice/session", {
      method: "POST", body: JSON.stringify({ ...body, replacesSessionId: "lost" }),
    });
    // Act: connect again.
    const response = await POST(again);
    // Assert: the order counts, not only that both happened. The client also
    // learns how often to expect a sign of life, or it couldn't notice the next
    // loss.
    expect(mocks.release).toHaveBeenCalledWith("lost", "chat-1", "user-1", "auth-1");
    expect(mocks.release.mock.invocationCallOrder[0]).toBeLessThan(mocks.claim.mock.invocationCallOrder[0]);
    expect((await response.json()).heartbeatMs).toBe(5_000);

    // Act and Assert: a first call lets go of nothing.
    mocks.release.mockClear();
    await POST(request());
    expect(mocks.release).not.toHaveBeenCalled();
  });
  it("rejects a competing session before issuing a ticket", async () => {
    mocks.claim.mockReturnValue(null);
    expect((await POST(request())).status).toBe(409);
    expect(mocks.issueVoiceTicket).not.toHaveBeenCalled();
  });

});

/**
 * How hard the model thinks can be changed while talking. The ticket is signed
 * and can't change, so the server has to store the level with the call.
 */
describe("the level of thinking during a call", () => {
  /**
   * Asks for a new level the way a client does.
   *
   * @param body - What is sent, also something impossible.
   * @returns The route's answer.
   */
  const patch = (body: unknown) =>
    PATCH(new Request("http://app.test/api/voice/session", {
      method: "PATCH",
      headers: { "X-OvertChat-Voice-Ticket": "ticket" },
      body: JSON.stringify(body),
    }));

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: "user-1" } });
    mocks.verifyVoiceTicket.mockReturnValue({ sessionId: "voice", chatId: "chat-1", userId: "user-1" });
    mocks.getPrincipal.mockReturnValue({});
  });

  /** Without it, the button would do nothing until the next call. */
  it("is kept for the next answers", async () => {
    // Act and Assert: it is stored under the call that the ticket names.
    expect((await patch({ reasoningLevel: "high" })).status).toBe(204);
    expect(mocks.setLevel).toHaveBeenCalledWith("voice", "high");
    expectNote(notes, "voice", "thinking level changed", { sessionId: "voice", level: "high" });
  });

  /**
   * A ticket alone must not be enough, since it travels to another service. A
   * level that no model knows would make the next answers fail.
   */
  it("isn't changed by another person, after the call, or to something unknown", async () => {
    // Act and Assert: one after the other, only one thing is wrong each time.
    mocks.getSession.mockResolvedValueOnce({ user: { id: "user-2" } });
    expect((await patch({ reasoningLevel: "high" })).status).toBe(401);
    mocks.getPrincipal.mockReturnValueOnce(undefined);
    expect((await patch({ reasoningLevel: "high" })).status).toBe(401);
    expect((await patch({ reasoningLevel: "enormous" })).status).toBe(400);
    expect(mocks.setLevel).not.toHaveBeenCalled();
  });
});
