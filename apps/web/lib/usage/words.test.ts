import { describe, expect, it } from "vitest";
import { averageWords, countWords } from "./words";

/**
 * A message with nothing but this text.
 *
 * @param value - The text as it was written.
 * @returns The parts of the message.
 */
const text = (value: string) => [{ type: "text" as const, text: value }];

/**
 * The statistics show how long the messages are on average. The number should
 * be the words that a person reads.
 */
describe("counting words", () => {
  /**
   * Splitting at spaces would count dashes as words, and the thoughts of a
   * model can be longer than its reply.
   */
  it("counts what is read, not Markdown signs or other parts", () => {
    // Act and Assert: five words between Markdown signs, where the number
    // counts and the dash doesn't.
    expect(countWords(text("**It's** done:\n\n- one\n- two — 3"))).toBe(5);
    // Act and Assert: the words of both texts, without the thought and the
    // file.
    expect(
      countWords([
        { type: "reasoning", text: "not shown" },
        ...text("Two words"),
        { type: "file", mediaType: "image/png", url: "/api/uploads/a" },
        ...text("and more"),
      ]),
    ).toBe(4);
  });

  /**
   * Splitting at spaces would find a single word in a whole Japanese message.
   */
  it("finds words in a language without spaces", () => {
    // Act and Assert: more than two. The exact number depends on the word list
    // of the system.
    expect(countWords(text("今日は天気がいいです"))).toBeGreaterThan(2);
  });

  /**
   * A photo sent by itself has no words, and as a zero it would lower the
   * average.
   */
  it("averages to the nearest word and leaves out messages without text", () => {
    // Act and Assert: one and two words make 1.5, which is rounded up. Without
    // any text there is no average.
    expect(averageWords([text("one"), text("one two"), []])).toBe(2);
    expect(averageWords([[], []])).toBeUndefined();
  });
});
