import { expect, it } from "vitest";
import { speechPieces } from "./speech-pieces";

/**
 * A sentence of 71 characters with its space, which ends in "there.", so that
 * it is easy to see where a piece was cut.
 */
const sentence = "The road along the river was quiet that morning, and nobody was there. ";
/**
 * The text with every gap as one space. Cutting drops the spaces at a piece's
 * ends, which is no loss.
 */
const words = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The usual case: most messages fit into one piece. The voice must not read the
 * marks, and an address has no business in its mouth.
 */
it("keeps a short message whole, without its marks", () => {
  // Act and Assert: one piece, with the text of the link but not its address,
  // and the line break kept, since a voice pauses there.
  expect(speechPieces("## Hello **Alex**\n\nSee [the page](https://example.com/a).")).toEqual([
    "Hello Alex\n\nSee the page.",
  ]);
});

/**
 * The most important promise: whoever listens hears everything. A cut in the
 * middle of a sentence is also audible, because the voice begins anew after it.
 */
it("loses no word of a long message, and ends each piece with a sentence", () => {
  // Arrange and Act: about 14,000 characters.
  const pieces = speechPieces(sentence.repeat(200));
  // Assert: every word is there in its order, the first piece is short, no
  // piece is too long, and each ends with a sentence.
  expect(words(pieces.join(" "))).toBe(words(sentence.repeat(200)));
  expect(pieces[0]!.length).toBeLessThanOrEqual(200);
  expect(Math.max(...pieces.map((piece) => piece.length))).toBeLessThanOrEqual(800);
  for (const piece of pieces) expect(piece).toMatch(/there\.$/);
});

/**
 * "Yes." is a good end of a sentence, but it may be spoken before the next
 * piece is ready.
 */
it("doesn't make the first piece so short that a gap follows", () => {
  // Act and Assert: at least half of the first limit of 200.
  expect(speechPieces(`Yes. ${sentence.repeat(9)}`)[0]!.length).toBeGreaterThanOrEqual(100);
});

/**
 * What happens when there is no good place to cut. In every case, the pieces
 * must still add up to the message.
 */
it("cuts a sentence that is too long between two words, and a word only if it must", () => {
  // Act and Assert: only words, so it is cut at the spaces.
  const long = "word ".repeat(300).trim();
  expect(speechPieces(long).join(" ")).toBe(long);
  // One endless word: cut anywhere, but complete.
  expect(speechPieces("x".repeat(3000)).join("")).toBe("x".repeat(3000));
  // An emoji consists of two halves for JavaScript, and a cut between them
  // makes two broken characters. The "a" moves them so that the limit falls
  // between halves.
  for (const piece of speechPieces("a" + "😀".repeat(900))) expect(() => encodeURIComponent(piece)).not.toThrow();
  // Chinese and Japanese have no spaces, so only their own marks can end a
  // sentence.
  expect(speechPieces("今日は。".repeat(300)).join("")).toBe("今日は。".repeat(300));
});

/**
 * Nothing to say must give no pieces at all. An empty one would be sent to the
 * server, which refuses it.
 */
it("has nothing to say for a message without words", () => {
  // Act and Assert: a line of dashes, and a message without anything.
  expect(speechPieces(" \n---\n ")).toEqual([]);
  expect(speechPieces("")).toEqual([]);
});
