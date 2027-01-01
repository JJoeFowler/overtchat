/**
 * Cuts a message into the pieces in which it is read aloud. Shared, so that the
 * web page and the phone app read the same message in the same way.
 */

import { markdownToPlainText } from "./plain-text";

/**
 * The longest that the first, the second and every later piece may be, in
 * characters. The first piece is short, so that it can be heard soon. The later
 * ones may be longer, since they are loaded while others play.
 */
const PIECE_LENGTHS = [200, 400, 800];

/**
 * The end of a line or of a sentence, with the space after it.
 *
 * Three kinds: line breaks; a mark such as a period, with any closing quotes
 * and brackets, if a space follows, so that "3.5" is not cut; and the marks of
 * Chinese and Japanese, which have no space after them.
 */
const PAUSE = /\n+|[.!?…]["'”’)\]]*\s+|[。！？]/g;

/**
 * Splits a message into pieces to be read aloud one after another, without the
 * Markdown marks. A long message takes a while to turn into sound, and the
 * server takes only 5,000 characters at a time.
 *
 * Each piece is cut from the front of what is left, up to its limit. Pieces
 * without a single letter or digit, such as a line of dashes, are left out,
 * since there is nothing to say. Apart from that and the space around a piece,
 * nothing is lost: the pieces in order are the message.
 *
 * @param markdown - the message as it was written.
 * @returns the pieces in order as plain text. None if there is nothing to say.
 */
export function speechPieces(markdown: string): string[] {
  const pieces: string[] = [];
  let rest = markdownToPlainText(markdown);
  while (rest) {
    const limit = PIECE_LENGTHS[Math.min(pieces.length, PIECE_LENGTHS.length - 1)]!;
    const end = rest.length > limit ? pieceEnd(rest, limit) : rest.length;
    const piece = rest.slice(0, end).trim();
    // Any letter or digit of any language.
    if (/[\p{L}\p{N}]/u.test(piece)) pieces.push(piece);
    rest = rest.slice(end).trimStart();
  }
  return pieces;
}

/**
 * Where to cut: after a sentence, or between two words if it is a long one.
 *
 * It takes the last end of a sentence within the limit, because a pause belongs
 * there anyway. If that would leave less than half of the limit, the cut is
 * made at the last space instead: the sound of a very short piece would be over
 * before the next one is ready. Text without any space, such as a long address,
 * is cut at the limit itself.
 *
 * @param text - what is left, longer than `limit`.
 * @param limit - the longest that the piece may be.
 * @returns how many characters belong to this piece, at least 1 and at most
 *   `limit`.
 */
function pieceEnd(text: string, limit: number): number {
  const start = text.slice(0, limit);
  let end = 0;
  for (const pause of start.matchAll(PAUSE)) end = pause.index + pause[0].length;
  // The sound of a very short piece would be over before the next one is ready.
  if (end >= limit / 2) return end;
  // The last space, followed only by the beginning of a word.
  const space = start.search(/\s\S*$/);
  if (space > 0) return space;
  // Don't cut a character in half that takes two places, such as an emoji.
  return /[\uD800-\uDBFF]$/.test(start) ? limit - 1 : limit;
}
