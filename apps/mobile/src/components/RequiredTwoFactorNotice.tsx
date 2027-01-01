import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { getAuthClient } from "@/lib/auth/client";
import { useServerUrl } from "@/lib/server-url";
import { useTheme } from "@/lib/theme";
import { noteErrorKind, noteLinkFailed } from "@/lib/noteFailures";
import { toastError } from "@/lib/toast";

/**
 * Shown instead of the app to administrators who haven't set up two-factor on a
 * server that requires it. Setup happens on the web.
 *
 * It has three ways on:
 *
 * - The main button opens the server's account settings in the browser. If the
 *   phone can't open it, that is noted without the address, and nothing is
 *   shown.
 * - "I have set it up" only asks the caller to look again, as this screen can't
 *   know what happened in the browser.
 * - Signing out runs once at a time. The session is read again afterwards, so
 *   that the app notices it is gone and leaves this screen.
 *
 * @param onCheckAgain - Called to ask the server again whether two-factor is
 *   still missing.
 */
export function RequiredTwoFactorNotice({ onCheckAgain }: { onCheckAgain: () => void }) {
  const { colors, radii, fonts } = useTheme();
  const { t } = useTranslation();
  const serverUrl = useServerUrl();
  const session = getAuthClient().useSession();
  const [signingOut, setSigningOut] = useState(false);

  /**
   * Signs out and has the session read again, which leaves this page. A second
   * tap meanwhile does nothing, and the button works again at the end, also after
   * a failure.
   *
   * The server's refusal comes as an answer and a lost connection as an error.
   * Both are noted and shown, because the person can do little else here.
   */
  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const result = await getAuthClient().signOut();
      if (result?.error) throw Object.assign(new Error("sign-out was refused"), { status: result.error.status });
      await session.refetch();
    } catch (error) {
      noteErrorKind("auth", "could not sign out", error);
      toastError(t("settings.mobile.index.signOutFailed"), t("chat.errors.tryAgain"));
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: colors.background }]}>
      <View
        style={[
          styles.card,
          { backgroundColor: colors.card, borderColor: colors.border, borderRadius: radii.xl },
        ]}
      >
        <Text style={[styles.title, { color: colors.foreground, fontFamily: fonts.serifSemiBold }]}>
          {t("auth.twoFactor.required.title")}
        </Text>
        <Text style={[styles.body, { color: colors.mutedForeground, fontFamily: fonts.sansRegular }]}>
          {t("auth.mobile.requiredTwoFactor.description")}
        </Text>
        <Pressable
          accessibilityRole="button"
          disabled={!serverUrl}
          onPress={() => {
            if (serverUrl) {
              Linking.openURL(`${serverUrl.replace(/\/$/, "")}/settings/account`).catch(noteLinkFailed("two-factor setup"));
            }
          }}
          style={({ pressed }) => [
            styles.cta,
            { backgroundColor: colors.primary, borderRadius: radii.md, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <Text style={[styles.ctaText, { color: colors.primaryForeground, fontFamily: fonts.sansSemiBold }]}>
            {t("auth.mobile.requiredTwoFactor.setupOnWeb")}
          </Text>
        </Pressable>
        <Pressable accessibilityRole="button" hitSlop={8} onPress={onCheckAgain}>
          <Text style={[styles.link, { color: colors.primary, fontFamily: fonts.sansMedium }]}>
            {t("auth.mobile.requiredTwoFactor.doneSetup")}
          </Text>
        </Pressable>
        <Pressable accessibilityRole="button" hitSlop={8} disabled={signingOut} onPress={signOut}>
          <Text style={[styles.link, { color: colors.mutedForeground, fontFamily: fonts.sansMedium }]}>
            {signingOut
              ? t("auth.actions.signingOut")
              : t("auth.actions.signOut")}
          </Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "center", paddingHorizontal: 16 },
  card: { padding: 24, borderWidth: StyleSheet.hairlineWidth, gap: 16 },
  title: { fontSize: 20, letterSpacing: -0.3 },
  body: { fontSize: 14, lineHeight: 20 },
  cta: { paddingVertical: 12, alignItems: "center", justifyContent: "center" },
  ctaText: { fontSize: 15 },
  link: { fontSize: 14, textAlign: "center" },
});
