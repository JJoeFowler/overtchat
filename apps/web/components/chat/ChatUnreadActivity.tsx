"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import {
  markChatSeen,
  useActiveChatIds,
  useChats,
} from "@/lib/queries/chats";
import { chatKeys } from "@/lib/queries/keys";
import { chatIdOfPath } from "@/lib/scheduled-tasks/activity";

/** Whether the window is the one the person is looking at. */
function useWindowAttended(): boolean {
  const [attended, setAttended] = useState(true);
  useEffect(() => {
    const update = () =>
      setAttended(document.visibilityState === "visible" && document.hasFocus());
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, []);
  return attended;
}

/**
 * Keeps the chat list's unread dots in step with what the person has seen: a
 * reply that ends in a chat they are not on shows its dot, and the open chat's
 * replies are marked seen while the window is in front.
 *
 * @remarks
 * It draws nothing and is mounted once for the page. Two effects do the work.
 * The first compares the running replies with the last time it looked. When one
 * has ended, it fetches the chat list again, because only the list says which
 * chats are unread. The second tells the server that the open chat was seen,
 * but only while the window is visible and has the focus, since a chat in a
 * window behind others hasn't been read.
 *
 * A report that fails is only noted. The next list still calls the chat unread,
 * and that starts the report again.
 */
export function ChatUnreadActivity() {
  const queryClient = useQueryClient();
  const { data: chats } = useChats();
  const { data: activeChatIds } = useActiveChatIds();
  const pathname = useLocation({ select: (location) => location.pathname });
  const attended = useWindowAttended();

  // The list says which chats are unread, and a reply that ends changes that.
  const generating = useRef<readonly string[]>([]);
  useEffect(() => {
    if (!activeChatIds) return;
    const ended = generating.current.some((id) => !activeChatIds.includes(id));
    generating.current = activeChatIds;
    if (ended) void queryClient.invalidateQueries({ queryKey: chatKeys.list() });
  }, [activeChatIds, queryClient]);

  const openChatId = chatIdOfPath(pathname);
  const openIsUnread =
    openChatId !== null &&
    chats?.some((chat) => chat.id === openChatId && chat.unread) === true;
  useEffect(() => {
    if (!openIsUnread || !attended || !openChatId) return;
    // A look the server missed is reported again with the next list.
    void markChatSeen(queryClient, openChatId).catch((error) =>
      noteErrorKind("chats", "marking a chat as seen failed", error, { chatId: openChatId }));
  }, [attended, openChatId, openIsUnread, queryClient]);

  return null;
}
