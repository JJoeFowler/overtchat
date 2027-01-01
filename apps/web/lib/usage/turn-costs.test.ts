/**
 * Tests how the cost of a chat's turns is counted, compared and shown. The
 * functions are shared with the phone app and are tested here with the rest of
 * the usage.
 */

import { describe, expect, it } from "vitest";
import {
  costPerTurn,
  formatCents,
  formatCentsChange,
  overTurnCostLimits,
  parseCentLimit,
  summarizeTurnCosts,
} from "@overtchat/shared/turn-costs";

// One cent in the unit of the stored costs, billionths of a dollar.
const CENT = 10_000_000;

/**
 * The average and its rise show how the cost of a chat develops as it grows
 * longer. A single reply must not make the rise jump.
 */
describe("what the turns of a chat cost", () => {
  /**
   * A model without a known price still has turns, and must not show a cost of
   * zero.
   */
  it("counts turns that have no price", () => {
    expect(summarizeTurnCosts(3, [])).toEqual({ turns: 3 });
  });

  /**
   * The change compares two groups of ten, so there is none before the
   * twentieth.
   */
  it("gives an average at once, and the change after twenty replies", () => {
    // Act and Assert: two replies have an average.
    expect(summarizeTurnCosts(2, [CENT, 2 * CENT])).toEqual({
      turns: 2,
      averageNanoUsd: 1.5 * CENT,
    });
    // Arrange, Act and Assert: one reply too few for the change, and then
    // enough.
    const nineteen = Array.from({ length: 19 }, () => CENT);
    expect(summarizeTurnCosts(19, nineteen).riseNanoUsd).toBeUndefined();
    expect(summarizeTurnCosts(20, [...nineteen, CENT]).riseNanoUsd).toBe(0);
  });

  /** Comparing with the whole chat would hide a rise that began lately. */
  it("compares the last ten replies with the ten before them", () => {
    // Arrange: a steady rise, which is one cent over ten replies.
    // Every reply costs a tenth of a cent more than the one before it.
    const rising = Array.from({ length: 40 }, (_, turn) => (turn * CENT) / 10);
    // Act and Assert: up, and the other way around down.
    expect(summarizeTurnCosts(40, rising).riseNanoUsd).toBe(CENT);
    expect(summarizeTurnCosts(40, rising.toReversed()).riseNanoUsd).toBe(-CENT);
  });

  /**
   * One long search can cost many times as much as the replies around it. An
   * average of the ten would then warn although nothing changed.
   */
  it("does not take one expensive reply for a rise", () => {
    // Arrange: equal replies with one that costs twelve times as much.
    const costs = Array.from({ length: 30 }, () => CENT);
    costs[27] = 12 * CENT;
    expect(summarizeTurnCosts(30, costs).riseNanoUsd).toBe(0);
  });
});

/**
 * A turn is one message and everything that answers it. Replies and messages
 * are matched by time, since a reply's cost isn't stored with its message.
 */
describe("the cost of each turn", () => {
  /**
   * One priced reply.
   *
   * @param endedAt - When it ended, on the same scale as the messages.
   * @param costNanoUsd - What it cost.
   * @returns The reply as the usage records have it.
   */
  const reply = (endedAt: number, costNanoUsd: number) => ({
    endedAt,
    costNanoUsd,
  });

  /**
   * Counted on their own, they would make the average turn look cheaper than it
   * was.
   */
  it("adds a reply that was written again or continued to its turn", () => {
    // Act and Assert: the first message has two replies, which count as one
    // turn.
    expect(
      costPerTurn([10, 20, 30], [reply(15, 1), reply(17, 2), reply(25, 4), reply(35, 8)]),
    ).toEqual([3, 4, 8]);
  });

  /**
   * A turn can end without a known price, for example when its reply failed. As
   * a zero it would lower the average.
   */
  it("leaves out turns without a priced reply", () => {
    // Act and Assert: the message at 20 has no reply and gives no value, and
    // neither do messages that have none at all.
    expect(costPerTurn([10, 20, 30], [reply(12, 1), reply(33, 5)])).toEqual([1, 5]);
    expect(costPerTurn([10, 20], [])).toEqual([]);
  });

  /** The money was spent, also when the message isn't there any more. */
  it("keeps the cost of a first message that was edited afterwards", () => {
    // Act and Assert: the reply from before the first message goes to that
    // message.
    // Editing puts a new message in its place, sent after the first reply ended.
    expect(costPerTurn([50], [reply(15, 1), reply(55, 2)])).toEqual([3]);
  });
});

/** The page warns when a cost is above a limit that the person has set. */
describe("cost limits", () => {
  // Arrange: an average of one cent, and a rise of half a cent.
  const costs = { turns: 30, averageNanoUsd: CENT, riseNanoUsd: CENT / 2 };

  /**
   * The two limits are independent, so mixing them up would show in one of the
   * halves.
   */
  it("warns only above a limit", () => {
    // Act and Assert: each of the two is above its limit once and exactly at it
    // once.
    expect(
      overTurnCostLimits(costs, { averageCents: 1, riseCents: 0.4 }),
    ).toEqual({ average: false, rise: true });
    expect(
      overTurnCostLimits(costs, { averageCents: 0.9, riseCents: 0.5 }),
    ).toEqual({ average: true, rise: false });
  });

  /**
   * A missing limit is `null`, which counts as zero in a comparison, so it
   * could easily turn into a limit that is always exceeded.
   */
  it("never warns without a limit or without a cost", () => {
    // Act and Assert: no limits, a chat without prices, and costs that haven't
    // loaded.
    const none = { average: false, rise: false };
    expect(
      overTurnCostLimits(costs, { averageCents: null, riseCents: null }),
    ).toEqual(none);
    expect(
      overTurnCostLimits({ turns: 1 }, { averageCents: 1, riseCents: 1 }),
    ).toEqual(none);
    expect(
      overTurnCostLimits(undefined, { averageCents: 1, riseCents: 1 }),
    ).toEqual(none);
  });

  /**
   * Many countries write 1,5. Text that isn't a number must switch the limit
   * off and not set one that nobody meant.
   */
  it("reads limits with a point or a comma, and nothing else", () => {
    // Act and Assert: both ways to write it, and what isn't a limit, zero
    // included.
    expect(parseCentLimit("1.5")).toBe(1.5);
    expect(parseCentLimit(" 1,5 ")).toBe(1.5);
    for (const text of ["", "0", "-1", "abc", "0."])
      expect(parseCentLimit(text)).toBeNull();
  });
});

/**
 * A turn can cost less than a cent, which would look like nothing in dollars. A
 * change needs its sign, except when it rounds to nothing.
 */
it("writes small amounts in cents", () => {
  // Act and Assert: an amount, a rise, a fall, and a change too small to show.
  expect(formatCents(4_660_000)).toBe("0.47¢");
  expect(formatCentsChange(500_000)).toBe("+0.05¢");
  expect(formatCentsChange(-500_000)).toBe("−0.05¢");
  expect(formatCentsChange(-10_000)).toBe("±0.00¢");
});
