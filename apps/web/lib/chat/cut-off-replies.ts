/**
 * Makes replies that were stopped usable for the messages after them. OpenAI
 * gives each part of a reply an ID, and a later request can name the ID instead
 * of repeating the part. For a stopped reply, OpenAI has nothing under that ID,
 * and the request would fail.
 */

import type { UIMessage } from "ai";

type Part = UIMessage["parts"][number];

/** What a provider can look an earlier output up by, or decrypt it with. */
const STORED_OUTPUT_KEYS = ["itemId", "reasoningEncryptedContent"];

/**
 * Removes the IDs and the encrypted reasoning from what a provider said about a
 * part. Everything else stays, such as the phase a text belongs to, since it
 * may matter to the provider.
 *
 * @param metadata - The part's metadata: an object of values for each provider.
 *   Anything else is returned as it is.
 * @returns A copy without the entries in `STORED_OUTPUT_KEYS`.
 */
function withoutStoredOutput(metadata: unknown): unknown {
  if (typeof metadata !== "object" || metadata === null) return metadata;
  return Object.fromEntries(
    Object.entries(metadata).map(([provider, values]) => [
      provider,
      typeof values === "object" && values !== null && !Array.isArray(values)
        ? Object.fromEntries(
            Object.entries(values).filter(
              ([key]) => !STORED_OUTPUT_KEYS.includes(key),
            ),
          )
        : values,
    ]),
  );
}

/**
 * Makes one part independent of what the provider stored. Tool calls keep their
 * metadata under another name than texts and reasoning, so both are looked at.
 *
 * @param part - A part of a reply, which isn't changed.
 * @returns A copy that names nothing at the provider.
 */
function replayedAsText(part: Part): Part {
  const replayed: Record<string, unknown> = { ...part };
  for (const key of ["providerMetadata", "callProviderMetadata"]) {
    if (replayed[key]) replayed[key] = withoutStoredOutput(replayed[key]);
  }
  return replayed as Part;
}

/**
 * Makes the last step of a stopped reply independent of the provider.
 *
 * OpenAI refuses reasoning that arrives without the output that followed it,
 * and never kept the outputs of a request that was stopped. Without its ID and
 * encrypted content, reasoning is left out of later requests and text is sent
 * as plain text. Each step is one request, so the steps before it finished and
 * stay as they are.
 *
 * It is done when the reply is saved, because only then is it known that
 * somebody stopped it.
 *
 * @param parts - All parts of the reply, which aren't changed.
 * @returns New parts in the same order. Without any mark of a step, all of them
 *   count as the last one.
 */
export function withStoppedStepAsText(parts: Part[]): Part[] {
  const lastStep = parts.findLastIndex((part) => part.type === "step-start");
  return parts.map((part, index) =>
    index < lastStep ? part : replayedAsText(part),
  );
}
