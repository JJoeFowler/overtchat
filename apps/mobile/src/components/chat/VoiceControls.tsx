import { Ionicons } from "@expo/vector-icons";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Svg, { Circle } from "react-native-svg";
import { ErrorNotice } from "@/components/ErrorNotice";
import { useTheme } from "@/lib/theme";
import type { VoiceState } from "@/lib/voice/session";
import type { MobileVoiceController } from "@/lib/voice/useMobileVoice";

/**
 * How tall each of the seven bars in the orb becomes compared with the others,
 * so that a single level looks like a voice.
 */
const SPECTRUM_WEIGHTS = [0.48, 0.76, 1, 0.82, 0.58, 0.88, 0.52] as const;
/**
 * The fixed heights of the bars, from 0 to 1, while the model thinks and while
 * the call connects or reconnects, when there is no voice to show.
 */
const THINKING_HEIGHTS = [0.42, 0.78, 0.55, 0.92, 0.48, 0.84, 0.38] as const;

/**
 * The card of a running call: the orb, what the call is doing, and the buttons
 * for muting, interrupting and trying again.
 *
 * It has no state of its own. Everything comes from `voice`, and every button
 * hands its press back to it. The End button isn't here but in the message box.
 *
 * **What it says.** The first line is the error if there is one, otherwise the
 * state in words. The second line says what to do: end and try again after an
 * error, wait while the call reconnects, press Retry once it has given up, or
 * simply speak. While the call has no connection, that text may take three
 * lines, because it explains more. A text on its way to the server is shown
 * above everything, and a warning below, which can be dismissed. Screen readers
 * read out the state and the text on its way when they change.
 *
 * **What it offers.** Muting needs a working connection, so its button is
 * dimmed without one. The button that stops the assistant is only there while
 * the assistant thinks or speaks. Retry is only there once the call has stopped
 * trying; before that, the app is doing it already.
 *
 * @param voice - the state and controls of the call.
 * @param modelLabel - the name of the model, for the second line. Left out, the
 *   text is written without it.
 */
export function VoiceControls({
  voice,
  modelLabel,
}: {
  voice: Pick<
    MobileVoiceController,
    | "status"
    | "muted"
    | "error"
    | "warning"
    | "inputLevel"
    | "outputLevel"
    | "pendingText"
    | "toggleMute"
    | "interrupt"
    | "dismissWarning"
    | "retry"
  >;
  modelLabel?: string;
}) {
  const { colors, radii, fonts } = useTheme();
  const { t } = useTranslation();
  const offline =
    voice.status === "reconnecting" || voice.status === "disconnected";
  // Whether speaking works now. "listening" and the three states of a
  // conversation are what is left.
  const connected =
    voice.status !== "connecting" &&
    !offline &&
    voice.status !== "ending" &&
    voice.status !== "idle" &&
    voice.status !== "closed" &&
    !voice.error;
  const canInterrupt =
    connected &&
    (voice.status === "assistant-speaking" || voice.status === "thinking");
  const statusLabel =
    voice.status === "connecting"
      ? t("chat.voice.status.connecting")
      : voice.status === "reconnecting"
        ? t("chat.voice.status.reconnecting")
        : voice.status === "disconnected"
          ? t("chat.voice.status.disconnected")
      : voice.status === "user-speaking"
        ? t("chat.voice.status.userSpeaking")
        : voice.status === "thinking"
          ? t("chat.voice.status.thinking")
          : voice.status === "assistant-speaking"
            ? t("chat.voice.status.assistantSpeaking")
            : voice.status === "ending"
              ? t("chat.mobile.voice.ending")
              : voice.status === "closed" || voice.status === "idle"
                ? t("chat.voice.status.closed")
                : t("chat.voice.status.listening");
  const subtitle = voice.error
    ? t("chat.voice.endAndRetry")
    : voice.status === "reconnecting"
      ? t("chat.voice.reconnectingHint")
      : voice.status === "disconnected"
        ? t("chat.voice.disconnectedHint")
    : modelLabel
      ? voice.muted
        ? t("chat.voice.subtitleMuted", { model: modelLabel })
        : t("chat.voice.subtitleActive", { model: modelLabel })
      : voice.muted
        ? t("chat.mobile.voice.subtitleMutedNoModel")
        : t("chat.mobile.voice.subtitleActiveNoModel");

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          borderRadius: radii.xxl,
        },
      ]}
    >
      {voice.pendingText ? (
        <View
          accessibilityLiveRegion="polite"
          style={[styles.submissionRow, { borderBottomColor: colors.border }]}
        >
          <Text
            numberOfLines={2}
            ellipsizeMode="tail"
            style={[
              styles.submissionText,
              { color: colors.foreground, fontFamily: fonts.sansRegular },
            ]}
          >
            {voice.pendingText}
          </Text>
          <Text
            style={[
              styles.submissionStatus,
              { color: colors.mutedForeground, fontFamily: fonts.sansRegular },
            ]}
          >
            {t("common.states.sending")}
          </Text>
        </View>
      ) : null}

      <View style={styles.mainRow}>
        <VoiceOrb
          status={voice.status}
          inputLevel={voice.inputLevel}
          outputLevel={voice.outputLevel}
          muted={voice.muted}
          error={Boolean(voice.error)}
        />

        <View style={styles.copy}>
          <Text
            accessibilityLiveRegion="polite"
            style={[
              styles.statusText,
              { color: colors.foreground, fontFamily: fonts.sansMedium },
            ]}
          >
            {voice.error ?? statusLabel}
          </Text>
          <Text
            numberOfLines={offline ? 3 : 1}
            ellipsizeMode="tail"
            style={[
              styles.subtitleText,
              { color: colors.mutedForeground, fontFamily: fonts.sansRegular },
            ]}
          >
            {subtitle}
          </Text>
          {voice.warning ? (
            <View style={styles.warningWrap}>
              <ErrorNotice
                message={voice.warning}
                onDismiss={voice.dismissWarning}
              />
            </View>
          ) : null}
        </View>

        <View style={styles.actions}>
          {voice.status === "disconnected" ? (
            <Pressable
              accessibilityRole="button"
              onPress={voice.retry}
              style={({ pressed }) => [
                styles.retry,
                {
                  backgroundColor: colors.primary,
                  borderRadius: radii.pill,
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <Text
                style={{
                  color: colors.primaryForeground,
                  fontFamily: fonts.sansMedium,
                  fontSize: 14,
                }}
              >
                {t("common.actions.retry")}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              voice.muted ? t("chat.voice.unmuteMicrophone") : t("chat.voice.muteMicrophone")
            }
            accessibilityState={{ disabled: !connected }}
            disabled={!connected}
            onPress={voice.toggleMute}
            style={({ pressed }) => [
              styles.actionHitTarget,
              { opacity: !connected ? 0.4 : pressed ? 0.75 : 1 },
            ]}
          >
            <View
              style={[
                styles.actionSurface,
                {
                  backgroundColor: voice.muted
                    ? colors.secondary
                    : "transparent",
                  borderRadius: radii.pill,
                },
              ]}
            >
              <Ionicons
                name={voice.muted ? "mic-off-outline" : "mic-outline"}
                size={20}
                color={colors.foreground}
              />
            </View>
          </Pressable>

          {canInterrupt ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("chat.voice.stopAssistant")}
              onPress={voice.interrupt}
              style={({ pressed }) => [
                styles.actionHitTarget,
                { opacity: pressed ? 0.75 : 1 },
              ]}
            >
              <View
                style={[
                  styles.actionSurface,
                  {
                    backgroundColor: colors.secondary,
                    borderRadius: radii.pill,
                  },
                ]}
              >
                <Ionicons
                  name="stop"
                  size={14}
                  color={colors.secondaryForeground}
                />
              </View>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}

/**
 * The moving sign of a call. It shows at a glance whether somebody is heard,
 * the model thinks, or nothing is going on.
 *
 * It moves in three ways. The ring turns slowly, and faster while the call
 * connects, reconnects or waits for the model. The inner ring breathes. Both
 * stop when the call is ending or over, has failed or has given up, so that a
 * still orb means that the call isn't running. They also stop when the phone is
 * set to reduce motion, and then a still orb says nothing. The size, the
 * brightness and the bars follow a level: the assistant's while it speaks,
 * otherwise the person's. While muted, the person's own level counts as 0.
 * While the call says that somebody speaks, the level is at least 0.08, so that
 * a soft voice is seen too.
 *
 * The color is the theme's, red after an error, and amber while the model
 * thinks.
 *
 * Only the setting for reduced motion is state here. The two animations are
 * kept in refs, so that a new level, which comes many times a second, doesn't
 * start them again. They begin anew only when they have to stop or change their
 * speed. For screen readers the orb is hidden, since the text beside it says
 * the same.
 *
 * @param status - the state of the call.
 * @param inputLevel - how loud the person is, from 0 to 1.
 * @param outputLevel - how loud the assistant is, from 0 to 1.
 * @param muted - whether the microphone is off.
 * @param error - whether the call has failed.
 */
function VoiceOrb({
  status,
  inputLevel,
  outputLevel,
  muted,
  error,
}: {
  status: VoiceState["status"];
  inputLevel: number;
  outputLevel: number;
  muted: boolean;
  error: boolean;
}) {
  const { colors, scheme } = useTheme();
  const [reduceMotion, setReduceMotion] = useState(false);
  const spinAnim = useRef(new Animated.Value(0)).current;
  const breatheAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!AccessibilityInfo?.isReduceMotionEnabled) return;
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReduceMotion(Boolean(enabled));
      })
      .catch(() => {});
    const subscription = AccessibilityInfo.addEventListener?.(
      "reduceMotionChanged",
      (enabled) => setReduceMotion(Boolean(enabled)),
    );
    return () => {
      active = false;
      subscription?.remove();
    };
  }, []);

  // Nothing goes on by itself in these states, so nothing moves.
  const halted =
    reduceMotion ||
    error ||
    status === "ending" ||
    status === "closed" ||
    status === "disconnected" ||
    status === "idle";
  // The app or the model is busy, and there is no voice to show.
  const pulseMode =
    !error &&
    (status === "thinking" ||
      status === "connecting" ||
      status === "reconnecting");

  useEffect(() => {
    spinAnim.stopAnimation();
    spinAnim.setValue(0);
    if (halted) return;
    const loop = Animated.loop(
      Animated.timing(spinAnim, {
        toValue: 1,
        duration: pulseMode ? 2400 : 10000,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [halted, pulseMode, spinAnim]);

  useEffect(() => {
    breatheAnim.stopAnimation();
    breatheAnim.setValue(0);
    if (halted) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breatheAnim, {
          toValue: 1,
          duration: 1400,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(breatheAnim, {
          toValue: 0,
          duration: 1400,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [breatheAnim, halted]);

  const measuredLevel =
    status === "assistant-speaking"
      ? Math.min(1, Math.max(0, outputLevel))
      : muted
        ? 0
        // Both native engines already normalize microphone levels to 0–1.
        : Math.min(1, Math.max(0, inputLevel));
  // While the call says that somebody speaks, a soft voice must still be seen,
  // so the level is at least 0.08 then.
  const level = Math.max(
    measuredLevel,
    status === "user-speaking" || status === "assistant-speaking" ? 0.08 : 0,
  );
  const voiceColor = error
    ? colors.destructive
    : status === "thinking"
      ? scheme === "dark"
        ? "#fbbf24"
        : "#d97706"
      : colors.primary;
  const coreForeground =
    error || status === "thinking" ? "#ffffff" : colors.primaryForeground;

  const rotation = spinAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  });
  const innerScale = breatheAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1 + level * 0.05, 1.045 + level * 0.07],
  });

  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[styles.orb, { opacity: muted ? 0.72 : 1 }]}
    >
      <View
        style={[
          styles.orbAmbient,
          {
            backgroundColor: voiceColor,
            opacity: (muted ? 0.08 : 0.14) + level * 0.22,
            transform: [{ scale: 1 + level * 0.12 }],
          },
        ]}
      />
      <Animated.View
        style={[
          styles.orbOrbit,
          { transform: [{ rotate: halted ? "0deg" : rotation }] },
        ]}
      >
        <Svg width={72} height={72} viewBox="0 0 72 72">
          <Circle
            cx={36}
            cy={36}
            r={33}
            stroke={voiceColor}
            strokeWidth={1.5}
            strokeOpacity={muted ? 0.28 : 0.62}
            strokeDasharray="46 34 26 98"
            strokeLinecap="round"
            fill="none"
          />
        </Svg>
        <View
          style={[
            styles.orbSatellite,
            {
              backgroundColor: voiceColor,
              opacity: muted ? 0.45 : 0.9,
            },
          ]}
        />
      </Animated.View>
      <View
        style={[
          styles.orbRingOuter,
          {
            borderColor: voiceColor,
            opacity: (muted ? 0.16 : 0.24) + level * 0.46,
            transform: [{ scale: 1 + level * 0.12 }],
          },
        ]}
      />
      <Animated.View
        style={[
          styles.orbRingInner,
          {
            borderColor: voiceColor,
            opacity: (muted ? 0.26 : 0.4) + level * 0.4,
            transform: [{ scale: halted ? 1 : innerScale }],
          },
        ]}
      />
      <View
        style={[
          styles.orbCore,
          {
            backgroundColor: voiceColor,
            borderColor: colors.border,
            transform: [{ scale: 1 + level * 0.08 }],
          },
        ]}
      >
        <View style={styles.orbSurfaceHighlight} />
        <View style={styles.orbSpectrum}>
          {SPECTRUM_WEIGHTS.map((weight, index) => {
            const barLevel = pulseMode
              ? THINKING_HEIGHTS[index]
              : Math.max(0.08, level) * weight;
            return (
              <View
                key={index}
                style={[
                  styles.orbBar,
                  {
                    height: 3 + barLevel * 17,
                    backgroundColor: coreForeground,
                    opacity: pulseMode ? 0.78 : 0.9,
                  },
                ]}
              />
            );
          })}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  submissionRow: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 8,
    gap: 2,
  },
  submissionText: {
    fontSize: 14,
    lineHeight: 20,
  },
  submissionStatus: {
    fontSize: 12,
    lineHeight: 16,
  },
  retry: {
    minHeight: 40,
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  mainRow: {
    minHeight: 96,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  copy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  statusText: {
    fontSize: 14,
    lineHeight: 20,
  },
  subtitleText: {
    fontSize: 12,
    lineHeight: 16,
  },
  warningWrap: {
    marginTop: 6,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  actionHitTarget: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  actionSurface: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  orb: {
    width: 76,
    height: 76,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  orbAmbient: {
    position: "absolute",
    width: 68,
    height: 68,
    borderRadius: 999,
  },
  orbOrbit: {
    position: "absolute",
    width: 72,
    height: 72,
    alignItems: "center",
    justifyContent: "center",
  },
  orbSatellite: {
    position: "absolute",
    top: 1,
    width: 4.5,
    height: 4.5,
    borderRadius: 999,
  },
  orbRingOuter: {
    position: "absolute",
    width: 62,
    height: 62,
    borderRadius: 999,
    borderWidth: 1,
  },
  orbRingInner: {
    position: "absolute",
    width: 52,
    height: 52,
    borderRadius: 999,
    borderWidth: 1,
  },
  orbCore: {
    width: 42,
    height: 42,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  orbSurfaceHighlight: {
    position: "absolute",
    top: -6,
    left: -6,
    width: 24,
    height: 24,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.18)",
  },
  orbSpectrum: {
    height: 22,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  orbBar: {
    width: 2,
    minHeight: 4,
    maxHeight: 20,
    borderRadius: 999,
  },
});
