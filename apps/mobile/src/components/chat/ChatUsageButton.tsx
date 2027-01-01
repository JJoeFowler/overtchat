import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import {
  formatCents,
  formatCentsChange,
} from "@overtchat/shared/turn-costs";
import { formatCountdown, formatTimer } from "@overtchat/shared/chat-times";
import { combinePricedUsage, formatNanoUsd } from "@overtchat/shared/usage";
import { ContextRing, useContextTone, useWarningTone } from "@/components/ui/ContextRing";
import type { ChatUsageSummary } from "@/lib/chat/useChatUsageSummary";
import { useTheme } from "@/lib/theme";
import { useNow } from "@/lib/useNow";

/**
 * Header chip that opens the usage sheet: the context ring, or a cost glyph
 * when there is no context reading. The chat's cost is beside it, or the ring's
 * percentage when no cost is known, to leave room for a project's name. The
 * turn is below it. Next to them is what a turn costs on average, with the
 * change over the last ten turns below it, and then the average length of the
 * person's messages, with that of the replies below it. Calls add how long each
 * side spoke, after a slash. Under the ring is how long the cache still lasts.
 * `compact` leaves the last two columns to the sheet to make room for a
 * project's or a task's name, and shows an arrow once the average or its rise
 * is over its limit. Otherwise the number over its limit has the warning's
 * color.
 *
 * The cost is that of the replies and the pictures together. A "+" after it
 * means that some of them have no known price, so the true sum is higher. The
 * cost itself always stays grey: the ring's warning color is about the context,
 * and a colored price would look like a warning about money.
 *
 * A screen reader gets one sentence with the turn, the context, the cost, a
 * warning when a limit is passed, the speaking times and the cache, also when
 * `compact` hides some of them from the eye. The averages and their change
 * aren't in it; the sheet has them. A large font is allowed to grow the chip by
 * 30 percent at most, or it would push the header's other buttons away.
 *
 * @param usage - The numbers of the open chat. What is missing in it isn't
 *   drawn.
 * @param compact - Whether the header also shows a name.
 * @param onPress - Opens the sheet with all the details.
 */
export function ChatUsageButton({
  usage,
  compact = false,
  onPress,
}: {
  usage: ChatUsageSummary;
  compact?: boolean;
  onPress: () => void;
}) {
  const { colors, fonts } = useTheme();
  const tone = useContextTone(usage.context);
  const warning = useWarningTone();
  const narrow = useWindowDimensions().width < NARROW_SCREEN;
  const { t } = useTranslation();
  const now = useNow(COUNTDOWN_TICK_MS);
  const cost = combinePricedUsage([usage.session, usage.images]);
  const details = [
    usage.context
      ? usage.context.percentage === undefined
        ? t("chat.usage.contextLimitUnknown")
        : t("chat.usage.contextPercentUsed", { percentage: usage.context.percentage })
      : undefined,
    cost
      ? cost.partial
        ? t("chat.usage.knownSessionCost", { cost: formatNanoUsd(cost.totalCostNanoUsd) })
        : t("chat.usage.sessionCost", { cost: formatNanoUsd(cost.totalCostNanoUsd) })
      : undefined,
  ].filter((detail): detail is string => Boolean(detail));
  const { turns, overLimit } = usage;
  const over = !!overLimit && (overLimit.average || overLimit.rise);
  const usageLabel =
    details.length >= 2
      ? t("chat.usage.triggerBoth", { first: details[0], second: details[1] })
      : details.length === 1
        ? t("chat.usage.triggerSingle", { first: details[0] })
        : t("chat.usage.title");
  const turnLabel = turns
    ? t("chat.usage.turnNumber", { count: turns.turns })
    : undefined;
  const accessibilityLabel = [
    turnLabel,
    usageLabel,
    over ? t("chat.usage.overLimit") : undefined,
    usage.speaking &&
      `${t("chat.usage.speakingShort")}: ${formatTimer(usage.speaking.userMs)} / ${formatTimer(usage.speaking.assistantMs)}`,
    usage.cache &&
      `${t("chat.usage.cacheLeft")} ${formatCountdown(usage.cache.endsAt - now)}`,
  ]
    .filter(Boolean)
    .join(". ");
  let value: string | undefined;
  if (cost) value = `${formatNanoUsd(cost.totalCostNanoUsd)}${cost.partial ? "+" : ""}`;
  else if (usage.context?.percentage !== undefined) value = `${usage.context.percentage}%`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => [
        styles.button,
        narrow && styles.tight,
        { backgroundColor: colors.muted, opacity: pressed ? 0.7 : 1 },
      ]}
    >
      <View style={styles.ring}>
        {usage.context ? (
          <ContextRing values={usage.context} size={usage.cache ? 15 : 18} />
        ) : (
          <Ionicons
            name="cash-outline"
            size={usage.cache ? 15 : 18}
            color={colors.mutedForeground}
          />
        )}
        {usage.cache ? <Countdown endsAt={usage.cache.endsAt} /> : null}
      </View>
      <View>
        {value ? (
          <Text
            maxFontSizeMultiplier={1.3}
            style={[
              styles.value,
              // The ring's warning color is about the context, not the cost.
              { color: cost ? colors.mutedForeground : tone, fontFamily: fonts.sansMedium },
            ]}
          >
            {value}
          </Text>
        ) : null}
        {turnLabel ? (
          <Text
            maxFontSizeMultiplier={1.3}
            style={[
              value ? styles.turn : styles.value,
              { color: colors.mutedForeground, fontFamily: fonts.sansRegular },
            ]}
          >
            {turnLabel}
          </Text>
        ) : null}
      </View>
      {turns?.averageNanoUsd !== undefined && !compact ? (
        <View>
          <Text
            maxFontSizeMultiplier={1.3}
            style={[
              styles.turn,
              {
                color: overLimit?.average ? warning : colors.mutedForeground,
                fontFamily: fonts.sansRegular,
              },
            ]}
          >
            {t("chat.usage.averageShort", {
              cost: formatCents(turns.averageNanoUsd),
            })}
          </Text>
          {turns.riseNanoUsd !== undefined ? (
            <View style={styles.words}>
              <Ionicons
                name="trending-up"
                size={11}
                color={overLimit?.rise ? warning : colors.mutedForeground}
              />
              <Text
                maxFontSizeMultiplier={1.3}
                style={[
                  styles.turn,
                  {
                    color: overLimit?.rise ? warning : colors.mutedForeground,
                    fontFamily: fonts.sansRegular,
                  },
                ]}
              >
                {formatCentsChange(turns.riseNanoUsd)}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
      {(turns?.words || usage.speaking) && !compact ? (
        <View>
          <SideValue
            icon="person-outline"
            words={turns?.words?.user}
            spokenMs={usage.speaking?.userMs}
          />
          <SideValue
            icon="hardware-chip-outline"
            words={turns?.words?.assistant}
            spokenMs={usage.speaking?.assistantMs}
          />
        </View>
      ) : null}
      {over && compact ? <Ionicons name="trending-up" size={18} color={warning} /> : null}
    </Pressable>
  );
}

/**
 * How long the provider's cache of this chat still lasts. A message sent before
 * it ends costs less, which is why it is worth a place in the header. It asks
 * for the time itself, so that a tick changes this text alone.
 *
 * @param endsAt - When the cache ends, in milliseconds on the phone's own
 *   clock.
 */
function Countdown({ endsAt }: { endsAt: number }) {
  const { colors, fonts } = useTheme();
  const now = useNow(COUNTDOWN_TICK_MS);
  return (
    <Text
      maxFontSizeMultiplier={1.3}
      style={[
        styles.turn,
        { color: colors.mutedForeground, fontFamily: fonts.sansRegular },
      ]}
    >
      {formatCountdown(endsAt - now)}
    </Text>
  );
}

/**
 * One side of the chat: its symbol, its words, and how long it spoke. The two
 * are joined by a slash, and one that isn't known is left out. If neither is
 * known, nothing is drawn, not even the symbol.
 *
 * @param icon - The person, or the chip that stands for the model.
 * @param words - The average length of this side's latest messages, in words.
 * @param spokenMs - How long it spoke in calls, in milliseconds.
 */
function SideValue({
  icon,
  words,
  spokenMs,
}: {
  icon: "person-outline" | "hardware-chip-outline";
  words: number | undefined;
  spokenMs: number | undefined;
}) {
  const { colors, fonts } = useTheme();
  const value = [
    words,
    spokenMs === undefined ? undefined : formatTimer(spokenMs),
  ]
    .filter((part) => part !== undefined)
    .join(" / ");
  if (!value) return null;
  return (
    <View style={styles.words}>
      <Ionicons name={icon} size={11} color={colors.mutedForeground} />
      <Text
        maxFontSizeMultiplier={1.3}
        style={[
          styles.turn,
          { color: colors.mutedForeground, fontFamily: fonts.sansRegular },
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

/**
 * How often the countdown is drawn, in milliseconds. The header shows whole
 * minutes only, so a few seconds of delay can't be seen. The sheet counts every
 * second.
 */
const COUNTDOWN_TICK_MS = 5_000;

/**
 * The width in points below which the columns stand closer together. Below it,
 * all the columns only fit beside the header's buttons that way.
 */
const NARROW_SCREEN = 400;

const styles = StyleSheet.create({
  ring: { alignItems: "center" },
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 32,
    marginHorizontal: 8,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
  },
  tight: { gap: 4, marginHorizontal: 2, paddingHorizontal: 8 },
  value: { fontSize: 13, fontVariant: ["tabular-nums"] },
  words: { flexDirection: "row", alignItems: "center", gap: 3 },
  turn: { fontSize: 11, lineHeight: 13, fontVariant: ["tabular-nums"] },
});
