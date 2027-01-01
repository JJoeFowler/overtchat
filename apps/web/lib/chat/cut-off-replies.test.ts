/**
 * Checks what OpenAI is sent for replies that were stopped. The request is
 * built by the real AI SDK and caught before it leaves, because the mistake was
 * in how the SDK uses what is stored, which a replaced SDK would never show.
 */

import { convertToModelMessages, streamText, type UIMessage } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withStoppedStepAsText } from "./cut-off-replies";
import { createConfiguredLanguageModel } from "@/lib/providers/server/registry";

vi.mock("server-only", () => ({}));

type Part = UIMessage["parts"][number];

// The mark at the beginning of each step of a reply.
const stepStart = { type: "step-start" } as Part;

/**
 * A text as OpenAI's provider stores it.
 *
 * @param value - The words.
 * @param itemId - OpenAI's ID for it.
 * @param state - "streaming" for a text that was stopped in the middle.
 * @returns The part of the reply.
 */
function text(value: string, itemId: string, state: "done" | "streaming" = "done"): Part {
  return { type: "text", text: value, state, providerMetadata: { openai: { itemId } } };
}

/**
 * Reasoning as OpenAI's provider stores it. The words are empty, because OpenAI
 * sends them only in encrypted form.
 *
 * @param itemId - OpenAI's ID for it.
 * @param reasoningEncryptedContent - The encrypted reasoning, or null for a
 *   reply from before it was asked for.
 * @returns The part of the reply.
 */
function reasoning(itemId: string, reasoningEncryptedContent: string | null = "encrypted"): Part {
  return {
    type: "reasoning",
    text: "",
    state: "done",
    providerMetadata: { openai: { itemId, reasoningEncryptedContent } },
  };
}

/**
 * What OpenAI is sent for a saved reply when the chat goes on after it.
 *
 * The model is set up as in the app. `fetch` keeps the request and answers with
 * an error, since nothing after the request matters here.
 *
 * @param reply - The parts of the saved reply.
 * @param model - The model that gets it.
 * @param providerOptions - Options that an administrator has set.
 * @returns Whether OpenAI should store the request, what else is asked for, and
 *   what is sent between the question before and the one after.
 */
async function sentReply(
  reply: Part[],
  { model = "gpt-5", providerOptions }: { model?: string; providerOptions?: Record<string, unknown> } = {},
) {
  let body: { store?: boolean; include?: string[]; input: unknown[] } = { input: [] };
  vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    return new Response("{}", { status: 400 });
  });

  const configured = createConfiguredLanguageModel({
    providerId: "openai",
    apiFormat: "auto",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "test",
    model,
    providerOptions,
  });

  const result = streamText({
    model: configured.model,
    providerOptions: configured.providerOptions,
    messages: await convertToModelMessages([
      { role: "user", parts: [{ type: "text", text: "Question" }] },
      { role: "assistant", parts: reply },
      { role: "user", parts: [{ type: "text", text: "Next question" }] },
    ]),
    maxRetries: 0,
    onError: () => {},
  });
  await result.consumeStream({ onError: () => {} });

  return { store: body.store, include: body.include, reply: body.input.slice(1, -1) };
}

/**
 * A text of a reply as it has to be in the request to OpenAI: in full, and with
 * OpenAI's ID if there is one.
 *
 * @param value - The words.
 * @param id - OpenAI's ID for it.
 * @returns The entry of the request.
 */
const sentText = (value: string, id?: string) => ({
  role: "assistant",
  content: [{ type: "output_text", text: value }],
  ...(id ? { id } : {}),
});

afterEach(() => vi.unstubAllGlobals());

/**
 * A stopped reply once made every later message of its chat fail: OpenAI was
 * asked for a part under an ID that it had never stored.
 */
describe("replies sent back to OpenAI", () => {
  /**
   * Shows why the app no longer lets OpenAI store replies. If a new version of
   * the SDK behaved differently, this test would tell that the precautions
   * could go.
   */
  it("shows the problem: with stored replies, OpenAI is asked for one it never kept", async () => {
    // Arrange: a reply that was stopped in the middle of a sentence.
    const saved = [stepStart, text("Half an ans", "msg_1", "streaming")];

    // Act and Assert: with storing switched on, only the ID is sent and not the
    // words.
    expect((await sentReply(saved, { providerOptions: { store: true } })).reply)
      .toEqual([{ type: "item_reference", id: "msg_1" }]);
  });

  /**
   * Chats that were already broken must work again, without changing what is
   * stored.
   */
  it("sends the words of a cut-off reply that was saved before the fix", async () => {
    // Arrange: such a reply, still with its ID and with reasoning that can't be
    // used.
    const saved = [stepStart, reasoning("rs_1", null), text("Half an ans", "msg_1", "streaming")];

    expect(await sentReply(saved))
      .toMatchObject({ store: false, reply: [sentText("Half an ans", "msg_1")] });
  });

  /**
   * Since OpenAI stores nothing, the reasoning has to be sent along, or the
   * model would forget between two messages why it said something. The SDK
   * knows the first of the two as a reasoning model, but not the second, for
   * which the app has to ask itself.
   */
  it.each(["gpt-5", "gpt-6.1-sol"])("sends finished replies of %s in full, with their reasoning", async (model) => {
    // Act: go on after a finished reply.
    const { include, reply } = await sentReply(
      [stepStart, reasoning("rs_1"), text("An answer", "msg_1")], { model },
    );

    // Assert: the next reasoning is asked for, and the last one is sent back.
    expect(include).toEqual(["reasoning.encrypted_content"]);
    expect(reply).toEqual([
      expect.objectContaining({ type: "reasoning", encrypted_content: "encrypted" }),
      sentText("An answer", "msg_1"),
    ]);
  });
});

/** Such a model could refuse the request because of it. */
it("does not ask a model without reasoning for it", async () => {
  expect((await sentReply([stepStart, text("An answer", "msg_1")], { model: "gpt-4.1" })).include)
    .toBeUndefined();
});

/** What is done to a reply when it is saved after a stop. */
describe("withStoppedStepAsText", () => {
  /**
   * OpenAI refuses reasoning without the output it led to, so it would break
   * the chat even though its content is complete.
   */
  it("leaves out reasoning that was stopped before any text followed it", async () => {
    // Arrange: a finished step, and one that was stopped while the model was
    // thinking.
    const parts = [stepStart, text("Let me look.", "msg_1"), stepStart, reasoning("rs_2")];

    // Act and Assert: untouched, the reasoning would be sent.
    expect((await sentReply(parts)).reply).toHaveLength(2);
    // Act and Assert: afterwards only the finished step is, and it still has
    // its ID.
    expect((await sentReply(withStoppedStepAsText(parts))).reply)
      .toEqual([sentText("Let me look.", "msg_1")]);
  });

  /**
   * Tool calls have their metadata under another name, which is easily
   * forgotten. Removing everything would be too much: without its phase, a text
   * could be taken for something else.
   */
  it("covers a tool call's ID and keeps what the provider says besides IDs", () => {
    // Arrange: a stopped step with a tool call and a text, without a mark at
    // its beginning.
    const call = {
      type: "tool-web_search", toolCallId: "call-1", state: "input-available", input: {},
      callProviderMetadata: { openai: { itemId: "fc_1" } },
    } as unknown as Part;
    const answer = {
      type: "text", text: "Half", state: "streaming",
      providerMetadata: { openai: { itemId: "msg_1", phase: "final_answer" } },
    } as Part;

    expect(withStoppedStepAsText([call, answer])).toEqual([
      { ...call, callProviderMetadata: { openai: {} } },
      { ...answer, providerMetadata: { openai: { phase: "final_answer" } } },
    ]);
  });

  /**
   * The same parts are still on their way to the screen when the reply is
   * saved.
   */
  it("does not change the parts it was given", () => {
    // Arrange: a stopped reply and a copy to compare with.
    const parts = [stepStart, text("Half", "msg_1", "streaming")];
    const before = structuredClone(parts);
    withStoppedStepAsText(parts);

    // Assert: nothing changed, and a reply that was stopped before it began
    // doesn't fail either.
    expect(parts).toEqual(before);
    expect(withStoppedStepAsText([])).toEqual([]);
  });
});
