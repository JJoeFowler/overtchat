import {
  MEMORY_ENTRY_LIMIT,
  PERSONALIZATION_CONTEXT_BYTE_LIMIT,
  type Personalization,
} from "./schema";

export type PromptMemory = { key: string; value: string };

export function userProfileSystemPrompt(
  personalization: Pick<
    Personalization,
    "preferredName" | "occupation" | "about"
  >,
): string | null {
  const fields = [
    personalization.preferredName
      ? `Preferred name: ${personalization.preferredName}`
      : null,
    personalization.occupation
      ? `Occupation: ${personalization.occupation}`
      : null,
    personalization.about
      ? `More about the user: ${personalization.about}`
      : null,
  ].filter((value): value is string => value !== null);

  return fields.length ? ["# User profile", ...fields].join("\n") : null;
}

/**
 * The wish for full replies, or for no minimum at 0, in words for the model.
 *
 * It says that the number is a minimum and not a target or a limit, asks for
 * substance instead of repetition, and leaves short answers to quick questions
 * and any length that the person asks for. Replies that are spoken aloud are
 * named, so that a call isn't taken for an exception.
 *
 * @param minimumWords - The person's setting, from 0 to 2,000.
 * @returns One paragraph without a heading.
 */
export function replyLengthPreference(minimumWords: number): string {
  if (!minimumWords) {
    return "There is no minimum length for replies: write as much or as little as the message calls for.";
  }
  return `The user likes full, detailed replies. Within reason, write at least ${minimumWords} words whenever there is more worth saying about the topic. This is a minimum, not a target or a limit: go well beyond it when the topic deserves it. Fill the space with substance, such as reasons, examples and context, never with repetition. A quick question that has a short answer can still get one. If the user asks for a particular length, follow that instead. This applies equally to replies that are spoken aloud.`;
}

/**
 * The part of the system prompt that asks for full replies, under its own
 * heading.
 *
 * @param minimumWords - The person's setting. Undefined when there is none.
 * @returns The part, or null without a minimum, since there is then nothing to
 *   ask for.
 */
export function replyLengthSystemPrompt(
  minimumWords: number | undefined,
): string | null {
  if (!minimumWords) return null;
  return `# Reply length\n${replyLengthPreference(minimumWords)}`;
}

export function memorySystemPrompt(
  rows: readonly PromptMemory[],
): string | null {
  if (rows.length === 0) return null;
  return [
    "# Existing memory about the user",
    ...rows.map((memory) => `- \`${memory.key}\`: ${memory.value}`),
  ].join("\n");
}

export function personalizationSystemPrompt(
  personalization: Pick<
    Personalization,
    "preferredName" | "occupation" | "about"
  >,
  rows: readonly PromptMemory[],
): string | null {
  const parts = [
    userProfileSystemPrompt(personalization),
    memorySystemPrompt(rows),
  ].filter((value): value is string => value !== null);
  return parts.length ? parts.join("\n\n") : null;
}

/**
 * How much of the memory limit is used, for the settings and for the check
 * before something is saved.
 *
 * It writes the profile and the memories out as the model gets them and
 * measures that text, so the headings and the profile count, too.
 *
 * @param personalization - The profile and the person's limit.
 * @param rows - The saved memories.
 * @returns The size in bytes with its limit, and the number of memories with
 *   theirs, which follows from the first limit.
 */
export function personalizationContextUsage(
  personalization: Pick<
    Personalization,
    "preferredName" | "occupation" | "about"
  >,
  rows: readonly PromptMemory[],
) {
  const context = personalizationSystemPrompt(personalization, rows) ?? "";
  return {
    bytes: new TextEncoder().encode(context).byteLength,
    limit: PERSONALIZATION_CONTEXT_BYTE_LIMIT,
    entries: rows.length,
    entryLimit: MEMORY_ENTRY_LIMIT,
  };
}
