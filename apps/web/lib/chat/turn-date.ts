/**
 * Tells the model which day it is in a chat that lasts longer than one, without
 * changing the start of the prompt.
 */

import type { UIMessage } from "ai";

/**
 * The date that is kept with a message.
 *
 * @param message - Any message of the chat.
 * @returns The day in the form of `localDate`, or undefined if none was kept.
 */
function keptDate(message: UIMessage): string | undefined {
  const date = (message.metadata as Record<string, unknown> | undefined)?.localDate;
  return typeof date === "string" ? date : undefined;
}

/**
 * Remember the date of a message sent on a later day than the chat's first.
 *
 * It is kept with the message, because the note about it has to be sent in the
 * same words with every later message.
 *
 * A chat copied from another one starts today, but its messages keep the days
 * they were sent on. The model would read such an old day after the right one
 * in the system prompt and take it for today, so a message is also dated on the
 * first day if an earlier one names another day.
 *
 * @param message - The new message, which isn't changed.
 * @param startDate - The day the chat started, as `localDate` returns it.
 * @param today - Today in the same form and time zone.
 * @param earlier - The messages before it.
 * @returns A copy with the date in its metadata, or the message itself on the
 *   first day, for which the system prompt is normally enough.
 */
export function withTurnDate(
  message: UIMessage,
  startDate: string,
  today: string,
  earlier: UIMessage[] = [],
): UIMessage {
  const namesOtherDay = earlier.some((message) => (keptDate(message) ?? startDate) !== startDate);
  if (today === startDate && !namesOtherDay) return message;
  return {
    ...message,
    metadata: {
      ...(message.metadata as Record<string, unknown> | undefined),
      localDate: today,
    },
  };
}

/**
 * Add the date to every message sent on a later day than the chat's first.
 *
 * The system prompt keeps the date the chat started. A date that changed there
 * would change the start of the whole prompt, and providers charge again for
 * everything after the first difference from what they have cached. Each
 * message carries its own date, so none is lost when older ones are compacted.
 * The last one is being answered now, whenever it was written.
 *
 * The first day needs no note, unless an earlier message names another day, as
 * in a chat copied from an older one. From there on every date is stated, so
 * that the newest one the model reads is always the right one.
 *
 * @param messages - The messages for the model, oldest first.
 * @param startDate - The day that the system prompt states.
 * @param today - Today in the same form.
 * @returns New messages, with the note as an extra part at the end. Replies
 *   stay as they are, and so do messages without a date, except the last one of
 *   the person, which counts as sent today.
 */
export function withTurnDates(
  messages: UIMessage[],
  startDate: string,
  today: string,
): UIMessage[] {
  const last = messages.findLastIndex((message) => message.role === "user");
  let otherDayNamed = false;
  return messages.map((message, index) => {
    if (message.role !== "user") return message;
    const date = index === last ? today : keptDate(message);
    if (date === undefined || (date === startDate && !otherDayNamed)) return message;
    otherDayNamed = true;
    return {
      ...message,
      parts: [
        ...message.parts,
        {
          type: "text" as const,
          text: `\n[Current date]\nThe date is now ${date}.\n[/Current date]`,
        },
      ],
    };
  });
}
