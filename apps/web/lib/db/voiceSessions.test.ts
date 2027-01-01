import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const fixture = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./client", () => fixture);
const raw = new Database(":memory:");
raw.pragma("foreign_keys = ON");
fixture.db = drizzle(raw);
migrate(fixture.db as ReturnType<typeof drizzle>, { migrationsFolder: path.resolve("drizzle") });
const sessions = await import("./voiceSessions");
const events = await import("@/lib/voice/events");
const { deleteChat } = await import("./chats");
const { commitChatTurn, completeChatStream } = await import("./chatTurns");
const cancellation = await import("@/lib/streams/cancel-registry");
afterAll(() => raw.close());
beforeEach(() => {
  raw.exec(`DELETE FROM chats; DELETE FROM user;
    INSERT INTO user (id,name,email,role) VALUES ('owner','Owner','owner@example.test','admin'), ('other','Other','other@example.test','user');
    INSERT INTO chats (id,user_id,title,kind) VALUES ('chat','owner','Existing','text'), ('legacy','owner','Voice','voice');`);
  raw.prepare("INSERT INTO session (id,token,user_id,expires_at,updated_at) VALUES ('login','token','owner',?,?)").run(Date.now() + 60000, Date.now());
});
/**
 * A chat can have only one call. A call that comes back must not be kept out by
 * what it left behind, but must not end anybody else's call either.
 */
describe("a call that lost its connection", () => {
  /**
   * The id of the session comes from the client, so knowing it must not be
   * enough to end the call of another person.
   */
  it("replaces its own lease, but nobody else's", () => {
    // Arrange: a call that holds the chat, so that a second one gets nothing.
    const lost = sessions.claimVoiceSession("chat", "owner", "login")!;
    expect(sessions.claimVoiceSession("chat", "owner", "login")).toBeNull();
    // Act and Assert: another person names the session, and nothing happens.
    sessions.releaseLostVoiceSession(lost, "chat", "other", "other-login");
    expect(sessions.claimVoiceSession("chat", "owner", "login")).toBeNull();
    // Act and Assert: its owner does, and can call again.
    sessions.releaseLostVoiceSession(lost, "chat", "owner", "login");
    expect(sessions.claimVoiceSession("chat", "owner", "login")).not.toBeNull();
  });
  /**
   * If the connection breaks while the server is answering, the client never
   * learns the id of its new session, and can't name it. The server has to find
   * it by itself. The same person may also be in a call in another window,
   * which must go on.
   */
  it("also clears a lease whose answer never arrived, but not a call that is in use", () => {
    // Arrange: a lease that the client doesn't know of, but with somebody
    // connected to it.
    const unused = sessions.claimVoiceSession("chat", "owner", "login")!;
    const hangUp = events.subscribeVoiceEvents(unused, () => {});
    // Act and Assert: it is in use, so it stays.
    sessions.releaseLostVoiceSession("long gone", "chat", "owner", "login");
    expect(sessions.claimVoiceSession("chat", "owner", "login")).toBeNull();
    // Act: nobody is connected any more.
    hangUp();
    sessions.releaseLostVoiceSession("long gone", "chat", "owner", "login");
    // Assert: now it is cleared.
    expect(sessions.claimVoiceSession("chat", "owner", "login")).not.toBeNull();
  });
});
/**
 * "The call ended by itself" has six causes on this server alone, and for the
 * person all look the same. Each is caused here on its own. Catches: a cause without
 * a name, two with the same one, and a good call that gets one.
 */
describe("why a call no longer counts", () => {
  const inAMinute = () => Date.now() / 1_000 + 60;
  it.each<[string | null, string]>([
    [null, ""],
    ["the call was released", "DELETE FROM voice_sessions"],
    ["a newer call took the chat", "UPDATE voice_sessions SET id='newer'"],
    ["the call was not renewed in time", "UPDATE voice_sessions SET expires_at=0"],
    ["the sign-in ended", "UPDATE session SET expires_at=0"],
    ["the account may no longer call", "UPDATE user SET banned=1 WHERE id='owner'"],
  ])("says: %s", (reason, change) => {
    const id = sessions.claimVoiceSession("chat", "owner", "login")!;
    if (change) raw.exec(change);
    expect(sessions.whyVoiceSessionEnded(id, "chat", inAMinute())).toBe(reason);
    // The log must agree with the check that really ends the call.
    expect(sessions.getVoicePrincipal(id, "chat", "owner") === null).toBe(reason !== null);
  });
  it("says that the ticket has run out", () => {
    const id = sessions.claimVoiceSession("chat", "owner", "login")!;
    expect(sessions.whyVoiceSessionEnded(id, "chat", Date.now() / 1_000 - 1)).toBe("the call reached its longest time");
  });
});
describe("voice session leases", () => {
  it("does not cancel a new text turn when an expired voice connection ends", () => {
    const id = sessions.claimVoiceSession("chat", "owner", "login")!;
    raw.exec("UPDATE voice_sessions SET expires_at=0");
    expect(commitChatTurn({
      chatId: "chat", userId: "owner", projectId: null, streamId: "new-text",
      clientRequestId: "text-request", requestFingerprint: "text", staleStreamId: null,
      userMessage: { id: "typed", parts: [{ type: "text", text: "A new text turn" }] },
    })).toBe("committed");
    const controller = new AbortController();
    cancellation.register("new-text", controller);
    try {
      sessions.endVoiceSession(id, "owner");
      expect(controller.signal.aborted).toBe(false);
      expect(raw.prepare("SELECT count(*) AS n FROM voice_sessions").get()).toEqual({ n: 0 });
      expect(completeChatStream({ chatId: "chat", streamId: "new-text", status: "complete" })).toBe(true);
    } finally { cancellation.unregister("new-text"); }
  });

  it.each([false, true])("still cancels its own generation when the lease is expired=%s", expired => {
    const id = sessions.claimVoiceSession("chat", "owner", "login")!;
    expect(commitChatTurn({
      chatId: "chat", userId: "owner", projectId: null, streamId: "spoken",
      clientRequestId: `voice:${id}:turn`, requestFingerprint: "voice", staleStreamId: null,
      voiceSessionId: id,
      userMessage: { id: "spoken-user", parts: [{ type: "text", text: "A voice turn" }] },
    })).toBe("committed");
    if (expired) raw.exec("UPDATE voice_sessions SET expires_at=0");
    const controller = new AbortController();
    cancellation.register("spoken", controller);
    try {
      sessions.endVoiceSession(id, "owner");
      expect(controller.signal.aborted).toBe(true);
    } finally { cancellation.unregister("spoken"); }
  });

  it("leases any chat kind without creating or rewriting messages", () => {
    for (const chatId of ["chat", "legacy", "new"]) {
      const id = sessions.claimVoiceSession(chatId, "owner", "login");
      expect(id).toBeTruthy();
      expect(sessions.getVoicePrincipal(id!, chatId, "owner")).toEqual({ id: "owner", role: "admin", reasoningLevel: null });
    }
    expect(raw.prepare("SELECT id,kind FROM chats ORDER BY id").all()).toEqual([{ id: "chat", kind: "text" }, { id: "legacy", kind: "voice" }]);
    expect(raw.prepare("SELECT count(*) AS n FROM messages").get()).toEqual({ n: 0 });
  });
  it("rejects competing connections, other users, and active text generation", () => {
    expect(sessions.claimVoiceSession("chat", "other", "login")).toBeNull();
    expect(sessions.claimVoiceSession("chat", "owner", "login")).toBeTruthy();
    expect(sessions.claimVoiceSession("chat", "owner", "login")).toBeNull();
    raw.exec("UPDATE chats SET active_stream_id='stream' WHERE id='legacy'");
    expect(sessions.claimVoiceSession("legacy", "owner", "login")).toBeNull();
  });
  it("expires and fences previous connections without allowing a late End to end the replacement", () => {
    const first = sessions.claimVoiceSession("chat", "owner", "login")!;
    raw.exec("UPDATE voice_sessions SET expires_at=0");
    sessions.renewVoiceSession(first);
    expect(sessions.getVoicePrincipal(first, "chat", "owner")).toBeNull();
    const second = sessions.claimVoiceSession("chat", "owner", "login")!;
    sessions.endVoiceSession(first, "owner");
    expect(sessions.getVoicePrincipal(second, "chat", "owner")).toBeTruthy();
    sessions.endVoiceSession(second, "other");
    expect(sessions.getVoicePrincipal(second, "chat", "owner")).toBeTruthy();
    sessions.endVoiceSession(second, "owner");
    expect(sessions.getVoicePrincipal(second, "chat", "owner")).toBeNull();
  });
  it("revokes access on logout, bans, and chat deletion", async () => {
    const id = sessions.claimVoiceSession("chat", "owner", "login")!;
    raw.exec("UPDATE user SET banned=1 WHERE id='owner'");
    expect(sessions.getVoicePrincipal(id, "chat", "owner")).toBeNull();
    raw.exec("UPDATE user SET banned=0 WHERE id='owner'");
    await deleteChat("chat", "other");
    expect(sessions.getVoicePrincipal(id, "chat", "owner")).toBeTruthy();
    await deleteChat("chat", "owner");
    expect(sessions.getVoicePrincipal(id, "chat", "owner")).toBeNull();
    const next = sessions.claimVoiceSession("legacy", "owner", "login")!;
    raw.exec("DELETE FROM session WHERE id='login'");
    expect(sessions.getVoicePrincipal(next, "legacy", "owner")).toBeNull();
  });
});
