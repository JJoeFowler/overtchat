/**
 * The names and the order of the thinking levels, as the message box, the model
 * picker and the slider show them.
 */

import type { ChatReasoningLevel, ModelReasoningLevel } from "@overtchat/shared";
import type { TFunction } from "i18next";

/**
 * The translation of each level. `as const` keeps the exact keys, so a missing
 * translation is an error when the app is built.
 */
const REASONING_LABEL_KEYS = {
  default: "chat.mobile.modelPicker.reasoningDefault",
  off: "models.thinking.levels.off",
  on: "models.thinking.levels.on",
  minimal: "models.thinking.levels.minimal",
  low: "models.thinking.levels.low",
  medium: "models.thinking.levels.medium",
  high: "models.thinking.levels.high",
  xhigh: "models.thinking.levels.xhigh",
  max: "models.thinking.levels.max",
} as const;

/**
 * Names a level as the model picker does, where "off" is called off.
 *
 * @param level - Any level a chat can have, including "default".
 * @param t - The translation function of the current language.
 * @returns The name in that language.
 */
export function reasoningLabel(
  level: ChatReasoningLevel,
  t: TFunction,
): string {
  return t(REASONING_LABEL_KEYS[level]);
}

/**
 * Names a level beside the message box, where "off" means a quick answer. "Off"
 * alone would leave open what is off, so it reads "Instant" there. All other
 * names are those of `reasoningLabel`.
 *
 * @param level - Any level a chat can have.
 * @param t - The translation function of the current language.
 * @returns The name in that language.
 */
export function effortLabel(level: ChatReasoningLevel, t: TFunction): string {
  return level === "off" ? t("chat.effort.instant") : reasoningLabel(level, t);
}

/**
 * Puts the levels in the order a slider shows them, from the quickest to the
 * most thorough. `reasoningOptionsForControls` already lists levels from low to
 * high, but a model that can only switch has "on" before "off", so "off" is
 * moved to the front. The list passed in stays as it is.
 *
 * @param levels - The levels a model has, in its own order.
 * @returns The same levels, "off" first if there is one.
 */
export function effortOrder(levels: ModelReasoningLevel[]): ModelReasoningLevel[] {
  return levels.includes("off") ? ["off", ...levels.filter((level) => level !== "off")] : levels;
}
