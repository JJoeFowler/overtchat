import { BUILT_IN_PROMPT_KEYS, withBuiltInPrompt } from "@overtchat/shared";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { DEFAULT_BUILT_IN_PROMPTS } from "./built-in-prompts";

/**
 * Administrators can read the app's instructions and replace them for each
 * model.
 */
describe("built-in instructions", () => {
  /**
   * A new part without a text would show an empty box, as if the app gave no
   * instructions at all.
   */
  it("shows a text for every part", () => {
    for (const key of BUILT_IN_PROMPT_KEYS) expect(DEFAULT_BUILT_IN_PROMPTS[key].trim()).not.toBe("");
  });

  /**
   * If the app's own words were stored, that model would keep them forever and
   * miss every later improvement. An empty text is something else: it means
   * that the part should be left out.
   */
  it("stores only what differs from the app's own text", () => {
    // Act and Assert: a text of one's own is stored.
    const own = withBuiltInPrompt(null, "voice", "Speak like a pirate.", "App");
    expect(own).toEqual({ voice: "Speak like a pirate." });
    // Act and Assert: an empty one is stored too, beside the first.
    expect(withBuiltInPrompt(own, "webSearch", "", "App")).toEqual({ voice: "Speak like a pirate.", webSearch: "" });
    // Act and Assert: going back to the app's words removes the entry, and with
    // the last one everything.
    expect(withBuiltInPrompt(own, "voice", "App", "App")).toBeNull();
  });
});
