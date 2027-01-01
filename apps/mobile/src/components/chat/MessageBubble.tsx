import { useChatPreferences } from "@/lib/chatPreferences";
import { readMessageStats } from "@overtchat/shared/message-stats";
import {
  codeExecutionFileIndex,
  openUIStateKey,
  type CodeExecutionFile,
  type OpenUIAction,
  type OpenUIFormState,
} from "@overtchat/shared";
import type { FileUIPart, UIMessage } from "ai";
import {
  groupMessageParts,
  isToolSettled,
  splitQuotedMessage,
} from "@overtchat/shared";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useFormatLocale } from "@/components/I18nProvider";
import { useMeasuredPopoverAnchor } from "@/components/ui/useMeasuredPopoverAnchor";
import { buildSourceLookup } from "@/lib/chat/citations";
import { textOf } from "@/lib/chat/text";
import { formatMessageTime } from "@/lib/messageTime";
import { useTheme } from "@/lib/theme";
import type { useSpeech } from "@/lib/useSpeech";
import { noteErrorKind } from "@/lib/noteFailures";
import { toastError } from "@/lib/toast";
import { AttachmentChip } from "./AttachmentChip";
import { type ActivityPart, ChainOfThought } from "./ChainOfThought";
import { DocumentCard } from "./DocumentCard";
import { EditBubble } from "./EditBubble";
import { MarkdownBody } from "./MarkdownBody";
import { GeneratedImageCard } from "./GeneratedImageCard";
import { GmailEmailCard } from "./GmailEmailCard";
import { MemoryArtifact } from "./MemoryArtifact";
import { OpenUICard } from "./OpenUICard";
import { MessageActions, UserMessageActions } from "./MessageActions";
import { type MessageAction, MessageMenu } from "./MessageMenu";
import { Sources } from "./Sources";
import { UserQuote } from "./UserQuote";

/** What a message needs of speech: which message is playing, and how to play one. */
export type MessageSpeech = Pick<ReturnType<typeof useSpeech>, "activeId" | "status" | "play">;

/**
 * One message of a chat, the person's or the model's.
 *
 * **The person's:** the attached files, the text with its quotes, and buttons
 * to copy it, change it or send it again. A long press offers to copy or change
 * it as well. While it is being changed, `EditBubble` takes its place. If that
 * is sent without any change, it counts as sending the same message again.
 * Comparing the number of files is enough for this, as the edit box can only
 * remove some.
 *
 * **The model's:** its parts in order, each drawn by its own component: text,
 * pictures, cards, documents, emails, memories, and the steps of its thinking.
 * Then the sources, the time and the numbers if the person wants them, and the
 * buttons. Sources and buttons wait until the reply has ended, and the buttons
 * also need a reply with text.
 *
 * `copied` lives here because the menu and the buttons both copy. It is shown
 * for 1.2 seconds, and the timer is cleared when the message leaves the screen.
 * It is set only once the phone has the text. If the clipboard refuses, the
 * person is told, and the failure is noted with the length of the text, as a
 * text can be too long for it.
 *
 * @param message - The message.
 * @param streaming - Whether this message is being written now.
 * @param editing - Whether it is being changed.
 * @param speech - The shared reader for reading aloud.
 * @param onSaveEdit - Sends a changed message in place of the old one.
 * @param onSendAgain - Sends the message as it is once more. Missing where the
 *   caller can't, and then an unchanged edit goes to `onSaveEdit`.
 * @param canResend - Whether a message can be sent now. Without it, the buttons
 *   to change and to send again are missing, and so is "Edit" in the menu of a
 *   long press.
 * @param readOnly - Whether the chat can only be read, as in the preview of a
 *   shared one.
 */
function MessageBubbleView({
  message,
  sentAt = null,
  streaming,
  editing,
  speech,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onSendAgain,
  canResend = false,
  onRegenerate,
  onContinue,
  onFork,
  onHandOff,
  onImageReference,
  onOpenUIAction,
  openuiStates,
  liveOpenUI,
  codeFiles,
  replacedEmails,
  readOnly = false,
}: {
  message: UIMessage;
  /** When the message was saved, in epoch ms; null until the server reports it. */
  sentAt?: number | null;
  streaming: boolean;
  editing: boolean;
  speech: MessageSpeech;
  onStartEdit: (id: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: (id: string, text: string, files: FileUIPart[]) => void;
  onSendAgain?: (id: string, text: string, files: FileUIPart[]) => void;
  canResend?: boolean;
  onRegenerate: (id: string) => void;
  onContinue?: (id: string) => void;
  /** Starts a chat from the conversation up to this reply. */
  onFork?: (id: string) => void;
  /** Hands the conversation up to this reply to a new agent session. */
  onHandOff?: (id: string) => void;
  onImageReference?: (file: FileUIPart) => void;
  onOpenUIAction?: (action: OpenUIAction) => void;
  openuiStates?: Map<string, OpenUIFormState>;
  liveOpenUI?: ReadonlySet<string>;
  /** Files the conversation's runs returned, which replies link by name. */
  codeFiles?: ReadonlyMap<string, CodeExecutionFile>;
  /** Emails a model wrote that a later version in the conversation replaced. */
  replacedEmails?: ReadonlySet<string>;
  readOnly?: boolean;
}) {
  const { colors, radii, fonts } = useTheme();
  const { t } = useTranslation();
  const locale = useFormatLocale();
  const preferences = useChatPreferences();
  const stats = preferences.messageStats ? readMessageStats(message) : null;
  const sentTime =
    preferences.messageStats && sentAt !== null
      ? formatMessageTime(sentAt, locale)
      : undefined;
  const [copied, setCopied] = useState(false);
  // Taken apart here: the React Compiler treats an object that carries a ref as
  // a ref itself, and reading one while rendering leaves the component unoptimized.
  const {
    anchorRef,
    anchorRect,
    visible: menuVisible,
    open: showMenu,
    close: closeMenu,
  } = useMeasuredPopoverAnchor();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sourceLookup = useMemo(() => buildSourceLookup(message), [message]);
  const ownFiles = useMemo(
    () => (codeFiles ? undefined : codeExecutionFileIndex([message])),
    [codeFiles, message],
  );

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const text = textOf(message);

  /**
   * Copies a message, and shows the tick for 1.2 seconds once the phone has
   * really done so. A refusal is noted and shown instead. It never throws.
   *
   * @param message - The text to copy.
   */
  async function copyText(message: string) {
    try {
      await Clipboard.setStringAsync(message);
    } catch (error) {
      noteErrorKind("chat", "could not copy a message", error, { size: message.length });
      toastError(t("chat.messages.copyFailedTitle"));
      return;
    }
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1200);
  }

  if (message.role === "user") {
    const fileParts = message.parts.filter(
      (p): p is FileUIPart => p.type === "file",
    );
    if (!text && fileParts.length === 0 && !editing) return null;
    const { quotes, body } = splitQuotedMessage(text);

    // Like the buttons below the message. Without a model, or during a call, a
    // change could not be sent.
    const actions: MessageAction[] = streaming
      ? []
      : [...(text ? (["copy"] as const) : []), ...(canResend && !readOnly ? (["edit"] as const) : [])];

    function onMenuSelect(action: MessageAction) {
      if (action === "copy") void copyText(text);
      else if (action === "edit") onStartEdit(message.id);
    }

    function openUserMenu() {
      if (actions.length === 0) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      showMenu();
    }

    return (
      <View ref={anchorRef} collapsable={false} style={styles.userRow}>
        {fileParts.length > 0 && !editing ? (
          <View style={styles.attachmentsRow}>
            {fileParts.map((part, i) => (
              <AttachmentChip
                key={`${part.url}-${i}`}
                attachment={part}
                onLongPress={openUserMenu}
              />
            ))}
          </View>
        ) : null}
        <View>
          {editing ? (
            <EditBubble
              initialText={text}
              initialFiles={fileParts}
              onCancel={onCancelEdit}
              onSave={(next, files) => {
                // The same text and files as before: not an edit, but the
                // message once more.
                const same = next === text.trim() && files.length === fileParts.length;
                (same && onSendAgain ? onSendAgain : onSaveEdit)(message.id, next, files);
              }}
            />
          ) : text ? (
            <Pressable
              onLongPress={openUserMenu}
              delayLongPress={300}
              style={({ pressed }) => [
                styles.userBubble,
                {
                  backgroundColor: colors.secondary,
                  borderRadius: radii.xxl,
                  opacity: pressed ? 0.9 : 1,
                },
              ]}
            >
              {quotes.map((quote, i) => (
                <UserQuote key={i} text={quote} />
              ))}
              {body ? (
                <Text
                  style={[
                    styles.userText,
                    {
                      color: colors.secondaryForeground,
                      fontFamily: fonts.sansRegular,
                    },
                  ]}
                  selectable
                >
                  {body}
                </Text>
              ) : null}
            </Pressable>
          ) : null}
        </View>
        {!streaming && !editing && !readOnly ? (
          <UserMessageActions
            copied={copied}
            onCopy={text ? () => copyText(text) : undefined}
            onEdit={canResend ? () => onStartEdit(message.id) : undefined}
            onSendAgain={canResend && onSendAgain ? () => onSendAgain(message.id, text, fileParts) : undefined}
          />
        ) : null}
        <MessageMenu
          from={anchorRect}
          visible={menuVisible}
          actions={actions}
          onSelect={onMenuSelect}
          onClose={closeMenu}
        />
      </View>
    );
  }

  const hasAnyText = text.trim().length > 0;
  const showActions = !streaming && hasAnyText;
  return (
    <View style={styles.assistantRow}>
      <View style={styles.assistantInner}>
        {groupMessageParts(message.parts).map((seg, i, segs) => {
          const isLast = i === segs.length - 1;
          if (seg.kind === "text") {
            return (
              <MarkdownBody
                key={`t-${seg.index}`}
                selectable
                text={(seg.part as { text: string }).text}
                sourceLookup={sourceLookup}
                codeFiles={codeFiles ?? ownFiles}
                streaming={streaming && isLast}
              />
            );
          }
          if (seg.kind === "image") {
            return (
              <GeneratedImageCard
                key={`i-${seg.index}`}
                part={seg.part}
                streaming={streaming}
                onReference={readOnly ? undefined : onImageReference}
              />
            );
          }
          if (seg.kind === "openui") {
            return (
              <OpenUICard
                messageId={message.id}
                initialState={openuiStates?.get(openUIStateKey(message.id, seg.part.toolCallId))}
                onAction={readOnly ? undefined : onOpenUIAction}
                key={seg.part.toolCallId}
                part={seg.part}
                streaming={streaming}
                deferred={
                  liveOpenUI !== undefined &&
                  !liveOpenUI.has(openUIStateKey(message.id, seg.part.toolCallId))
                }
              />
            );
          }
          if (seg.kind === "memory") {
            return (
              <MemoryArtifact key={`m-${seg.startIndex}`} parts={seg.parts} />
            );
          }
          if (seg.kind === "document") {
            return (
              <DocumentCard
                key={seg.part.toolCallId}
                part={seg.part}
                streaming={streaming}
              />
            );
          }
          if (seg.kind === "gmail-email") {
            return (
              <GmailEmailCard
                key={seg.part.toolCallId}
                part={seg.part}
                replaced={replacedEmails}
                canSend={!readOnly && !streaming}
              />
            );
          }
          const trailing = seg.parts[seg.parts.length - 1];
          const trailingDone =
            trailing.type === "reasoning"
              ? (trailing as { state?: string }).state === "done"
              : isToolSettled(trailing as Parameters<typeof isToolSettled>[0]);
          const active = streaming && isLast && !trailingDone;
          return (
            <ChainOfThought
              key={`a-${seg.startIndex}`}
              parts={seg.parts as ActivityPart[]}
              active={active}
            />
          );
        })}
        {!streaming ? <Sources message={message} /> : null}
        {!streaming && (stats || sentTime) && (
          <Text
            style={{
              color: colors.mutedForeground,
              fontFamily: fonts.sansRegular,
              fontSize: 12,
            }}
          >
            {[
              sentTime,
              stats?.totalTokens !== undefined
                ? t("chat.usage.tokensCount", { count: stats.totalTokens.toLocaleString(locale) })
                : undefined,
              stats?.responseTokens !== undefined
                ? t("chat.mobile.stats.outputTokens", { count: stats.responseTokens.toLocaleString(locale) })
                : undefined,
              stats?.tps !== undefined
                ? t("chat.stats.tpsValue", { value: stats.tps.toFixed(1) })
                : undefined,
              stats?.ttftMs !== undefined
                ? t("chat.mobile.stats.ttft", { seconds: (stats.ttftMs / 1000).toFixed(2) })
                : undefined,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        )}
        {streaming && !hasAnyText ? (
          // eslint-disable-next-line i18next/no-literal-string -- Streaming cursor glyph
          <Text style={{ color: colors.mutedForeground }}>▍</Text>
        ) : null}
        {showActions ? (
          <MessageActions
            copied={copied}
            onCopy={() => copyText(text)}
            onRegenerate={readOnly ? undefined : () => onRegenerate(message.id)}
            onContinue={
              readOnly || !onContinue ? undefined : () => onContinue(message.id)
            }
            onFork={readOnly || !onFork ? undefined : () => onFork(message.id)}
            onHandOff={
              readOnly || !onHandOff ? undefined : () => onHandOff(message.id)
            }
            onSpeak={
              text ? () => void speech.play(message.id, text) : undefined
            }
            speechStatus={
              speech.activeId === message.id ? speech.status : "idle"
            }
          />
        ) : null}
      </View>
    </View>
  );
}

/** A message that did not change is not drawn again while another one is written. */
export const MessageBubble = memo(MessageBubbleView);

const styles = StyleSheet.create({
  userRow: { alignItems: "flex-end", gap: 6 },
  assistantRow: { alignItems: "stretch" },
  assistantInner: { gap: 4 },
  attachmentsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 6,
    maxWidth: "85%",
  },
  userBubble: {
    maxWidth: "85%",
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  userText: { fontSize: 15, lineHeight: 22 },
});
