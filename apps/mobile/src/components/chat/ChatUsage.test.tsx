import React, { act, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { parseHTML } from "linkedom";
import type { UIMessage } from "ai";
import type { UsageTotals } from "@overtchat/shared/usage";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lateReports } from "@/testing/lateReports";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@overtchat/shared/i18n";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  /**
   * The color of a number over its limit, as the dark look has it. The fake
   * parts mark what is drawn in it, so that a test can count warnings.
   */
  warning: "#e1a447",
  prefs: { contextMeter: true, sessionCost: true } as Record<string, unknown>,
}));

vi.mock("@expo/vector-icons", () => ({
  Ionicons: ({ name, color }: { name: string; color?: string }) => (
    <i data-icon={name} data-warning={color === mocks.warning} />
  ),
}));
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US" }],
  useLocales: () => [{ languageTag: "en-US" }],
}));
vi.mock("expo-secure-store", () => ({
  getItem: () => null,
  setItem: () => {},
  deleteItemAsync: async () => {},
}));
vi.mock("react-native-svg", () => ({
  default: ({ children }: { children?: ReactNode }) => <svg>{children}</svg>,
  Circle: () => <circle />,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@/lib/theme", () => ({
  useTheme: () => ({
    colors: {
      border: "#333",
      destructive: "#ef4444",
      mutedForeground: "#888",
      popover: "#111",
      popoverForeground: "#fff",
    },
    radii: { xl: 16 },
    fonts: {
      sansRegular: "System",
      sansSemiBold: "System",
      serifSemiBold: "System",
      mono: "Menlo",
    },
    scheme: "dark",
  }),
}));
vi.mock("@/lib/chatPreferences", () => ({
  useChatPreferences: () => mocks.prefs,
}));
vi.mock("@/lib/queries/settings", () => ({
  settingsRequest: mocks.request,
}));
vi.mock("@gorhom/bottom-sheet", async () => {
  const { useState, useImperativeHandle, forwardRef } = await import("react");
  const { View } = await import("react-native");
  return {
    BottomSheetBackdrop: View,
    BottomSheetScrollView: View,
    BottomSheetModal: forwardRef(
      ({ children }: { children: ReactNode }, ref) => {
        const [open, setOpen] = useState(false);
        useImperativeHandle(ref, () => ({
          present: () => setOpen(true),
          dismiss: () => setOpen(false),
        }));
        return open ? <div role="dialog">{children}</div> : null;
      },
    ),
  };
});
vi.mock("react-native", () => {
  const View = ({
    children,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
  }) => <div aria-label={accessibilityLabel}>{children}</div>;
  return {
    View,
    useWindowDimensions: () => ({ width: 412, height: 900 }),
    Text: ({
      children,
      style,
    }: {
      children?: ReactNode;
      style?: { color?: string }[] | { color?: string };
    }) => (
      <span
        data-warning={[style].flat().some((s) => s?.color === mocks.warning)}
      >
        {children}
      </span>
    ),
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 },
    Pressable: ({
      children,
      onPress,
      accessibilityLabel,
    }: {
      children?: ReactNode;
      onPress?: () => void;
      accessibilityLabel?: string;
    }) => (
      <button aria-label={accessibilityLabel} onClick={onPress}>
        {children}
      </button>
    ),
  };
});

import { useChatUsageSummary } from "@/lib/chat/useChatUsageSummary";
import { ChatUsageButton } from "./ChatUsageButton";
import { ChatUsageSheet, type ChatUsageSheetRef } from "./ChatUsageSheet";

type SummaryInput = Parameters<typeof useChatUsageSummary>[0];

/**
 * The chip and its sheet with the hook that feeds both, put together as the
 * chat screen does it. So the tests start from what the server answers and end
 * at what a person reads.
 *
 * @param compact - Whether the header also has to show a name.
 */
function Harness({ compact, ...props }: SummaryInput & { compact?: boolean }) {
  const usage = useChatUsageSummary(props);
  const ref = useRef<ChatUsageSheetRef>(null);
  return (
    <>
      {usage ? (
        <ChatUsageButton
          usage={usage}
          compact={compact}
          onPress={() => ref.current?.present()}
        />
      ) : (
        <span>no usage</span>
      )}
      <ChatUsageSheet ref={ref} usage={usage} />
    </>
  );
}

let root: Root;
let container: HTMLElement;
let qc: QueryClient;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prefs = { contextMeter: true, sessionCost: true };
  mocks.request.mockResolvedValue({ usage: totals({ pricedGenerations: 0 }) });
  const { window } = parseHTML(
    '<html><body><div id="root"></div></body></html>',
  );
  for (const [key, value] of Object.entries({
    window,
    document: window.document,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
    Event: window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    vi.stubGlobal(key, value);
  container = window.document.getElementById("root") as unknown as HTMLElement;
  root = createRoot(container);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  await lateReports();
  vi.unstubAllGlobals();
});

function totals(overrides: Partial<UsageTotals> = {}): UsageTotals {
  return {
    generations: 1,
    pricedGenerations: 1,
    inputTokens: 1200,
    uncachedInputTokens: 1200,
    outputTokens: 300,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 1500,
    inputCostNanoUsd: 0,
    outputCostNanoUsd: 0,
    cacheReadCostNanoUsd: 0,
    cacheWriteCostNanoUsd: 0,
    totalCostNanoUsd: 12_000_000,
    ...overrides,
  };
}

function assistant(stats: Record<string, unknown>): UIMessage {
  return {
    id: "assistant-1",
    role: "assistant",
    parts: [{ type: "text", text: "Hello" }],
    metadata: { stats },
  } as UIMessage;
}

const user: UIMessage = {
  id: "user-1",
  role: "user",
  parts: [{ type: "text", text: "Hi" }],
};

/**
 * Draws the harness for a saved chat without messages, unless the test says
 * otherwise, and waits until the server's answer is on the screen. The answer
 * arrives over several turns of the event loop, hence the three waits.
 *
 * @param props - What differs from that chat.
 */
async function render(
  props: Partial<SummaryInput> & { compact?: boolean } = {},
) {
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={qc}>
          <Harness
            chatId="chat-1"
            persisted
            messages={[]}
            {...props}
          />
        </QueryClientProvider>
      </I18nextProvider>,
    );
  });
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/**
 * The header chip, found by how its name for the screen reader begins.
 *
 * @param label - The beginning. It is "Usage:" without turns, and "Turn" with
 *   them.
 * @returns The button, or null if none has such a name.
 */
function button(label = "Usage:") {
  return container.querySelector<HTMLButtonElement>(
    `button[aria-label^="${label}"]`,
  );
}

/**
 * How many parts of the header chip have the warning's color. Text and symbols
 * count alike.
 *
 * @returns The number, or undefined if there is no chip with a turn.
 */
function warnings() {
  return button("Turn")?.querySelectorAll('[data-warning="true"]').length;
}

function dialog() {
  return container.querySelector('[role="dialog"]');
}

it("shows a context ring in the composer and opens a sheet with context and cost sections", async () => {
  mocks.request.mockResolvedValue({
    usage: totals({
      generations: 3,
      pricedGenerations: 2,
      cacheReadTokens: 400,
    }),
    images: totals({ totalCostNanoUsd: 5_000_000 }),
  });
  await render({
    messages: [user, assistant({ contextTokens: 3687, contextWindow: 100000 })],
  });
  expect(mocks.request).toHaveBeenCalledWith("/chat/chat-1/usage");
  const trigger = button();
  expect(trigger?.getAttribute("aria-label")).toBe(
    "Usage: 4% context used; known session cost $0.017. Show details",
  );
  expect(trigger?.querySelector("svg")).not.toBeNull();
  expect(trigger?.textContent).toBe("$0.017+");
  expect(dialog()).toBeNull();

  await act(async () => trigger!.click());
  const text = dialog()?.textContent ?? "";
  expect(text).toContain("Usage");
  expect(text).toContain("4% used");
  expect(text).toContain("Measured at the last response.");
  expect(text).toContain("Used3,687 tokens");
  expect(text).toContain("Remaining96,313 tokens");
  expect(text).toContain("Context window100,000 tokens");
  expect(text).toContain("Session");
  expect(text).toContain("1,500 tokens");
  expect(text).toContain("$0.012+");
  expect(text).toContain("Known cost");
  expect(text).toContain("Cache read400");
  expect(text).not.toContain("Cache write");
  expect(text).toContain("2 of 3 generations have pricing");
  expect(text).toContain("Images");
  expect(text).toContain("1 image");
  expect(text).toContain("$0.005");
});

/**
 * The limits are there to make a person notice that a chat has become
 * expensive. A warning that shows too early, too late, or only in the wide form
 * would defeat them. The test goes through the same numbers four times: under
 * the limits, beside a project's name, over one limit, and over it beside a
 * project's name.
 */
it("shows the turn, and warns once a turn costs more than the limit", async () => {
  // Arrange: 62 turns at 0.47 cents, rising by 0.05. The average may cost up to
  // 1 cent, and the rise has no limit.
  const turns = {
    turns: 62,
    averageNanoUsd: 4_660_000,
    riseNanoUsd: 500_000,
    words: { user: 49, assistant: 226 },
  };
  mocks.request.mockResolvedValue({ usage: totals(), turns });
  mocks.prefs = {
    contextMeter: false,
    sessionCost: true,
    averageCostLimit: 1,
    costRiseLimit: null,
  };

  // Act and Assert: all numbers are there, and none is a warning.
  await render();
  expect(button("Turn 62")?.textContent).toBe(
    "$0.012Turn 62avg 0.47¢+0.05¢49226",
  );
  expect(container.querySelector('[data-icon="person-outline"]')).not.toBeNull();
  expect(warnings()).toBe(0);
  await act(async () => button("Turn 62")!.click());
  const text = dialog()?.textContent ?? "";
  expect(text).toContain("Average per turn0.47¢");
  expect(text).toContain("compared with the 10 before+0.05¢");
  expect(text).toContain("average of the last 5 messages49");
  expect(text).toContain("average of the last 5 replies226");
  expect(text).not.toContain("Over your cost limit");

  // Beside a project's name, only the sheet has the averages.
  await render({ compact: true });
  expect(button("Turn 62")?.textContent).toBe("$0.012Turn 62");
  expect(dialog()?.textContent).toContain("average of the last 5 replies226");

  // Now the rise has a limit just below its value: its number and its arrow
  // change color, and both the chip's name and the sheet say why.
  mocks.prefs = { ...mocks.prefs, costRiseLimit: 0.04 };
  await render();
  expect(button("Turn 62")?.getAttribute("aria-label")).toContain(
    "Over your cost limit",
  );
  expect(warnings()).toBe(2);
  expect(dialog()?.textContent).toContain("Over your cost limit");

  // Without the numbers, an arrow has to say it.
  await render({ compact: true });
  expect(
    button("Turn 62")?.querySelector('[data-icon="trending-up"]'),
  ).not.toBeNull();
});

/**
 * These numbers pass through several forms: durations as a clock, breaks in
 * whole minutes, and the cache as a time that is still left. A mix-up of
 * minutes and seconds, or of the two sides, would look plausible on the screen.
 */
it("shows how long both sides spoke, and counts the cache down", async () => {
  // Arrange: calls of 31 and 12 minutes, two breaks, and a cache that lasts a
  // little less than 25 minutes, so that the rounding shows.
  const minute = 60_000;
  mocks.prefs = { contextMeter: false, sessionCost: true };
  mocks.request.mockResolvedValue({
    usage: totals(),
    turns: { turns: 21, words: { user: 217, assistant: 255 } },
    speaking: {
      userMs: 31 * minute + 5_000,
      assistantMs: 12 * minute,
      userWordsPerMinute: 184,
      assistantWordsPerMinute: 420,
    },
    cache: {
      remainingMs: 24.9 * minute,
      breakAfterMs: 30 * minute,
      breaksMs: [47 * minute, 125 * minute],
    },
  });

  // Act and Assert: the chip has the short forms.
  await render();
  expect(button("Turn 21")?.textContent).toBe(
    "24m$0.012Turn 21217 / 31:05255 / 12:00",
  );

  // Act: the sheet.
  await act(async () => button("Turn 21")!.click());

  // Assert: it has the exact ones. The seconds of the cache are left open, as
  // the test's own clock goes on.
  const text = dialog()?.textContent ?? "";
  expect(text).toContain("You spoke31:05");
  expect(text).toContain("Replies were heard12:00");
  expect(text).toContain("Together43:05");
  expect(text).toContain("Your words per minute184");
  expect(text).toContain("Reply words per minute420");
  expect(text).toMatch(/Cache resets in24:5\d/);
  expect(text).toContain("Breaks longer than 30m2");
  expect(text).toContain("Break 147m");
  expect(text).toContain("Break 22h 05m");

  // Beside a project's name, only the countdown stays.
  await render({ compact: true });
  expect(button("Turn 21")?.textContent).toBe("24m$0.012Turn 21");
});

it("prefers the selected model's context window over the one recorded on the message", async () => {
  mocks.prefs = { contextMeter: true, sessionCost: false };
  await render({
    messages: [user, assistant({ contextTokens: 50000, contextWindow: 100000 })],
    contextWindow: 200000,
  });
  expect(button()?.getAttribute("aria-label")).toBe(
    "Usage: 25% context used. Show details",
  );
  expect(mocks.request).not.toHaveBeenCalled();
});

it("keeps the limit unknown when neither the model nor the message reports a context window", async () => {
  mocks.prefs = { contextMeter: true, sessionCost: false };
  await render({ messages: [user, assistant({ contextTokens: 3687 })] });
  const trigger = button();
  expect(trigger?.getAttribute("aria-label")).toBe(
    "Usage: context limit unknown. Show details",
  );
  expect(trigger?.textContent).toBe("");
  await act(async () => trigger!.click());
  const text = dialog()?.textContent ?? "";
  expect(text).toContain("Limit unknown");
  expect(text).toContain("hasn't reported a context window");
  expect(text).toContain("Used3,687 tokens");
  expect(text).not.toContain("Remaining");
  expect(text).not.toContain("Session");
});

/**
 * The times of a call are known before anything has cost money. Showing them
 * with "nothing yet" below would contradict itself. Catches: a list of what
 * counts as something that forgets the times.
 */
it("does not say there is nothing yet beside the times of a call", async () => {
  const ref = React.createRef<ChatUsageSheetRef>();
  const speaking = { userMs: 5_000, assistantMs: 7_000 };
  await act(async () => root.render(
    <I18nextProvider i18n={i18n}>
      <ChatUsageSheet ref={ref} usage={{ speaking } as never} />
    </I18nextProvider>,
  ));
  await act(async () => ref.current!.present());
  expect(dialog()?.textContent).toContain("0:07");
  expect(dialog()?.textContent).not.toContain(i18n.t("chat.mobile.usage.empty"));
});

it("shows the percentage on the button when the chat has no known cost", async () => {
  await render({
    messages: [user, assistant({ contextTokens: 3687, contextWindow: 100000 })],
  });
  expect(button()?.textContent).toBe("4%");
});

it("shows a cost glyph when the context meter is off but the chat has a recorded cost", async () => {
  mocks.prefs = { contextMeter: false, sessionCost: true };
  mocks.request.mockResolvedValue({ usage: totals() });
  await render({
    messages: [user, assistant({ contextTokens: 3687, contextWindow: 100000 })],
  });
  const trigger = button();
  expect(trigger?.getAttribute("aria-label")).toBe(
    "Usage: session cost $0.012. Show details",
  );
  expect(trigger?.querySelector("svg")).toBeNull();
  expect(trigger?.querySelector('[data-icon="cash-outline"]')).not.toBeNull();
  expect(trigger?.textContent).toBe("$0.012");
  await act(async () => trigger!.click());
  const text = dialog()?.textContent ?? "";
  expect(text).toContain("Cost");
  expect(text).not.toContain("Known cost");
  expect(text).not.toContain("% used");
});

it("renders nothing when both preferences are off, and never requests cost for an unsaved chat", async () => {
  mocks.prefs = { contextMeter: false, sessionCost: false };
  await render({
    messages: [user, assistant({ contextTokens: 3687, contextWindow: 100000 })],
  });
  expect(button()).toBeNull();
  expect(container.textContent).toContain("no usage");
  expect(mocks.request).not.toHaveBeenCalled();

  mocks.prefs = { contextMeter: true, sessionCost: true };
  await render({ persisted: false, messages: [user] });
  expect(button()).toBeNull();
  expect(mocks.request).not.toHaveBeenCalled();
});
