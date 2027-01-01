/** Checks who may store speaking times, and for which call. */

import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  ticket: vi.fn(),
  chat: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/lib/auth/server", () => ({
  auth: { api: { getSession: mocks.session } },
}));
vi.mock("@/lib/voice/ticket", () => ({ verifyVoiceTicket: mocks.ticket }));
vi.mock("@/lib/db/chats", () => ({ getChat: mocks.chat }));
vi.mock("@/lib/db/voiceSpeaking", () => ({ saveSpokenInCall: mocks.save }));

import { POST } from "./route";

// What a client sends at the start of a call.
const times = { userMs: 9_000, assistantMs: 4_000, turns: [] };

/**
 * Sends times the way a client does.
 *
 * @param body - The times, also impossible ones.
 * @returns The route's answer.
 */
function send(body: unknown = times) {
  return POST(
    new Request("http://test/api/voice/speaking", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ user: { id: "user" } });
  mocks.ticket.mockReturnValue({
    sessionId: "session",
    chatId: "chat",
    userId: "user",
  });
  mocks.chat.mockResolvedValue({ id: "chat" });
});

/**
 * The chat must come from the signed ticket. A body that names another chat
 * must not be able to write there.
 */
it("saves the times under the ticket's call and chat", async () => {
  // Act and Assert: the other chat's id is ignored.
  expect((await send({ ...times, chatId: "other" })).status).toBe(204);
  expect(mocks.save).toHaveBeenCalledWith({
    sessionId: "session",
    chatId: "chat",
    ...times,
  });
});

/**
 * Each of these would put wrong numbers into somebody's statistics, or fail in
 * the database with an error that says nothing.
 */
it("refuses another person's ticket, a deleted chat and impossible times", async () => {
  // Act and Assert: a negative time, with everything else in order.
  expect((await send({ ...times, userMs: -1 })).status).toBe(400);

  // Act and Assert: the chat was deleted during the call.
  mocks.chat.mockResolvedValue(null);
  expect((await send()).status).toBe(404);

  // Act and Assert: the ticket is valid but isn't this person's. Nothing was
  // saved in any of the cases.
  mocks.ticket.mockReturnValue({ userId: "someone-else" });
  expect((await send()).status).toBe(401);
  expect(mocks.save).not.toHaveBeenCalled();
});
