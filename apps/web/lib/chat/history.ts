import type { UIMessage } from "ai";
import type { ChatRequestAction } from "@overtchat/shared";

export const CHAT_MESSAGE_PAGE_SIZE = 32;
/** The largest page the messages API serves, used to load a whole history. */
export const CHAT_MESSAGE_MAX_PAGE_SIZE = 100;

export type ChatMessagePage = {
  messages: UIMessage[];
  /**
   * When each message on the page was saved, in epoch milliseconds, keyed by
   * message ID. It travels beside the messages because a continued answer is
   * compared with its saved metadata, so nothing may be added to a message.
   */
  messageTimes: Record<string, number>;
  nextCursor: string | null;
};

export class ChatHistoryConflictError extends Error {
  constructor() {
    super("Chat history changed; refresh and try again");
    this.name = "ChatHistoryConflictError";
  }
}

export type ReconstructedPersistedRequest = {
  messages: UIMessage[];
  persistUserMessage: boolean;
  truncateFromMessageId?: string;
};

export function messagesForChatRequest(
  messages: UIMessage[],
  temporary: boolean,
): UIMessage[] {
  return temporary ? messages : messages.slice(-1);
}

/**
 * How many steps a reply was written in. Each question to the model leaves a
 * mark, so a reply that was continued has at least one more than before.
 */
const stepCount = (message: UIMessage) =>
  message.parts.filter((part) => part.type === "step-start").length;

/**
 * Rebuilds a saved chat from server-owned history and the request intent.
 * Clients may still send legacy full transcripts, but persisted history is
 * never trusted or uploaded as the source of truth for model context.
 *
 * What each action needs and does:
 * - `compact` and `continue`: the client's last message must be the server's
 *   too, and for `continue` it must be a reply to which nothing was added since
 *   the client loaded it, so that a double press doesn't write the same text
 *   twice. Nothing is added.
 * - `submit`: the message must be new. It is added at the end.
 * - `edit`: replaces a message of the person and drops what came after it. If
 *   the server doesn't know the message, its first try to arrive was lost. Then
 *   it is added at the end, but only if the client names the same last message
 *   as the server (`previousMessageId`). Otherwise the chat went on elsewhere,
 *   and the message would answer something its writer never saw. In a stored
 *   chat without messages, `null` is refused and a missing `previousMessageId`
 *   is accepted.
 * - `regenerate`: drops a reply and what came after it, and answers the message
 *   before it again. That message must be the client's last one.
 * - `retry`: answers a message again. If a reply follows it, that reply and
 *   what came after it are dropped. If another message of the person follows,
 *   the request is refused. The message is added at the end if it never
 *   arrived.
 *
 * Whatever doesn't fit is refused. This function only works out what should
 * happen and writes nothing.
 *
 * @param storedMessages - The chat as the server has it, oldest first.
 * @param requestMessages - What the client sent; only the last one counts.
 * @param action - What the person wants.
 * @returns The messages for the model, whether the last one has to be saved,
 *   and from which message on the stored chat has to be cut off.
 * @throws {ChatHistoryConflictError} When the client's view of the chat is out
 *   of date. It has to load the chat again.
 */
export function reconstructPersistedMessages({
  storedMessages,
  requestMessages,
  action,
}: {
  storedMessages: UIMessage[];
  requestMessages: UIMessage[];
  action: ChatRequestAction;
}): ReconstructedPersistedRequest {
  if (action.type === "compact") {
    if (
      !storedMessages.length ||
      requestMessages.at(-1)?.id !== storedMessages.at(-1)?.id
    ) {
      throw new ChatHistoryConflictError();
    }
    return { messages: storedMessages, persistUserMessage: false };
  }
  if (action.type === "continue") {
    const last = storedMessages.at(-1);
    if (
      !last || last.role !== "assistant" ||
      last.id !== action.targetAssistantMessageId ||
      requestMessages.at(-1)?.id !== last.id
    ) {
      throw new ChatHistoryConflictError();
    }
    // Pressed twice: the second request comes from a page that hasn't seen what
    // the first one added. Going on again would write the same text once more.
    // Steps are compared, not texts, because after "Stop" the server may have
    // saved a few words more than the page had shown.
    if (stepCount(last) > stepCount(requestMessages.at(-1)!)) {
      throw new ChatHistoryConflictError();
    }
    return { messages: storedMessages, persistUserMessage: false };
  }
  const requestUserMessage = requestMessages.at(-1);
  if (!requestUserMessage || requestUserMessage.role !== "user") {
    throw new ChatHistoryConflictError();
  }

  if (action.type === "submit") {
    if (
      storedMessages.some((message) => message.id === requestUserMessage.id)
    ) {
      throw new ChatHistoryConflictError();
    }
    return {
      messages: [...storedMessages, requestUserMessage],
      persistUserMessage: true,
    };
  }

  const targetMessageId =
    action.type === "edit"
      ? action.targetUserMessageId
      : action.type === "regenerate"
        ? action.targetAssistantMessageId
        : action.userMessageId;
  const targetIndex = storedMessages.findIndex(
    (message) => message.id === targetMessageId,
  );
  const target = storedMessages[targetIndex];

  if (action.type === "edit") {
    if (action.targetUserMessageId !== requestUserMessage.id) {
      throw new ChatHistoryConflictError();
    }
    if (!target) {
      // The first try to send it never arrived, so there is nothing to
      // replace. If other messages follow, the chat went on without it.
      if (action.previousMessageId !== storedMessages.at(-1)?.id)
        throw new ChatHistoryConflictError();
      return {
        messages: [...storedMessages, requestUserMessage],
        persistUserMessage: true,
      };
    }
    if (target.role !== "user") {
      throw new ChatHistoryConflictError();
    }
    return {
      messages: [
        ...storedMessages.slice(0, targetIndex),
        requestUserMessage,
      ],
      persistUserMessage: true,
      truncateFromMessageId: target.id,
    };
  }

  if (action.type === "regenerate") {
    if (!target || target.role !== "assistant") {
      throw new ChatHistoryConflictError();
    }
    const prefix = storedMessages.slice(0, targetIndex);
    if (
      prefix.at(-1)?.role !== "user" ||
      prefix.at(-1)?.id !== requestUserMessage.id
    ) {
      throw new ChatHistoryConflictError();
    }
    return {
      messages: prefix,
      persistUserMessage: false,
      truncateFromMessageId: target.id,
    };
  }

  if (action.userMessageId !== requestUserMessage.id) {
    throw new ChatHistoryConflictError();
  }
  if (!target) {
    return {
      messages: [...storedMessages, requestUserMessage],
      persistUserMessage: true,
    };
  }
  if (target.role !== "user") {
    throw new ChatHistoryConflictError();
  }

  const following = storedMessages[targetIndex + 1];
  if (!following) {
    return {
      messages: storedMessages,
      persistUserMessage: false,
    };
  }
  if (following.role !== "assistant") {
    throw new ChatHistoryConflictError();
  }
  return {
    messages: storedMessages.slice(0, targetIndex + 1),
    persistUserMessage: false,
    truncateFromMessageId: following.id,
  };
}
