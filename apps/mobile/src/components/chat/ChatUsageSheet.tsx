import {
  BottomSheetBackdrop,
  type BottomSheetBackdropProps,
  BottomSheetModal,
  BottomSheetScrollView,
} from "@gorhom/bottom-sheet";
import { SheetBackdrop, SheetHandle } from "@/components/ui/SheetChrome";
import { forwardRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ContextMeterValues } from "@overtchat/shared/context-meter";
import {
  formatCents,
  formatCentsChange,
  type TurnCosts,
} from "@overtchat/shared/turn-costs";
import {
  formatMinutes,
  formatTimer,
  type CacheOnDevice,
  type SpeakingTimes,
} from "@overtchat/shared/chat-times";
import { formatNanoUsd, type UsageTotals } from "@overtchat/shared/usage";
import { useFormatLocale } from "@/components/I18nProvider";
import {
  ContextRing,
  useContextTone,
  useWarningTone,
} from "@/components/ui/ContextRing";
import type { ChatUsageSummary } from "@/lib/chat/useChatUsageSummary";
import { useTheme } from "@/lib/theme";
import { useNow } from "@/lib/useNow";

export type ChatUsageSheetRef = BottomSheetModal;

function formatInteger(value: number, locale: string): string {
  return Math.round(value).toLocaleString(locale);
}

/**
 * One line of the sheet, a label on the left and its value on the right. The
 * value can be selected, so that a number can be copied.
 *
 * @param value - The value, already written the way the person's language does.
 * @param warning - Whether the value is over a limit the person has set, which
 *   gives it the warning's color.
 */
function DetailRow({
  label,
  value,
  warning = false,
}: {
  label: string;
  value: string;
  warning?: boolean;
}) {
  const { colors, fonts } = useTheme();
  const tone = useWarningTone();
  return (
    <View style={styles.row}>
      <Text
        style={[
          styles.rowLabel,
          { color: colors.mutedForeground, fontFamily: fonts.sansRegular },
        ]}
      >
        {label}
      </Text>
      <Text
        selectable
        style={[
          styles.rowValue,
          {
            color: warning ? tone : colors.popoverForeground,
            fontFamily: fonts.mono,
          },
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

function ContextSection({ values }: { values: ContextMeterValues }) {
  const { colors, fonts } = useTheme();
  const { t } = useTranslation();
  const locale = useFormatLocale();
  const tone = useContextTone(values);
  const known = values.percentage !== undefined;
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <ContextRing values={values} size={40} />
        <View style={styles.sectionCopy}>
          <Text
            accessibilityRole="header"
            style={[
              styles.sectionTitle,
              {
                color: known ? tone : colors.popoverForeground,
                fontFamily: fonts.sansSemiBold,
              },
            ]}
          >
            {known ? t("chat.usage.percentUsed", { percentage: values.percentage }) : t("chat.usage.limitUnknown")}
          </Text>
          <Text
            style={[
              styles.sectionSummary,
              { color: colors.mutedForeground, fontFamily: fonts.sansRegular },
            ]}
          >
            {known
              ? t("chat.mobile.usage.measuredAtLastResponse")
              : t("chat.mobile.usage.noContextWindowReported")}
          </Text>
        </View>
      </View>
      <DetailRow
        label={t("chat.mobile.usage.used")}
        value={t("chat.usage.tokensCount", { count: formatInteger(values.usedTokens, locale) })}
      />
      {values.remainingTokens !== undefined && (
        <DetailRow
          label={t("chat.mobile.usage.remaining")}
          value={t("chat.usage.tokensCount", { count: formatInteger(values.remainingTokens, locale) })}
        />
      )}
      {values.contextWindow !== undefined && (
        <DetailRow
          label={t("chat.mobile.usage.contextWindow")}
          value={t("chat.usage.tokensCount", { count: formatInteger(values.contextWindow, locale) })}
        />
      )}
    </View>
  );
}

/**
 * What a turn costs and how long the messages are. A turn is one message of the
 * person and everything that answers it.
 *
 * The average and its rise appear only when at least one turn has a price. The
 * rise compares the median cost of the last ten priced turns with that of the
 * ten before, so a chat with fewer than twenty of them says that it isn't known
 * yet instead of leaving the line out: the person can see that it will come. A
 * number over its limit has the warning's color, and a sentence at the end says
 * what the color means.
 *
 * @param costs - The numbers of the chat. Costs are in billionths of a dollar,
 *   words are the average of the last five messages on each side.
 * @param overLimit - Which of the two limits is passed; missing when none is
 *   set.
 * @param divider - Whether a section stands above, to be parted by a line.
 */
function TurnsSection({
  costs,
  overLimit,
  divider,
}: {
  costs: TurnCosts;
  overLimit: ChatUsageSummary["overLimit"];
  divider: boolean;
}) {
  const { colors, fonts } = useTheme();
  const { t } = useTranslation();
  const locale = useFormatLocale();
  const tone = useWarningTone();
  return (
    <View
      style={[
        styles.section,
        divider && [styles.divider, { borderColor: colors.border }],
      ]}
    >
      <View style={styles.sectionHeader}>
        <Text
          accessibilityRole="header"
          style={[
            styles.sectionTitle,
            styles.sectionCopy,
            { color: colors.popoverForeground, fontFamily: fonts.sansSemiBold },
          ]}
        >
          {t("chat.usage.turns")}
        </Text>
        <Text
          selectable
          style={[
            styles.costValue,
            { color: colors.popoverForeground, fontFamily: fonts.mono },
          ]}
        >
          {formatInteger(costs.turns, locale)}
        </Text>
      </View>
      {costs.averageNanoUsd !== undefined && (
        <>
          <DetailRow
            label={t("chat.usage.averagePerTurn")}
            value={formatCents(costs.averageNanoUsd)}
            warning={overLimit?.average}
          />
          <DetailRow
            label={t("chat.usage.rise")}
            value={
              costs.riseNanoUsd === undefined
                ? t("chat.usage.riseUnknown")
                : formatCentsChange(costs.riseNanoUsd)
            }
            warning={overLimit?.rise}
          />
        </>
      )}
      {costs.words?.user !== undefined && (
        <DetailRow
          label={t("chat.usage.userWords")}
          value={formatInteger(costs.words.user, locale)}
        />
      )}
      {costs.words?.assistant !== undefined && (
        <DetailRow
          label={t("chat.usage.assistantWords")}
          value={formatInteger(costs.words.assistant, locale)}
        />
      )}
      {(overLimit?.average || overLimit?.rise) && (
        <Text
          style={[
            styles.sectionSummary,
            { color: tone, fontFamily: fonts.sansRegular },
          ]}
        >
          {t("chat.usage.overLimit")}
        </Text>
      )}
    </View>
  );
}

/**
 * How long each side spoke in calls, how fast, and how long the provider's
 * cache still lasts. Each part is left out if it isn't known: a chat without a
 * call has no speaking times, and a model without a cache has no countdown.
 *
 * The speed is in words a minute. A side that has spoken for less than five
 * seconds has none yet, as the number would only jump around.
 *
 * @param speaking - The times of all this chat's calls together.
 * @param cache - When the cache ends, and the breaks that outlasted it.
 * @param divider - Whether a section stands above, to be parted by a line.
 */
function TimeSection({
  speaking,
  cache,
  divider,
}: {
  speaking: SpeakingTimes | undefined;
  cache: CacheOnDevice | undefined;
  divider: boolean;
}) {
  const { colors, fonts } = useTheme();
  const { t } = useTranslation();
  return (
    <View
      style={[
        styles.section,
        divider && [styles.divider, { borderColor: colors.border }],
      ]}
    >
      <Text
        accessibilityRole="header"
        style={[
          styles.sectionTitle,
          { color: colors.popoverForeground, fontFamily: fonts.sansSemiBold },
        ]}
      >
        {t("chat.usage.time")}
      </Text>
      {speaking && (
        <>
          <DetailRow
            label={t("chat.usage.userSpoke")}
            value={formatTimer(speaking.userMs)}
          />
          <DetailRow
            label={t("chat.usage.assistantSpoke")}
            value={formatTimer(speaking.assistantMs)}
          />
          <DetailRow
            label={t("chat.usage.bothSpoke")}
            value={formatTimer(speaking.userMs + speaking.assistantMs)}
          />
        </>
      )}
      {speaking?.userWordsPerMinute !== undefined && (
        <DetailRow
          label={t("chat.usage.userPace")}
          value={String(speaking.userWordsPerMinute)}
        />
      )}
      {speaking?.assistantWordsPerMinute !== undefined && (
        <DetailRow
          label={t("chat.usage.assistantPace")}
          value={String(speaking.assistantWordsPerMinute)}
        />
      )}
      {cache && <CacheRows cache={cache} />}
    </View>
  );
}

/**
 * The countdown of the cache, and the breaks in this chat that were longer than
 * the cache lasts. After such a break the next message had to pay for the whole
 * context again, so each is listed with its length.
 *
 * It is a component of its own because it ticks every second, which would
 * otherwise redraw the whole sheet. At zero it says that the cache is gone.
 *
 * @param cache - The end on the phone's own clock, the length from which a
 *   break counts, and the breaks, all in milliseconds.
 */
function CacheRows({ cache }: { cache: CacheOnDevice }) {
  const { t } = useTranslation();
  const now = useNow(1_000);
  const left = cache.endsAt - now;
  return (
    <>
      <DetailRow
        label={t("chat.usage.cacheLeft")}
        value={left > 0 ? formatTimer(left) : t("chat.usage.cacheGone")}
      />
      <DetailRow
        label={t("chat.usage.breaks", {
          duration: formatMinutes(cache.breakAfterMs),
        })}
        value={String(cache.breaksMs.length)}
      />
      {cache.breaksMs.map((duration, index) => (
        <DetailRow
          key={index}
          label={t("chat.usage.breakNumber", { number: index + 1 })}
          value={formatMinutes(duration)}
        />
      ))}
    </>
  );
}

function CostSection({
  title,
  summary,
  usage,
  divider,
}: {
  title: string;
  summary: string;
  usage: UsageTotals;
  divider: boolean;
}) {
  const { colors, fonts } = useTheme();
  const { t } = useTranslation();
  const locale = useFormatLocale();
  const partial = usage.pricedGenerations < usage.generations;
  const cost = formatNanoUsd(usage.totalCostNanoUsd);
  return (
    <View
      style={[
        styles.section,
        divider && [styles.divider, { borderColor: colors.border }],
      ]}
    >
      <View style={styles.sectionHeader}>
        <View style={styles.sectionCopy}>
          <Text
            accessibilityRole="header"
            style={[
              styles.sectionTitle,
              { color: colors.popoverForeground, fontFamily: fonts.sansSemiBold },
            ]}
          >
            {title}
          </Text>
          <Text
            style={[
              styles.sectionSummary,
              { color: colors.mutedForeground, fontFamily: fonts.sansRegular },
            ]}
          >
            {summary}
          </Text>
        </View>
        <View style={styles.costColumn}>
          <Text
            selectable
            style={[
              styles.costValue,
              { color: colors.popoverForeground, fontFamily: fonts.mono },
            ]}
          >
            {partial ? `${cost}+` : cost}
          </Text>
          <Text
            style={[
              styles.sectionSummary,
              { color: colors.mutedForeground, fontFamily: fonts.sansRegular },
            ]}
          >
            {partial ? t("chat.usage.knownCost") : t("chat.usage.cost")}
          </Text>
        </View>
      </View>
      <DetailRow label={t("chat.usage.input")} value={formatInteger(usage.inputTokens, locale)} />
      <DetailRow label={t("chat.usage.output")} value={formatInteger(usage.outputTokens, locale)} />
      {usage.cacheReadTokens > 0 && (
        <DetailRow
          label={t("chat.usage.cacheRead")}
          value={formatInteger(usage.cacheReadTokens, locale)}
        />
      )}
      {usage.cacheWriteTokens > 0 && (
        <DetailRow
          label={t("chat.usage.cacheWrite")}
          value={formatInteger(usage.cacheWriteTokens, locale)}
        />
      )}
      {partial && (
        <Text
          style={[
            styles.sectionSummary,
            { color: colors.mutedForeground, fontFamily: fonts.sansRegular },
          ]}
        >
          {t("chat.mobile.usage.partialPricingNote", {
            priced: formatInteger(usage.pricedGenerations, locale),
            total: formatInteger(usage.generations, locale),
          })}
        </Text>
      )}
    </View>
  );
}

/**
 * Usage details for the open chat, in the same sheet style as the other chat
 * sheets.
 *
 * The sections follow the header chip that opens it: context, turns, time, cost
 * of the replies, cost of the pictures. Each appears only when something is
 * known about it, and has a line above it if another came before. If there is
 * none of them, a sentence says that there are no numbers.
 *
 * @param usage - The same numbers as in the chip; undefined for a chat without
 *   any.
 */
export const ChatUsageSheet = forwardRef<
  ChatUsageSheetRef,
  { usage: ChatUsageSummary | undefined }
>(function ChatUsageSheet({ usage }, ref) {
  const { colors, radii, fonts } = useTheme();
  const { t } = useTranslation();
  const locale = useFormatLocale();
  const insets = useSafeAreaInsets();

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <SheetBackdrop
        {...props}
        appearsOnIndex={0}
        disappearsOnIndex={-1}
        pressBehavior="close"
      />
    ),
    [],
  );

  const context = usage?.context;
  const session = usage?.session;
  const images = usage?.images;
  const turns = usage?.turns;
  const time = usage?.speaking || usage?.cache;

  return (
    <BottomSheetModal
      handleComponent={SheetHandle}
      ref={ref}
      enableDynamicSizing
      backdropComponent={renderBackdrop}
      backgroundStyle={{
        backgroundColor: colors.popover,
        borderTopLeftRadius: radii.xl,
        borderTopRightRadius: radii.xl,
      }}
      handleIndicatorStyle={{ backgroundColor: colors.mutedForeground }}
    >
      <BottomSheetScrollView
        contentContainerStyle={[styles.body, { paddingBottom: 16 + insets.bottom }]}
      >
        <Text
          accessibilityRole="header"
          style={[
            styles.title,
            { color: colors.popoverForeground, fontFamily: fonts.serifSemiBold },
          ]}
        >
          {t("chat.usage.title")}
        </Text>
        {context && <ContextSection values={context} />}
        {turns && (
          <TurnsSection
            costs={turns}
            overLimit={usage?.overLimit}
            divider={!!context}
          />
        )}
        {time && (
          <TimeSection
            speaking={usage?.speaking}
            cache={usage?.cache}
            divider={!!(context || turns)}
          />
        )}
        {session && (
          <CostSection
            title={t("chat.usage.session")}
            summary={t("chat.usage.tokensCount", { count: formatInteger(session.totalTokens, locale) })}
            usage={session}
            divider={!!(context || turns || time)}
          />
        )}
        {images && (
          <CostSection
            title={t("chat.usage.images")}
            summary={t("chat.usage.imageCount", {
              count: images.generations,
              formattedCount: formatInteger(images.generations, locale),
            })}
            usage={images}
            divider={!!(context || turns || time || session)}
          />
        )}
        {!context && !turns && !time && !session && !images && (
          <Text
            style={[
              styles.sectionSummary,
              { color: colors.mutedForeground, fontFamily: fonts.sansRegular },
            ]}
          >
            {t("chat.mobile.usage.empty")}
          </Text>
        )}
      </BottomSheetScrollView>
    </BottomSheetModal>
  );
});

const styles = StyleSheet.create({
  body: { paddingHorizontal: 20, paddingTop: 4, gap: 16 },
  title: { fontSize: 18 },
  section: { gap: 10 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 16 },
  sectionHeader: { flexDirection: "row", alignItems: "center", gap: 12 },
  sectionCopy: { flex: 1, gap: 2 },
  sectionTitle: { fontSize: 16 },
  sectionSummary: { fontSize: 13, lineHeight: 18 },
  costColumn: { alignItems: "flex-end", gap: 2 },
  costValue: { fontSize: 16 },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 16,
  },
  rowLabel: { flexShrink: 1, fontSize: 14 },
  rowValue: { fontSize: 14 },
});
