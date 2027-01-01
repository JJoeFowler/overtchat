import "server-only";
import { clipText, markdownToPlainText } from "@overtchat/shared";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { awaitedChatTitle } from "@/lib/title";
import { chatReplyPreview } from "./preview";
import { sendPushNotification } from "./sender";

/** What a phone's expanded notification has room for. */
const PREVIEW_LIMIT = 240;
/** How long an alert holds for a title that is still being written. */
const TITLE_WAIT_MS = 5_000;

/**
 * Tells the owner's phones a reply is ready. A phone that shows previews gets
 * the chat's title over the start of the reply, like a message from the chat.
 * The others get a sentence that says nothing about the content.
 *
 * A first reply can finish before its title does, so this waits a moment for
 * it. If that takes longer than five seconds, or fails, the alert goes without
 * the title. Only a failure is noted in the log. A scheduled task needs no
 * title, since its name is used.
 *
 * @param userId - Whose phones.
 * @param chatId - The chat that a tap opens.
 * @param streamId - The reply. It tells the alerts of one chat apart.
 * @param parts - The parts of the reply, for the preview.
 */
export async function notifyChatComplete(
  userId: string,
  chatId: string,
  streamId: string,
  parts: readonly { type: string; text?: unknown }[],
  /** The scheduled task whose run this reply is. */
  taskName?: string,
) {
  const body = chatReplyPreview(parts, PREVIEW_LIMIT);
  // An alert without the title beats no alert.
  const title =
    taskName ??
    (await awaitedChatTitle(chatId, userId, TITLE_WAIT_MS).catch((error) => {
      noteErrorKind("push", "waiting for a chat's title failed", error, { chatId });
      return null;
    }));
  return sendPushNotification({
    userId,
    kind: "chat",
    targetId: chatId,
    eventId: streamId,
    title: taskName ? "A scheduled task finished" : "Your response is ready",
    body: taskName ? "Tap to view the result." : "Tap to view your response.",
    preview: { ...(title ? { title } : {}), body },
    channelId: "chat-responses",
  });
}

/** Tells the owner's phones that a scheduled run failed, and why. */
export function notifyScheduledRunFailed(run: {
  userId: string;
  runId: string;
  /** The run's chat, when it got as far as starting one. */
  chatId: string | null;
  taskName: string;
  error: string;
}) {
  // A phone opens a chat from a chat alert. A run that never started one has
  // nothing to open, and the Scheduled page says why it failed.
  if (!run.chatId) return Promise.resolve();
  return sendPushNotification({
    userId: run.userId,
    kind: "chat",
    targetId: run.chatId,
    eventId: `scheduled-run-failed:${run.runId}`,
    title: "A scheduled task failed",
    body: "Tap to see what happened.",
    preview: {
      title: `Failed: ${run.taskName}`,
      body: clipText(markdownToPlainText(run.error), PREVIEW_LIMIT),
    },
    channelId: "chat-responses",
  });
}
