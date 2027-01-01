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
import { getApiBase } from "@/lib/api";

/**
 * A queued draft in the form in which the chat library sends it.
 *
 * A request for a picture is also written into the message itself. It otherwise
 * stands only in the request's body, which is gone if sending fails, and "Send
 * again" would then ask for words.
 *
 * @param message - The draft, with the body of its request.
 * @returns The text and the files, and for a picture its size and quality as
 *   `metadata`.
 */
export function queuedUserMessage(message: QueuedChatMessage): SentMessage {
  const metadata = imageRequestMetadata(imageOptionsFromMetadata(message.body));
  return { text: message.text, files: message.files, ...(metadata ? { metadata } : {}) };
}

/** What the chat library takes for a new message. It makes the id itself. */
type SentMessage = {
  text: string;
  files: QueuedChatMessage["files"];
  metadata?: ReturnType<typeof imageRequestMetadata>;
};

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
    message: SentMessage,
    options: { body: Record<string, unknown> },
  ) => Promise<void>;
  generation: ChatGenerationCoordinator;
}) {
  const queryClient = useQueryClient();
  const store = getChatQueueStore(queryClient);
  const scope = `${getApiBase()}:${userId ?? ""}`;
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
