/**
 * What the turns of a chat cost, and when that is too much. A long chat gets
 * more expensive with every turn, because the model reads all of it again. The
 * server works out the numbers here, and the web page and the phone app compare
 * them with the person's limits and write them the same way.
 */

/** How many turns the typical cost is taken from. */
export const TURN_COST_WINDOW = 10;

/** How many of the latest messages on each side the word count averages. */
export const TURN_WORDS_WINDOW = 5;

/** What a chat's turns cost, in billionths of a dollar, and how long they are. */
export type TurnCosts = {
  /** Messages the person has sent, with or without a priced reply. */
  turns: number;
  /** Mean cost of a turn, over those with a known price. */
  averageNanoUsd?: number;
  /**
   * The median cost of the last ten priced turns, less the median of the ten
   * before them. Negative when they cost less, and missing until there are
   * twenty.
   */
  riseNanoUsd?: number;
  /**
   * Average words in the person's last five messages and in the last five
   * replies. A side without any text yet is missing.
   */
  words?: { user?: number; assistant?: number };
};

/** Limits in cents. A missing one never warns. */
export type TurnCostLimits = {
  averageCents: number | null;
  riseCents: number | null;
};

/**
 * Adds up what each turn cost, oldest first. A turn is a message from the
 * person and everything that answers it until the next one, so a reply that was
 * written again or continued adds to its turn. Turns without a priced reply are
 * left out.
 *
 * Both lists are walked once, side by side: for each reply, the turn moves on
 * for as long as the next message was sent before the reply ended. A reply
 * counts from when it ended, which is always before the next message is
 * accepted. A reply from before the first message, whose message is gone, is
 * added to the first turn.
 *
 * @param sentAt - when each message of the person was sent, in milliseconds, in
 *   order of time.
 * @param replies - the replies with a known price, in the order of their ends.
 * @returns the cost of each turn that has one, in billionths of a dollar.
 */
export function costPerTurn(
  sentAt: readonly number[],
  replies: readonly { endedAt: number; costNanoUsd: number }[],
): number[] {
  const costs = new Map<number, number>();
  let turn = 0;
  for (const { endedAt, costNanoUsd } of replies) {
    while (turn + 1 < sentAt.length && sentAt[turn + 1]! <= endedAt) turn += 1;
    costs.set(turn, (costs.get(turn) ?? 0) + costNanoUsd);
  }
  return [...costs.values()];
}

/**
 * Works out the numbers that the person sees from the cost of each priced turn.
 *
 * The average is over all of them. The rise is the median cost of the newest
 * `TURN_COST_WINDOW` priced turns, less the median of as many before them. It
 * needs twice that number and is missing until then.
 *
 * @param turns - how many messages the person has sent. It can be more than the
 *   number of costs, since not every reply has a price.
 * @param costsNanoUsd - from `costPerTurn`, oldest first.
 * @returns the numbers, without `words`, which the caller adds.
 */
export function summarizeTurnCosts(
  turns: number,
  costsNanoUsd: readonly number[],
): TurnCosts {
  if (costsNanoUsd.length === 0) return { turns };

  const total = costsNanoUsd.reduce((sum, cost) => sum + cost, 0);
  const averageNanoUsd = Math.round(total / costsNanoUsd.length);
  if (costsNanoUsd.length < 2 * TURN_COST_WINDOW) {
    return { turns, averageNanoUsd };
  }

  // One web search or one lost cache costs more than a hundred turns of
  // growth. The median leaves such a turn out, where a mean would follow it.
  const recent = median(costsNanoUsd.slice(-TURN_COST_WINDOW));
  const before = median(
    costsNanoUsd.slice(-2 * TURN_COST_WINDOW, -TURN_COST_WINDOW),
  );
  return { turns, averageNanoUsd, riseNanoUsd: Math.round(recent - before) };
}

/**
 * Compares a chat's costs with the limits of the person, to decide which
 * numbers are shown as a warning.
 *
 * @param costs - undefined while they are loading, or from an older server.
 *   That never warns.
 * @param limits - what the person has set.
 * @returns for each number whether it is above its limit. Exactly at the limit
 *   is not.
 */
export function overTurnCostLimits(
  costs: TurnCosts | undefined,
  limits: TurnCostLimits,
): { average: boolean; rise: boolean } {
  return {
    average: isOver(costs?.averageNanoUsd, limits.averageCents),
    rise: isOver(costs?.riseNanoUsd, limits.riseCents),
  };
}

/**
 * Reads a limit as somebody typed it, in cents. A comma counts as a decimal
 * point, since many languages write it that way.
 *
 * @param text - what is in the field.
 * @returns the cents, or null for no limit. Anything but a positive number
 *   means that, so an empty field turns the warning off.
 */
export function parseCentLimit(text: string): number | null {
  const cents = Number(text.trim().replace(",", "."));
  return Number.isFinite(cents) && cents > 0 ? cents : null;
}

/**
 * Writes an amount in cents with two decimals, such as "1.25¢". Turns cost
 * fractions of a cent, which three decimals of a dollar hide.
 *
 * @param nanoUsd - the amount in billionths of a dollar.
 */
export function formatCents(nanoUsd: number): string {
  return `${(nanoUsd / NANO_USD_PER_CENT).toFixed(2)}¢`;
}

/**
 * The same, with a sign, for a change: "+0.20¢", "−0.20¢", or "±0.00¢".
 *
 * The last one also stands for changes that are too small for two decimals. A
 * plus or minus before a zero would claim a direction that nobody can see.
 *
 * @param nanoUsd - the change in billionths of a dollar, negative if it got
 *   cheaper.
 */
export function formatCentsChange(nanoUsd: number): string {
  const text = formatCents(Math.abs(nanoUsd));
  if (text === formatCents(0)) return `±${text}`;
  return `${nanoUsd < 0 ? "−" : "+"}${text}`;
}

/** Billionths of a dollar in one cent. */
const NANO_USD_PER_CENT = 10_000_000;

/**
 * Whether an amount is above a limit. A missing amount or a missing limit never
 * is.
 *
 * @param nanoUsd - the amount in billionths of a dollar.
 * @param cents - the limit.
 */
function isOver(nanoUsd: number | undefined, cents: number | null): boolean {
  return (
    nanoUsd !== undefined &&
    cents !== null &&
    nanoUsd > cents * NANO_USD_PER_CENT
  );
}

/**
 * The value in the middle, or the mean of the two in the middle for an even
 * number of values. For an odd one, both indexes meet at the same value. The
 * list must not be empty, and is not changed.
 */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return (sorted[Math.floor(middle)]! + sorted[Math.ceil(middle) - 1]!) / 2;
}
