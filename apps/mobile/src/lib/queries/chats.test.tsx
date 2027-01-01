import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CHAT_TITLE_POLL_MS } from "@overtchat/shared";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  fetchChatMarkdown,
  useChatReplyWatch,
  useChats,
  useForkChat,
  useReadChatReplies,
  type ChatListItem,
} from "./chats";

// The query library decides at import whether it runs on a server, where it
// never polls. A phone has a window; this test environment has none yet.
vi.hoisted(() => {
  (globalThis as { window?: unknown }).window ??= globalThis;
});
vi.mock("expo-sqlite", () => ({ openDatabaseAsync: vi.fn() }));
const request = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("@/lib/api", () => ({
  getApiBase: () => "https://chat.example",
  authFetch: request,
}));

let root: Root;
let client: QueryClient;
let chats: ChatListItem[] | undefined;

function Probe() {
  chats = useChats().data;
  return null;
}

function chat(title: string | null): ChatListItem {
  return {
    id: "chat",
    title,
    kind: "text",
    projectId: null,
    updatedAt: Date.now(),
  };
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  request.mockReset();
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", window.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(window.document.getElementById("root") as unknown as HTMLElement);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/**
 * The address is a contract with the server: a wrong format would copy JSON,
 * and without the time zone all times would be in the server's. The refusal
 * matters because an error page would otherwise be copied as if it were the
 * chat.
 */
it("reads a chat as Markdown, in the phone's time zone", async () => {
  // Arrange: a server where only another chat is replying. The id has a slash
  // in it, which would change the address if it weren't encoded.
  request
    .mockResolvedValueOnce(Response.json({ activeChatIds: ["other"] }))
    .mockResolvedValueOnce(new Response("# Trip\n"));

  // Act and Assert: the text comes back unchanged, and the second request, the
  // export, asks for the right chat, format and time zone.
  await expect(fetchChatMarkdown("a/b")).resolves.toBe("# Trip\n");
  const url = new URL(String(request.mock.calls[1][0]));
  expect(url.pathname).toBe("/api/chat/a%2Fb/export");
  expect(url.searchParams.get("format")).toBe("markdown");
  expect(url.searchParams.get("timeZone")).toBe(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  );

  // Arrange: a chat that no longer exists.
  request
    .mockResolvedValueOnce(Response.json({ activeChatIds: [] }))
    .mockResolvedValueOnce(new Response("Not found", { status: 404 }));

  // Act and Assert: it is an error that names the status, not a text.
  await expect(fetchChatMarkdown("gone")).rejects.toThrow("404");
});

/**
 * The server saves a reply when it ends. A copy taken before that would lack
 * it, and nobody would notice until it was pasted.
 */
it("does not read a chat whose reply is still being written", async () => {
  // Arrange: a server that lists this very chat as replying.
  request.mockResolvedValueOnce(Response.json({ activeChatIds: ["chat"] }));

  // Act and Assert: the person is told to wait, and the export was never asked
  // for.
  await expect(fetchChatMarkdown("chat")).rejects.toThrow("Wait for the reply");
  expect(request).toHaveBeenCalledOnce();
});

it("asks for the chat list again until a new chat has its title", async () => {
  request
    .mockImplementationOnce(async () => Response.json({ chats: [chat(null)] }))
    .mockImplementation(async () => Response.json({ chats: [chat("Late Title")] }));

  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    ),
  );
  await advance(10);
  expect(chats?.[0]?.title).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);

  await advance(CHAT_TITLE_POLL_MS);
  await advance(10);
  expect(chats?.[0]?.title).toBe("Late Title");
  expect(request).toHaveBeenCalledTimes(2);

  await advance(CHAT_TITLE_POLL_MS * 5);
  expect(request).toHaveBeenCalledTimes(2);
});

it("forks a chat from one of its replies and lists the new chat", async () => {
  let fork: ReturnType<typeof useForkChat> | undefined;
  function ForkProbe() {
    fork = useForkChat();
    return <Probe />;
  }
  let listed = [chat("Trip plan")];
  request.mockImplementation(async (input, init) => {
    if (init?.method === "POST") {
      listed = [...listed, { ...chat("Trip plan (fork)"), id: "fork" }];
      return Response.json({ id: "fork" }, { status: 201 });
    }
    return Response.json({ chats: listed });
  });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <ForkProbe />
      </QueryClientProvider>,
    ),
  );
  await advance(10);
  expect(chats).toHaveLength(1);

  let created: { id: string } | undefined;
  await act(async () => {
    created = await fork!.mutateAsync({ id: "chat/1", messageId: "reply" });
  });
  await advance(10);

  expect(created).toEqual({ id: "fork" });
  expect(request).toHaveBeenCalledWith(
    "https://chat.example/api/chat/chat%2F1/fork",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId: "reply" }),
    },
  );
  expect(chats?.map(({ title }) => title)).toEqual([
    "Trip plan",
    "Trip plan (fork)",
  ]);
});

it("fails a fork the server refuses", async () => {
  let fork: ReturnType<typeof useForkChat> | undefined;
  function ForkProbe() {
    fork = useForkChat();
    return null;
  }
  request.mockImplementation(async () => new Response("Not found", { status: 404 }));
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <ForkProbe />
      </QueryClientProvider>,
    ),
  );

  await expect(
    fork!.mutateAsync({ id: "chat", messageId: "reply" }),
  ).rejects.toThrow("Failed to fork (404)");
});

it("reports a look at an unread chat only while it is on screen, and drops its dot", async () => {
  let unread = true;
  request.mockImplementation(async (url, init) => {
    if (String(url).endsWith("/api/chats/chat/seen") && init?.method === "POST") {
      unread = false;
      return new Response(null, { status: 204 });
    }
    return Response.json({
      chats: [
        { ...chat("Trip plans"), ...(unread ? { unread: true } : {}) },
        { ...chat("Elsewhere"), id: "other", unread: true },
      ],
    });
  });
  const looks = () =>
    request.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => String(url));
  function Reader({ watching }: { watching: boolean }) {
    chats = useChats().data;
    useReadChatReplies("chat", watching);
    return null;
  }
  const show = async (watching: boolean) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Reader watching={watching} />
        </QueryClientProvider>,
      ),
    );
    await advance(10);
  };

  // Another screen covers the chat, or the app is away: nothing is read.
  await show(false);
  expect(chats?.map((item) => item.unread)).toEqual([true, true]);
  expect(looks()).toEqual([]);

  await show(true);
  expect(looks()).toEqual(["https://chat.example/api/chats/chat/seen"]);
  // The other chat is still new.
  expect(chats?.map((item) => item.unread)).toEqual([false, true]);

  // Read, it is not reported again with the next list.
  await act(async () => client.invalidateQueries());
  await advance(10);
  expect(looks()).toHaveLength(1);
});

it("reads the list again when a reply ends in a chat left behind", async () => {
  let writing = ["left"];
  let listRequests = 0;
  const activeRequests = () =>
    request.mock.calls.filter(([url]) => String(url).endsWith("/api/chats/active"))
      .length;
  request.mockImplementation(async (input) => {
    if (String(input).endsWith("/api/chats/active")) {
      return Response.json({ activeChatIds: writing });
    }
    listRequests += 1;
    return Response.json({
      chats: [{ ...chat("Left"), id: "left", unread: writing.length === 0 }],
    });
  });
  function Watch({ watching, open }: { watching: boolean; open: string | null }) {
    useChatReplyWatch(watching, open);
    return <Probe />;
  }
  const show = (watching: boolean, open: string | null) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Watch watching={watching} open={open} />
        </QueryClientProvider>,
      ),
    );

  // A sidebar that is not permanent asks nothing.
  await show(false, "left");
  await advance(5_000);
  expect(activeRequests()).toBe(0);

  await show(true, "left");
  await advance(10);
  expect(activeRequests()).toBe(1);
  expect(chats?.[0]?.unread).toBe(false);
  expect(listRequests).toBe(1);

  // Still writing: asked again, the list left alone.
  await advance(2_000);
  expect(activeRequests()).toBe(2);
  expect(listRequests).toBe(1);

  writing = [];
  await advance(2_000);
  await advance(10);
  expect(listRequests).toBe(2);
  expect(chats?.[0]?.unread).toBe(true);

  // Nothing is writing, so nothing more is asked until a chat is left.
  const settled = activeRequests();
  await advance(10_000);
  expect(activeRequests()).toBe(settled);
  await show(true, "other");
  await advance(10);
  expect(activeRequests()).toBe(settled + 1);
});
