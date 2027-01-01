import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import {
  startingReplyLength,
  withReplyLengthChanges,
  withTurnReplyLength,
} from "./reply-length";

/**
 * A message of the person, sent with a minimum length or from before it was
 * recorded.
 */
const user = (id: string, minimumWords?: number): UIMessage => {
  const message: UIMessage = { id, role: "user", parts: [{ type: "text", text: id }] };
  return minimumWords === undefined ? message : withTurnReplyLength(message, minimumWords);
};
/** A reply, which never carries a length. */
const reply = (id: string): UIMessage => ({ id, role: "assistant", parts: [{ type: "text", text: id }] });

/**
 * The minimum length must follow the setting at once and still never change
 * what was already sent, or the provider would charge the whole chat again.
 */
describe("reply length", () => {
  /** Without a change, a note would only cost tokens. */
  it("adds nothing while the setting stays the same", () => {
    // Arrange: two messages with the same number.
    const messages = [user("a", 200), reply("b"), user("c", 200)];
    // Act and Assert: the system prompt says it, and the messages say nothing.
    expect(startingReplyLength(messages, 200)).toBe(200);
    expect(withReplyLengthChanges(messages, 200)).toEqual(messages);
  });

  /**
   * This is what keeps the cache. The request for the next message must begin
   * with exactly what was sent for this one.
   */
  it("states a change once and leaves everything before it as it was sent", () => {
    // Arrange: a chat with 200 words, and a message after the setting went to
    // 50.
    const first = [user("a", 200), reply("b")];
    const sent = withReplyLengthChanges([...first, user("c", 50)], 50);
    // Assert: only the new message carries the note.
    expect(sent.slice(0, 2)).toEqual(first);
    expect(JSON.stringify(sent[2])).toContain("at least 50 words");

    // Act: the next message, with the setting unchanged.
    const later = [...first, user("c", 50), reply("d"), user("e", 50)];
    const next = withReplyLengthChanges(later, 50);
    // Assert: the same beginning, and no second note.
    expect(next.slice(0, 3)).toEqual(sent);
    expect(next[4]).toEqual(later[4]);
    // Assert: the system prompt keeps the length the chat started with.
    expect(startingReplyLength(later, 50)).toBe(200);
  });

  /**
   * Zero counts as false in JavaScript, so it is easily taken for "not
   * recorded". The model would then keep writing long replies.
   */
  it("says so when the minimum is switched off, and when it comes back", () => {
    // Arrange: on, off, and on again.
    const messages = [user("a", 200), user("b", 0), user("c", 200)];
    // Act: prepare them for the model.
    const sent = withReplyLengthChanges(messages, 200);
    // Assert: both changes are told, each at its message.
    expect(JSON.stringify(sent[1])).toContain("no minimum length");
    expect(JSON.stringify(sent[2])).toContain("at least 200 words");
  });

  /**
   * Somebody who raises the minimum and asks again wants the new length,
   * whatever the message was first sent with.
   */
  it("answers an old message again with the current setting", () => {
    const [message] = withReplyLengthChanges([user("a", 200)], 500);
    expect(JSON.stringify(message)).toContain("at least 500 words");
  });

  /**
   * The setting belongs to personalization. Whoever switches that off must not
   * find traces of it in their chats.
   */
  it("does nothing while personalization is off", () => {
    // Arrange: a chat from when it was on, and a new message.
    const messages = [user("a", 200), user("b")];
    expect(withTurnReplyLength(messages[1], undefined)).toEqual(messages[1]);
    expect(startingReplyLength(messages, undefined)).toBeUndefined();
    expect(withReplyLengthChanges(messages, undefined)).toEqual(messages);
  });

  /**
   * Older chats have no number. They need one for the system prompt, and must
   * not get a note about a change that never happened.
   */
  it("starts from the current setting in a chat from before it was recorded", () => {
    // Arrange: an old chat with one new message.
    const messages = [user("a"), reply("b"), user("c", 250)];
    expect(startingReplyLength(messages, 250)).toBe(250);
    expect(withReplyLengthChanges(messages, 250)).toEqual(messages);
  });
});
