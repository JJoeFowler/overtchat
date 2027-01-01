import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet } from "react-native";
import {
  ChatRowMenu,
  type ChatRowAction,
} from "@/components/drawer/ChatRowMenu";
import { useMeasuredPopoverAnchor } from "@/components/ui/useMeasuredPopoverAnchor";
import { useTheme } from "@/lib/theme";

/**
 * Header kebab for the open chat: pin, share, copy, rename, move, delete. The
 * button stays mounted on an unsaved chat (greyed out) so the header does not
 * reflow once the first response lands.
 *
 * The menu closes itself; what an action does is up to the caller, which shares
 * it with the drawer's rows.
 *
 * @param title - The chat's title, shown at the top of the menu.
 * @param pinPending - Whether a pin is on its way to the server.
 * @param pinningSupported - Whether the server knows pins. Older ones don't,
 *   and then the row is missing.
 * @param copyable - Whether the server can give a chat as Markdown. Older ones
 *   can't, and then the row is missing.
 * @param disabled - Whether the whole menu is locked, as in a chat that isn't
 *   saved yet.
 * @param disabledActions - Rows that are shown but can't be used now.
 */
export function ChatHeaderMenu({
  title,
  pinned,
  pinPending,
  pinningSupported,
  copyable,
  disabled,
  disabledActions,
  onSelect,
}: {
  title: string | null;
  pinned: boolean;
  pinPending: boolean;
  pinningSupported: boolean;
  copyable: boolean;
  disabled: boolean;
  disabledActions: readonly ChatRowAction[];
  onSelect: (action: ChatRowAction) => void;
}) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const menu = useMeasuredPopoverAnchor();
  return (
    <>
      <Pressable
        ref={menu.anchorRef}
        accessibilityRole="button"
        accessibilityLabel={t("chat.mobile.header.actionsLabel")}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={menu.open}
        hitSlop={10}
        style={[styles.button, { opacity: disabled ? 0.4 : 1 }]}
      >
        <Ionicons name="ellipsis-vertical" size={20} color={colors.foreground} />
      </Pressable>
      <ChatRowMenu
        from={menu.anchorRect}
        visible={menu.visible}
        title={title}
        pinned={pinned}
        pinPending={pinPending}
        pinningSupported={pinningSupported}
        copyable={copyable}
        shareable
        disabledActions={disabledActions}
        onClose={menu.close}
        onSelect={onSelect}
      />
    </>
  );
}

const styles = StyleSheet.create({
  button: { padding: 12 },
});
