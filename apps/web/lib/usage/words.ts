import type { UIMessage } from "ai";

// Finds words in languages that put no spaces between them, too.
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

/**
 * Counts the words a message shows as text, without its files and tools. The
 * segmenter also returns spaces and punctuation, and those don't count.
 *
 * @param parts - The parts of one message.
 * @returns The number of words, 0 for a message without text.
 */
export function countWords(parts: UIMessage["parts"]): number {
  let words = 0;
  for (const part of parts) {
    if (part.type !== "text") continue;
    for (const segment of segmenter.segment(part.text)) {
      if (segment.isWordLike) words += 1;
    }
  }
  return words;
}

/**
 * The average length of messages, to the nearest word. One without any text,
 * such as a photo sent by itself, does not count as a short message.
 *
 * @param messages - The parts of each message.
 * @returns The average, or undefined if no message has any text.
 */
export function averageWords(
  messages: readonly UIMessage["parts"][],
): number | undefined {
  const counts = messages.map(countWords).filter((words) => words > 0);
  if (counts.length === 0) return undefined;
  return Math.round(
    counts.reduce((sum, words) => sum + words, 0) / counts.length,
  );
}
