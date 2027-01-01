import type { UIMessage } from "ai";

// Versioned per turn: changing this policy must not rewrite earlier model input.
export const VOICE_RESPONSE_STYLE_V1 = "For this response only: your answer will be spoken aloud. Keep it concise, natural, and easy to follow when heard, unless the user asks for detail. Avoid unnecessary visual formatting or reading raw URLs. Still provide requested code, sources, and other useful material in the chat. If a likely speech transcription error changes the meaning, ask a brief clarifying question.";

/**
 * How a spoken message is answered now. It no longer asks for a concise answer,
 * which would contradict the minimum length of replies, and it says which
 * abilities are missing, because the tools for them stay in the list. Voice
 * turns made before replies had a minimum length keep V1.
 */
export const VOICE_RESPONSE_STYLE_V2 = "For this response only: your answer will be spoken aloud. Make it natural and easy to follow when heard, and as full as a written answer would be. Avoid unnecessary visual formatting or reading raw URLs. Still provide requested code, sources, and other useful material in the chat. Running code, creating or changing documents, and interactive interfaces are not available in this response, even where they are described above. If the user wants one, say that it works when they type the request. If a likely speech transcription error changes the meaning, ask a brief clarifying question.";

/**
 * The texts by the name that is stored with a message. Entries are only ever
 * added: a text that changed or disappeared would change chats that were sent
 * with it, and providers would charge them in full again.
 */
const VOICE_RESPONSE_STYLES: Record<string, string> = {
  "voice-v1": VOICE_RESPONSE_STYLE_V1,
  "voice-v2": VOICE_RESPONSE_STYLE_V2,
};

/**
 * Marks a new message as spoken, with the version of the text that holds now.
 *
 * The mark is removed first, whatever the client sent, and set only for spoken
 * messages.
 *
 * @param message - The new message, which isn't changed.
 * @param style - How it was sent.
 * @returns A copy. Without any metadata left, the field is missing altogether.
 */
export function withTurnResponseStyle(message: UIMessage, style: "text" | "voice"): UIMessage {
  // Incoming metadata must not be able to choose a historical instruction version.
  const metadata = { ...(message.metadata as Record<string, unknown> | undefined) };
  delete metadata.responseStyle;
  if (style === "voice") metadata.responseStyle = "voice-v2";
  const rest = { ...message };
  delete rest.metadata;
  return Object.keys(metadata).length ? { ...rest, metadata } : rest;
}

/**
 * A presentation hint on its original user turn, never a mutation of
 * system/history. The last turn is being answered now, so a spoken question
 * that is answered again on the screen gets a written answer. A model's own
 * wording, if it has one, replaces the app's everywhere, so that both are never
 * in one prompt.
 *
 * Earlier spoken messages keep their hint after the person goes back to typing,
 * because removing it would change what the provider has cached.
 *
 * @param messages - The messages for the model, oldest first.
 * @param current - How the last message is to be answered.
 * @param ownStyle - The administrator's wording for this model. An empty text
 *   means that no hint is given.
 * @returns The messages with the hint as an extra part. An unknown version gets
 *   none, unless the model has its own wording.
 */
export function withResponseStyle(
  messages: UIMessage[],
  current: "text" | "voice",
  ownStyle?: string,
): UIMessage[] {
  const last = messages.findLastIndex((message) => message.role === "user");
  return messages.map((message, index) => {
    if (index === last && current === "text") return message;
    const version = (message.metadata as Record<string, unknown> | undefined)?.responseStyle;
    const style = message.role === "user" && typeof version === "string"
      ? (ownStyle ?? VOICE_RESPONSE_STYLES[version])
      : undefined;
    return style
      ? { ...message, parts: [...message.parts, { type: "text" as const, text: `\n[Response style]\n${style}\n[/Response style]` }] }
      : message;
  });
}
