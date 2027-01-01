import type { UIMessage } from "ai";

// Versioned per turn: changing this policy must not rewrite earlier model input.
export const VOICE_RESPONSE_STYLE_V1 = "For this response only: your answer will be spoken aloud. Keep it concise, natural, and easy to follow when heard, unless the user asks for detail. Avoid unnecessary visual formatting or reading raw URLs. Still provide requested code, sources, and other useful material in the chat. If a likely speech transcription error changes the meaning, ask a brief clarifying question.";

/** Voice turns made before replies had a minimum length keep V1. */
export const VOICE_RESPONSE_STYLE_V2 = "For this response only: your answer will be spoken aloud. Make it natural and easy to follow when heard, and as full as a written answer would be. Avoid unnecessary visual formatting or reading raw URLs. Still provide requested code, sources, and other useful material in the chat. Running code, creating or changing documents, and interactive interfaces are not available in this response, even where they are described above. If the user wants one, say that it works when they type the request. If a likely speech transcription error changes the meaning, ask a brief clarifying question.";

const VOICE_RESPONSE_STYLES: Record<string, string> = {
  "voice-v1": VOICE_RESPONSE_STYLE_V1,
  "voice-v2": VOICE_RESPONSE_STYLE_V2,
};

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
 * A presentation hint on its original user turn, never a mutation of system/history.
 * The last turn is being answered now, so a spoken question that is answered
 * again on the screen gets a written answer.
 */
export function withResponseStyle(
  messages: UIMessage[],
  current: "text" | "voice",
): UIMessage[] {
  const last = messages.findLastIndex((message) => message.role === "user");
  return messages.map((message, index) => {
    if (index === last && current === "text") return message;
    const version = (message.metadata as Record<string, unknown> | undefined)?.responseStyle;
    const style = message.role === "user" && typeof version === "string"
      ? VOICE_RESPONSE_STYLES[version]
      : undefined;
    return style
      ? { ...message, parts: [...message.parts, { type: "text" as const, text: `\n[Response style]\n${style}\n[/Response style]` }] }
      : message;
  });
}
