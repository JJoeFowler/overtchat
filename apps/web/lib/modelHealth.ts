import "server-only";
import { generateText, tool } from "ai";
import { z } from "zod";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { isProviderConfigurationError } from "@/lib/providers/server/errors";
import { createConfiguredLanguageModel } from "@/lib/providers/server/registry";
import type { ProviderModelConfig } from "@/lib/providers/server/types";

const CONNECTION_CHECK_TOOL_NAME = "connection_check";
const connectionCheckTools = {
  [CONNECTION_CHECK_TOOL_NAME]: tool({
    description: "Confirm that this model can call an application tool.",
    inputSchema: z.object({}),
    execute: async () => ({ ok: true }),
  }),
};

export type PingResult =
  | {
      ok: true;
      text: string;
      elapsedMs: number;
      inputTokens: number | null;
      outputTokens: number | null;
    }
  | {
      ok: false;
      error: string;
      elapsedMs: number;
      kind: "configuration" | "upstream";
    };

/**
 * Tests a model for the settings by asking it something small.
 *
 * A model that may use tools has to call one, since a model can answer and
 * still not support tools. A model without tools is asked to say hi. The answer
 * is limited to 64 tokens and the wait to 30 seconds, because this is only a
 * test.
 *
 * The model is built in the same way as for a chat, so options and headers that
 * don't work are found, too. A failure is an answer and not an error, and it is
 * noted in the log with how long it took.
 *
 * @param config - The model's settings, from the form or as they are saved.
 * @returns The answer with its time and tokens. After a failure, the error as
 *   text and its `kind`: `configuration` if the settings can't work, `upstream`
 *   for everything else, such as a provider that refuses. Never rejects.
 */
export async function pingModel(
  config: ProviderModelConfig,
): Promise<PingResult> {
  const started = Date.now();
  try {
    const { model, providerOptions } = createConfiguredLanguageModel(config);
    const verifyToolCalling = config.toolCallingEnabled !== false;
    const result = await generateText({
      model,
      ...(verifyToolCalling
        ? {
            instructions: `Call ${CONNECTION_CHECK_TOOL_NAME} exactly once.`,
            prompt: "Verify this model connection.",
            tools: connectionCheckTools,
            toolChoice: "required" as const,
          }
        : { prompt: "Say hi in one short sentence." }),
      maxOutputTokens: 64,
      abortSignal: AbortSignal.timeout(30_000),
      providerOptions,
    });

    if (
      verifyToolCalling &&
      !result.toolCalls.some(
        (toolCall) => toolCall.toolName === CONNECTION_CHECK_TOOL_NAME,
      )
    ) {
      throw new Error(
        "Connection succeeded, but the model did not call the required test tool. Turn off Tool calling if this model does not support tools.",
      );
    }

    return {
      ok: true,
      text: verifyToolCalling ? "Tool calling verified." : result.text.trim(),
      elapsedMs: Date.now() - started,
      inputTokens: result.usage?.inputTokens ?? null,
      outputTokens: result.usage?.outputTokens ?? null,
    };
  } catch (err) {
    noteErrorKind("models", "testing a model failed", err, { elapsedMs: Date.now() - started });
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      elapsedMs: Date.now() - started,
      kind: isProviderConfigurationError(err) ? "configuration" : "upstream",
    };
  }
}
