/**
 * Tests the "Continue" and "Send again" buttons of the chat itself, with
 * everything around it standing in: the list of messages that draws the
 * buttons, and the library that sends.
 */

import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatArea } from "@/components/chat/ChatArea";
import { fakes, reset, show } from "@/lib/testing/fakes";

vi.mock("@ai-sdk/react", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@tanstack/react-query", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@tanstack/react-router", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/AdminOnboardingCard", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/AlertsIntro", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/ChatFiles", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/ChatHeader", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/Composer", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/DocumentPanel", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/DocumentPanelContext", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/FileDropZone", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/FilePanel", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/FilePanelContext", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/MessageList", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/MiniSpeechPlayer", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/RealtimeVoiceSession", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/projects/ProjectSaveContext", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/sidebar-context", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/ui/toast", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/message-times", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/useChatGeneration", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/useChatQueue", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/model-config/client", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/notifications/useChatReplyAlert", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/capabilities", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/chats", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/integrations", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/mcpServers", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/modelConfigs", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/project-files", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/projects", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/useSpeech", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/auth/client", () => ({ authClient: { useSession: () => ({ data: null }) } }));
vi.mock("@/lib/queries/agentConnections", async () => (await import("@/lib/testing/fakes")).fakeModule());

afterEach(reset);

/**
 * Two quick clicks both come before the chat is drawn again, so both still see a
 * chat that isn't answering. The second one would have the model write the same
 * text twice.
 *
 * Catches: asking only the drawn state, and a button that stays dead after the
 * first reply has ended.
 */
it("continues a reply once, however fast the button is clicked", async () => {
  // Arrange: a chat with a reply that was cut off, and a request that ends when
  // the test says so.
  let finish!: () => void;
  const sendMessage = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const reply = { id: "reply", role: "assistant", parts: [{ type: "text", text: "Once upon" }] };
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  fakes.answers = {
    useChat: { messages: [reply], status: "ready", sendMessage, setMessages() {}, stop() {}, clearError() {} },
    useModelConfigs: { data: [{ id: "model", name: "Model" }] },
    useSelectedModel: ["model", () => {}],
    useMessageTimes: { messageTimes: {}, addLoadedMessages() {} },
    useQueryClient: { invalidateQueries: async () => {}, setQueryData() {} },
    useChatQueue: { messages: [], preview: null },
    useChatReplyAlert: { replyFinished() {} },
    useChatGeneration: { generation: {}, reconnecting: false, reconnect() {} },
  };
  await show(null);
  Object.assign(window, { matchMedia: () => ({ matches: false }) });
  await show(<ChatArea chatId="chat" initialMessages={[reply] as never} />);
  const press = () => {
    const list = fakes.drawn.findLast(({ name }) => name === "MessageList")!;
    (list.props.onContinue as (id: string) => void)("reply");
  };

  // Act: two clicks before anything is drawn again.
  await act(async () => { press(); press(); });

  // Assert
  expect(sendMessage).toHaveBeenCalledOnce();

  // Act and assert: once that has ended, the next cut-off can be continued.
  await act(async () => finish());
  await act(async () => press());
  expect(sendMessage).toHaveBeenCalledTimes(2);
});

/**
 * Without a connection the server never sees the request, and no reply says
 * that it was one for a picture. "Send again" must still ask for the picture,
 * also when that fails a second time.
 *
 * Catches: an answer in words where a picture was asked for.
 */
it("asks for a picture again when the first request never arrived", async () => {
  // Arrange: a chat with only the message that failed, as the queue sent it.
  const options = { size: "1024x1024", quality: "high" };
  const sendMessage = vi.fn(async () => {});
  const { queuedUserMessage } = await vi.importActual<typeof import("@/lib/chat/useChatQueue")>("@/lib/chat/useChatQueue");
  const failed = queuedUserMessage({ id: "m", text: "a kite", files: [], body: { imageGeneration: options } });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  fakes.answers = {
    useChat: { messages: [failed], status: "ready", sendMessage, setMessages() {}, stop() {}, clearError() {} },
    useModelConfigs: { data: [{ id: "model", name: "Model", toolCallingEnabled: true }] },
    useSelectedModel: ["model", () => {}],
    usePublicCapabilities: { data: { capabilities: { images: { available: true } } } },
    useMessageTimes: { messageTimes: {}, addLoadedMessages() {} },
    useQueryClient: { invalidateQueries: async () => {}, setQueryData() {} },
    useChatQueue: { messages: [], preview: null },
    useChatReplyAlert: { replyFinished() {} },
    useChatGeneration: { generation: {}, reconnecting: false, reconnect() {} },
  };
  await show(null);
  Object.assign(window, { matchMedia: () => ({ matches: false }) });
  await show(<ChatArea chatId="chat" initialMessages={[failed] as never} />);

  // Act: send it again.
  const list = fakes.drawn.findLast(({ name }) => name === "MessageList")!;
  await act(async () => (list.props.onEdit as (id: string, text: string, files: []) => void)("m", "a kite", []));

  // Assert: the request asks for it, and so does the message, for the next time.
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ messageId: "m", metadata: { imageGeneration: options } }),
    { body: expect.objectContaining({ imageGeneration: options }) },
  );
});
