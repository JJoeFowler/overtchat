import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChatMessageQueue,
  getChatQueueStore,
  imageOptionsFromMetadata,
  imageRequestMetadata,
  type ChatGenerationCoordinator,
  type QueuedChatMessage,
} from "@overtchat/shared";
import type { UIMessage } from "ai";
import { getApiOrigin } from "@/lib/api-url";

/**
 * A queued draft as the user message the chat sends. It keeps the draft's id,
 * so a draft the transcript already shows becomes the sent message in place.
 *
 * A request for a picture is also written into the message itself. It otherwise
 * stands only in the request's body, which is gone if sending fails, and "Send
 * again" would then ask for words.
 *
 * @param message - The draft, with the body of its request.
 * @returns The message for the chat.
 */
export function queuedUserMessage(message: QueuedChatMessage): UIMessage {
  const metadata = imageRequestMetadata(imageOptionsFromMetadata(message.body));
  return {
    id: message.id,
    role: "user",
    parts: [...message.files, { type: "text", text: message.text }],
    ...(metadata ? { metadata } : {}),
  };
}

export function useChatQueue({
  chatId,
  userId,
  temporary = false,
  status,
  sendMessage,
  generation,
}: {
  chatId: string;
  userId?: string;
  temporary?: boolean;
  status: string;
  sendMessage: (
    message: UIMessage,
    options: { body: Record<string, unknown> },
  ) => Promise<void>;
  generation: ChatGenerationCoordinator;
}) {
  const queryClient = useQueryClient();
  const store = getChatQueueStore(queryClient);
  const scope = `${getApiOrigin()}:${userId ?? ""}`;
  const queue = useMemo(
    () => (temporary ? new ChatMessageQueue() : store.get(scope, chatId)),
    [store, scope, chatId, temporary],
  );
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    queue.getSnapshot,
  );
  const latest = useRef(sendMessage);
  useLayoutEffect(() => {
    latest.current = sendMessage;
  });
  useEffect(() => {
    const release = temporary
      ? () => queue.clear()
      : store.retain(scope, chatId, queue);
    const detach = queue.attach({
      prepare: generation.prepare,
      cancel: generation.cancel,
      send: (message) =>
        latest.current(queuedUserMessage(message), { body: message.body }),
    });
    return () => {
      detach();
      release();
    };
  }, [generation, queue, store, scope, chatId, temporary]);
  useEffect(() => {
    if (status === "error") queue.pause();
    queue.setBusy(status === "submitted" || status === "streaming");
  }, [queue, status]);
  return { queue, ...snapshot };
}
