"use client";

import { Popover } from "@base-ui/react/popover";
import {
  Bot,
  CircleDollarSign,
  Hourglass,
  TrendingUp,
  UserRound,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useFormatLocale } from "@/components/I18nProvider";
import {
  formatCents,
  formatCentsChange,
  overTurnCostLimits,
  type TurnCosts,
} from "@overtchat/shared/turn-costs";
import {
  formatCountdown,
  formatMinutes,
  formatTimer,
  type CacheOnDevice,
  type SpeakingTimes,
} from "@overtchat/shared/chat-times";
import { combinePricedUsage } from "@overtchat/shared/usage";
import {
  getContextMeterValues,
  type ContextMeterValues,
} from "@/lib/chat/context-meter";
import { formatInteger } from "@/lib/chat/stats";
import {
  AVERAGE_LIMIT_STORAGE_KEY,
  RISE_LIMIT_STORAGE_KEY,
} from "@/lib/chat/session-cost";
import { motionClasses } from "@/lib/motion";
import { formatNanoUsd, getCostCoverage } from "@/lib/usage/cost";
import type { UsageTotals } from "@/lib/usage/types";
import { useLocalStorage } from "@/lib/useLocalStorage";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";

interface ContextUsage {
  usedTokens: number | null;
  contextWindow?: number;
}

/**
 * Everything the usage button can show. A missing value leaves its part out.
 */
interface UsageIndicatorProps {
  contextUsage?: ContextUsage;
  sessionUsage?: UsageTotals;
  imageUsage?: UsageTotals;
  /** How many turns the chat has, and what they cost. */
  turnCosts?: TurnCosts;
  /** How long each side has spoken in this chat's calls. */
  speaking?: SpeakingTimes;
  /** Until when the model still has the conversation in its cache. */
  cache?: CacheOnDevice;
  compact?: boolean;
  side?: "top" | "bottom";
  className?: string;
}

function contextTone(values: ContextMeterValues): string {
  if (values.critical) return "text-destructive";
  if (values.warning) return "text-[var(--context-warning)]";
  return "text-muted-foreground";
}

function ContextRing({ values }: { values: ContextMeterValues }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className="size-4 shrink-0"
    >
      <circle
        cx="10"
        cy="10"
        r="7.5"
        className="fill-none stroke-border"
        strokeWidth="2.5"
      />
      <circle
        cx="10"
        cy="10"
        r="7.5"
        pathLength="100"
        className="fill-none stroke-current"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={values.percentage === undefined ? "10 10" : "100"}
        strokeDashoffset={100 - values.ringPercentage}
        transform="rotate(-90 10 10)"
      />
    </svg>
  );
}

/**
 * The color of a value above the person's own limit. The ring for a context
 * that is getting full uses the same one.
 */
const WARNING_TONE = "text-[var(--context-warning)]";

/**
 * One line of the details: a label on the left and its value on the right.
 *
 * @param props.value - The value, already formatted.
 * @param props.warning - Draw the value in the warning color.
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
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span
        className={cn("font-mono text-foreground", warning && WARNING_TONE)}
      >
        {value}
      </span>
    </div>
  );
}

function CostSection({
  title,
  summary,
  usage,
  className,
}: {
  title: string;
  summary: string;
  usage: UsageTotals;
  className?: string;
}) {
  const { t } = useTranslation();
  const locale = useFormatLocale();
  const partial = getCostCoverage(usage) === "partial";
  const cost = formatNanoUsd(usage.totalCostNanoUsd);
  return (
    <section aria-label={title} className={className}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="font-medium text-foreground">{title}</h3>
          <p className="mt-0.5 text-muted-foreground">{summary}</p>
        </div>
        <div className="text-right">
          <div className="font-mono text-base font-semibold text-foreground">
            {partial ? `${cost}+` : cost}
          </div>
          <div className="mt-0.5 text-muted-foreground">
            {partial ? t("chat.usage.knownCost") : t("chat.usage.cost")}
          </div>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2">
        <DetailRow label={t("chat.usage.input")} value={formatInteger(usage.inputTokens, locale)} />
        <DetailRow label={t("chat.usage.output")} value={formatInteger(usage.outputTokens, locale)} />
        {usage.cacheReadTokens > 0 ? (
          <DetailRow
            label={t("chat.usage.cacheRead")}
            value={formatInteger(usage.cacheReadTokens, locale)}
          />
        ) : null}
        {usage.cacheWriteTokens > 0 ? (
          <DetailRow
            label={t("chat.usage.cacheWrite")}
            value={formatInteger(usage.cacheWriteTokens, locale)}
          />
        ) : null}
      </div>
    </section>
  );
}

/**
 * The part of the details about turns: how many there are, what one costs,
 * whether they are getting more expensive, and how long the messages are.
 *
 * @remarks
 * A chat gets more expensive with its length, because the whole conversation is
 * sent each time. These numbers are for deciding when a new chat is worth it.
 *
 * The cost lines appear once one turn has a known price. The rise compares the
 * last ten priced turns with the ten before them, so before there are twenty a
 * text says that it isn't known yet. The word lines are averages of the last
 * few messages, and each side is left out until it has written something.
 *
 * @param props.costs - The numbers, with at least one turn.
 * @param props.over - Which of the person's limits are exceeded. A value over
 *   its limit gets the warning color, and a sentence explains the color.
 */
function TurnsSection({
  costs,
  over,
  className,
}: {
  costs: TurnCosts;
  over: { average: boolean; rise: boolean };
  className?: string;
}) {
  const { t } = useTranslation();
  const locale = useFormatLocale();
  return (
    <section aria-label={t("chat.usage.turns")} className={className}>
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="font-medium text-foreground">{t("chat.usage.turns")}</h3>
        <span className="font-mono text-base font-semibold text-foreground">
          {formatInteger(costs.turns, locale)}
        </span>
      </div>
      {costs.averageNanoUsd !== undefined ? (
        <div className="mt-3 space-y-2">
          <DetailRow
            label={t("chat.usage.averagePerTurn")}
            value={formatCents(costs.averageNanoUsd)}
            warning={over.average}
          />
          <DetailRow
            label={t("chat.usage.rise")}
            value={
              costs.riseNanoUsd === undefined
                ? t("chat.usage.riseUnknown")
                : formatCentsChange(costs.riseNanoUsd)
            }
            warning={over.rise}
          />
          {over.average || over.rise ? (
            <p className={WARNING_TONE}>{t("chat.usage.overLimit")}</p>
          ) : null}
        </div>
      ) : null}
      {costs.words?.user !== undefined ||
      costs.words?.assistant !== undefined ? (
        <div className="mt-3 space-y-2">
          {costs.words.user !== undefined ? (
            <DetailRow
              label={t("chat.usage.userWords")}
              value={formatInteger(costs.words.user, locale)}
            />
          ) : null}
          {costs.words.assistant !== undefined ? (
            <DetailRow
              label={t("chat.usage.assistantWords")}
              value={formatInteger(costs.words.assistant, locale)}
            />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/**
 * The part of the details about time: how long and how fast each side spoke in
 * calls, and how long the prompt cache still holds.
 *
 * The speeds are left out until there is enough speech to work them out. The
 * parent shows this part only when it has at least one of the two values.
 *
 * @param props.speaking - The speaking times; undefined without calls.
 * @param props.cache - The cache's end and the breaks so far, or undefined.
 */
function TimeSection({
  speaking,
  cache,
  className,
}: {
  speaking: SpeakingTimes | undefined;
  cache: CacheOnDevice | undefined;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <section aria-label={t("chat.usage.time")} className={className}>
      <h3 className="font-medium text-foreground">{t("chat.usage.time")}</h3>
      <div className="mt-3 space-y-2">
        {speaking ? (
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
        ) : null}
        {speaking?.userWordsPerMinute !== undefined ? (
          <DetailRow
            label={t("chat.usage.userPace")}
            value={String(speaking.userWordsPerMinute)}
          />
        ) : null}
        {speaking?.assistantWordsPerMinute !== undefined ? (
          <DetailRow
            label={t("chat.usage.assistantPace")}
            value={String(speaking.assistantWordsPerMinute)}
          />
        ) : null}
        {cache ? <CacheRows cache={cache} /> : null}
      </div>
    </section>
  );
}

/**
 * How long the model still has the conversation in its cache, and the pauses
 * that were longer than that.
 *
 * After such a pause the next message costs more, because the conversation has
 * to be read in again. The list of breaks shows how long each one was.
 *
 * It's a component of its own because of its clock, which ticks every second:
 * it runs only while the details are open and draws only these lines again.
 * Once the time is over, a text says that the cache is gone.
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

/**
 * How often the button's countdown looks at the clock. It shows whole minutes,
 * so every second would be wasted, while a full minute could leave it nearly a
 * minute behind.
 */
const COUNTDOWN_TICK_MS = 5_000;

/**
 * The cache's remaining time in the button, in its shortest form, such as "24m"
 * or "11h". It stays at "0m" once the time is over.
 *
 * @param props.endsAt - The end on this device's clock, in milliseconds.
 */
function Countdown({ endsAt }: { endsAt: number }) {
  const { t } = useTranslation();
  const now = useNow(COUNTDOWN_TICK_MS);
  return (
    <IconValue
      icon={Hourglass}
      value={formatCountdown(endsAt - now)}
      label={t("chat.usage.cacheLeft")}
    />
  );
}

/**
 * One side of the chat in the button: its symbol, its words, and how long it
 * spoke, such as "120 / 3:05".
 *
 * A missing value is left out together with its label, and without both there's
 * nothing at all. Narrow windows hide it, because the turn and the costs need
 * the room; the details still have it.
 *
 * @param props.icon - The person or the assistant.
 * @param props.words - The average words of a message, already formatted.
 * @param props.time - The speaking time, already formatted.
 * @param props.wordsLabel - Says what `words` is, in the tooltip.
 * @param props.timeLabel - Says what `time` is, in the tooltip.
 */
function SideValue({
  icon,
  words,
  wordsLabel,
  time,
  timeLabel,
}: {
  icon: typeof Bot;
  words: string | undefined;
  wordsLabel: string;
  time: string | undefined;
  timeLabel: string;
}) {
  if (words === undefined && time === undefined) return null;
  return (
    <IconValue
      icon={icon}
      value={[words, time].filter(Boolean).join(" / ")}
      label={[words && wordsLabel, time && timeLabel]
        .filter(Boolean)
        .join(" / ")}
      className="max-lg:hidden"
    />
  );
}

/**
 * A number with its symbol, after a thin line that separates it from what comes
 * before.
 *
 * The symbol has no words, so the meaning is in the tooltip. Screen readers get
 * a complete sentence from the button itself.
 *
 * @param props.className - Goes to the line as well as the number, so that both
 *   are hidden together.
 */
function IconValue({
  icon: Icon,
  value,
  label,
  className,
}: {
  icon: typeof Bot;
  value: string;
  label: string;
  className?: string;
}) {
  return (
    <>
      <span
        aria-hidden="true"
        className={cn("mx-2 h-4 w-px bg-border", className)}
      />
      <span
        title={label}
        className={cn("inline-flex items-center gap-1.5", className)}
      >
        <Icon className="size-4" />
        {value}
      </span>
    </>
  );
}

/**
 * The button in a chat's header that sums up what the chat uses, and the
 * details that it opens.
 *
 * @remarks **The button** shows, as far as they are known: how full the context
 *   is, the cost so far, the turn with its average cost and its rise, each
 *   side's words and speaking time, and the countdown of the cache. A smaller
 *   window hides the less important parts first and keeps the turn; a warning
 *   stays visible even then, as the colored arrow. The label for screen readers
 *   names the turn, the context, the cost, an exceeded limit, the speaking
 *   times and the cache's time, because symbols and colors don't reach them.
 *   The average, the rise and the word counts are only in the details.
 *
 * **The details** repeat this in full, one part below the other. Each part
 * draws a line above itself only if another part came before it. They scroll
 * when they are higher than the window.
 *
 * **What counts as known:** costs only when at least one reply had a price; a
 * "+" after the amount says that others had none, so it is a minimum. Turns
 * only from the first one on. Without context, cost and turns the button isn't
 * shown at all, even if there are speaking times.
 *
 * **The limits** for the average and the rise come from this browser's
 * settings, and no limit means no warning.
 *
 * The clock here is for the label; the countdown has its own.
 *
 * @param props.contextUsage - The tokens used and the model's limit. Null
 *   tokens mean that the model doesn't say.
 * @param props.sessionUsage - The usage of the chat's replies.
 * @param props.imageUsage - The usage of its pictures.
 * @param props.compact - Only the ring and the cost's symbol, without any
 *   numbers, for little room.
 * @param props.side - Where the details open.
 */
export function UsageIndicator({
  contextUsage,
  sessionUsage,
  imageUsage,
  turnCosts,
  speaking,
  cache,
  compact = false,
  side = "bottom",
  className,
}: UsageIndicatorProps) {
  const { t } = useTranslation();
  const locale = useFormatLocale();
  const [averageCents] = useLocalStorage<number | null>(
    AVERAGE_LIMIT_STORAGE_KEY,
    null,
  );
  const [riseCents] = useLocalStorage<number | null>(
    RISE_LIMIT_STORAGE_KEY,
    null,
  );
  const contextUnavailable = contextUsage?.usedTokens === null;
  const context = contextUsage
    ? getContextMeterValues(
        contextUsage.usedTokens ?? 0,
        contextUnavailable ? undefined : contextUsage.contextWindow,
      )
    : undefined;
  const session =
    sessionUsage &&
    sessionUsage.generations > 0 &&
    sessionUsage.pricedGenerations > 0
      ? sessionUsage
      : undefined;
  const images =
    imageUsage && imageUsage.pricedGenerations > 0 ? imageUsage : undefined;
  const total = combinePricedUsage([session, images]);

  const turns = turnCosts && turnCosts.turns > 0 ? turnCosts : undefined;
  const over = overTurnCostLimits(turns, { averageCents, riseCents });
  const time = speaking || cache;
  /**
   * Formats a count of words. Undefined stays undefined, so that SideValue can
   * tell "nothing written yet" from a number.
   */
  const wordCount = (words: number | undefined) =>
    words === undefined ? undefined : formatInteger(words, locale);

  const now = useNow(COUNTDOWN_TICK_MS);
  if (!context && !total && !turns) return null;

  const cost = total ? formatNanoUsd(total.totalCostNanoUsd) : undefined;
  const visibleCost = cost && total?.partial ? `${cost}+` : cost;
  const contextValue = context
    ? context.percentage === undefined
      ? "?"
      : `${context.percentage}%`
    : undefined;
  const triggerDetails = [
    context
      ? context.percentage === undefined
        ? contextUnavailable
          ? t("chat.usage.contextUsageUnavailable")
          : t("chat.usage.contextLimitUnknown")
        : t("chat.usage.contextPercentUsed", { percentage: context.percentage })
      : undefined,
    total && cost
      ? total.partial
        ? t("chat.usage.knownSessionCost", { cost })
        : t("chat.usage.sessionCost", { cost })
      : undefined,
  ].filter((detail): detail is string => Boolean(detail));
  const usageLabel =
    triggerDetails.length >= 2
      ? t("chat.usage.triggerBoth", {
          first: triggerDetails[0],
          second: triggerDetails[1],
        })
      : triggerDetails.length === 1
        ? t("chat.usage.triggerSingle", { first: triggerDetails[0] })
        : undefined;
  const spoken = speaking
    ? `${formatTimer(speaking.userMs)} / ${formatTimer(speaking.assistantMs)}`
    : undefined;
  const triggerAriaLabel = [
    turns ? t("chat.usage.turnNumber", { count: turns.turns }) : undefined,
    usageLabel ?? t("chat.usage.title"),
    over.average || over.rise ? t("chat.usage.overLimit") : undefined,
    spoken && `${t("chat.usage.speakingShort")}: ${spoken}`,
    cache && `${t("chat.usage.cacheLeft")} ${formatCountdown(cache.endsAt - now)}`,
  ]
    .filter(Boolean)
    .join(". ");

  return (
    <Popover.Root>
      <Popover.Trigger
        type="button"
        aria-label={triggerAriaLabel}
        title={t("chat.usage.title")}
        className={cn(
          "inline-flex h-8 shrink-0 items-center rounded-md px-2 text-xs font-medium tabular-nums text-muted-foreground outline-none motion-colors hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[popup-open]:bg-accent data-[popup-open]:text-foreground max-md:h-9",
          compact && "w-8 justify-center px-0 max-md:size-10",
          className,
        )}
      >
        {context ? (
          <span
            className={cn(
              "inline-flex items-center gap-1.5",
              contextTone(context),
            )}
          >
            <ContextRing values={context} />
            {!compact && (
              // On a narrow screen the turn needs the room, and the ring says
              // about the same.
              <span className={cn(turns && "max-md:hidden")}>
                {contextValue}
              </span>
            )}
          </span>
        ) : null}
        {context && total && !compact ? (
          <span aria-hidden="true" className="mx-2 h-4 w-px bg-border" />
        ) : null}
        {total ? (
          <span className="inline-flex items-center gap-1.5">
            <CircleDollarSign className="size-4" />
            {!compact && <span>{visibleCost}</span>}
          </span>
        ) : null}
        {turns && !compact ? (
          <>
            {context || total ? (
              <span aria-hidden="true" className="mx-2 h-4 w-px bg-border" />
            ) : null}
            <span>{t("chat.usage.turnNumber", { count: turns.turns })}</span>
            {turns.averageNanoUsd !== undefined ? (
              <>
                <span
                  aria-hidden="true"
                  className="mx-2 h-4 w-px bg-border max-md:hidden"
                />
                <span
                  className={cn("max-md:hidden", over.average && WARNING_TONE)}
                >
                  {t("chat.usage.averageShort", {
                    cost: formatCents(turns.averageNanoUsd),
                  })}
                </span>
              </>
            ) : null}
            {turns.riseNanoUsd !== undefined ? (
              <span
                aria-hidden="true"
                className="mx-2 h-4 w-px bg-border max-md:hidden"
              />
            ) : null}
            {turns.riseNanoUsd !== undefined || over.average ? (
              <TrendingUp
                className={cn(
                  "size-4 max-md:ml-1.5",
                  turns.riseNanoUsd === undefined && "ml-1.5",
                  over.average || over.rise ? WARNING_TONE : "max-md:hidden",
                )}
              />
            ) : null}
            {turns.riseNanoUsd !== undefined ? (
              <span
                className={cn(
                  "ml-1.5 max-md:hidden",
                  over.rise && WARNING_TONE,
                )}
              >
                {formatCentsChange(turns.riseNanoUsd)}
              </span>
            ) : null}
          </>
        ) : null}
        {compact ? null : (
          <>
            <SideValue
              icon={UserRound}
              words={wordCount(turns?.words?.user)}
              wordsLabel={t("chat.usage.userWords")}
              time={speaking && formatTimer(speaking.userMs)}
              timeLabel={t("chat.usage.userSpoke")}
            />
            <SideValue
              icon={Bot}
              words={wordCount(turns?.words?.assistant)}
              wordsLabel={t("chat.usage.assistantWords")}
              time={speaking && formatTimer(speaking.assistantMs)}
              timeLabel={t("chat.usage.assistantSpoke")}
            />
            {cache ? <Countdown endsAt={cache.endsAt} /> : null}
          </>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side={side}
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-50"
        >
          <Popover.Popup
            className={cn(
              "max-h-(--available-height) w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border bg-popover p-4 text-xs text-popover-foreground shadow-md outline-none",
              motionClasses.popup,
            )}
          >
            <Popover.Title className="mb-4 text-sm font-semibold text-foreground">
              {t("chat.usage.title")}
            </Popover.Title>

            {context ? (
              <section aria-label={t("chat.usage.context")}>
                <div className="flex items-baseline justify-between gap-4">
                  <h3 className="font-medium text-foreground">{t("chat.usage.context")}</h3>
                  <span
                    className={cn(
                      "font-mono text-sm font-semibold",
                      contextTone(context),
                    )}
                  >
                    {contextValue}
                  </span>
                </div>
                {context.percentage !== undefined ? (
                  <>
                    <div
                      role="progressbar"
                      aria-label={t("chat.usage.contextUsed")}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.min(100, context.percentage)}
                      aria-valuetext={t("chat.usage.percentUsed", {
                        percentage: context.percentage,
                      })}
                      className={cn(
                        "mt-2 h-1.5 overflow-hidden rounded-full bg-muted",
                        contextTone(context),
                      )}
                    >
                      <div
                        className="h-full rounded-full bg-current"
                        style={{ width: `${context.ringPercentage}%` }}
                      />
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-4 text-muted-foreground">
                      <span>
                        {t("chat.usage.tokensUsed", {
                          count: formatInteger(context.usedTokens, locale),
                        })}
                      </span>
                      <span>
                        {t("chat.usage.tokensRemaining", {
                          count: formatInteger(context.remainingTokens ?? 0, locale),
                        })}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="mt-2 flex items-center justify-between gap-4 text-muted-foreground">
                    {contextUnavailable ? (
                      <span>{t("chat.usage.contextUnavailableDetail")}</span>
                    ) : (
                      <>
                        <span>
                          {t("chat.usage.tokensCount", {
                            count: formatInteger(context.usedTokens, locale),
                          })}
                        </span>
                        <span>{t("chat.usage.limitUnknown")}</span>
                      </>
                    )}
                  </div>
                )}
              </section>
            ) : null}

            {turns ? (
              <TurnsSection
                costs={turns}
                over={over}
                className={cn(context && "mt-4 border-t pt-4")}
              />
            ) : null}

            {time ? (
              <TimeSection
                speaking={speaking}
                cache={cache}
                className={cn((context || turns) && "mt-4 border-t pt-4")}
              />
            ) : null}

            {session ? (
              <CostSection
                title={t("chat.usage.session")}
                summary={t("chat.usage.tokensCount", {
                  count: formatInteger(session.totalTokens, locale),
                })}
                usage={session}
                className={cn((context || turns || time) && "mt-4 border-t pt-4")}
              />
            ) : null}

            {images ? (
              <CostSection
                title={t("chat.usage.images")}
                summary={t("chat.usage.imageCount", {
                  count: images.generations,
                  formattedCount: formatInteger(images.generations, locale),
                })}
                usage={images}
                className={cn((context || turns || time || session) && "mt-4 border-t pt-4")}
              />
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
