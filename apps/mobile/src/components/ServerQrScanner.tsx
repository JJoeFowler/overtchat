import { useTranslation } from "react-i18next";
import { i18n } from "@overtchat/shared/i18n";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useEffect, useRef, useState } from "react";
import {
  AppState,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  isLocalOnlyServer,
  parseMobileServerUrl,
} from "@overtchat/shared/mobile-connection";
import { noteError } from "@overtchat/shared/diagnostics";
import { useTheme } from "@/lib/theme";

/**
 * A full-screen camera that reads the server's address from a QR code, for
 * people who would otherwise have to type it.
 *
 * How it works:
 *
 * 1. It asks for the camera only when the person taps the button. Where the
 *    phone no longer allows the question, the button opens the system's
 *    settings instead.
 * 2. When the app comes back to the front, the permission is read again, since
 *    it may just have been changed in those settings. While the app is in the
 *    background the camera is off.
 * 3. The camera reports the same code many times a second. `consumed` lets only
 *    the first one through until "Try again" is tapped. It is a ref because the
 *    next report can come before React has drawn anything.
 * 4. A code that isn't a server's address, or one that only works on the
 *    server's own computer, is explained instead of used.
 *
 * An error takes the camera's place until the person tries again. A failure to
 * read or ask for the permission is also noted, one to start the camera is only
 * shown.
 *
 * @param onScan - Gets the address of the server, already cleaned up. Called at
 *   most once for each try.
 * @param onClose - Called for the cancel button and for Android's back button.
 */
export function ServerQrScanner({
  onScan,
  onClose,
}: {
  onScan: (url: string) => void;
  onClose: () => void;
}) {
  const { colors, fonts, radii } = useTheme();
  const { t } = useTranslation();
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(AppState.currentState === "active");
  const consumed = useRef(false);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setActive(state === "active");
      if (state === "active") {
        void getPermission().catch((cause) => {
          noteError("server", "could not check the camera permission", cause);
          setError(i18n.t("app.mobile.qrScanner.errors.checkPermission"));
        });
      }
    });
    return () => subscription.remove();
  }, [getPermission]);

  const textStyle = { color: colors.foreground, fontFamily: fonts.sansRegular };
  const buttonStyle = {
    padding: 14,
    borderRadius: radii.md,
    backgroundColor: colors.secondary,
    alignItems: "center" as const,
  };

  function scan(data: string) {
    if (consumed.current) return;
    consumed.current = true;
    const server = parseMobileServerUrl(data);
    if (!server) {
      setError(t("app.mobile.qrScanner.errors.notServerAddress"));
    } else if (isLocalOnlyServer(server)) {
      setError(t("app.mobile.qrScanner.errors.localOnly"));
    } else {
      onScan(server);
    }
  }

  return (
    <Modal animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
        <View style={{ flex: 1, padding: 24, gap: 20 }}>
          <Text
            accessibilityRole="header"
            style={[
              textStyle,
              { fontFamily: fonts.serifSemiBold, fontSize: 24 },
            ]}
          >
            {t("app.mobile.qrScanner.title")}
          </Text>
          <Text style={[textStyle, { color: colors.mutedForeground }]}>
            {t("app.mobile.qrScanner.instructions")}
          </Text>
          <View
            style={{
              flex: 1,
              minHeight: 180,
              borderRadius: radii.xl,
              overflow: "hidden",
              backgroundColor: colors.muted,
              justifyContent: "center",
            }}
          >
            {permission?.granted && active && !error ? (
              <CameraView
                style={StyleSheet.absoluteFill}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                onBarcodeScanned={({ data }) => scan(data)}
                onMountError={() =>
                  setError(t("app.mobile.qrScanner.errors.cameraMount"))
                }
              />
            ) : (
              <View style={{ padding: 24, gap: 20 }}>
                <Text accessibilityLiveRegion="polite" style={textStyle}>
                  {error ??
                    (permission
                      ? t("app.mobile.qrScanner.permissionPrompt")
                      : t("app.mobile.qrScanner.checkingPermission"))}
                </Text>
                {error ? (
                  <Pressable
                    accessibilityRole="button"
                    style={buttonStyle}
                    onPress={() => {
                      consumed.current = false;
                      setError(null);
                    }}
                  >
                    <Text style={textStyle}>{t("common.actions.tryAgain")}</Text>
                  </Pressable>
                ) : permission && !permission.granted ? (
                  <Pressable
                    accessibilityRole="button"
                    style={buttonStyle}
                    onPress={() => {
                      void (
                        permission.canAskAgain
                          ? requestPermission()
                          : Linking.openSettings()
                      ).catch((cause) => {
                        noteError("server", "could not ask for the camera", cause);
                        setError(
                          t("app.mobile.qrScanner.errors.openPermissions"),
                        );
                      });
                    }}
                  >
                    <Text style={textStyle}>
                      {permission.canAskAgain
                        ? t("app.mobile.qrScanner.allowCamera")
                        : t("app.mobile.qrScanner.openSettings")}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            )}
          </View>
          <Text
            style={[textStyle, { color: colors.mutedForeground, fontSize: 13 }]}
          >
            {t("app.mobile.qrScanner.footer")}
          </Text>
          <Pressable
            accessibilityRole="button"
            style={buttonStyle}
            onPress={onClose}
          >
            <Text style={textStyle}>{t("common.actions.cancel")}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}
