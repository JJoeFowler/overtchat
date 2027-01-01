import { useState } from "react";
import { note } from "@overtchat/shared/diagnostics";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";
import ImageViewing from "react-native-image-viewing";
import { getApiBase } from "@/lib/api";
import { useAuthCookie } from "@/lib/auth/useAuthCookie";
import { agentImageSource } from "@/lib/agents/model";
import { useTheme } from "@/lib/theme";

/**
 * A small picture in an agent's conversation that opens on the whole screen.
 *
 * Pictures on the server need the sign-in cookie, so nothing is drawn until it
 * has been read. An address that is neither an upload of this server nor a
 * picture written into the text itself is never loaded: it gets a frame with a
 * symbol, which says so to a screen reader. If loading fails, the frame shows a
 * reload symbol, and the next tap tries again instead of opening it. The
 * failure is noted without the address, since that belongs to a private
 * conversation.
 *
 * @param url - The picture's address, as it stands in the message.
 * @param label - What the picture is, for the screen reader only.
 * @param width - In points, 160 if left out.
 * @param height - In points, 120 if left out.
 */
export function AgentImage({
  url,
  label,
  width = 160,
  height = 120,
}: {
  url: string;
  label: string;
  width?: number;
  height?: number;
}) {
  const { t } = useTranslation();
  const { colors, radii } = useTheme();
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const cookie = useAuthCookie();
  const source = agentImageSource(url, getApiBase(), cookie ?? "");
  if (source && "headers" in source && !cookie) return null;
  const frame = {
    width,
    height,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.muted,
    overflow: "hidden" as const,
  };
  if (!source)
    return (
      <View
        accessible
        accessibilityLabel={t("agents.mobile.image.previewUnavailable", { label })}
        style={[frame, styles.center]}
      >
        <Ionicons name="image-outline" size={22} color={colors.mutedForeground} />
      </View>
    );
  return (
    <>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={
          failed
            ? t("agents.mobile.image.previewFailed", { label })
            : t("agents.mobile.image.viewImage", { label })
        }
        onPress={() => {
          if (failed) setFailed(false);
          else setOpen(true);
        }}
        style={({ pressed }) => [frame, { opacity: pressed ? 0.85 : 1 }]}
      >
        {failed ? (
          <View style={[StyleSheet.absoluteFill, styles.center]}>
            <Ionicons name="refresh" size={20} color={colors.mutedForeground} />
          </View>
        ) : (
          <Image
            source={source}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={120}
            onError={() => {
              note("agents", "could not show a picture");
              setFailed(true);
            }}
          />
        )}
      </Pressable>
      <ImageViewing
        images={[source]}
        imageIndex={0}
        visible={open}
        onRequestClose={() => setOpen(false)}
        swipeToCloseEnabled
        doubleTapToZoomEnabled
      />
    </>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
});
