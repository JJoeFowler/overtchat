/**
 * The slider for how hard the model thinks. The message box of a chat and the
 * screen of a call both offer the same levels, and this is the control the chat
 * uses.
 */

import type { ChatReasoningLevel, ModelReasoningLevel } from "@overtchat/shared";
import * as Haptics from "expo-haptics";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { type GestureResponderEvent, StyleSheet, Text, View } from "react-native";
import { effortLabel } from "@/lib/chat/effort";
import { useTheme } from "@/lib/theme";

/**
 * How hard the model thinks: a track with one stop for each level it offers.
 *
 * The track is divided into equal parts, one for each level, and the part under
 * the finger is chosen, while tapping and while sliding. It is made from plain
 * views, since the levels have names and not numbers. The line is colored up to
 * the chosen stop.
 *
 * For a screen reader it is one adjustable control that says the level's name
 * and moves one stop at a time.
 *
 * `width` is a ref: the track's width is needed only when it is touched, and
 * measuring it shouldn't draw anything.
 *
 * @param levels - The levels the model offers, from the least thinking to the
 *   most. It must not be empty.
 * @param level - The level chosen now. One that isn't among `levels` is drawn
 *   as the first.
 * @param onChange - Called with the new level, only when it differs from the
 *   one shown.
 */
export function EffortSlider({
  levels,
  level,
  onChange,
}: {
  levels: ModelReasoningLevel[];
  level: ChatReasoningLevel;
  onChange: (level: ModelReasoningLevel) => void;
}) {
  const { colors, fonts } = useTheme();
  const { t } = useTranslation();
  const width = useRef(0);
  const chosen = Math.max(0, levels.indexOf(level as ModelReasoningLevel));

  /**
   * Chooses the stop with this number. A number past either end becomes the
   * last stop there, as a finger can slide off the track and a screen reader
   * can go on asking for more. The level already shown is skipped: a sliding
   * finger reports many times on the same stop, and each would otherwise tap
   * the phone's motor and save the setting again.
   *
   * @param index - The stop's number, from 0 for the first level.
   */
  function choose(index: number) {
    const next = levels[Math.min(Math.max(index, 0), levels.length - 1)];
    if (!next || next === levels[chosen]) return;
    Haptics.selectionAsync().catch(() => {});
    onChange(next);
  }

  /**
   * Chooses the stop under the finger. The place on the track, from 0 to its
   * width, is turned into the number of the equal part it lies in. Before the
   * track has been measured there is nothing to compare with, and the touch is
   * ignored.
   *
   * @param event - A touch or a movement. Its place is counted from the track's
   *   left edge.
   */
  function follow(event: GestureResponderEvent) {
    if (!width.current) return;
    choose(Math.floor((event.nativeEvent.locationX / width.current) * levels.length));
  }

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={t("chat.effort.label")}
      accessibilityValue={{ text: effortLabel(levels[chosen]!, t) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) =>
        choose(chosen + (event.nativeEvent.actionName === "increment" ? 1 : -1))
      }
      onLayout={(event) => {
        width.current = event.nativeEvent.layout.width;
      }}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={follow}
      onResponderMove={follow}
      style={styles.track}
    >
      {levels.map((stop, index) => {
        const selected = index === chosen;
        return (
          // Only the track itself is touched, so a place on it is never measured
          // from one of its stops.
          <View key={stop} pointerEvents="none" style={styles.stop}>
            <View style={styles.rail}>
              <View
                style={[
                  styles.line,
                  { backgroundColor: index === 0 ? "transparent" : index <= chosen ? colors.primary : colors.border },
                ]}
              />
              <View
                style={[
                  styles.line,
                  {
                    backgroundColor:
                      index === levels.length - 1 ? "transparent" : index < chosen ? colors.primary : colors.border,
                  },
                ]}
              />
              <View
                style={[
                  styles.dot,
                  selected && styles.dotChosen,
                  { backgroundColor: index <= chosen ? colors.primary : colors.mutedForeground },
                ]}
              />
            </View>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[
                styles.label,
                {
                  color: selected ? colors.foreground : colors.mutedForeground,
                  fontFamily: selected ? fonts.sansSemiBold : fonts.sansRegular,
                },
              ]}
            >
              {effortLabel(stop, t)}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: "row", paddingVertical: 8 },
  stop: { flex: 1, alignItems: "center", gap: 4 },
  rail: { flexDirection: "row", alignItems: "center", alignSelf: "stretch", height: 22 },
  line: { flex: 1, height: 3 },
  dot: { position: "absolute", left: "50%", marginLeft: -5, width: 10, height: 10, borderRadius: 5 },
  dotChosen: { marginLeft: -10, width: 20, height: 20, borderRadius: 10 },
  label: { fontSize: 12, paddingHorizontal: 2 },
});
