"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ChatGenerationCoordinator,
  type ChatGenerationState,
  type ChatReplyTransport,
} from "@overtchat/shared";
import type { UIMessage } from "ai";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { apiUrl } from "@/lib/api-url";

/** A break shorter than this is not worth telling the person about. */
const RECONNECTING_NOTICE_MS = 2_000;

const busy = (status: string) =>
  status === "submitted" || status === "streaming";

/**
 * Ties a chat view to the reply running on the server: joins one that is
 * already running when the chat opens or the page is looked at again, takes
 * over the saved message of one that ended out of sight, and gives the queue
 * and the Stop button their say over it. Reading the reply, and reading it
 * again when the connection breaks, is the transport's job.
 *
 * What it keeps:
 * - `latest`: the newest values and callbacks, so that the listeners below
 *   don't have to be set up again with every render;
 * - `generation`: the coordinator behind the queue and the Stop button, one for
 *   each chat;
 * - `ended`: how a reply ended, until the chat has finished reading it;
 * - `asking`: the one question to the server that may be open at a time.
 *
 * How it works, in the order of the effects:
 * 1. After each render the coordinator learns the chat's status. This comes
 *    first, because everything else relies on it.
 * 2. The coordinator is connected to the server for asking and stopping.
 * 3. When a reply has ended, its saved message replaces what was read of it. If
 *    another one is running by then, that one is joined.
 * 4. When the chat is opened, the tab comes back into view or the network
 *    returns, it asks whether a reply is running.
 * 5. A broken connection is shown only after `RECONNECTING_NOTICE_MS`.
 *
 * A question or a reading that fails is noted in the log with the chat's id and
 * otherwise ignored: nobody asked for it, and the next occasion tries again.
 *
 * @param chatId - The chat on the screen.
 * @param transport - Reads the replies of this chat.
 * @param status - The status that the AI SDK's chat reports.
 * @param temporary - A temporary chat has nothing on the server to join.
 * @param enabled - Whether to look for running replies on its own: at the
 *   start, when the tab comes back, and when the network returns.
 * @param resumeOnMount - Whether to look for a running reply at once.
 * @param stopLocalStream - Ends reading without stopping the reply.
 * @param resumeStream - Starts reading the reply with the given stream id.
 * @param clearError - Removes the chat's error.
 * @param setMessages - Changes the messages on the screen.
 * @param onSettled - Called after a reply has ended and its message is in
 *   place.
 * @returns The coordinator, whether to show that the connection is being
 *   restored, and a function for the person to look again after an error.
 */
export function useChatGeneration({
  chatId,
  transport,
  status,
  temporary = false,
  enabled,
  resumeOnMount,
  stopLocalStream,
  resumeStream,
  clearError,
  setMessages,
  onSettled,
}: {
  chatId: string;
  transport: ChatReplyTransport;
  status: string;
  temporary?: boolean;
  enabled: boolean;
  resumeOnMount: boolean;
  stopLocalStream: () => void | Promise<void>;
  resumeStream: (options?: { body?: object }) => Promise<void>;
  clearError: () => void;
  setMessages: (
    messages: UIMessage[] | ((current: UIMessage[]) => UIMessage[]),
  ) => void;
  onSettled: () => void;
}) {
  const latest = useRef({
    status,
    temporary,
    stopLocalStream,
    resumeStream,
    clearError,
    setMessages,
    onSettled,
  });
  const generation = useMemo(
    () => new ChatGenerationCoordinator("ready"),
    // A new chat gets a new coordinator.
    [chatId],
  );
  /** How a reply ended, held until the chat has finished reading it. */
  const ended = useRef<ChatGenerationState | null>(null);

  useLayoutEffect(() => {
    latest.current = {
      status,
      temporary,
      stopLocalStream,
      resumeStream,
      clearError,
      setMessages,
      onSettled,
    };
    generation.observeStatus(status);
  });

  useEffect(
    () =>
      generation.attach({
        temporary: () => latest.current.temporary,
        read: async (signal) => {
          const response = await fetch(
            apiUrl(`/api/chat/${encodeURIComponent(chatId)}/stream/status`),
            { signal, cache: "no-store" },
          );
          if (response.status === 404) return null;
          if (!response.ok) throw new Error("Could not inspect generation");
          return (await response.json()) as ChatGenerationState;
        },
        cancel: async (signal) => {
          const response = await fetch(
            apiUrl(`/api/chat/${encodeURIComponent(chatId)}/stream/cancel`),
            { method: "POST", signal },
          );
          if (!response.ok) throw new Error("Could not cancel generation");
        },
        stopReader: () => latest.current.stopLocalStream(),
        apply: (state) => {
          takeSavedMessage(latest.current.setMessages, state);
          latest.current.clearError();
          latest.current.onSettled();
        },
      }),
    [generation, chatId],
  );

  // A reply that ended out of sight is taken from the server's record. The
  // chat may still be reading the last of the events it did receive, and
  // would write them over the saved message, so that is put in place once
  // the chat has finished. True when another reply is running by now.
  const settle = useCallback(() => {
    const state = ended.current;
    if (!state || busy(latest.current.status)) return false;
    ended.current = null;
    takeSavedMessage(latest.current.setMessages, state);
    latest.current.onSettled();
    return state.active;
  }, []);

  // Joins a reply that is running on the server without this view reading
  // it. The server is asked first, apart from the chat: the chat is only told
  // to read once there is a reply to read, because being told so with none
  // would leave it idle in the middle of a message it is sending.
  const asking = useRef<AbortController | null>(null);
  const join = useCallback(
    (asked = false) => {
      // An error stays until the person asks; nothing else is in the way.
      const idle = () =>
        !transport.busy &&
        (asked ? !busy(latest.current.status) : latest.current.status === "ready");
      if (asking.current || !idle()) return;
      const attempt = new AbortController();
      asking.current = attempt;
      void transport
        .find(chatId, attempt.signal)
        .catch((error) => {
          noteErrorKind("chat", "looking for a running reply failed", error, { chatId });
          return null;
        })
        .then((state) => {
          if (asking.current !== attempt) return;
          asking.current = null;
          if (!state || !idle()) return;
          if (state.active && state.streamId) {
            void latest.current
              .resumeStream({ body: { streamId: state.streamId } })
              .catch((error) => noteErrorKind("chat", "reading a running reply failed", error, { chatId }));
            return;
          }
          ended.current = state;
          settle();
        });
    },
    [chatId, transport, settle],
  );
  useEffect(
    () => () => {
      asking.current?.abort();
      asking.current = null;
    },
    [join],
  );

  useEffect(() => {
    const unsubscribe = transport.onSettled((state) => {
      ended.current = state;
      if (settle()) join();
    });
    return () => {
      unsubscribe();
      ended.current = null;
    };
  }, [transport, settle, join]);
  useEffect(() => {
    if (settle()) join();
  }, [status, settle, join]);

  // The chat was just opened, or the reply was started somewhere else.
  useEffect(() => {
    if (!enabled) return;
    const look = () => join();
    const visible = () => {
      if (document.visibilityState === "visible") join();
    };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", look);
    if (resumeOnMount) join();
    return () => {
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", look);
    };
  }, [enabled, resumeOnMount, join]);

  /** The person asked to look for the reply again, after an error. */
  const reconnect = useCallback(() => {
    latest.current.clearError();
    join(true);
  }, [join]);

  const connection = useSyncExternalStore(
    transport.subscribeConnection,
    transport.getConnection,
    transport.getConnection,
  );
  const waiting = connection === "reconnecting" && busy(status);
  const [noticeDue, setNoticeDue] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setNoticeDue(true), RECONNECTING_NOTICE_MS);
    return () => {
      clearTimeout(timer);
      setNoticeDue(false);
    };
  }, [waiting]);
  const reconnecting = waiting && noticeDue;

  return { generation, reconnecting, reconnect };
}

/** Puts a reply's saved message in place of what was read of it. */
function takeSavedMessage(
  setMessages: (update: (current: UIMessage[]) => UIMessage[]) => void,
  state: ChatGenerationState,
) {
  const message = state.responseMessage;
  if (!message) return;
  setMessages((current) =>
    current.some((item) => item.id === message.id)
      ? current.map((item) => (item.id === message.id ? message : item))
      : [...current, message],
  );
}
