/**
 * Tests of the screens that note a failure. The device and most of the app's
 * own modules stand in and fail unless a test says otherwise: each test draws a
 * whole screen, causes a failure, then reads the log.
 *
 * They complete `componentNotes.test.tsx`, which does the same for the parts.
 * Here the parts stand in, and what they were given is called directly, such as
 * `onSend` of the message box. A test fails if the note is missing or has the
 * wrong words, if it quotes something private, or if the person is no longer
 * told. A few tests also check what a call in the background needs from the
 * screens.
 *
 * The screens are imported inside the tests, once the answers they will get are
 * set.
 */

import React, { act, type ReactElement } from "react";
import { Alert } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_APPROVAL_METHOD } from "@overtchat/shared";
import { i18n } from "@overtchat/shared/i18n";
import { snapshot } from "@/lib/agents/test-fixtures";
import { called, fail, failing, failure, fakes, press, props, reset, show, shownText, use } from "@/testing/fakes";
import { expectKind, expectNote, log, startLog } from "@/testing/notes";
import { endHeldVoiceCall, holdVoiceCall, type VoiceCall } from "@/lib/voice/heldCall";

// Whole modules are made up from their names. Two of ours stay real, except for
// single functions that a test replaces.
vi.mock("react-native", async () => (await import("@/testing/fakes")).reactNative());
vi.mock("expo-router", async () => (await import("@/testing/fakes")).router());
vi.mock("react-native-popover-view", async () => (await import("@/testing/fakes")).fakeModule({ PopoverPlacement: {} }));
vi.mock("@tanstack/react-query", async () => (await import("@/testing/fakes")).fakeModule({
  QueryClient: class {},
  focusManager: { setEventListener() {} },
  notifyManager: { setScheduler() {} },
}));
vi.mock("@sentry/react-native", async () => (await import("@/testing/fakes")).sentry());
vi.mock("@overtchat/agent-bridge", async (original) => (await import("@/testing/fakes")).partly(await original()));
vi.mock("@overtchat/shared", async (original) => (await import("@/testing/fakes")).partly(await original()));
vi.mock("expo-secure-store", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-crypto", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-font", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-status-bar", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-splash-screen", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-system-ui", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-audio", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-constants", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-image-picker", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-document-picker", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-haptics", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-router/drawer", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-router/react-navigation", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-file-system", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("react-native-safe-area-context", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("react-native-keyboard-controller", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("react-native-gesture-handler", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@gorhom/bottom-sheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@expo/vector-icons", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@ai-sdk/react", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@expo-google-fonts/roboto", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@expo-google-fonts/plus-jakarta-sans", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@expo-google-fonts/inter", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@expo-google-fonts/ibm-plex-sans", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@expo-google-fonts/geist-mono", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@expo-google-fonts/geist", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@expo-google-fonts/fraunces", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/polyfills", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/startDiagnostics", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/theme", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/toast", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/api", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/server-url", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/languagePref", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/auth/client", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/auth/providerSignIn", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/auth/providerSignInDevice", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/notifications/client", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/imageCache", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/storeReview", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/useSpeech", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/useStableEvent", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/modelPreferences", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/reasoningPreferences", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/toolPreferences", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/appearance", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chatPreferences", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/session", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/useAttachments", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/useChatQueue", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/useChatGeneration", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/useChatUsageSummary", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/sharedContent", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/replyLifecycle", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/chatSeed", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/voice/useMobileVoice", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/agents/api", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/agents/drafts", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/agents/setups", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/agents/turnReview", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@overtchat/shared/agent-creation", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/agents", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/chats", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/chatMessages", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/capabilities", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/deviceCache", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/deviceCacheStore", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/modelConfigs", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/modelPreferences", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/personalization", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/projects", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/scheduledTasks", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/settings", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/signInMethods", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/signInRequests", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/useAwaitingServer", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/I18nProvider", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ErrorNotice", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/RouteErrorBoundary", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ServerQrScanner", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/SignInApprovalStep", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ui/ConfirmSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ui/RenameSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ui/UserAvatar", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ui/useMeasuredPopoverAnchor", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentAttachedHistory", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentComposer", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentConnectionFeedback", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentContextUsage", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentControls", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentInteraction", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentNavigation", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentPrimitives", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentProviderIcon", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentQuestionCard", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentSessionHeader", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentSessionHeaderMenu", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentSetupPicker", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentTranscript", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentUsageSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/AddToChatSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/ChatHeaderMenu", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/ChatUsageButton", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/ChatUsageSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/Composer", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/DocumentViewer", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/DocumentViewerContext", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/McpServersSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/MessageList", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/MiniSpeechPlayer", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/ModelPickerSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/ShareChatModal", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/VoiceControls", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/useChatActions", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/drawer/CreateProjectSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/personalization/MemoryManager", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/personalization/PersonalizationProfile", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/projects/ProjectFilesSection", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/projects/ProjectIcon", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/projects/ProjectInstructionsSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/projects/ProjectModelSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/settings/AdminGate", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/settings/SettingsModelIcon", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/settings/SettingsStatus", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/settings/SettingsUI", async () => (await import("@/testing/fakes")).fakeModule());

beforeEach(startLog);
afterEach(reset);

/**
 * The person was told once: with this title, and with the error itself, from
 * which the message takes its reason.
 *
 * @param title - The key of the translated title.
 */
const failedRequest = (title: string) => expect(called("toastError")).toEqual([[i18n.t(title as never), failure]]);

/**
 * The screen of a project, where each change is a request of its own. The notes
 * must tell them apart, and must not name the project.
 */
describe("a project", () => {
  // Arrange: a project with a private name, whose every change fails.
  beforeEach(async () => {
    fakes.answers = {
      useLocalSearchParams: { id: "p" },
      useProject: failing({ data: { id: "p", name: "private words", instructions: null } }),
    };
    const { default: Screen } = await import("@/app/(authed)/projects/[id]");
    await show(<Screen />);
  });

  // Each row has the note, the key of the message, and the sheet whose button
  // starts the change.
  it.each<[string, string, string, string, unknown[]]>([
    ["could not save how a project looks", "projects.appearance.saveError", "CreateProjectSheet", "onSubmit", [{}]],
    ["could not change the model of a project", "projects.mobile.changeModelError", "ProjectModelSheet", "onSelect", ["m"]],
    ["could not delete a project", "projects.mobile.deleteError", "ConfirmSheet", "onConfirm", []],
  ])("notes: %s", async (what, title, name, handler, args) => {
    // Act: confirm the sheet.
    await use(name, handler, args);

    // Assert: this change is noted, and the person is told.
    expectKind("projects", what, failure);
    failedRequest(title);
  });

  /** Renaming has no sheet: the name itself becomes a field. */
  it("notes: could not rename a project", async () => {
    // Act: tap the name, change it, and press "Done".
    await press(i18n.t("projects.mobile.renameProjectLabel", { name: "private words" }));
    await use("TextInput", "onChangeText", ["another name"]);
    await use("TextInput", "onSubmitEditing");

    // Assert: noted without the new name.
    expectKind("projects", "could not rename a project", failure);
    expect(JSON.stringify(log())).not.toContain("another name");
    failedRequest("projects.mobile.renameError");
  });
});

/**
 * The open conversation with an agent. What was typed must not reach the log.
 */
describe("an agent session", () => {
  /**
   * Draws the screen for a session that is connected, with a text in the
   * message box. Commands fail.
   *
   * @param answers - What this test needs differently.
   */
  async function open(answers: object = {}) {
    fakes.answers = {
      useLocalSearchParams: { id: "session", workspace: "w", name: "Folder" },
      useAgentSession: { snapshot: snapshot(), status: "connected", error: null, reconnect: () => {}, history: failing() },
      useAgentSessionListing: () => undefined,
      useSpeech: { stop() {} },
      getAuthClient: { useSession: () => ({ data: null }) },
      useAgentDraft: { draft: { message: "typed words", images: [] }, setDraft() {}, saveDraftToSession() {} },
      randomUUID: "00000000-0000-4000-8000-000000000000",
      ...answers,
    };
    const { default: Screen } = await import("@/app/(authed)/(drawer)/agent/[id]");
    await show(<Screen />);
  }

  /**
   * Every command of the screen goes through one function, so sending a message
   * stands for them all.
   */
  it("notes a command that could not be sent, and shows why", async () => {
    // Arrange: a session, and a server that refuses.
    await open();

    // Act: send the message.
    await use("AgentComposer", "onSend");

    // Assert: noted without the text, and the reason is above the box.
    expectKind("agents", "could not send a command", failure);
    expect(JSON.stringify(log())).not.toContain("typed words");
    expect(props("ErrorNotice").message).toBe(failure.message);
  });

  /**
   * The command is built before it is sent, and that can fail by itself. The
   * words of the note tell the two apart.
   */
  it("notes a message that could not be prepared", async () => {
    // Arrange: a phone that can't make up an id for the message.
    await open({ randomUUID: () => { throw failure; } });

    // Act: send the message.
    await use("AgentComposer", "onSend");

    // Assert: its own note, and the reason above the box.
    expectKind("agents", "could not prepare a message", failure);
    expect(props("ErrorNotice").message).toBe(failure.message);
  });

  /**
   * The button for the usage is in the header, which the screen gives to the
   * navigation. It is therefore taken from there.
   */
  it("notes usage that could not be loaded", async () => {
    // Arrange: a session, and the header's part that has the button.
    await open();
    const { headerRight } = props("Drawer.Screen").options as unknown as { headerRight: () => ReactElement<{ onUsage(): void }> };

    // Act: ask for the usage.
    await act(async () => headerRight().props.onUsage());

    // Assert: a note, and the reason in the sheet.
    expectKind("agents", "could not load the usage", failure);
    expect(props("AgentUsageSheet").error).toBe(failure.message);
  });
});

/**
 * The screen that starts a session. Several requests follow each other here,
 * and the note has to say how far it got.
 */
describe("a new agent session", () => {
  /** The one agent in one folder that can be chosen. */
  const setup = { workspaceId: "w", provider: "codex", workspaceName: "Folder", hostLabel: "Host" };
  /**
   * Draws the screen with a typed message and a server that fails.
   *
   * @param answers - What this test needs differently.
   * @param forkContext - The history of another conversation, if the new one
   *   continues it.
   */
  async function open(answers: object = {}, forkContext?: object) {
    fakes.answers = {
      useLocalSearchParams: {},
      recentAgentSetups: [setup],
      useAgentCatalog: failing({ data: { models: [] } }),
      resolveAgentSessionDraftSelection: { model: { id: "m", label: "M", input: [] }, modes: [] },
      useAgentDraft: { draft: { message: "typed words", images: [], forkContext }, setDraft() {}, saveDraftToSession() {} },
      getAuthClient: { useSession: () => ({ data: null }) },
      agentJson: fail,
      ...answers,
    };
    const { default: Screen } = await import("@/app/(authed)/(drawer)/agents/index");
    await show(<Screen />);
  }

  /** The very first request fails, so there is no session. */
  it("notes a session that could not be started", async () => {
    // Arrange: a server that refuses everything.
    await open();

    // Act: send the first message.
    await use("AgentComposer", "onSend");

    // Assert: `created` is false, the text isn't noted, and the reason is on
    // this screen.
    expectKind("agents", "could not start a session", failure, { created: false });
    expect(JSON.stringify(log())).not.toContain("typed words");
    expect(String(props("ErrorNotice").message)).toContain(failure.message);
  });

  /**
   * A name is a nicety. If it fails, the message must still reach the agent.
   */
  it("notes a session that could not be named, and goes on with the message", async () => {
    // Arrange: a session with a history, and a server that refuses only the
    // name. The requests are written down.
    const asked: string[] = [];
    await open({
      agentJson: async (path: string, body: { type?: string }) => {
        asked.push(body.type ?? path);
        if (body.type === "set_session_name") throw failure;
        return { session: { id: "s" } };
      },
    }, { title: "Title words", text: "history words", launchConfig: {} });

    // Act: send the first message.
    await use("AgentComposer", "onSend");

    // Assert: the message was sent after the failure, in this order, and
    // neither title nor history is in the one note.
    expectKind("agents", "could not name a new session", failure);
    expect(asked).toEqual(["/api/agent-workspaces/w/sessions", "set_session_name", "prompt"]);
    expect(JSON.stringify(log())).not.toMatch(/Title words|history words/);
    expect(log()).toHaveLength(1);
  });

  /** The message is put together with the history before anything is sent. */
  it("notes a first message that could not be prepared", async () => {
    // Arrange: putting it together fails.
    await open({ agentPromptWithHistory: () => { throw failure; } });

    // Act: send it.
    await use("AgentComposer", "onSend");

    // Assert: a note of its own, and the reason on the screen.
    expectKind("agents", "could not prepare the first message", failure);
    expect(String(props("ErrorNotice").message)).toContain(failure.message);
  });

  /**
   * The time limit stops the request, which then fails as well. Two notes for
   * one cause would look like two faults.
   */
  it("notes a start that took too long once, not again as an error", async () => {
    // Arrange: a server that never answers, so the request ends when it is
    // stopped.
    await open({
      agentJson: (_: string, __: unknown, signal: AbortSignal) =>
        new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
    });

    // Act: send the message and let 150 seconds pass.
    vi.useFakeTimers();
    await act(async () => {
      (props("AgentComposer").onSend as () => void)();
      await vi.advanceTimersByTimeAsync(150_000);
    });
    vi.useRealTimers();

    // Assert: one note, and the person is told.
    expectNote("agents", "starting a session took too long");
    expect(log()).toHaveLength(1);
    expect(props("ErrorNotice").message).toBeTruthy();
  });
});

/**
 * The chat's screen, which needs the most to be drawn. The messages must not
 * reach the log.
 */
describe("a chat", () => {
  /** What the chat holds: one reply. */
  const messages = [{ id: "m", role: "assistant", parts: [{ type: "text", text: "typed words" }] }];
  /**
   * Draws the screen with one loaded chat, in which nothing is running, and a
   * server that fails.
   *
   * @param answers - What this test needs differently.
   */
  async function open(answers: object = {}) {
    fakes.answers = {
      useChatSession: { activeChatId: "c", isNewChat: false, activeProjectId: null, openChat() {}, startNewChat() {} },
      useChatMessages: failing({ data: { messages }, refresh() {}, refreshing: false }),
      useAwaitingServer: false,
      nextChatSeed: { round: 0 },
      reasoningOptionsForControls: [],
      isChatGone: false,
      useQueryClient: { fetchQuery: fail, invalidateQueries: async () => {} },
      useQuery: { data: true },
      useCapabilities: { data: { capabilities: { chatForking: true, chatPinning: true } } },
      useAuthSession: { data: { user: { id: "u", role: "admin" } } },
      useSpeech: { stop() {}, status: "idle", activeId: null },
      useMobileVoice: { busy: false, available: false },
      useSelectedModel: ["model", () => {}],
      useReasoningLevels: {},
      useChatActions: {},
      useChatQueue: { messages: [], queue: { pause() {} } },
      useChatGeneration: { generation: { cancel: fail }, reconnecting: false, reconnect() {} },
      useAttachments: { attachments: [], attachmentMeta: {}, uploading: false, error: null },
      useChat: { messages, setMessages: setMessages, status: "ready", error: null },
      ...answers,
    };
    const { default: Screen } = await import("@/app/(authed)/(drawer)/chat");
    await show(<Screen />);
  }
  /**
   * Remembers what the screen does to the messages. Its calls are forgotten
   * before each test.
   */
  const setMessages = vi.fn();
  beforeEach(() => setMessages.mockClear());

  /**
   * The library that receives replies reports a failure through a function that
   * the screen gives it. That function also takes a temporary line out of the
   * messages.
   */
  it("notes a reply that failed, and still clears what was waiting", async () => {
    // Arrange: a chat, and that function.
    await open();
    const [options] = called("useChat")[0] as [{ onError(error: Error): void }];
    setMessages.mockClear();

    // Act: a reply fails.
    await act(async () => options.onError(failure));

    // Assert: noted without the messages, which were cleaned up once.
    expectKind("chat", "a reply failed", failure);
    expect(setMessages).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log())).not.toContain("typed words");
  });

  /**
   * A call can go on while its screen is closed. The person who comes back
   * wants to end it or go on talking, whether the server answers or not.
   */
  describe("with a voice call that lost its screen", () => {
    /** The state of a call that is running, as the chat's screen gets it. */
    const busy = { useMobileVoice: { busy: true, available: true, status: "listening", cleanupPending: false } };
    // The held call is kept outside of the screens, so it would last into the
    // next test.
    afterEach(() => endHeldVoiceCall("signed out"));

    // Loading that takes long, and loading that failed. Each row says whether
    // an error is shown.
    it.each([
      ["load", { isPending: true }, false],
      ["fail to load", { error: failure }, true],
    ])("shows the call's End button while the messages %s, and takes them afterwards", async (_, query, failed) => {
      // Arrange: the real function that decides when new messages are taken,
      // and a call that waits for its screen.
      const { nextChatSeed } = await vi.importActual<typeof import("@/lib/chat/chatSeed")>("@/lib/chat/chatSeed");
      holdCall();
      await open({ ...busy, nextChatSeed, useAwaitingServer: false, useChatMessages: failing(query) });

      // Assert: the button that ends the call is there and works.
      expect(props("Composer")).toMatchObject({ voiceActive: true, endVoiceDisabled: false });
      expect(fakes.drawn.some(({ name }) => name === "ErrorNotice")).toBe(failed);

      // Act: the messages arrive after all. Meanwhile something was said in the
      // call.
      const [first, spoken] = [{ id: "first" }, { id: "spoken" }];
      const answer = failing({ data: { messages: [first] } });
      fakes.answers.useChatMessages = answer;
      setMessages.mockClear();
      const { default: Screen } = await import("@/app/(authed)/(drawer)/chat");
      await show(<Screen />);

      // Assert: the loaded messages come first, and what was said stays behind
      // them.
      const take = setMessages.mock.calls[0][0] as (current: object[]) => object[];
      expect(take([spoken])).toEqual([first, spoken]);
    });

    /**
     * The exception is for the chat with the call. Others would begin empty and
     * look as if their messages were lost.
     */
    it("waits for the messages of any other chat", async () => {
      // Arrange and Act: the same, without a call that waits for this chat.
      await open({ ...busy, useChatMessages: failing({ isPending: true }) });

      // Assert: there is no message box yet.
      expect(fakes.drawn.some(({ name }) => name === "Composer")).toBe(false);
    });
  });

  /**
   * The reply goes on although the person pressed Stop, so they have to know.
   */
  it("notes a reply that could not be stopped", async () => {
    // Arrange: a chat whose reply can't be stopped.
    await open();

    // Act: press Stop.
    await use("Composer", "onStop");

    // Assert: a note and a message.
    expectKind("chat", "could not stop a reply", failure);
    failedRequest("chat.errors.stopResponseTitle");
  });

  /**
   * Each of the three ways to add a file asks the device, and each can fail.
   * Without a message, the button would seem to do nothing. Catches: one of them started without an error handler.
   */
  it.each(["camera", "photos", "files"])("notes and shows what could not be opened to add a file: %s", async (tool) => {
    await open({ requestCameraPermissionsAsync: fail, requestMediaLibraryPermissionsAsync: fail, launchImageLibraryAsync: fail, getDocumentAsync: fail });
    await use("AddToChatSheet", "onPickTool", [tool]);
    expectKind("uploads", "could not open the camera or the files", failure, { from: tool });
    expect(called("toastError")).toEqual([[i18n.t("chat.mobile.pickerFailed"), i18n.t("chat.errors.tryAgain")]]);
  });

  /**
   * Sending an older message again replaces everything after it, changed or not,
   * so both ways have to ask first. Catches: a changed message that deletes
   * later ones without a question, and a question where nothing would be lost.
   */
  it.each([["older", 1], ["last", 0]])("asks before a changed message replaces later ones: the %s one", async (id, questions) => {
    // Arrange
    const said = (id: string) => ({ id, role: "user", parts: [{ type: "text", text: "typed words" }] });
    const sendMessage = vi.fn(async () => {});
    vi.mocked(Alert.alert).mockClear();
    await open({
      useSelectedModel: [{ id: "model" }, () => {}],
      useChat: { messages: [said("older"), said("last")], setMessages, sendMessage, status: "ready", error: null },
    });

    // Act
    await use("MessageList", "onSaveEdit", [id, "changed words", []]);

    // Assert: nothing is sent before the answer.
    expect(Alert.alert).toHaveBeenCalledTimes(questions);
    if (questions === 0) return;
    expect(sendMessage).not.toHaveBeenCalled();
    expect(vi.mocked(Alert.alert).mock.calls[0][0]).toBe(i18n.t("chat.messages.sendAgainTitle"));
  });

  /**
   * A request that never arrived has no reply that could say that it was one for
   * a picture. Catches: "Send again" that asks for words instead.
   */
  it("asks for a picture again when the first request never arrived", async () => {
    // Arrange: a chat with only the message that failed, as the queue sent it.
    const options = { size: "1024x1024", quality: "high" };
    const { queuedUserMessage } = await vi.importActual<typeof import("@/lib/chat/useChatQueue")>("@/lib/chat/useChatQueue");
    const sent = queuedUserMessage({ id: "m", text: "a kite", files: [], body: { imageGeneration: options } });
    const failed = { id: "m", role: "user", parts: [{ type: "text", text: "a kite" }], metadata: sent.metadata };
    const sendMessage = vi.fn(async () => {});
    await open({
      useSelectedModel: [{ id: "model", toolCallingEnabled: true }, () => {}],
      useCapabilities: { data: { capabilities: { images: { available: true } } } },
      modelSupportsToolCalling: true,
      useChat: { messages: [failed], setMessages, sendMessage, status: "ready", error: null },
    });

    // Act: send it again.
    await use("MessageList", "onSaveEdit", ["m", "a kite", []]);

    // Assert: the request asks for it, and so does the message, for the next
    // time.
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ messageId: "m", metadata: { imageGeneration: options } }),
      { body: expect.objectContaining({ imageGeneration: options }) },
    );
  });

  /** A copy of the chat up to one message is made by the server. */
  it("notes a chat that could not be forked", async () => {
    // Arrange: a server that refuses.
    await open();

    // Act: fork at the reply.
    await use("MessageList", "onFork", ["m"]);

    // Assert: a note and a message.
    expectKind("chat", "could not fork a chat", failure);
    failedRequest("chat.messages.forkFailed");
  });

  // Handing the chat to an agent has two steps that can fail: loading the
  // agents, and everything after it. The person reads the same for both; the
  // notes differ.
  it.each<[string, object]>([
    ["could not load the agents to hand off to", {}],
    ["could not hand off to an agent", {
      useQueryClient: { fetchQuery: async () => [], invalidateQueries: async () => {} },
      recentAgentSetups: () => { throw failure; },
    }],
  ])("notes: %s", async (what, answers) => {
    // Arrange: the step that fails.
    await open(answers);

    // Act: hand the chat over at the reply.
    await use("MessageList", "onHandOff", ["m"]);

    // Assert: this step and no other is noted, and the person is told once.
    expectKind("chat", what, failure);
    expect(called("toastError")).toEqual([[i18n.t("chat.messages.handOffFailed"), i18n.t("chat.errors.tryAgain")]]);
    expect(log()).toHaveLength(1);
  });
});

/**
 * The sign-in screen. Address, password and codes must never reach the log, and
 * somebody who can't sign in has little else to report than what the screen
 * says.
 */
describe("signing in", () => {
  /** A server that allows a password as well as a provider. */
  const sso = { password: true, sso: { name: "Acme" } };
  /**
   * Draws the screen with a server that fails, and a phone that remembers no
   * earlier method.
   *
   * @param answers - What this test needs differently.
   */
  async function open(answers: object = {}) {
    fakes.answers = {
      getAuthClient: {
        useSession: () => ({ error: null, refetch: async () => {} }),
        signIn: { email: fail },
        twoFactor: { verifyTotp: fail },
      },
      useSignInMethods: { isPending: false, data: sso },
      signInWithProvider: fail,
      getItem: null,
      ...answers,
    };
    const { default: Screen } = await import("@/app/login");
    await show(<Screen />);
  }
  /** An account that needs a second step after the password. */
  const twoFactor = {
    getAuthClient: {
      useSession: () => ({ error: null, refetch: async () => {} }),
      signIn: { email: async () => ({ data: { twoFactorRedirect: true, twoFactorMethods: [] } }) },
      twoFactor: { verifyTotp: async () => ({ error: null }) },
    },
  };
  /**
   * The buttons in the order they are drawn: the first signs in with the
   * password, the second with the provider.
   */
  const buttons = () => fakes.drawn.filter((entry) => entry.name === "Pressable");

  /**
   * The error stands for a server that can't be reached. A wrong password is an
   * answer and takes another way.
   */
  it("notes a password sign-in that failed, without the address or password", async () => {
    // Arrange: the screen with an address typed in. Earlier drawings are
    // forgotten, so that `buttons` finds the new ones.
    await open();
    const { onChangeText } = fakes.drawn.find((entry) => entry.name === "TextInput")!.props;
    fakes.drawn = [];
    await act(async () => (onChangeText as (text: string) => void)("me@example.com"));

    // Act: sign in.
    await act(async () => (buttons()[0].props.onPress as () => Promise<void>)());

    // Assert: noted without the address, and the reason is shown.
    expectKind("sign-in", "could not sign in with a password", failure);
    expect(JSON.stringify(log())).not.toContain("example.com");
    expect(shownText()).toContain(failure.message);
  });

  /** Here the way to the provider breaks down, before it could say anything. */
  it("notes a provider sign-in that failed", async () => {
    // Arrange: a phone that can't open it.
    await open();

    // Act: sign in with the provider.
    await act(async () => (buttons()[1].props.onPress as () => Promise<void>)());

    // Assert: a note, and the reason is shown.
    expectKind("sign-in", "could not sign in with the provider", failure);
    expect(shownText()).toContain(failure.message);
  });

  /**
   * A refusal comes back as a code. One of them means that the person closed
   * the page, which is not a fault.
   */
  it("notes why the provider refused, but not that the person closed it", async () => {
    // Arrange: a sign-in that has expired.
    await open({ signInWithProvider: async () => ({ ok: false, error: "expired" }) });

    // Act: sign in with the provider.
    await act(async () => (buttons()[1].props.onPress as () => Promise<void>)());

    // Assert: the code is noted.
    expectNote("sign-in", "the provider sign-in failed", { code: "expired" });
    // Arrange: the same with the code for a closed page, on an empty log.
    await reset();
    startLog();
    await open({ signInWithProvider: async () => ({ ok: false, error: "access_denied" }) });

    // Act: sign in again.
    await act(async () => (buttons()[1].props.onPress as () => Promise<void>)());

    // Assert: silence.
    expect(log()).toEqual([]);
  });

  /** The second step fails after the password was accepted. */
  it("notes a code that could not be checked", async () => {
    // Arrange: a server that takes the password and then fails.
    await open({ getAuthClient: { ...twoFactor.getAuthClient, twoFactor: { verifyTotp: fail } } });

    // Act: sign in, and send the code.
    await act(async () => (buttons()[0].props.onPress as () => Promise<void>)());
    await use("TextInput", "onSubmitEditing");

    // Assert: a note of its own, and the reason is shown.
    expectKind("sign-in", "could not check the code", failure);
    expect(shownText()).toContain(failure.message);
  });

  /**
   * The phone remembers the last method as a convenience. If it can't, that
   * must not keep anybody out.
   */
  it("signs in although the last method can't be read or saved", async () => {
    // Arrange: a phone that can neither read nor save, and an account that is
    // approved on another device.
    const refetch = vi.fn(async () => {});
    await open({
      getAuthClient: { ...twoFactor.getAuthClient, useSession: () => ({ error: null, refetch }),
        signIn: { email: async () => ({ data: { twoFactorRedirect: true, twoFactorMethods: [SIGN_IN_APPROVAL_METHOD] } }) } },
      getItem: () => { throw failure; },
      setItem: () => { throw failure; },
    });

    // Act: sign in.
    await act(async () => (buttons()[0].props.onPress as () => Promise<void>)());

    // Assert: the failed reading is noted, and the approval is offered all the
    // same.
    expectNote("sign-in", "could not read the last two-factor method", { code: "E_TEST" });

    // Act: the other device approves.
    await use("SignInApprovalStep", "onApproved");

    // Assert: the failed saving is noted, and the app loads the session, which
    // is what signs in.
    expectNote("sign-in", "could not save the two-factor method", { code: "E_TEST" });
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

/**
 * The first screen of the app. It says what went wrong, and the note keeps the
 * reason, which can only reach a server once one is chosen. The address stays
 * out of them.
 */
describe("choosing a server", () => {
  /**
   * Draws the screen, on which an address is filled in already, and taps the
   * button.
   *
   * @param answer - What the address does with the request.
   */
  async function connect(answer: typeof fetch) {
    const { default: Screen } = await import("@/app/server");
    await show(<Screen />);
    vi.stubGlobal("fetch", answer);
    await act(async () => {
      (fakes.drawn.find((entry) => entry.name === "Pressable")!.props.onPress as () => void)();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }

  // Each row has the note, what the address answers, the note's details, and a
  // part of the sentence for the person. An empty one stands for the sentence
  // about a server that can't be reached.
  it.each<[string, typeof fetch, object, string]>([
    ["the address answered with an error", async () => new Response(null, { status: 503 }), { status: 503 }, "503"],
    ["the address is not an OvertChat server", async () => Response.json({ ok: true, name: "other" }), {}, "OvertChat"],
    ["could not reach the server", fail, { error: "RangeError: ", code: "E_TEST" }, ""],
  ])("notes: %s", async (what, answer, details, shown) => {
    // Arrange and Act: connect to such an address.
    await connect(answer);

    // Assert: one note, the right sentence, and no address.
    expectNote("server", what, details);
    expect(log()).toHaveLength(1);
    expect(shownText()).toContain(shown || i18n.t("app.mobile.server.errors.unreachable"));
    expect(JSON.stringify(log())).not.toMatch(/chat\.example|private words/);
  });

  /**
   * Some addresses never answer, for example behind a firewall. After 15
   * seconds the app gives up.
   */
  it("notes a server that does not answer in time", async () => {
    // Arrange: a request that ends when it is stopped.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { default: Screen } = await import("@/app/server");
    await show(<Screen />);
    vi.stubGlobal("fetch", (_: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted")))));

    // Act: connect, and let the time pass.
    await act(async () => {
      (fakes.drawn.find((entry) => entry.name === "Pressable")!.props.onPress as () => void)();
      await vi.advanceTimersByTimeAsync(15_000);
    });
    vi.useRealTimers();

    // Assert: one note that names the time as the cause, not the error that
    // stopping made.
    expectNote("server", "the server did not answer in time");
    expect(log()).toHaveLength(1);
    expect(shownText()).toContain(i18n.t("app.mobile.server.errors.unreachable"));
  });
});

/**
 * The pages of the settings, each with the one failure that it notes itself.
 */
describe("settings", () => {
  /** Signing out, which works here. */
  const signOut = vi.fn(async () => ({}));
  // Arrange: a signed-in person, and notifications that can't be turned off.
  beforeEach(() => {
    signOut.mockClear();
    fakes.answers = {
      useAction: { busy: false, error: "", run: (action: () => Promise<void>) => action() },
      getAuthClient: { useSession: () => ({ data: { user: { id: "u" } }, refetch: async () => {} }), signOut },
      getAuthCookie: async () => "session=test",
      revokeNotifications: fail,
      clearServerUrl: async () => {},
    };
  });

  /**
   * Signing out turns off the phone's notifications first. If that failed and
   * stopped the rest, nobody could sign out while the server has a problem with
   * it.
   */
  it("notes that notifications stayed on, and signs out all the same", async () => {
    // Act: sign out.
    const { default: Screen } = await import("@/app/(authed)/settings/index");
    await show(<Screen />);
    await use("Row", "onPress", [], i18n.t("auth.actions.signOut"));

    // Assert: noted, and signed out.
    expectKind("notifications", "could not turn off notifications on sign-out", failure);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  /**
   * Changing the server signs out too, in a page of its own that could forget
   * one of the steps.
   */
  it("does the same when the server is changed", async () => {
    // Arrange: the page, and its question before the change.
    const { default: Screen } = await import("@/app/(authed)/settings/server");
    await show(<Screen />);
    const row = fakes.drawn.findLast((entry) => typeof entry.props.onPress === "function")!;
    vi.mocked(Alert.alert).mockClear();

    // Act: tap the button and answer with yes.
    await act(async () => (row.props.onPress as () => void)());
    const go = vi.mocked(Alert.alert).mock.calls[0][2]![1];
    await act(async () => { go.onPress!(); await new Promise((resolve) => setTimeout(resolve, 5)); });

    // Assert: noted, signed out, and the address forgotten.
    expectKind("notifications", "could not turn off notifications on sign-out", failure);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(called("clearServerUrl")).toHaveLength(1);
  });

  /**
   * The list jumps back to the old order after a failure. The note says why.
   */
  it("notes an order of models that could not be saved", async () => {
    // Arrange: two models, and a server that refuses a new order.
    fakes.answers.useSettingsQuery = failing({ data: { modelConfigs: ["a", "b"].map((id) => ({ id, label: id, model: id })) } });
    fakes.answers.useReorderSettingsModels = failing({ reset() {} });
    const { default: Screen } = await import("@/app/(authed)/settings/models/index");
    await show(<Screen />);

    // Act: begin to reorder, and move the first one down.
    await press(i18n.t("models.mobile.list.reorderLabel"));
    const down = fakes.drawn.filter((entry) => entry.props.accessibilityLabel === i18n.t("models.item.moveDownLabel", { label: "a" }) || entry.props.label === i18n.t("models.item.moveDownLabel", { label: "a" }));
    await act(async () => { (down.at(-1)!.props.onPress as () => void)(); await new Promise((resolve) => setTimeout(resolve, 5)); });

    // Assert: a note.
    expectKind("settings", "could not reorder the models", failure);
  });

  /** The button for a rating is the part of this page that has a note. */
  it("notes a store page that could not be opened", async () => {
    // Arrange: the page about the app.
    const { default: Screen } = await import("@/app/(authed)/settings/about");
    await show(<Screen />);

    // Act: press whatever can be pressed, so the test doesn't depend on the
    // button's words.
    for (const { props: { onPress } } of [...fakes.drawn].filter((entry) => entry.props.onPress))
      await act(async () => { await (onPress as () => unknown)(); });

    // Assert: the note names this place.
    expectKind("links", "could not open a link", failure, { from: "store review" });
  });
});

/**
 * The page offers the web version if it can't load its own data. If the browser
 * doesn't open either, there is a note.
 */
it("notes personalization that could not be opened on the web", async () => {
  // Arrange: a page that couldn't load.
  fakes.answers = { usePersonalization: failing({ error: new Error("no") }) };
  const { default: Screen } = await import("@/app/(authed)/personalization");
  await show(<Screen />);

  // Act: open it on the web.
  await press(i18n.t("personalization.mobile.openOnWeb"));

  // Assert: the place is noted, the address isn't.
  expectKind("links", "could not open a link", failure, { from: "personalization" });
  expect(JSON.stringify(log())).not.toContain("chat.example");
});

/**
 * A person approves a sign-in by picking a number. If the answer doesn't
 * arrive, the other device just goes on waiting.
 */
it("notes a sign-in request that could not be answered", async () => {
  // Arrange: a request with two numbers.
  fakes.answers = {
    useLocalSearchParams: { id: "r" },
    useSignInRequests: { data: [{ id: "r", device: "Phone of words", choices: [12, 34] }] },
    useQueryClient: { invalidateQueries: async () => {} },
    decideSignInRequest: fail,
  };
  const { default: Screen } = await import("@/app/(authed)/sign-in-request");
  await show(<Screen />);

  // Act: pick one.
  await press("12");

  // Assert: noted without the device's name, and the person is told.
  expectKind("sign-in", "could not answer a sign-in request", failure);
  expect(JSON.stringify(log())).not.toContain("Phone of words");
  failedRequest("auth.signInRequest.toast.errorTitle");
});

/**
 * Sound and color are set while the app starts. Neither is worth an app that
 * doesn't open. The sound may be set only once, because doing it again during a
 * call would take the call off its headset.
 */
it("starts although the sound and the background can't be set", async () => {
  // Arrange: a phone that refuses both. Outside of development, the app's root
  // behaves as in a release.
  vi.stubGlobal("__DEV__", false);
  fakes.answers = {
    useServerUrl: () => null,
    useFonts: [true, null],
    setAudioModeAsync: fail,
    setBackgroundColorAsync: fail,
    getChatQueueStore: { clear() {} },
  };
  const { default: Layout } = await import("@/app/_layout");

  // Act: start the app.
  await show(<Layout />);

  // Assert: both are noted, and the screens are there.
  expectNote("app", "could not set up sound", { error: "RangeError: private words" });
  expectNote("app", "could not set the background color", { error: "RangeError: private words" });
  expect(props("Stack.Screen")).toBeTruthy();

  // Act: Android builds the window again, perhaps during a voice call.
  await show(null);
  await show(<Layout />);

  // Assert: the sound was left alone.
  expect(called("setAudioModeAsync")).toHaveLength(1);
});

/**
 * Leaves a voice call without its screen, as when Android closes the window. It
 * belongs to the chat "c", which the chat tests open.
 *
 * @returns The call's `end`, which remembers whether and why it was ended.
 */
function holdCall() {
  const end = vi.fn(async () => {});
  const session = {
    end, dispose() {}, subscribe: () => () => {}, hasSpoken: true,
    getSnapshot: () => ({ status: "listening", error: null }),
  } as unknown as VoiceCall["session"];
  holdVoiceCall({
    chatId: "c", projectId: null, isNew: false, session, screen: null, isCurrent: () => true, stopListening() {},
  }, "the chat closed");
  return end;
}

/**
 * A call without a screen has no End button. If the person is signed out,
 * nobody could reach it any more, and the microphone would stay on.
 */
it("ends a call that goes on without its screen when the person is signed out", async () => {
  // Arrange: the app with a signed-in person, and then a call that lost its
  // screen. `auth` is changed later on.
  vi.stubGlobal("__DEV__", false);
  const auth = { data: { user: { id: "u" } } as object | null, isPending: false, isRefetching: false };
  fakes.answers = {
    getAuthClient: { useSession: () => ({ ...auth }) },
    useFonts: [true, null],
    setAudioModeAsync: async () => {},
    setBackgroundColorAsync: async () => {},
    getChatQueueStore: { clear() {} },
  };
  const { default: Layout } = await import("@/app/_layout");
  await show(<Layout />);
  const end = holdCall();

  // Act: the session is checked, and there is no answer yet.
  Object.assign(auth, { data: null, isPending: true });
  await show(<Layout />);

  // Assert: the call goes on, because a check is no answer.
  expect(end).not.toHaveBeenCalled();

  // Act: the answer is that nobody is signed in.
  auth.isPending = false;
  await show(<Layout />);

  // Assert: the call is ended, once, with the reason.
  expect(end).toHaveBeenCalledExactlyOnceWith("signed out");
});

/**
 * The error reporter only exists in builds with an address for it, and it takes
 * the engine's one place for a tracker of promise errors when it starts.
 *
 * Catches: a build with the error reporter whose log never sees a promise error,
 * and an error reporter that no longer gets them.
 */
it("notes promise errors in a build with the error reporter, and still reports them", async () => {
  // Arrange: an engine that keeps only the tracker set last, and an error
  // reporter that sets one while it starts, as the real one does.
  let tracker: { onUnhandled(id: number, error: unknown): void } | undefined;
  const setTracker = vi.fn((options: typeof tracker) => { tracker = options; });
  vi.stubGlobal("__DEV__", false);
  vi.stubGlobal("HermesInternal", { enablePromiseRejectionTracker: setTracker });
  vi.stubEnv("EXPO_PUBLIC_SENTRY_DSN", "https://key@reports.example/1");
  fakes.answers = { init: () => setTracker({ onUnhandled() {} }) };
  // Loaded anew, because the address is only looked at while the file loads.
  // This stays the last test, as the others share the modules from before.
  vi.resetModules();
  const Sentry = await import("@sentry/react-native");
  const { keepNotes } = await import("@overtchat/shared/diagnostics");
  const kept: string[] = [];
  keepNotes(({ what }) => void kept.push(what));

  // Act: load the app's root, which starts the error reporter, and let a
  // promise fail.
  await import("@/app/_layout");
  tracker!.onUnhandled(3, failure);
  vi.unstubAllEnvs();

  // Assert
  expect(kept).toEqual(["promise error nobody caught"]);
  expect(Sentry.captureException).toHaveBeenCalledExactlyOnceWith(failure, expect.objectContaining({
    originalException: failure, mechanism: { handled: true, type: "onunhandledrejection" },
  }));
});
