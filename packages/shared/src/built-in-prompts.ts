/**
 * The parts of the prompt that come from the app itself, and how a model gets
 * its own wording for them.
 */

/**
 * The instructions the app itself adds to a model's prompt, which an
 * administrator can read and rewrite for each model.
 */
export const BUILT_IN_PROMPT_KEYS = [
  "voice",
  "webSearch",
  "documents",
  "codeExecution",
  "images",
] as const;

/** The name of one of these parts. */
export type BuiltInPromptKey = (typeof BUILT_IN_PROMPT_KEYS)[number];

/** A model's own wording. What is left out keeps the app's, and "" sends nothing. */
export type BuiltInPrompts = Partial<Record<BuiltInPromptKey, string>>;

/** The longest that one part may be, in characters. */
export const BUILT_IN_PROMPT_MAX_LENGTH = 20_000;

/**
 * Sets the wording of one part. The app's own text isn't stored, so that it can
 * still improve: a model that once stored it would keep an old version forever.
 *
 * @param own - what the model has of its own so far. It isn't changed.
 * @param key - which part.
 * @param text - the new wording. "" sends nothing, which is something else than
 *   leaving it to the app.
 * @param appText - the app's current wording of this part. The same text takes
 *   the model's own away.
 * @returns the new set, or null if nothing of its own is left.
 */
export function withBuiltInPrompt(
  own: BuiltInPrompts | null | undefined,
  key: BuiltInPromptKey,
  text: string,
  appText: string,
): BuiltInPrompts | null {
  const next = { ...own };
  if (text === appText) delete next[key];
  else next[key] = text;
  return Object.keys(next).length > 0 ? next : null;
}
