/**
 * Tests how a touch becomes a level of thinking. The slider is made by hand,
 * without the phone's own control, so nobody else tests where its stops begin
 * and end.
 */

import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { afterEach, expect, it, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@overtchat/shared/i18n";

/**
 * What the slider gave to its track: the handlers a touch would call, and the
 * text a screen reader would say.
 */
let track: Record<string, (event: unknown) => void> & { accessibilityValue: { text: string } };

vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("@/lib/theme", () => ({ useTheme: () => ({ colors: {}, fonts: {} }) }));
vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode; accessibilityRole?: string }) => {
    if (props.accessibilityRole === "adjustable") track = props as unknown as typeof track;
    return <div>{props.children}</div>;
  },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  StyleSheet: { create: (value: unknown) => value },
}));

import { EffortSlider } from "./EffortSlider";

afterEach(() => vi.unstubAllGlobals());

/**
 * A mistake in the division would choose the level next to the one touched,
 * which looks like an unreliable control. The test also catches a slider that
 * saves the same level over and over while the finger rests, and one that
 * breaks when it is touched before it has been measured.
 */
it("picks the level under the finger, and one step at a time for a screen reader", async () => {
  // Arrange: a slider with four levels, of which the third is chosen, in a page
  // made for this test.
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  for (const [key, value] of Object.entries({
    window, document: window.document, navigator: window.navigator,
    HTMLElement: window.HTMLElement, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true,
  })) vi.stubGlobal(key, value);
  const onChange = vi.fn();
  const root = createRoot(window.document.getElementById("root") as unknown as HTMLElement);
  await act(async () => root.render(
    <I18nextProvider i18n={i18n}>
      <EffortSlider levels={["off", "low", "medium", "high"]} level="medium" onChange={onChange} />
    </I18nextProvider>,
  ));
  /**
   * A touch at this distance from the track's left edge, in points. The real
   * event has much more in it, but the slider only looks at the place.
   */
  const touch = (locationX: number) => ({ nativeEvent: { locationX } });

  // Act: a touch before the track has a width. After that, with 400 points for
  // four levels, touches in the first, second and third part, one past the
  // right end, and one step down by a screen reader.
  track.onResponderGrant!(touch(10));
  expect(onChange).not.toHaveBeenCalled(); // Not measured yet.
  track.onLayout!({ nativeEvent: { layout: { width: 400 } } });
  track.onResponderGrant!(touch(10));
  track.onResponderMove!(touch(150));
  track.onResponderMove!(touch(250)); // The level it already has.
  track.onResponderMove!(touch(900));
  track.onAccessibilityAction!({ nativeEvent: { actionName: "decrement" } });

  // Assert: each new level once, without the touch on the level already chosen.
  // The step down starts from "medium", since this test never passes a new
  // level back.
  expect(onChange.mock.calls.flat()).toEqual(["off", "low", "high", "low"]);
  expect(track.accessibilityValue.text).toBe("Medium");
  await act(async () => root.unmount());
});
