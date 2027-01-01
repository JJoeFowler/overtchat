import type { BottomSheetModal } from "@gorhom/bottom-sheet";
import * as Clipboard from "expo-clipboard";
import { useCallback, useRef, useState } from "react";
import { i18n } from "@overtchat/shared/i18n";
import { useTranslation } from "react-i18next";
import { ConfirmSheet } from "@/components/ui/ConfirmSheet";
import { RenameSheet } from "@/components/ui/RenameSheet";
import { MoveToProjectSheet } from "@/components/drawer/MoveToProjectSheet";
import { useChatSession } from "@/lib/chat/session";
import {
  fetchChatMarkdown,
  STILL_REPLYING,
  useDeleteChat,
  useMoveChat,
  useRenameChat,
  useSetChatPinned,
  type ChatListItem,
} from "@/lib/queries/chats";
import { useProjects } from "@/lib/queries/projects";
import { toastError, toastSuccess } from "@/lib/toast";
import { noteErrorKind } from "@/lib/noteFailures";

export type ChatActionTarget = Pick<
  ChatListItem,
  "id" | "title" | "pinned" | "projectId"
>;

/**
 * The number of the newest copy asked for from any menu. A long chat can arrive
 * after a short one that was tapped later, and must not take its place.
 */
let latestCopy = 0;

/**
 * Puts a whole chat on the clipboard as Markdown, to paste into another chat,
 * and says which chat it was once it is there.
 *
 * Loading a long chat takes a moment, and meanwhile another one can be tapped.
 * Each copy therefore takes a number, and one that is no longer the newest is
 * dropped when it arrives, without a message, also if it failed. This is why
 * the function stands outside the hook: every menu has a hook of its own, but
 * there is only one clipboard.
 *
 * Every failure is noted without its message, except that a reply is still
 * being written, where the person only has to wait. The newest copy also shows
 * what went wrong, whether the chat can't be loaded, a reply is still being
 * written, or the phone refuses a text that is too long.
 *
 * @param item - The chat, open or not. Its title is only shown.
 * @returns A promise that ends when the text is on the clipboard or the failure
 *   is shown. It never throws.
 */
async function copyChat(item: ChatActionTarget): Promise<void> {
  const copy = ++latestCopy;
  try {
    const markdown = await fetchChatMarkdown(item.id);
    if (copy !== latestCopy) return;
    await Clipboard.setStringAsync(markdown);
    toastSuccess(i18n.t("chat.mobile.actions.copied"), item.title?.trim());
  } catch (error) {
    // Having to wait for the reply is no failure. The person is only told.
    if ((error as Error).name !== STILL_REPLYING) noteErrorKind("chat", "could not copy a chat", error);
    if (copy !== latestCopy) return;
    toastError(i18n.t("chat.mobile.actions.copyFailed"), error);
  }
}

/**
 * Copy, rename, pin, move, and delete for one chat, with the confirmation
 * sheets they need. The drawer rows and the chat header kebab share this so
 * both surfaces behave identically. Render `sheets` once inside the host
 * screen.
 *
 * Opening a sheet keeps the chat it is about in the state, so that the sheet
 * still knows it when the list behind it changes. Each change goes through its
 * mutation. If the server refuses, that is noted without the error's message
 * and shown to the person. Deleting the open chat starts a new one, as there is
 * nothing left to show.
 *
 * The functions that a header or a row uses keep their identity between
 * drawings, because the chat header makes its options anew whenever one of them
 * changes.
 *
 * @param onMoved - Runs after a move succeeds; the drawer uses it to reveal the
 *   new home. It gets the project's id, or null for none.
 * @returns The five actions, `pinPending` while a pin is on its way to the
 *   server, and `sheets`.
 */
export function useChatActions({
  onMoved,
}: {
  /** Runs after a move succeeds; the drawer uses it to reveal the new home. */
  onMoved?: (projectId: string | null) => void;
} = {}) {
  const { activeChatId, startNewChat } = useChatSession();
  const { t } = useTranslation();
  const { data: projects } = useProjects();

  const renameMutation = useRenameChat();
  const deleteMutation = useDeleteChat();
  const moveMutation = useMoveChat();
  const pinMutation = useSetChatPinned();

  const renameSheetRef = useRef<BottomSheetModal>(null);
  const deleteSheetRef = useRef<BottomSheetModal>(null);
  const moveSheetRef = useRef<BottomSheetModal>(null);
  const [renameTarget, setRenameTarget] = useState<{
    id: string;
    title: string | null;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChatActionTarget | null>(null);
  const [moveTarget, setMoveTarget] = useState<ChatActionTarget | null>(null);

  // Stable handlers: the chat header rebuilds its navigation options from
  // these, so a fresh identity per render would re-set options every time.
  const openRename = useCallback((item: ChatActionTarget) => {
    setRenameTarget({ id: item.id, title: item.title });
    renameSheetRef.current?.present();
  }, []);

  const openMove = useCallback((item: ChatActionTarget) => {
    setMoveTarget(item);
    moveSheetRef.current?.present();
  }, []);

  const openDeleteConfirm = useCallback((item: ChatActionTarget) => {
    setDeleteTarget(item);
    deleteSheetRef.current?.present();
  }, []);

  function submitRename(id: string, title: string) {
    renameMutation.mutate(
      { id, title },
      {
        onSuccess: () => toastSuccess(i18n.t("chat.mobile.actions.renamed")),
        onError: (e) => {
          noteErrorKind("chat", "could not rename a chat", e);
          toastError(i18n.t("chat.mobile.actions.renameFailed"), e);
        },
      },
    );
  }

  const { mutate: setPinned } = pinMutation;
  const togglePin = useCallback(
    (item: ChatActionTarget) => {
      setPinned(
        { id: item.id, pinned: !item.pinned },
        {
          onError: (error) => {
            noteErrorKind("chat", "could not pin or unpin a chat", error);
            toastError(
              item.pinned ? i18n.t("chat.mobile.actions.unpinFailed") : i18n.t("chat.mobile.actions.pinFailed"),
              error,
            );
          },
        },
      );
    },
    [setPinned],
  );

  /**
   * Moves the chat to the chosen project. Choosing the project it is already in
   * does nothing, and no message says so.
   *
   * @param projectId - The project, or null for none.
   */
  function submitMove(projectId: string | null) {
    if (!moveTarget) return;
    if (moveTarget.projectId === projectId) return;
    const id = moveTarget.id;
    moveMutation.mutate(
      { id, projectId },
      {
        onSuccess: () => onMoved?.(projectId),
        onError: (e) => {
          noteErrorKind("chat", "could not move a chat", e);
          toastError(i18n.t("chat.mobile.actions.moveFailed"), e);
        },
      },
    );
  }

  function confirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    deleteMutation.mutate(target.id, {
      onSuccess: () => {
        if (activeChatId === target.id) {
          startNewChat(null);
        }
        toastSuccess(i18n.t("chat.mobile.actions.deletedTitle"));
      },
      onError: (e) => {
        noteErrorKind("chat", "could not delete a chat", e);
        toastError(i18n.t("chat.mobile.actions.deleteFailed"), e);
      },
    });
  }

  const sheets = (
    <>
      <RenameSheet
        ref={renameSheetRef}
        targetId={renameTarget?.id ?? null}
        initialTitle={renameTarget?.title ?? null}
        heading={t("chat.mobile.actions.renameTitle")}
        placeholder={t("chat.mobile.actions.renamePlaceholder")}
        onSubmit={submitRename}
      />
      <ConfirmSheet
        ref={deleteSheetRef}
        title={t("chat.mobile.actions.deleteDialogTitle")}
        message={
          deleteTarget?.title?.trim()
            ? t("chat.mobile.actions.deleteDialogNamed", { name: deleteTarget.title.trim() })
            : t("chat.mobile.actions.deleteDialogUnnamed")
        }
        confirmLabel={t("common.actions.delete")}
        destructive
        onConfirm={confirmDelete}
      />
      <MoveToProjectSheet
        ref={moveSheetRef}
        projects={projects ?? []}
        currentProjectId={moveTarget?.projectId ?? null}
        onSelect={submitMove}
      />
    </>
  );

  return {
    copyChat,
    openRename,
    openMove,
    openDeleteConfirm,
    togglePin,
    pinPending: pinMutation.isPending,
    sheets,
  };
}
