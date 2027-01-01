import type { ModelCapabilities } from "@overtchat/shared";
import { describe, expect, it } from "vitest";
import { withConfiguredReasoningDefault } from "./configured-reasoning";

/** A model with three efforts whose thinking can also be switched off. */
const capabilities = {
  reasoningControls: { toggle: true, efforts: ["low", "medium", "high"], defaultLevel: "medium" },
} as unknown as ModelCapabilities;
/** A model that always thinks, and with fewer efforts. */
const noOff = {
  reasoningControls: { toggle: false, efforts: ["low", "medium"], defaultLevel: "medium" },
} as unknown as ModelCapabilities;

/**
 * The apps send a level with every message. If the administrator's choice were
 * missed, the catalog's default would be sent in its place, and nobody would
 * see that the choice doesn't count.
 */
describe("the configured level of thinking", () => {
  /**
   * Each provider has its own name for the effort, so one that is forgotten
   * would be ignored without an error. The last three have no choice that the
   * model can follow, and must not offer a level that it lacks.
   */
  it.each([
    ["the effort in the provider options", capabilities, { reasoningEffort: "low" }, "low"],
    ["effort, as some providers call it", capabilities, { effort: "high" }, "high"],
    ["the name in OpenAI's own requests", capabilities, { reasoning_effort: "low" }, "low"],
    ["OpenRouter's reasoning", capabilities, { reasoning: { effort: "high" } }, "high"],
    ["Google's thinking level", capabilities, { thinkingConfig: { thinkingLevel: "low" } }, "low"],
    ["none as off", capabilities, { reasoningEffort: "none" }, "off"],
    ["the catalog's default when a model can't be turned off", noOff, { reasoningEffort: "none" }, "medium"],
    ["the catalog's default for an effort the model lacks", capabilities, { reasoningEffort: "max" }, "medium"],
    ["the catalog's default without options", capabilities, null, "medium"],
  ])("uses %s", (_name, given, options, expected) => {
    // Act and Assert: the default level is the one that the apps preselect.
    expect(withConfiguredReasoningDefault(given, options)?.reasoningControls?.defaultLevel).toBe(expected);
  });

  /**
   * "Default level" in the settings of a model is the administrator's plainest
   * word on this. Catches: options that overrule it, while the settings still
   * show the level that no longer counts.
   */
  it("keeps the default level that was chosen under Thinking", () => {
    // Arrange: "high" under Thinking, and an effort in the options as well.
    const chosen = { defaultLevel: "high", requests: { low: { reasoning_effort: "low" }, high: { reasoning_effort: "high" } } };
    const given = {
      reasoningControls: { toggle: false, efforts: ["low", "high"], defaultLevel: "high" },
    } as unknown as ModelCapabilities;

    // Act and Assert
    expect(withConfiguredReasoningDefault(given, { reasoningEffort: "low" }, chosen)?.reasoningControls?.defaultLevel).toBe("high");
  });
});
