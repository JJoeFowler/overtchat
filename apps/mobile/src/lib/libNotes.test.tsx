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

// Every part of `lib` that notes a failure, with the device standing in and a
// server that fails: each test causes the failure, then reads the log.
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

const tick = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
let client: QueryClient;
async function run(hook: () => unknown): Promise<void> {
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
const untilStopped = (_: string, signal: AbortSignal) =>
  new Promise<Response>((_resolve, reject) =>
    signal.addEventListener("abort", () => reject(new Error("aborted"))),
  );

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

describe("agents", () => {
  function useChange<T>(mutate: (change: T) => void, change: T): void {
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => mutate(change), []);
  }
  it.each<[string, () => void]>([
    ["could not mark a session as read", () => useChange(useSetAgentSessionRead().mutate, { sessionId: "s", read: true })],
    ["could not pin or unpin a session", () => useChange(useSetAgentSessionPin().mutate, { sessionId: "s", change: { pinned: true } as never })],
  ])("notes: %s", async (what, hook) => {
    const refreshed = vi.spyOn(client, "invalidateQueries");
    await run(hook);
    expectKind("agents", what, failure);
    expect(refreshed).toHaveBeenCalledTimes(1);
  });

  it("notes a finished turn that could not be looked up", async () => {
    await run(() => useAgentTurnReview("s", "idle", true));
    expectKind("agents", "could not look up a finished turn", failure);
  });

  function open(answer: (path: string, signal: AbortSignal) => Promise<Response>, initial?: object) {
    const statuses: unknown[][] = [];
    const stream = new AgentSessionStream({
      id: "session",
      request: answer,
      onReplica() {},
      onStatus: (...status) => statuses.push(status),
      initial: initial as never,
    });
    stream.start();
    return { stream, statuses };
  }

  it("notes a lost session once, however often it tries again", async () => {
    vi.useFakeTimers();
    const asked = vi.fn(fail);
    const { stream, statuses } = open(asked);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asked.mock.calls.length).toBeGreaterThan(2);
    expectKind("agents", "lost the connection to a session", failure);
    expect(log()).toHaveLength(1);
    expect(statuses.at(-1)).toEqual(["reconnecting", failure.message]);
    stream.stop();
  });

  it("notes a session that went silent, not one that was left", async () => {
    vi.useFakeTimers();
    open(untilStopped).stream.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(log()).toEqual([]);
    const { stream } = open(untilStopped);
    await vi.advanceTimersByTimeAsync(60_000);
    expectNote("agents", "a session went silent");
    stream.stop();
  });

  it("notes a session that can't go on from its cursor, and reads it whole next", async () => {
    vi.useFakeTimers();
    const asked = vi.fn<(path: string, signal: AbortSignal) => Promise<Response>>(untilStopped).mockImplementationOnce(async () =>
      Response.json({ sync: { reset: false, cursor: { epoch: "other", sequence: 9 }, events: [] } }),
    );
    const { stream } = open(asked, { snapshot: snapshot(), cursor: { epoch: "epoch", sequence: 1 } });
    await vi.advanceTimersByTimeAsync(10_000);
    expectNote("agents", "could not open a session from its cursor", { stack: expect.any(String) });
    expect(asked.mock.calls[0][0]).toContain("after=");
    expect(asked.mock.calls[1][0]).not.toContain("after=");
    stream.stop();
  });
});

describe("chats", () => {
  it("notes a chat that could not be pinned, renamed, moved or deleted", async () => {
    const target = { id: "c", title: "private title", pinned: false, projectId: null };
    let actions!: ReturnType<typeof useChatActions>;
    await run(() => (actions = useChatActions()).sheets);
    await act(async () => actions.togglePin(target));
    await use("RenameSheet", "onSubmit", ["c", "private title"]);
    await act(async () => actions.openMove(target));
    await use("MoveToProjectSheet", "onSelect", ["p"]);
    await act(async () => actions.openDeleteConfirm(target));
    await use("ConfirmSheet", "onConfirm");
    await tick();
    for (const what of ["pin or unpin", "rename", "move", "delete"])
      expectKind("chat", `could not ${what} a chat`, failure);
    expect(called("toastError")).toHaveLength(4);
    expect(JSON.stringify(log())).not.toContain("private title");
  });

  it("notes a chat that could not be marked as read", async () => {
    client.setQueryData(queryKeys.chats(), [{ id: "c", unread: true }]);
    await run(() => useReadChatReplies("c", true));
    expectKind("chat", "could not mark a chat as read", failure);
  });

  it("notes scheduled results that could not be marked as read", async () => {
    const finished = { runId: "r", taskId: "t", taskName: "private name", chatId: "c", status: "success", finishedAt: 1 };
    request.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === "POST") throw failure;
      if (url.endsWith("/capabilities")) return Response.json({ capabilities: { scheduledTasks: true } });
      if (url.endsWith("/activity")) return Response.json({ runs: [finished] });
      return Response.json({ tasks: [{ id: "t" }], activeLimit: 10 });
    });
    await run(() => useReadScheduledResults("c", true));
    for (let turn = 0; turn < 4; turn++) await tick();
    expectKind("chat", "could not mark scheduled results as read", failure);
    expect(JSON.stringify(log())).not.toContain("private name");
  });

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
  it("notes a running reply that could not be looked for", async () => {
    await look(fail);
    expectKind("chat", "could not look for a running reply", failure);
  });
  it("notes a running reply it could not go on with", async () => {
    await look(async () => ({ active: true, streamId: "r", status: "running" }));
    expectKind("chat", "could not go on with a running reply", failure);
  });
  it("does not note a look for a reply that was given up", async () => {
    let refuse = () => {};
    await look(() => new Promise((_, reject) => (refuse = () => reject(new Error("fetch failed")))));
    await show(null);
    refuse();
    await tick();
    expect(log()).toEqual([]);
  });
});

it("notes the type of a file that could not be uploaded, and keeps the others", async () => {
  let files!: ReturnType<typeof useAttachments>;
  await run(() => {
    files = useAttachments();
  });
  request
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce({ url: "/b", mediaType: "text/plain", filename: "b.txt" });
  await act(() =>
    files.addFiles([
      { uri: "file:///private.pdf", name: "private.pdf", type: "application/pdf" },
      { uri: "file:///b.txt", name: "b.txt", type: "text/plain" },
    ]),
  );
  expectKind("uploads", "could not upload a file", failure, { type: "application/pdf" });
  expect(JSON.stringify(log())).not.toContain("private.pdf");
  expect(files.attachments.map((file) => file.filename)).toEqual(["b.txt"]);
  expect(files.error).toBe(failure.message);
});

describe("a share", () => {
  beforeEach(() => {
    Platform.OS = "android";
    fakes.answers = { useSegments: ["(authed)", "(drawer)", "chat"] };
  });
  afterEach(() => {
    Platform.OS = "ios";
  });

  it("notes one that could not be taken", async () => {
    vi.mocked(Sharing.getSharedPayloads).mockImplementationOnce(() => {
      throw failure;
    });
    await run(() => useSharedContent(() => {}));
    expectKind("sharing", "could not take what was shared", failure);
  });

  it("notes how many files could not be read, and says so", async () => {
    vi.mocked(Sharing.getSharedPayloads).mockReturnValueOnce(
      [1, 2].map((n) => ({ value: `content://private/${n}`, shareType: "image", mimeType: "image/png" })),
    );
    vi.mocked(Sharing.getResolvedSharedPayloadsAsync).mockRejectedValueOnce(failure);
    await run(() => useSharedContent(() => {}));
    expectKind("sharing", "could not read the shared files", failure, { count: 2 });
    expect(JSON.stringify(log())).not.toContain("content://");
    expect(called("toastError")).toEqual([[i18n.t("chat.mobile.incomingShare.readFailed"), failure]]);
  });
});

describe("the app", () => {
  it("notes pictures that could not be cleared", async () => {
    clearCachedImages();
    await tick();
    expectNote("app", "could not clear the pictures in memory", { code: "E_TEST" });
    // This one can name files, so its message is left out.
    expectNote("app", "could not clear the pictures on disk", { error: "RangeError: " });
  });

  it("notes what the rating prompt could not do, and goes on without it", async () => {
    store.getItem.mockImplementation(() => {
      throw failure;
    });
    recordReply(true);
    expect(recordAgentTurn({ outcome: "completed", startedAt: 1, endedAt: 2 })).toBe(false);
    vi.mocked(Application.getInstallationTimeAsync).mockRejectedValueOnce(failure);
    await requestReviewIfDue();
    for (const what of ["count a reply for the rating", "count an agent turn for the rating", "ask for a rating"])
      expectNote("app", `could not ${what}`, { code: "E_TEST" });
  });

  it("notes window controls it could not ask for, and leaves no space for them", async () => {
    let inset: unknown;
    await run(() => {
      inset = useWindowControlsInset();
    });
    expectNote("app", "could not ask for the window controls", { code: "E_TEST" });
    expect(inset).toEqual({ left: 0, top: 0 });
  });

  it("notes that the network's state could not be asked for", async () => {
    vi.mocked(Network.getNetworkStateAsync).mockRejectedValue(failure);
    vi.resetModules();
    const { replyLifecycle } = await import("@/lib/chat/replyLifecycle");
    replyLifecycle.subscribe(() => {})();
    await tick();
    expectNote("network", "could not ask for the network state", { code: "E_TEST" });
    expect(replyLifecycle.active()).toBe(true);
  });
});

it("notes a session check that got a page, by its type only", async () => {
  const [plugin] = sessionResponseGuard().fetchPlugins;
  const answer = await plugin.hooks.onResponse({
    request: { url: new URL("https://chat.example/api/auth/get-session"), method: "GET" },
    response: new Response("<p>private page</p>", { headers: { "content-type": "text/html" } }),
  } as never);
  expectNote("sign-in", "the session check got something else as an answer", { type: "text/html" });
  expect(JSON.stringify(log())).not.toMatch(/private page|chat\.example/);
  expect(answer?.status).toBe(502);
});

describe("the device cache", () => {
  it("notes the size of a damaged copy, and asks the server instead", async () => {
    const removed: string[] = [];
    attachDeviceCache(client, "scope", {
      getItem: async () => "{ private text",
      setItem: async () => {},
      removeItem: async (key) => void removed.push(key),
      keys: async () => [],
    });
    const answer = await client.fetchQuery({ queryKey: queryKeys.chats(), queryFn: async () => ["from the server"] });
    expect(answer).toEqual(["from the server"]);
    expectNote("device cache", "a saved copy is damaged", { error: "SyntaxError: ", size: 14 });
    expect(JSON.stringify(log())).not.toContain("private text");
    expect(removed).toHaveLength(1);
  });

  it("notes a file that can't be opened or closed, and counts as empty", async () => {
    vi.mocked(SQLite.openDatabaseAsync).mockResolvedValueOnce({ execAsync: fail, closeAsync: fail } as never);
    expect(await deviceCacheStorage("scope").getItem("chats")).toBeNull();
    expectNote("device cache", "could not close the file", { code: "E_TEST" });
    expectNote("device cache", "could not open the file", { code: "E_TEST" });
  });

  it("notes a file that can't be read, and counts as empty", async () => {
    vi.resetModules();
    const reopened = await import("@/lib/queries/deviceCacheStore");
    vi.mocked(SQLite.openDatabaseAsync).mockResolvedValueOnce({ execAsync: async () => {}, getFirstAsync: fail } as never);
    expect(await reopened.deviceCacheStorage("scope").getItem("chats")).toBeNull();
    expectNote("device cache", "could not read or write", { code: "E_TEST" });
  });
});

describe("notifications", () => {
  let account = 0;
  const scope = () => ({
    server: "https://private.example",
    userId: `private-user-${++account}`,
    cookie: "private cookie",
  });
  afterEach(() => expect(JSON.stringify(log())).not.toContain("private"));

  it("notes settings that can't be read, and starts opted out", () => {
    store.getItem.mockImplementation(() => {
      throw new Error("locked");
    });
    expect(notificationSettings(scope())).toMatchObject({ chats: false, agents: false });
    expectNote("notifications", "could not read the saved settings", { error: "Error: " });
  });

  it("notes a push token it did not get, then that the settings were not saved", async () => {
    vi.mocked(Notifications.getExpoPushTokenAsync).mockRejectedValueOnce(new Error("SERVICE_NOT_AVAILABLE"));
    const message = i18n.t("app.mobile.notifications.registerFailed");
    await expect(changeNotificationPreferences(scope(), { chats: true })).rejects.toThrow(message);
    expectNote("notifications", "could not get a push token", { error: "Error: SERVICE_NOT_AVAILABLE" });
    expectNote("notifications", "could not save the settings", { error: "Error: " });
  });

  it("notes a registration that could not be renewed", async () => {
    store.getItem.mockReturnValue(JSON.stringify({ id: "device", chats: true, agents: false, previews: true, signIns: false }));
    vi.mocked(Notifications.getExpoPushTokenAsync).mockResolvedValueOnce({ data: "private token" } as never);
    request.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await syncNotifications(scope());
    expectNote("notifications", "could not renew the registration", { error: "Error: ", stack: expect.any(String) });
    expect(log()).toHaveLength(1);
  });

  it("notes a server that does not answer, and shown notifications that stay", async () => {
    vi.useFakeTimers();
    vi.mocked(Notifications.dismissAllNotificationsAsync).mockRejectedValueOnce(new Error("refused"));
    request.mockImplementation((path: string, init: RequestInit) => untilStopped(path, init.signal!));
    const revoked = expect(revokeNotifications(scope())).rejects.toThrow("aborted");
    await vi.advanceTimersByTimeAsync(10_000);
    await revoked;
    expectNote("notifications", "the server did not answer in time", { enabled: false });
    expectNote("notifications", "could not clear the shown notifications", { error: "Error: refused" });
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalled();
  });

  it("notes an introduction it can't remember, and does not show it", () => {
    const mine = scope();
    setActiveNotificationScope(mine, null);
    store.setItem.mockImplementation(() => {
      throw new Error("locked");
    });
    showNotificationIntro(mine);
    expectNote("notifications", "could not save that the introduction was shown", { error: "Error: locked" });
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});
