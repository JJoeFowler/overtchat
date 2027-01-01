import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { withTurnDate, withTurnDates } from "./turn-date";

// The day the chat started, which the system prompt states.
const START = "2026-12-29";
/**
 * A message of the person, with the day it was sent on or from before days were
 * kept.
 */
const user = (id: string, date?: string): UIMessage => {
  const message: UIMessage = { id, role: "user", parts: [{ type: "text", text: id }] };
  return date ? withTurnDate(message, START, date) : message;
};
/** A reply, which never carries a date. */
const reply = (id: string): UIMessage => ({ id, role: "assistant", parts: [{ type: "text", text: id }] });

/**
 * The model must know the date in a chat that goes on for days, and still
 * nothing that was already sent may change, or the provider would charge the
 * whole chat again after every midnight.
 */
describe("turn dates", () => {
  /** The system prompt already says it, and most chats end the same day. */
  it("adds nothing on the day the chat started", () => {
    expect(user("a", START)).not.toHaveProperty("metadata");
    const messages = [user("a", START), reply("b"), user("c", START)];
    expect(withTurnDates(messages, START, START)).toEqual(messages);
  });

  /**
   * The request of the third day must begin with exactly what was sent on the
   * second.
   */
  it("states a later day and leaves everything before it as it was sent", () => {
    // Arrange and Act: the chat goes on the next day.
    const first = [user("a", START), reply("b"), user("c", "2026-12-30")];
    const sent = withTurnDates(first, START, "2026-12-30");
    expect(JSON.stringify(sent[2])).toContain("The date is now 2026-12-30.");

    // Act: and again the day after.
    const next = withTurnDates(
      [...first, reply("d"), user("e", "2026-12-31")],
      START,
      "2026-12-31",
    );
    // Assert: the same beginning, and the new day at the new message.
    expect(next.slice(0, 3)).toEqual(sent);
    expect(JSON.stringify(next[4])).toContain("The date is now 2026-12-31.");
  });

  /**
   * A chat copied days later starts on the day it is copied, but its messages
   * keep their days. The newest date the model reads must not be an old one.
   *
   * Catches: a first message in the copy without a date, and one that loses its
   * date when the next one is sent, which would change what was already sent.
   */
  it("states today in a chat that was copied from an older one", () => {
    // Arrange: a copy made on the 31st, with a message from the 30th.
    const today = "2026-12-31";
    const copied = [user("a"), reply("b"), user("c", "2026-12-30"), reply("d")];
    const first = withTurnDate({ id: "e", role: "user", parts: [{ type: "text", text: "e" }] }, today, today, copied);

    // Act: ask something in the copy on the same day, and then once more.
    const sent = withTurnDates([...copied, first], today, today);
    const second = withTurnDate({ id: "g", role: "user", parts: [{ type: "text", text: "g" }] }, today, today, [...copied, first, reply("f")]);
    const next = withTurnDates([...copied, first, reply("f"), second], today, today);

    // Assert
    expect(JSON.stringify(sent[4])).toContain("The date is now 2026-12-31.");
    expect(next.slice(0, 5)).toEqual(sent);
    expect(JSON.stringify(next[6])).toContain("The date is now 2026-12-31.");
  });

  /** Whoever asks "what's on today?" again two days later means the new day. */
  it("answers an old message again with today's date", () => {
    const [message] = withTurnDates([user("a", START)], START, "2026-12-31");
    expect(JSON.stringify(message)).toContain("The date is now 2026-12-31.");
  });

  /**
   * It isn't known when the older ones were written, and a guess would be a
   * wrong date in the middle of the chat.
   */
  it("dates a message from before dates were kept only when it is the last", () => {
    // Arrange: a chat without any dates.
    const messages = [user("a"), reply("b"), user("c")];
    // Act: prepare it two days after it started.
    const dated = withTurnDates(messages, START, "2026-12-31");
    // Assert: only the message that is being answered has a date.
    expect(dated.slice(0, 2)).toEqual(messages.slice(0, 2));
    expect(JSON.stringify(dated[2])).toContain("2026-12-31");
  });
});
