import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AGENT_PRESENCE_HEARTBEAT_MS, AGENT_PRESENCE_MAX_IDLE_MS } from "./agentNotification";
import { useAgentPresence } from "./useAgentPresence";

vi.mock("./agentStream", () => ({
  agentClientId: () => "tab-00000001",
  subscribeAgentStream: () => () => {},
}));

let root: Root;
const post = vi.fn(async () => new Response(null, { status: 204 }));

/** Draws nothing and only runs the hook, with no session open and alerts wanted. */
function Probe() {
  useAgentPresence(null, true);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", Object.assign(window.document, { visibilityState: "visible" }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", post);
  root = createRoot(window.document.getElementById("root") as unknown as HTMLElement);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/**
 * The server takes no idle time above a day. If it refuses the report of a page
 * left open longer, the page takes that for an old server, which gets reports
 * without an idle time. From then on the page would count as in use, and the
 * phone would get no notifications. Catches: sending the time as it is.
 */
it("still reports as unused after more than a day without use", async () => {
  // Arrange
  await act(async () => root.render(<Probe />));
  post.mockClear();

  // Act: two days pass until the next report.
  vi.setSystemTime(Date.now() + 2 * AGENT_PRESENCE_MAX_IDLE_MS);
  await act(async () => vi.advanceTimersByTimeAsync(AGENT_PRESENCE_HEARTBEAT_MS));

  // Assert
  const [, request] = post.mock.calls[0] as unknown as [string, RequestInit];
  expect(JSON.parse(request.body as string).idleMs).toBe(AGENT_PRESENCE_MAX_IDLE_MS);
});
