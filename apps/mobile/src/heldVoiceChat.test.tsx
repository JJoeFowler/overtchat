import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatSession } from "@/lib/chat/session";

// The app opens with an empty chat. After Android destroyed the window during
// a voice call, it has to open the chat of that call instead.
const mocks = vi.hoisted(() => ({
  held: null as object | null,
  hold: (_chat: object) => {},
  session: null as unknown,
}));
vi.mock("@/lib/voice/heldCall", () => ({
  heldVoiceChat: () => mocks.held,
  onHeldVoiceChat: (listener: (chat: object) => void) => { mocks.hold = listener; return () => {}; },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "empty" }));
vi.mock("expo-router", () => ({ Stack: Object.assign(() => null, { Screen: () => null }) }));
vi.mock("@/lib/notifications/useNotifications", () => ({ useNotifications: (session: unknown) => { mocks.session = session; } }));
vi.mock("@/lib/chat/useSharedContent", () => ({ useSharedContent: () => {} }));
vi.mock("@/lib/queries/scheduledTasks", () => ({ useScheduledRunRefresh: () => {} }));
vi.mock("@/lib/queries/twoFactor", () => ({ useTwoFactorStatus: () => ({}) }));
vi.mock("@/lib/queries/signInRequests", () => ({ useSignInRequestPrompt: () => {} }));
vi.mock("@/lib/theme", () => ({ useTheme: () => ({ colors: {} }) }));
vi.mock("@/components/RequiredTwoFactorNotice", () => ({ RequiredTwoFactorNotice: () => null }));
vi.mock("@/components/RouteErrorBoundary", () => ({ RouteErrorBoundary: () => null }));
import AuthedLayout from "@/app/(authed)/_layout";

/**
 * What the app knows about the open chat, taken from where the layout hands it
 * on.
 */
const session = () => mocks.session as ChatSession;
/** The chat of a call that is already on the server. */
const chat = { id: "call", isNew: false, projectId: null };
let root: Root;
/**
 * Draws the app's signed-in part, as a new window does, and waits until its
 * effects have run.
 */
const draw = () => act(async () => root.render(<AuthedLayout />));
beforeEach(() => {
  mocks.held = null;
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", window.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(window.document.getElementById("root") as unknown as HTMLElement);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

/**
 * The ordinary start. It also makes sure that the other two tests see the
 * call's chat because of the call.
 */
it("opens with an empty chat when no call is waiting", async () => {
  // Arrange and Act: no call is held, and the app is drawn.
  await draw();
  // Assert: a new, empty chat.
  expect(session()).toMatchObject({ activeChatId: "empty", isNewChat: true });
});

/**
 * After Android destroyed the window, the app is drawn from the beginning. With
 * an empty chat, the call would find no screen, and end half a minute later in
 * front of the person.
 */
it("opens with the chat of a call that lost its screen", async () => {
  // Arrange: a call is waiting for its screen.
  mocks.held = chat;
  // Act: the app is drawn.
  await draw();
  // Assert: the call's chat from the first drawing on, and as one that the
  // server knows, so that its messages are loaded.
  expect(session()).toMatchObject({ activeChatId: "call", isNewChat: false });
});

/**
 * The call can also lose its screen after the new window was drawn. The empty
 * chat may then be replaced, as nobody asked for it. A chat that somebody
 * opened may not: it would disappear under their fingers.
 */
it("replaces the empty chat when the call loses its screen later, but not a chat somebody chose", async () => {
  // Arrange: the app with its empty chat.
  await draw();
  // Act: a call loses its screen.
  await act(async () => mocks.hold(chat));
  // Assert: its chat is opened.
  expect(session().activeChatId).toBe("call");
  // Act: the person opens another chat, and then the call asks again.
  await act(async () => session().openChat("chosen"));
  await act(async () => mocks.hold(chat));
  // Assert: the chosen chat stays.
  expect(session().activeChatId).toBe("chosen");
});
