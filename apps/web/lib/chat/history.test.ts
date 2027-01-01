import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import {
  ChatHistoryConflictError,
  messagesForChatRequest,
  reconstructPersistedMessages,
} from "./history";

function message(id: string, role: UIMessage["role"]): UIMessage {
  return { id, role, parts: [{ type: "text", text: id }] };
}

const stored = [
  message("user-1", "user"),
  message("assistant-1", "assistant"),
  message("user-2", "user"),
  message("assistant-2", "assistant"),
];

describe("messagesForChatRequest", () => {
  it("sends only the current intent for a persisted chat", () => {
    expect(messagesForChatRequest(stored, false)).toEqual([stored.at(-1)]);
  });

  it("keeps client-owned temporary chat context intact", () => {
    expect(messagesForChatRequest(stored, true)).toBe(stored);
  });
});

describe("reconstructPersistedMessages", () => {
  it("continues the canonical latest assistant, ignoring client-supplied content", () => {
    const action = { type: "continue" as const, targetAssistantMessageId: "assistant-2" };
    expect(reconstructPersistedMessages({ storedMessages: stored, action,
      requestMessages: [{ ...stored[3], parts: [{ type: "text", text: "fabricated" }] }],
    })).toEqual({ messages: stored, persistUserMessage: false });
    expect(() => reconstructPersistedMessages({ storedMessages: stored,
      requestMessages: [stored[1]], action: { ...action, targetAssistantMessageId: "assistant-1" },
    })).toThrow(ChatHistoryConflictError);
    expect(() => reconstructPersistedMessages({ storedMessages: stored.slice(0, 3),
      requestMessages: [stored[2]], action: { ...action, targetAssistantMessageId: "user-2" },
    })).toThrow(ChatHistoryConflictError);
  });
  /**
   * "Continue" pressed twice sends two requests, each with its own id, so the
   * check for a repeated request doesn't catch the second. If it arrives after
   * the first has ended, no reply is running either, and it would add the same
   * text again. Catches: comparing only the id of the reply.
   */
  it("refuses to continue a reply again from a page that has not seen the first time", () => {
    // Arrange: the page has the reply as it was cut off, the server has it with more.
    const part = (text: string) => [{ type: "step-start" as const }, { type: "text" as const, text }];
    const before = { ...stored[3], parts: part("The first half") };
    const after = { ...before, parts: [...before.parts, ...part(" and the second.")] };
    const action = { type: "continue" as const, targetAssistantMessageId: before.id };
    const request = (saved: UIMessage, shown: UIMessage) => () =>
      reconstructPersistedMessages({ storedMessages: [stored[2], saved], requestMessages: [shown], action });

    // Act and assert: once is fine, the repeat is refused, and so is nothing else.
    expect(request(before, before)).not.toThrow();
    expect(request(after, before)).toThrow(ChatHistoryConflictError);
    expect(request(after, after)).not.toThrow();
    // Stopped by hand, the server may have a few words more in the same step.
    expect(request({ ...before, parts: part("The first half of") }, before)).not.toThrow();
  });
  it("compacts canonical history without adding or replacing a message", () => {
    expect(
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [
          { ...stored.at(-1)!, parts: [{ type: "text", text: "fabricated" }] },
        ],
        action: { type: "compact" },
      }),
    ).toEqual({ messages: stored, persistUserMessage: false });
    expect(() =>
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [stored[0]],
        action: { type: "compact" },
      }),
    ).toThrow(ChatHistoryConflictError);
  });
  it("appends only the requested user turn to canonical stored history", () => {
    const next = message("user-3", "user");

    expect(
      reconstructPersistedMessages({
        storedMessages: stored,
        // A legacy client may upload stale or fabricated history. Only its
        // final user intent is accepted for a saved chat.
        requestMessages: [message("fabricated", "assistant"), next],
        action: { type: "submit" },
      }).messages.map(({ id }) => id),
    ).toEqual(["user-1", "assistant-1", "user-2", "assistant-2", "user-3"]);
  });

  it("replaces an edited user turn and drops its old branch", () => {
    const replacement = message("user-2", "user");

    expect(
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [replacement],
        action: { type: "edit", targetUserMessageId: "user-2" },
      }).messages.map(({ id }) => id),
    ).toEqual(["user-1", "assistant-1", "user-2"]);
  });

  /**
   * A message can be lost on the way and then be sent again as an edit. It must
   * be added, but only behind the message that its writer saw last. Otherwise
   * it would answer something they never read, or land in a chat that went on
   * elsewhere.
   */
  it("adds a message that never arrived, unless the chat went on without it", () => {
    // Sends the lost message again, with a claim about what came before it.
    const edit = (previousMessageId?: string | null) => () =>
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [message("lost", "user")],
        action: { type: "edit", targetUserMessageId: "lost", previousMessageId },
      }).messages.map(({ id }) => id);

    // Act and Assert: with the right claim it comes last. An earlier message,
    // "nothing", and an older client that claims nothing are refused.
    const ids = stored.map(({ id }) => id);
    expect(edit(ids.at(-1))()).toEqual([...ids, "lost"]);
    for (const previous of [ids[0], null, undefined]) expect(edit(previous)).toThrow();
  });

  it("reconstructs regeneration context through the preceding user turn", () => {
    expect(
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [message("user-2", "user")],
        action: {
          type: "regenerate",
          targetAssistantMessageId: "assistant-2",
        },
      }).messages.map(({ id }) => id),
    ).toEqual(["user-1", "assistant-1", "user-2"]);
  });

  it("retries a user turn that already has a saved assistant", () => {
    expect(
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [message("user-2", "user")],
        action: { type: "retry", userMessageId: "user-2" },
      }),
    ).toEqual({
      messages: stored.slice(0, 3),
      persistUserMessage: false,
      truncateFromMessageId: "assistant-2",
    });
  });

  it("retries an older user turn and drops its saved branch", () => {
    expect(
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [message("user-1", "user")],
        action: { type: "retry", userMessageId: "user-1" },
      }),
    ).toEqual({
      messages: [stored[0]],
      persistUserMessage: false,
      truncateFromMessageId: "assistant-1",
    });
  });

  it("retries a user turn that was committed before generation failed", () => {
    const interrupted = stored.slice(0, 3);

    expect(
      reconstructPersistedMessages({
        storedMessages: interrupted,
        requestMessages: [message("user-2", "user")],
        action: { type: "retry", userMessageId: "user-2" },
      }),
    ).toEqual({
      messages: interrupted,
      persistUserMessage: false,
    });
  });

  it("retries a user turn that failed before it was committed", () => {
    const pending = message("user-3", "user");

    expect(
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [pending],
        action: { type: "retry", userMessageId: "user-3" },
      }),
    ).toEqual({
      messages: [...stored, pending],
      persistUserMessage: true,
    });
  });

  it("rejects stale targets instead of regenerating the wrong branch", () => {
    expect(() =>
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [message("user-2", "user")],
        action: {
          type: "regenerate",
          targetAssistantMessageId: "missing",
        },
      }),
    ).toThrow(ChatHistoryConflictError);
  });

  it("rejects a regenerate action whose request user is from another turn", () => {
    expect(() =>
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [message("user-1", "user")],
        action: {
          type: "regenerate",
          targetAssistantMessageId: "assistant-2",
        },
      }),
    ).toThrow(ChatHistoryConflictError);
  });

  it("rejects a submit that reuses a persisted message id", () => {
    expect(() =>
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [message("user-2", "user")],
        action: { type: "submit" },
      }),
    ).toThrow(ChatHistoryConflictError);
  });

  it("rejects retry actions that do not identify the request user", () => {
    expect(() =>
      reconstructPersistedMessages({
        storedMessages: stored,
        requestMessages: [message("user-2", "user")],
        action: { type: "retry", userMessageId: "user-1" },
      }),
    ).toThrow(ChatHistoryConflictError);
  });
});
