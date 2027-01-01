/**
 * Tests of "Copy chat". The clipboard belongs to the person: it may change only
 * when a whole chat can be put there, and only to the chat asked for last.
 * Whatever happens, the screen has to say so, because a clipboard can't be
 * seen.
 */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@overtchat/shared/i18n";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The server's text, the clipboard, and the two kinds of message.
const mocks = vi.hoisted(() => ({
  fetchChatMarkdown: vi.fn(),
  setStringAsync: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: mocks.setStringAsync }));
vi.mock("@/lib/toast", () => ({
  toastSuccess: mocks.toastSuccess,
  toastError: mocks.toastError,
}));
vi.mock("@/components/ui/ConfirmSheet", () => ({ ConfirmSheet: () => null }));
vi.mock("@/components/ui/RenameSheet", () => ({ RenameSheet: () => null }));
vi.mock("@/components/drawer/MoveToProjectSheet", () => ({
  MoveToProjectSheet: () => null,
}));
vi.mock("@/lib/chat/session", () => ({
  useChatSession: () => ({ activeChatId: null, startNewChat: () => {} }),
}));
vi.mock("@/lib/queries/projects", () => ({ useProjects: () => ({}) }));
vi.mock("@/lib/queries/chats", () => {
  // A change that nobody makes in these tests; the hook only needs it to be
  // there.
  const useMutation = () => ({ mutate: () => {}, isPending: false });
  return {
    fetchChatMarkdown: mocks.fetchChatMarkdown,
    STILL_REPLYING: "StillReplyingError",
    useDeleteChat: useMutation,
    useMoveChat: useMutation,
    useRenameChat: useMutation,
    useSetChatPinned: useMutation,
  };
});

import { keepNotes, type DiagnosticNote } from "@overtchat/shared/diagnostics";
import { useChatActions } from "./useChatActions";

let root: Root;

/** What the hook returned, for the tests to call. */
let actions: ReturnType<typeof useChatActions>;

/**
 * A chat as a menu passes it on.
 *
 * @param id - Its id, which the server is asked for.
 * @param title - Its title, which the message shows.
 */
function chat(id: string, title: string) {
  return { id, title, pinned: false, projectId: null };
}

/**
 * The smallest component that uses the hook, because a hook can't run outside
 * of one.
 */
function Probe() {
  actions = useChatActions();
  return null;
}

beforeEach(async () => {
  vi.resetAllMocks();
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", window.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(window.document.getElementById("root") as unknown as HTMLElement);
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <Probe />
      </I18nextProvider>,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

/**
 * The plain case, down to the title in the message: with two chats of similar
 * names, it is the only way to know which one was copied.
 */
it("copies the chat the server has, and says so only once it is on the clipboard", async () => {
  // Arrange: a server that has the chat.
  mocks.fetchChatMarkdown.mockResolvedValue("# Trip\n");

  // Act: tap "Copy chat".
  await act(async () => actions.copyChat(chat("chat", "Trip")));

  // Assert: this chat was asked for, its text went to the clipboard unchanged,
  // and one message names it.
  expect(mocks.fetchChatMarkdown).toHaveBeenCalledExactlyOnceWith("chat");
  expect(mocks.setStringAsync).toHaveBeenCalledExactlyOnceWith("# Trip\n");
  expect(mocks.toastSuccess).toHaveBeenCalledExactlyOnceWith("Chat copied", "Trip");
});

/**
 * A failed copy must not replace what was on the clipboard before, not even
 * with an empty text.
 */
it("leaves the clipboard alone when the chat cannot be read", async () => {
  // Arrange: a chat that is gone.
  const error = new Error("HTTP 404");
  mocks.fetchChatMarkdown.mockRejectedValue(error);

  // Act: tap "Copy chat".
  await act(async () => actions.copyChat(chat("chat", "Trip")));

  // Assert: the clipboard was not touched, and the person sees why.
  expect(mocks.setStringAsync).not.toHaveBeenCalled();
  expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("Couldn't copy chat", error);
});

/**
 * A reply that is still being written is the normal case for somebody who taps
 * "Copy chat" early. The person is told to wait, but the log of errors is for
 * errors. Catches: noting it, and also the opposite, leaving out real ones.
 */
it.each([
  ["StillReplyingError", 0],
  ["Error", 1],
])("notes a chat that could not be copied, but not one that only has to wait: %s", async (name, noted) => {
  // Arrange: the server's answer decides which of the two it is.
  const notes: DiagnosticNote[] = [];
  keepNotes((entry) => notes.push(entry));
  const error = Object.assign(new Error("Wait for the reply"), { name });
  mocks.fetchChatMarkdown.mockRejectedValue(error);

  // Act
  await act(async () => actions.copyChat(chat("chat", "Trip")));

  // Assert: the person sees the reason either way.
  expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("Couldn't copy chat", error);
  expect(notes.filter((entry) => entry.what === "could not copy a chat")).toHaveLength(noted);
  expect(JSON.stringify(notes)).not.toContain("Trip");
});

/**
 * Android's clipboard holds about one megabyte. A very long chat arrives fine
 * and then can't be stored, so a message sent before storing it would be a lie.
 */
it("says when the phone refuses the text, such as a chat too long for its clipboard", async () => {
  // Arrange: the text arrives, and the clipboard refuses it with Android's own
  // error.
  const error = new Error("TransactionTooLargeException");
  mocks.fetchChatMarkdown.mockResolvedValue("long");
  mocks.setStringAsync.mockRejectedValue(error);

  // Act: tap "Copy chat".
  await act(async () => actions.copyChat(chat("chat", "Trip")));

  // Assert: no success is claimed, and the failure is shown.
  expect(mocks.toastSuccess).not.toHaveBeenCalled();
  expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("Couldn't copy chat", error);
});

/**
 * Tapping a long chat by mistake and then the right one is easy to do in a
 * list. If the slow one could finish last, the wrong chat would be pasted.
 */
it("keeps the chat tapped last, even when an earlier one arrives after it", async () => {
  // Arrange: a long chat that arrives when the test says so, and a short one
  // that arrives at once.
  let finishLong = (_: string) => {};
  mocks.fetchChatMarkdown
    .mockReturnValueOnce(new Promise<string>((resolve) => (finishLong = resolve)))
    .mockResolvedValueOnce("short");

  // Act: tap the long one, then the short one, and only then let the long one
  // arrive.
  await act(async () => {
    const long = actions.copyChat(chat("long", "Long"));
    await actions.copyChat(chat("short", "Short"));
    finishLong("long");
    await long;
  });

  // Assert: only the short chat reached the clipboard, and only it was
  // announced.
  expect(mocks.setStringAsync).toHaveBeenCalledExactlyOnceWith("short");
  expect(mocks.toastSuccess).toHaveBeenCalledExactlyOnceWith("Chat copied", "Short");
});
