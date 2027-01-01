import {
  REASONING_EFFORTS,
  type ModelCapabilities,
  type ModelReasoningLevel,
  type ReasoningEffort,
} from "@overtchat/shared";
import { readReasoningOverride } from "./reasoning-override";

/**
 * Makes the effort in a model's provider options its default level. The apps
 * send a level with every message, so without this they would send the
 * catalog's default and the administrator's choice would never count.
 *
 * An administrator can also choose the levels and a "Default level" under
 * Thinking, on the same page. That is the plainer word of the two, and the page
 * goes on showing it, so it stays, and the options don't count then. A level
 * that a person picked in the chat comes before both, because the apps only
 * take the default when nothing was picked.
 *
 * The choice only counts if the model offers it. "none" becomes the level
 * `off`, for models whose thinking can be switched off, and any other word has
 * to be one of the efforts listed for the model. Otherwise the capabilities
 * stay as they are.
 *
 * @param capabilities - What is known about the model. Never changed.
 * @param providerOptions - The options from the models page.
 * @param reasoningOverride - What was chosen under Thinking, as it is stored.
 *   Nothing, or something that can't be read, counts as no choice.
 * @returns The capabilities, as a copy if the default was set.
 */
export function withConfiguredReasoningDefault(
  capabilities: ModelCapabilities | undefined,
  providerOptions: Record<string, unknown> | null,
  reasoningOverride?: unknown,
): ModelCapabilities | undefined {
  // The capabilities already have the default level from there.
  if (readReasoningOverride(reasoningOverride)) return capabilities;
  const controls = capabilities?.reasoningControls;
  const configured = configuredEffort(providerOptions);
  if (!controls || typeof configured !== "string") return capabilities;

  const defaultLevel: ModelReasoningLevel | undefined =
    configured === "none"
      ? controls.toggle ? "off" : undefined
      : REASONING_EFFORTS.includes(configured as ReasoningEffort) &&
          controls.efforts?.includes(configured as ReasoningEffort)
        ? (configured as ReasoningEffort)
        : undefined;
  if (!defaultLevel) return capabilities;
  return { ...capabilities, reasoningControls: { ...controls, defaultLevel } };
}

/**
 * Finds the effort in a model's options. The providers have different names for
 * it: some take it at the top, others inside `reasoning` or `thinkingConfig`.
 *
 * @param options - The options from the models page, or null.
 * @returns The first one that is set, in the order below. An administrator
 *   types the options, so it can be anything.
 */
function configuredEffort(options: Record<string, unknown> | null): unknown {
  // Reads a value one level down. Most options don't have the group called
  // `name`, and the answer is then undefined.
  const inside = (name: string, key: string) =>
    (options?.[name] as Record<string, unknown> | null | undefined)?.[key];
  return (
    options?.reasoningEffort ??
    options?.reasoning_effort ??
    options?.effort ??
    inside("reasoning", "effort") ??
    inside("thinkingConfig", "thinkingLevel")
  );
}
