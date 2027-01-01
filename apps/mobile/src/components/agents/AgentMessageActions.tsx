import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as Clipboard from "expo-clipboard";
import { toastError } from "@/lib/toast";
import type { useSpeech } from "@/lib/useSpeech";
import { noteErrorKind } from "@/lib/noteFailures";
import { AgentIconButton } from "./AgentPrimitives";

/**
 * Copies text and says for 1.2 seconds that it did, so that a button can change
 * its symbol for that time. The time starts again with every copy.
 *
 * The clipboard answers later, when the message may have left the screen.
 * `mounted` keeps the state from being set then, and the timer is cleared for
 * the same reason. A failure is noted, without the text, and shown.
 *
 * @returns `copied`, and `copy(text, failure)`, where `failure` is the sentence
 *   to show if it doesn't work.
 */
export function useCopied() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);
  function copy(text: string, failure: string) {
    void Clipboard.setStringAsync(text)
      .then(() => {
        if (!mounted.current) return;
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1200);
      })
      .catch((error) => {
        noteErrorKind("agents", "could not copy a message", error);
        toastError(failure, error);
      });
  }
  return { copied, copy };
}

export function AgentCopyButton({
  text,
  label,
  copiedLabel,
  failureLabel,
}: {
  text: string;
  label?: string;
  copiedLabel?: string;
  failureLabel?: string;
}) {
  const { t } = useTranslation();
  const { copied, copy } = useCopied();
  const copyText = label ?? t("agents.messages.copyResponse");
  const copiedText = copiedLabel ?? t("agents.messages.copiedResponse");
  const failedText = failureLabel ?? t("agents.mobile.messages.copyResponseFailed");
  return (
    <AgentIconButton
      label={copied ? copiedText : copyText}
      icon={copied ? "checkmark" : "copy-outline"}
      onPress={() => copy(text, failedText)}
    />
  );
}

/**
 * Reads one of the agent's messages aloud, or stops it. While the sound is
 * being made, the same button cancels that. Without any text there is no
 * button.
 *
 * A text of any length can be read, as a long one is read in pieces.
 *
 * @param id - The message. It tells which one is being read, as the reader is
 *   shared by the whole conversation.
 * @param text - The text to read, as Markdown.
 * @param speech - The shared reader. Its `play` also stops, when given the id
 *   that is being read.
 */
export function AgentSpeakButton({
  id,
  text,
  speech,
}: {
  id: string;
  text: string;
  speech: Pick<ReturnType<typeof useSpeech>, "activeId" | "status" | "play">;
}) {
  const { t } = useTranslation();
  const spokenText = text.trim();
  if (!spokenText) return null;
  const active = speech.activeId === id;
  const loading = active && speech.status === "loading";
  const tooLong = spokenText.length > 5_000;
  return (
    <AgentIconButton
      label={
        active
          ? loading
            ? t("agents.messages.cancelLoadingSpeech")
            : t("agents.messages.stopReading")
          : tooLong
            ? t("agents.messages.readAloudLimit")
            : t("agents.messages.readAloud")
      }
      icon={active ? "stop-outline" : "volume-medium-outline"}
      loading={loading}
      disabled={!active && tooLong}
      onPress={() => void speech.play(id, spokenText)}
    />
  );
}
