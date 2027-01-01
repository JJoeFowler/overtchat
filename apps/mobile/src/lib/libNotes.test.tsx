/**
 * Tests of the parts of `lib` that note a failure and have no tests of that
 * beside them, with the device standing in and a server that fails: each test
 * causes the failure, then reads the log.
 *
 * A fault on the phone that is only caught leaves no trace. A test here fails
 * if a note is missing, comes twice or quotes something private, and also if
 * noting changed what the code does after a failure. How the parts work when
 * nothing fails is not tested here.
 */

import React, { act, useEffect, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Application from "expo-application";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import * as Sharing from "expo-sharing";
import * as SQLite from "expo-sqlite";
import { Alert, Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@overtchat/shared/i18n";
import { useChatActions } from "@/components/chat/useChatActions";
import { AgentSessionStream } from "@/lib/agents/stream";
import { snapshot } from "@/lib/agents/test-fixtures";
import { useAgentTurnReview } from "@/lib/agents/turnReview";
import { sessionResponseGuard } from "@/lib/auth/sessionResponseGuard";
import { useAttachments } from "@/lib/chat/useAttachments";
import { useChatGeneration } from "@/lib/chat/useChatGeneration";
import { useSharedContent } from "@/lib/chat/useSharedContent";
import { clearCachedImages } from "@/lib/imageCache";
import {
  changeNotificationPreferences,
  notificationSettings,
  revokeNotifications,
  setActiveNotificationScope,
  showNotificationIntro,
  syncNotifications,
} from "@/lib/notifications/client";
import { useSetAgentSessionPin, useSetAgentSessionRead } from "@/lib/queries/agents";
import { useReadChatReplies } from "@/lib/queries/chats";
import { attachDeviceCache } from "@/lib/queries/deviceCache";
import { deviceCacheStorage } from "@/lib/queries/deviceCacheStore";
import { queryKeys } from "@/lib/queries/keys";
import { useReadScheduledResults } from "@/lib/queries/scheduledTasks";
import { recordAgentTurn, recordReply, requestReviewIfDue } from "@/lib/storeReview";
import { useWindowControlsInset } from "@/lib/windowControls";
import { called, fail, failure, fakes, reset, show, use } from "@/testing/fakes";
import { expectKind, expectNote, log, startLog } from "@/testing/notes";

// The server and secure storage. `request` also stands for every other call
// that has to fail, such as those of the clipboard and the pictures.
const { request, store } = vi.hoisted(() => ({
  request: vi.fn(),
  store: { getItem: vi.fn(), setItem: vi.fn(), deleteItemAsync: vi.fn() },
}));
vi.mock("@/lib/api", () => ({
  getApiBase: () => "https://chat.example",
  authFetch: request,
  uploadFile: request,
  uploadArchive: request,
}));
vi.mock("@/lib/toast", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/session", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ui/ConfirmSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ui/RenameSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/drawer/MoveToProjectSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("react-native", async () =>
  (await import("@/testing/fakes")).reactNative({ Platform: { OS: "ios", isPad: true } }),
);
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({ addListener: () => ({ remove() {} }), getInset: request }),
}));
vi.mock("expo-application", () => ({ getInstallationTimeAsync: vi.fn() }));
vi.mock("expo-clipboard", () => ({ setStringAsync: request }));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { version: "1", extra: { eas: { projectId: "project" } } } },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "device" }));
vi.mock("expo-file-system", () => ({ Directory: class {}, File: class {}, Paths: {} }));
vi.mock("expo-image", () => ({ Image: { clearMemoryCache: request, clearDiskCache: request } }));
vi.mock("expo-network", () => ({
  getNetworkStateAsync: vi.fn(),
  addNetworkStateListener: () => ({ remove() {} }),
}));
vi.mock("expo-notifications", () => ({
  AndroidImportance: {},
  IosAuthorizationStatus: {},
  setNotificationHandler() {},
  clearLastNotificationResponse: vi.fn(),
  dismissAllNotificationsAsync: vi.fn(async () => {}),
  getExpoPushTokenAsync: vi.fn(),
  getPermissionsAsync: async () => ({ granted: true }),
}));
vi.mock("expo-router", async () => (await import("@/testing/fakes")).router());
vi.mock("expo-router/react-navigation", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-secure-store", () => store);
vi.mock("expo-sharing", () => ({
  getSharedPayloads: vi.fn(() => []),
  getResolvedSharedPayloadsAsync: vi.fn(),
  clearSharedPayloads: vi.fn(),
}));
vi.mock("expo-sqlite", () => ({ openDatabaseAsync: vi.fn(), deleteDatabaseAsync: async () => {} }));
vi.mock("expo-store-review", () => ({}));

/** Gives promises that nobody waits for a few milliseconds to end. */
const tick = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });

/**
 * The query client of the current test, without repeated attempts, so a failure
 * is final at once.
 */
let client: QueryClient;

/**
 * Runs a hook inside a component, as hooks can't run by themselves, and waits
 * for what it starts.
 *
 * @param hook - Called at every drawing. What it returns is drawn, which some
 *   hooks need for their sheets.
 */
async function run(hook: () => unknown): Promise<void> {
  // The component that calls the hook.
  function Host() {
    return hook() as ReactNode;
  }
  await show(
    <QueryClientProvider client={client}>
      <Host />
    </QueryClientProvider>,
  );
  await tick();
}

/**
 * A server that never answers. The request ends only when the app stops it,
 * with an error, as a real one does.
 */
const untilStopped = (_: string, signal: AbortSignal) =>
  new Promise<Response>((_resolve, reject) =>
    signal.addEventListener("abort", () => reject(new Error("aborted"))),
  );

// Everything fails at first, except the network's state.
beforeEach(() => {
  startLog();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  request.mockReset().mockImplementation(fail);
  store.getItem.mockReset().mockReturnValue(null);
  store.setItem.mockReset();
  vi.mocked(Alert.alert).mockClear();
  vi.mocked(Network.getNetworkStateAsync).mockReset().mockResolvedValue({ isConnected: true });
});
afterEach(async () => {
  vi.useRealTimers();
  await reset();
  client.clear();
});

/**
 * Coding agents: changes to the session list, and the connection to a session,
 * which tries again by itself and could fill the log while it does.
 */
describe("agents", () => {
  // Makes one change as soon as the component is there.
  function useChange<T>(mutate: (change: T) => void, change: T): void {
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => mutate(change), []);
  }
  // Both changes show at once and are taken back if the server refuses. Without
  // a note, the drawer would just jump back.
  it.each<[string, () => void]>([
    ["could not mark a session as read", () => useChange(useSetAgentSessionRead().mutate, { sessionId: "s", read: true })],
    ["could not pin or unpin a session", () => useChange(useSetAgentSessionPin().mutate, { sessionId: "s", change: { pinned: true } as never })],
  ])("notes: %s", async (what, hook) => {
    // Arrange: a way to see that the list is loaded anew.
    const refreshed = vi.spyOn(client, "invalidateQueries");

    // Act: make the change against a server that fails.
    await run(hook);

    // Assert: one note, and one reload, which is what brings the old state
    // back.
    expectKind("agents", what, failure);
    expect(refreshed).toHaveBeenCalledTimes(1);
  });

  /**
   * The lookup only serves the rating prompt, so its failure shows nowhere
   * else.
   */
  it("notes a finished turn that could not be looked up", async () => {
    // Arrange and Act: a session that is idle, which starts the lookup.
    await run(() => useAgentTurnReview("s", "idle", true));

    // Assert: it is noted, and the hook threw nothing.
    expectKind("agents", "could not look up a finished turn", failure);
  });

  /**
   * Opens the connection to a session and collects what it reports.
   *
   * @param answer - What the server does with each request.
   * @param initial - What the phone already knows of the session.
   */
  function open(answer: (path: string, signal: AbortSignal) => Promise<Response>, initial?: object) {
    const statuses: unknown[][] = [];
    const stream = new AgentSessionStream({
      id: "session",
      request: answer,
      // Not looked at here.
      onReplica() {},
      onStatus: (...status) => statuses.push(status),
      initial: initial as never,
    });
    stream.start();
    return { stream, statuses };
  }

  /**
   * The connection tries again for as long as it is lost. A note for each
   * attempt would push everything else out of the log.
   */
  it("notes a lost session once, however often it tries again", async () => {
    // Arrange: a server that can't be reached.
    vi.useFakeTimers();
    const asked = vi.fn(fail);
    const { stream, statuses } = open(asked);

    // Act: half a minute, long enough for several attempts.
    await vi.advanceTimersByTimeAsync(30_000);

    // Assert: it did try more than twice, there is still one note, and the
    // screen is told that it goes on trying, with the reason.
    expect(asked.mock.calls.length).toBeGreaterThan(2);
    expectKind("agents", "lost the connection to a session", failure);
    expect(log()).toHaveLength(1);
    expect(statuses.at(-1)).toEqual(["reconnecting", failure.message]);
    stream.stop();
  });

  /**
   * A dead connection and a closed screen both end in a stopped request. Only
   * the first is a failure.
   */
  it("notes a session that went silent, not one that was left", async () => {
    // Arrange: a session that is left at once, on a server that never answers.
    vi.useFakeTimers();
    open(untilStopped).stream.stop();

    // Act and Assert: a minute later, nothing was noted.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(log()).toEqual([]);

    // Act: the same without leaving, for the minute that the silence may last.
    const { stream } = open(untilStopped);
    await vi.advanceTimersByTimeAsync(60_000);

    // Assert: now it is noted.
    expectNote("agents", "a session went silent");
    stream.stop();
  });

  /**
   * If an answer doesn't fit what the phone has, asking from the same place
   * gives the same answer again. The session would never open, with one failed
   * attempt after the other.
   */
  it("notes a session that can't go on from its cursor, and reads it whole next", async () => {
    // Arrange: the phone has a place in one history, and the server answers
    // with a place in another.
    vi.useFakeTimers();
    const asked = vi.fn<(path: string, signal: AbortSignal) => Promise<Response>>(untilStopped).mockImplementationOnce(async () =>
      Response.json({ sync: { reset: false, cursor: { epoch: "other", sequence: 9 }, events: [] } }),
    );
    const { stream } = open(asked, { snapshot: snapshot(), cursor: { epoch: "epoch", sequence: 1 } });

    // Act: give it time for the next attempt.
    await vi.advanceTimersByTimeAsync(10_000);

    // Assert: it is noted with its stack, and only the first request names the
    // old place, so the second reads the session whole.
    expectNote("agents", "could not open a session from its cursor", { stack: expect.any(String) });
    expect(asked.mock.calls[0][0]).toContain("after=");
    expect(asked.mock.calls[1][0]).not.toContain("after=");
    stream.stop();
  });
});

/**
 * Chats: what a menu changes, what is marked as read, and finding a reply that
 * is still running. The first is shown to the person, the others only fail in
 * the background.
 */
describe("chats", () => {
  /**
   * All five actions of the chat menu in one go, because they share the hook
   * and the rule: a note, and a message to the person. The titles must stay out
   * of the log.
   */
  it("notes a chat that could not be copied, pinned, renamed, moved or deleted", async () => {
    // Arrange: a chat with a private title, and the menu's hook.
    const target = { id: "c", title: "private title", pinned: false, projectId: null };
    let actions!: ReturnType<typeof useChatActions>;
    await run(() => (actions = useChatActions()).sheets);

    // Act: do all five, through the sheets where the hook asks first.
    await act(async () => actions.copyChat(target));
    await act(async () => actions.togglePin(target));
    await use("RenameSheet", "onSubmit", ["c", "private title"]);
    await act(async () => actions.openMove(target));
    await use("MoveToProjectSheet", "onSelect", ["p"]);
    await act(async () => actions.openDeleteConfirm(target));
    await use("ConfirmSheet", "onConfirm");
    await tick();

    // Assert: five different notes and five messages, and no title anywhere.
    for (const what of ["copy", "pin or unpin", "rename", "move", "delete"])
      expectKind("chat", `could not ${what} a chat`, failure);
    expect(called("toastError")).toHaveLength(5);
    expect(JSON.stringify(log())).not.toContain("private title");
  });

  /**
   * Nothing on the screen shows this failure; the chat only stays unread in the
   * list.
   */
  it("notes a chat that could not be marked as read", async () => {
    // Arrange: a list in which the open chat is unread.
    client.setQueryData(queryKeys.chats(), [{ id: "c", unread: true }]);

    // Act: look at that chat.
    await run(() => useReadChatReplies("c", true));

    // Assert: it is noted.
    expectKind("chat", "could not mark a chat as read", failure);
  });

  /**
   * The same for the results of a scheduled task, which need three answers from
   * the server before anything is marked.
   */
  it("notes scheduled results that could not be marked as read", async () => {
    // Arrange: a server that answers all questions and refuses only the change,
    // with one unread result for this chat.
    const finished = { runId: "r", taskId: "t", taskName: "private name", chatId: "c", status: "success", finishedAt: 1 };
    request.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === "POST") throw failure;
      if (url.endsWith("/capabilities")) return Response.json({ capabilities: { scheduledTasks: true } });
      if (url.endsWith("/activity")) return Response.json({ runs: [finished] });
      return Response.json({ tasks: [{ id: "t" }], activeLimit: 10 });
    });

    // Act: look at the chat, and wait for the answers, one after the other.
    await run(() => useReadScheduledResults("c", true));
    for (let turn = 0; turn < 4; turn++) await tick();

    // Assert: it is noted, without the name of the task.
    expectKind("chat", "could not mark scheduled results as read", failure);
    expect(JSON.stringify(log())).not.toContain("private name");
  });

  // Opens a chat whose only question to the server is whether a reply is
  // running. Everything else that the hook needs does nothing.
  const look = (find: () => Promise<unknown>) =>
    run(() => {
      useChatGeneration({
        baseURL: "https://chat.example",
        chatId: "c",
        status: "ready",
        enabled: true,
        suspended: false,
        resumeOnMount: true,
        transport: {
          busy: false,
          find,
          getConnection: () => "connected",
          subscribeConnection: () => () => {},
          onSettled: () => () => {},
        } as never,
        stopLocalStream() {},
        resumeStream: fail,
        clearError() {},
        setMessages() {},
        onSettled() {},
      });
    });
  /**
   * When this fails, a reply that goes on at the server doesn't appear on the
   * phone, which looks like a reply that was lost.
   */
  it("notes a running reply that could not be looked for", async () => {
    // Arrange and Act: the question itself fails.
    await look(fail);

    // Assert: it is noted as the search that failed.
    expectKind("chat", "could not look for a running reply", failure);
  });
  /**
   * Here the reply was found and reading it fails. A note of its own tells the
   * two apart.
   */
  it("notes a running reply it could not go on with", async () => {
    // Arrange and Act: a reply is running, and resuming fails.
    await look(async () => ({ active: true, streamId: "r", status: "running" }));

    // Assert: it is noted as such.
    expectKind("chat", "could not go on with a running reply", failure);
  });
  /**
   * Leaving a chat stops the question. Expo's error for that doesn't say that
   * it was stopped, so the check has to be the signal.
   */
  it("does not note a look for a reply that was given up", async () => {
    // Arrange: a question that is still open.
    let refuse = () => {};
    await look(() => new Promise((_, reject) => (refuse = () => reject(new Error("fetch failed")))));

    // Act: leave the chat, and then let the question fail.
    await show(null);
    refuse();
    await tick();

    // Assert: nothing was noted.
    expect(log()).toEqual([]);
  });
});

/**
 * With several files picked, one bad one must not cost the others. The type is
 * noted, because it can be the reason, and the name isn't.
 */
it("notes the type of a file that could not be uploaded, and keeps the others", async () => {
  // Arrange: two files, of which the server refuses the first. That order
  // matters: the loop has to go on after a failure.
  let files!: ReturnType<typeof useAttachments>;
  await run(() => {
    files = useAttachments();
  });
  request
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce({ url: "/b", mediaType: "text/plain", filename: "b.txt" });

  // Act: pick both.
  await act(() =>
    files.addFiles([
      { uri: "file:///private.pdf", name: "private.pdf", type: "application/pdf" },
      { uri: "file:///b.txt", name: "b.txt", type: "text/plain" },
    ]),
  );

  // Assert: the note has the type and not the name, the second file is
  // attached, and the person sees the reason for the first.
  expectKind("uploads", "could not upload a file", failure, { type: "application/pdf" });
  expect(JSON.stringify(log())).not.toContain("private.pdf");
  expect(files.attachments.map((file) => file.filename)).toEqual(["b.txt"]);
  expect(files.error).toBe(failure.message);
});

/**
 * The camera and a shared file can add at the same time. The button for sending
 * waits for `uploading`, so if the first upload to end switched it off, a
 * message would go out without the second file. Catches: a plain yes or no in place
 * of a count.
 */
it("is still uploading until the last of two uploads has ended", async () => {
  // Arrange: two files whose uploads end when the test says so.
  let files!: ReturnType<typeof useAttachments>;
  await run(() => {
    files = useAttachments();
  });
  const finish: (() => void)[] = [];
  request.mockImplementation(() => new Promise((resolve) =>
    finish.push(() => resolve({ url: "/a", mediaType: "text/plain", filename: "a.txt" }))));
  const add = () => files.addFiles([{ uri: "file:///a.txt", name: "a.txt", type: "text/plain" }]);
  let both!: Promise<unknown>[];
  await act(async () => {
    both = [add(), add()];
    await tick();
  });

  // Assert: with two at once, it says that it is uploading.
  expect(files.uploading).toBe(true);

  // Act and assert: the first to end changes nothing yet.
  await act(async () => {
    finish[0]();
    await both[0];
  });
  expect(files.uploading).toBe(true);
  await act(async () => {
    finish[1]();
    await both[1];
  });
  expect(files.uploading).toBe(false);
});

/**
 * Content shared from another app, which only Android has. The person is in the
 * other app and comes over, so a silent failure would look as if nothing had
 * been shared.
 */
describe("a share", () => {
  // The screens under the share are those of an open chat.
  beforeEach(() => {
    Platform.OS = "android";
    fakes.answers = { useSegments: ["(authed)", "(drawer)", "chat"] };
  });
  afterEach(() => {
    Platform.OS = "ios";
  });

  /** The native module can throw at the first question. */
  it("notes one that could not be taken", async () => {
    // Arrange: it does.
    vi.mocked(Sharing.getSharedPayloads).mockImplementationOnce(() => {
      throw failure;
    });

    // Act: start looking for a share.
    await run(() => useSharedContent(() => {}));

    // Assert: it is noted, and the error went no further.
    expectKind("sharing", "could not take what was shared", failure);
  });

  /**
   * Sharing from a cloud app can fail when Android fetches the files. The
   * addresses can name them, so only their number is noted.
   */
  it("notes how many files could not be read, and says so", async () => {
    // Arrange: two pictures that Android can't read.
    vi.mocked(Sharing.getSharedPayloads).mockReturnValueOnce(
      [1, 2].map((n) => ({ value: `content://private/${n}`, shareType: "image", mimeType: "image/png" })),
    );
    vi.mocked(Sharing.getResolvedSharedPayloadsAsync).mockRejectedValueOnce(failure);

    // Act: take the share.
    await run(() => useSharedContent(() => {}));

    // Assert: the number is in the note and the addresses aren't, and the
    // person gets one message with the reason.
    expectKind("sharing", "could not read the shared files", failure, { count: 2 });
    expect(JSON.stringify(log())).not.toContain("content://");
    expect(called("toastError")).toEqual([[i18n.t("chat.mobile.incomingShare.readFailed"), failure]]);
  });
});

/**
 * Small services of the app that must never stand in anyone's way. They fail on
 * their own, so the note is the only sign.
 */
describe("the app", () => {
  /**
   * Clearing happens at sign-out and nobody waits for it. Pictures that stay
   * would be from the account that left.
   */
  it("notes pictures that could not be cleared", async () => {
    // Arrange and Act: both caches refuse.
    clearCachedImages();
    await tick();

    // Assert: each has a note of its own, so one failure didn't hide the other.
    expectNote("app", "could not clear the pictures in memory", { code: "E_TEST" });
    // This one can name files, so its message is left out.
    expectNote("app", "could not clear the pictures on disk", { error: "RangeError: " });
  });

  /**
   * The rating uses the same storage that is closed while an iPhone is locked,
   * so failing here is normal and must not reach a reply or an agent's turn.
   */
  it("notes what the rating prompt could not do, and goes on without it", async () => {
    // Arrange: storage that can't be read.
    store.getItem.mockImplementation(() => {
      throw failure;
    });

    // Act: count a reply and a turn, and ask for a rating, with the
    // installation date failing as well. The turn counts as not new, so nobody
    // is asked because of it.
    recordReply(true);
    expect(recordAgentTurn({ outcome: "completed", startedAt: 1, endedAt: 2 })).toBe(false);
    vi.mocked(Application.getInstallationTimeAsync).mockRejectedValueOnce(failure);
    await requestReviewIfDue();

    // Assert: three notes, one for each step.
    for (const what of ["count a reply for the rating", "count an agent turn for the rating", "ask for a rating"])
      expectNote("app", `could not ${what}`, { code: "E_TEST" });
  });

  /**
   * An iPad's header leaves room for the window's buttons. If the question
   * fails, a header without that room is better than none.
   */
  it("notes window controls it could not ask for, and leaves no space for them", async () => {
    // Arrange and Act: an iPad whose native module fails.
    let inset: unknown;
    await run(() => {
      inset = useWindowControlsInset();
    });

    // Assert: it is noted, and the space is zero.
    expectNote("app", "could not ask for the window controls", { code: "E_TEST" });
    expect(inset).toEqual({ left: 0, top: 0 });
  });

  /**
   * The first question about the network is only a help. Its failure must
   * neither reach the caller nor change whether the app counts as being in
   * front.
   */
  it("notes that the network's state could not be asked for", async () => {
    // Arrange: the question fails. The module is loaded anew, so that nobody
    // listens yet and the question is asked in this test.
    vi.mocked(Network.getNetworkStateAsync).mockRejectedValue(failure);
    vi.resetModules();
    const { replyLifecycle } = await import("@/lib/chat/replyLifecycle");

    // Act: start listening, and stop again.
    replyLifecycle.subscribe(() => {})();
    await tick();

    // Assert: it is noted, and the app still counts as active.
    expectNote("network", "could not ask for the network state", { code: "E_TEST" });
    expect(replyLifecycle.active()).toBe(true);
  });
});

/**
 * A hotel's login page can answer in the server's place. The note must help to
 * recognize that without holding the page or the server's address, and Better
 * Auth must get a failed check, or it would store the page as the session.
 */
it("notes a session check that got a page, by its type only", async () => {
  // Arrange and Act: a page of HTML with status 200 as the answer to the
  // session check.
  const [plugin] = sessionResponseGuard().fetchPlugins;
  const answer = await plugin.hooks.onResponse({
    request: { url: new URL("https://chat.example/api/auth/get-session"), method: "GET" },
    response: new Response("<p>private page</p>", { headers: { "content-type": "text/html" } }),
  } as never);

  // Assert: only the type is noted, and the answer became a 502.
  expectNote("sign-in", "the session check got something else as an answer", { type: "text/html" });
  expect(JSON.stringify(log())).not.toMatch(/private page|chat\.example/);
  expect(answer?.status).toBe(502);
});

/**
 * The copies of the server's answers on the phone. They are only there to be
 * fast, so with any failure the app must do what it did without them.
 */
describe("the device cache", () => {
  /**
   * A copy cut off by a crash. Its text comes from a chat, and the engine's
   * error quotes it, so only the size is noted.
   */
  it("notes the size of a damaged copy, and asks the server instead", async () => {
    // Arrange: storage that holds half a text for everything.
    const removed: string[] = [];
    attachDeviceCache(client, "scope", {
      getItem: async () => "{ private text",
      setItem: async () => {},
      removeItem: async (key) => void removed.push(key),
      keys: async () => [],
    });

    // Act: ask for the chat list.
    const answer = await client.fetchQuery({ queryKey: queryKeys.chats(), queryFn: async () => ["from the server"] });

    // Assert: the server's answer arrived, the note has the size and not the
    // text, and the damaged copy was removed, so it isn't found again.
    expect(answer).toEqual(["from the server"]);
    expectNote("device cache", "a saved copy is damaged", { error: "SyntaxError: ", size: 14 });
    expect(JSON.stringify(log())).not.toContain("private text");
    expect(removed).toHaveLength(1);
  });

  /**
   * Two failures in a row: setting up the file, and closing it after that. The
   * second must not hide the first.
   */
  it("notes a file that can't be opened or closed, and counts as empty", async () => {
    // Arrange: a file that opens but accepts nothing.
    vi.mocked(SQLite.openDatabaseAsync).mockResolvedValueOnce({ execAsync: fail, closeAsync: fail } as never);

    // Act and Assert: reading gives "nothing saved" and no error.
    expect(await deviceCacheStorage("scope").getItem("chats")).toBeNull();

    // Assert: both steps are noted.
    expectNote("device cache", "could not close the file", { code: "E_TEST" });
    expectNote("device cache", "could not open the file", { code: "E_TEST" });
  });

  /**
   * Here the file opens and a single statement fails, which is another place in
   * the code.
   */
  it("notes a file that can't be read, and counts as empty", async () => {
    // Arrange: a fresh module, because the last test left it with a file that
    // can't be opened.
    vi.resetModules();
    const reopened = await import("@/lib/queries/deviceCacheStore");
    vi.mocked(SQLite.openDatabaseAsync).mockResolvedValueOnce({ execAsync: async () => {}, getFirstAsync: fail } as never);

    // Act and Assert: again it counts as empty.
    expect(await reopened.deviceCacheStorage("scope").getItem("chats")).toBeNull();

    // Assert: the note says that it was the statement.
    expectNote("device cache", "could not read or write", { code: "E_TEST" });
  });
});

/**
 * Turning notifications on and off. The server's address, the account, the
 * cookie and the push token are all close by in this code, so after each test
 * the log is searched for every one of them.
 */
describe("notifications", () => {
  /** Counts the tests, since the settings are remembered for each account. */
  let account = 0;
  /** A new account on a server, with private words in every part. */
  const scope = () => ({
    server: "https://private.example",
    userId: `private-user-${++account}`,
    cookie: "private cookie",
  });
  afterEach(() => expect(JSON.stringify(log())).not.toContain("private"));

  /**
   * A phone that can't read its settings must not start to notify. Someone who
   * had turned notifications off would find messages on the lock screen.
   */
  it("notes settings that can't be read, and starts opted out", () => {
    // Arrange: storage that is locked.
    store.getItem.mockImplementation(() => {
      throw new Error("locked");
    });

    // Act and Assert: everything is off.
    expect(notificationSettings(scope())).toMatchObject({ chats: false, agents: false });

    // Assert: it is noted, without the message.
    expectNote("notifications", "could not read the saved settings", { error: "Error: " });
  });

  /**
   * A failure when turning notifications on, for example on a phone without
   * Google's services. Its message is the service's own code and is worth
   * keeping.
   */
  it("notes a push token it did not get, then that the settings were not saved", async () => {
    // Arrange: the push service refuses.
    vi.mocked(Notifications.getExpoPushTokenAsync).mockRejectedValueOnce(new Error("SERVICE_NOT_AVAILABLE"));
    const message = i18n.t("app.mobile.notifications.registerFailed");

    // Act and Assert: the caller gets a sentence it can show, not the service's
    // code.
    await expect(changeNotificationPreferences(scope(), { chats: true })).rejects.toThrow(message);

    // Assert: one note has the reason, and one says what came of it.
    expectNote("notifications", "could not get a push token", { error: "Error: SERVICE_NOT_AVAILABLE" });
    expectNote("notifications", "could not save the settings", { error: "Error: " });
  });

  /**
   * Renewing happens at every start, without anybody asking. If it failed in
   * silence, notifications would just stop some day.
   */
  it("notes a registration that could not be renewed", async () => {
    // Arrange: a phone with notifications on, and a server with an error.
    store.getItem.mockReturnValue(JSON.stringify({ id: "device", chats: true, agents: false, previews: true, signIns: false }));
    vi.mocked(Notifications.getExpoPushTokenAsync).mockResolvedValueOnce({ data: "private token" } as never);
    request.mockResolvedValueOnce(new Response(null, { status: 500 }));

    // Act: renew. It must not throw, since nobody would catch it.
    await syncNotifications(scope());

    // Assert: one note with its stack, and nothing else, so the same failure
    // isn't noted at two places.
    expectNote("notifications", "could not renew the registration", { error: "Error: ", stack: expect.any(String) });
    expect(log()).toHaveLength(1);
  });

  /**
   * Signing out from a server that is gone. It must end after a while, and the
   * notifications on the lock screen should go even then.
   */
  it("notes a server that does not answer, and shown notifications that stay", async () => {
    // Arrange: no answer from the server, and a phone that refuses to clear its
    // notifications as well.
    vi.useFakeTimers();
    vi.mocked(Notifications.dismissAllNotificationsAsync).mockRejectedValueOnce(new Error("refused"));
    request.mockImplementation((path: string, init: RequestInit) => untilStopped(path, init.signal!));

    // Act: turn off, and wait out the ten seconds.
    const revoked = expect(revokeNotifications(scope())).rejects.toThrow("aborted");
    await vi.advanceTimersByTimeAsync(10_000);
    await revoked;

    // Assert: both are noted, and the last step after them still ran.
    expectNote("notifications", "the server did not answer in time", { enabled: false });
    expectNote("notifications", "could not clear the shown notifications", { error: "Error: refused" });
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalled();
  });

  /**
   * If it can't be saved that the offer was made, making it would mean making
   * it again at every start.
   */
  it("notes an introduction it can't remember, and does not show it", () => {
    // Arrange: the active account, and storage that can't be written.
    const mine = scope();
    setActiveNotificationScope(mine, null);
    store.setItem.mockImplementation(() => {
      throw new Error("locked");
    });

    // Act: offer it.
    showNotificationIntro(mine);

    // Assert: it is noted, and no dialog was shown.
    expectNote("notifications", "could not save that the introduction was shown", { error: "Error: locked" });
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});
