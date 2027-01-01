/**
 * Keeps the wish for full replies in line with the provider's cache. The wish
 * stands in the system prompt, and a change of the setting is told to the model
 * at the message where it changed.
 */

import type { UIMessage } from "ai";
import { replyLengthPreference } from "@/lib/personalization/prompt";

/**
 * The minimum reply length a message was sent with, if it was recorded.
 *
 * @param message - Any message. Replies carry no minimum.
 * @returns The number of words, where 0 means that the minimum was off, or
 *   undefined for messages from before it was recorded or without
 *   personalization.
 */
function recordedMinimum(message: UIMessage): number | undefined {
  if (message.role !== "user") return undefined;
  const words = (message.metadata as Record<string, unknown> | undefined)
    ?.minimumReplyWords;
  return typeof words === "number" ? words : undefined;
}

/**
 * Remember the minimum reply length a message is sent with. There is none to
 * remember while personalization is off.
 *
 * It must be kept because the message has to be sent in the same words later,
 * when the setting may be another.
 *
 * @param message - The new message, which isn't changed.
 * @param minimumWords - The setting now: 0 for no minimum, undefined while
 *   personalization is off.
 * @returns A copy with the number in its metadata, or the message itself.
 */
export function withTurnReplyLength(
  message: UIMessage,
  minimumWords: number | undefined,
): UIMessage {
  if (minimumWords === undefined) return message;
  return {
    ...message,
    metadata: {
      ...(message.metadata as Record<string, unknown> | undefined),
      minimumReplyWords: minimumWords,
    },
  };
}

/**
 * The minimum for the system prompt: the first one recorded in these messages,
 * or the current one in a chat from before it was recorded.
 *
 * The system prompt must not follow the setting. It starts the whole prompt,
 * and providers charge again for everything after the first difference from
 * what they have cached, which is the whole chat.
 *
 * @param messages - The messages that the model will get. After a compaction
 *   the oldest are gone; the prompt is new then anyway, so the first of the
 *   rest counts.
 * @param current - The setting now, or undefined while personalization is off.
 * @returns The words for the system prompt, or undefined for none.
 */
export function startingReplyLength(
  messages: UIMessage[],
  current: number | undefined,
): number | undefined {
  if (current === undefined) return undefined;
  return messages.map(recordedMinimum).find((words) => words !== undefined) ?? current;
}

/**
 * Add the new minimum to each message where the setting had changed. It holds
 * for the messages after it, so they carry nothing. The last message is being
 * answered now, so it follows the current setting, whenever it was written.
 *
 * It goes through the messages once and remembers the number in force, starting
 * with the one in the system prompt. A message without a recorded number
 * changes nothing.
 *
 * @param messages - The same messages that `startingReplyLength` got.
 * @param current - The setting now, or undefined while personalization is off,
 *   in which case nothing is added.
 * @returns The messages for the model. The stored ones stay without the note.
 */
export function withReplyLengthChanges(
  messages: UIMessage[],
  current: number | undefined,
): UIMessage[] {
  if (current === undefined) return messages;
  const last = messages.findLastIndex((message) => message.role === "user");
  let inForce = startingReplyLength(messages, current);

  return messages.map((message, index) => {
    const words = index === last ? current : recordedMinimum(message);
    if (words === undefined || words === inForce) return message;
    inForce = words;

    return {
      ...message,
      parts: [
        ...message.parts,
        {
          type: "text" as const,
          text: `\n[Reply length]\nFrom this message on, this replaces any earlier reply length instruction. ${replyLengthPreference(words)}\n[/Reply length]`,
        },
      ],
    };
  });
}
