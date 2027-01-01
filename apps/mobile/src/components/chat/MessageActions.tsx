import { Feather } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import type { SpeechStatus } from "@/lib/useSpeech";
import { useTheme } from "@/lib/theme";

export function MessageActions({
  onCopy,
  onRegenerate,
  onContinue,
  onFork,
  onHandOff,
  onSpeak,
  copied,
  speechStatus = "idle",
}: {
  onCopy: () => void;
  onRegenerate?: () => void;
  onContinue?: () => void;
  /** Starts a chat from the conversation up to this reply. */
  onFork?: () => void;
  /** Hands the conversation up to this reply to a new agent session. */
  onHandOff?: () => void;
  onSpeak?: () => void;
  copied: boolean;
  speechStatus?: SpeechStatus;
}) {
  const { colors } = useTheme();
  const { t } = useTranslation();

  return (
    <View style={styles.row}>
      <IconButton
        icon={copied ? "check" : "copy"}
        onPress={onCopy}
        color={colors.mutedForeground}
        accessibilityLabel={copied ? t("common.states.copied") : t("chat.mobile.messages.copyMessage")}
      />
      {onRegenerate ? (
        <IconButton
          icon="rotate-ccw"
          onPress={onRegenerate}
          color={colors.mutedForeground}
          accessibilityLabel={t("chat.mobile.messages.regenerateResponse")}
        />
      ) : null}
      {onSpeak ? (
        <IconButton
          icon={
            speechStatus === "playing" || speechStatus === "paused"
              ? "square"
              : speechStatus === "loading"
                ? "loader"
                : "volume-2"
          }
          onPress={onSpeak}
          color={colors.mutedForeground}
          accessibilityLabel={
            speechStatus === "playing" || speechStatus === "paused"
              ? t("chat.mobile.messages.stopReading")
              : speechStatus === "loading"
                ? t("chat.mobile.messages.loadingSpeech")
                : t("chat.mobile.messages.readAloud")
          }
        />
      ) : null}
      {onContinue ? (
        <IconButton
          icon="play"
          onPress={onContinue}
          color={colors.mutedForeground}
          accessibilityLabel={t("chat.messages.continueResponse")}
        />
      ) : null}
      {onFork ? (
        <IconButton
          icon="git-branch"
          onPress={onFork}
          color={colors.mutedForeground}
          accessibilityLabel={t("chat.messages.forkFromResponse")}
        />
      ) : null}
      {onHandOff ? (
        <IconButton
          icon="terminal"
          onPress={onHandOff}
          color={colors.mutedForeground}
          accessibilityLabel={t("chat.messages.handOffToAgent")}
        />
      ) : null}
    </View>
  );
}

/**
 * Below a message of the person: copy it, change it, or send it as it is again.
 * Each button is there only if its function is given, so the caller decides by
 * leaving one out, for example while nothing can be sent.
 *
 * They are always visible, where a long press on the message also offers a
 * menu. Sending again needs no way through the edit box.
 *
 * @param copied - Whether the message was copied a moment ago, which turns the
 *   symbol into a check mark.
 * @param onCopy - Missing for a message without text.
 * @param onEdit - Opens the message for changes.
 * @param onSendAgain - Sends the same text and files once more.
 */
export function UserMessageActions({
  copied,
  onCopy,
  onEdit,
  onSendAgain,
}: {
  copied: boolean;
  onCopy?: () => void;
  onEdit?: () => void;
  onSendAgain?: () => void;
}) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const color = colors.mutedForeground;

  return (
    <View style={styles.userRow}>
      {onCopy ? (
        <IconButton
          icon={copied ? "check" : "copy"}
          onPress={onCopy}
          color={color}
          accessibilityLabel={copied ? t("common.states.copied") : t("chat.mobile.messages.copyMessage")}
        />
      ) : null}
      {onEdit ? (
        <IconButton icon="edit-3" onPress={onEdit} color={color} accessibilityLabel={t("chat.messages.editMessage")} />
      ) : null}
      {onSendAgain ? (
        <IconButton
          icon="refresh-cw"
          onPress={onSendAgain}
          color={color}
          accessibilityLabel={t("chat.messages.sendAgain")}
        />
      ) : null}
    </View>
  );
}

function IconButton({
  icon,
  onPress,
  color,
  accessibilityLabel,
}: {
  icon: React.ComponentProps<typeof Feather>["name"];
  onPress: () => void;
  color: string;
  accessibilityLabel: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={12}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [styles.btn, { opacity: pressed ? 0.5 : 1 }]}
    >
      <Feather name={icon} size={16} color={color} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 4, marginTop: 6 },
  userRow: { flexDirection: "row", gap: 4, marginTop: -4 },
  btn: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
});
