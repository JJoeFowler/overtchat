import React, { act, type ReactElement } from "react";
import { Alert } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_APPROVAL_METHOD } from "@overtchat/shared";
import { i18n } from "@overtchat/shared/i18n";
import { snapshot } from "@/lib/agents/test-fixtures";
import { called, fail, failing, failure, fakes, press, props, reset, show, shownText, use } from "@/testing/fakes";
import { expectKind, expectNote, log, startLog } from "@/testing/notes";
import { endHeldVoiceCall, holdVoiceCall, type VoiceCall } from "@/lib/voice/heldCall";

// Every screen that notes a failure, with the device and the app's own modules
// standing in: each test causes the failure, then reads the log.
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

/** The person is told as before: this title, and the error itself. */
const failedRequest = (title: string) => expect(called("toastError")).toEqual([[i18n.t(title as never), failure]]);

describe("a project", () => {
  beforeEach(async () => {
    fakes.answers = {
      useLocalSearchParams: { id: "p" },
      useProject: failing({ data: { id: "p", name: "private words", instructions: null } }),
    };
    const { default: Screen } = await import("@/app/(authed)/projects/[id]");
    await show(<Screen />);
  });

  it.each<[string, string, string, string, unknown[]]>([
    ["could not save how a project looks", "projects.appearance.saveError", "CreateProjectSheet", "onSubmit", [{}]],
    ["could not change the model of a project", "projects.mobile.changeModelError", "ProjectModelSheet", "onSelect", ["m"]],
    ["could not delete a project", "projects.mobile.deleteError", "ConfirmSheet", "onConfirm", []],
  ])("notes: %s", async (what, title, name, handler, args) => {
    await use(name, handler, args);
    expectKind("projects", what, failure);
    failedRequest(title);
  });

  it("notes: could not rename a project", async () => {
    await press(i18n.t("projects.mobile.renameProjectLabel", { name: "private words" }));
    await use("TextInput", "onChangeText", ["another name"]);
    await use("TextInput", "onSubmitEditing");
    expectKind("projects", "could not rename a project", failure);
    expect(JSON.stringify(log())).not.toContain("another name");
    failedRequest("projects.mobile.renameError");
  });
});

describe("an agent session", () => {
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

  it("notes a command that could not be sent, and shows why", async () => {
    await open();
    await use("AgentComposer", "onSend");
    expectKind("agents", "could not send a command", failure);
    expect(JSON.stringify(log())).not.toContain("typed words");
    expect(props("ErrorNotice").message).toBe(failure.message);
  });

  it("notes a message that could not be prepared", async () => {
    await open({ randomUUID: () => { throw failure; } });
    await use("AgentComposer", "onSend");
    expectKind("agents", "could not prepare a message", failure);
    expect(props("ErrorNotice").message).toBe(failure.message);
  });

  it("notes usage that could not be loaded", async () => {
    await open();
    const { headerRight } = props("Drawer.Screen").options as unknown as { headerRight: () => ReactElement<{ onUsage(): void }> };
    await act(async () => headerRight().props.onUsage());
    expectKind("agents", "could not load the usage", failure);
    expect(props("AgentUsageSheet").error).toBe(failure.message);
  });
});

describe("a new agent session", () => {
  const setup = { workspaceId: "w", provider: "codex", workspaceName: "Folder", hostLabel: "Host" };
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

  it("notes a session that could not be started", async () => {
    await open();
    await use("AgentComposer", "onSend");
    expectKind("agents", "could not start a session", failure, { created: false });
    expect(JSON.stringify(log())).not.toContain("typed words");
    expect(String(props("ErrorNotice").message)).toContain(failure.message);
  });

  it("notes a session that could not be named, and goes on with the message", async () => {
    const asked: string[] = [];
    await open({
      agentJson: async (path: string, body: { type?: string }) => {
        asked.push(body.type ?? path);
        if (body.type === "set_session_name") throw failure;
        return { session: { id: "s" } };
      },
    }, { title: "Title words", text: "history words", launchConfig: {} });
    await use("AgentComposer", "onSend");
    expectKind("agents", "could not name a new session", failure);
    expect(asked).toEqual(["/api/agent-workspaces/w/sessions", "set_session_name", "prompt"]);
    expect(JSON.stringify(log())).not.toMatch(/Title words|history words/);
    expect(log()).toHaveLength(1);
  });

  it("notes a first message that could not be prepared", async () => {
    await open({ agentPromptWithHistory: () => { throw failure; } });
    await use("AgentComposer", "onSend");
    expectKind("agents", "could not prepare the first message", failure);
    expect(String(props("ErrorNotice").message)).toContain(failure.message);
  });

  it("notes a start that took too long once, not again as an error", async () => {
    await open({
      agentJson: (_: string, __: unknown, signal: AbortSignal) =>
        new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
    });
    vi.useFakeTimers();
    await act(async () => {
      (props("AgentComposer").onSend as () => void)();
      await vi.advanceTimersByTimeAsync(150_000);
    });
    vi.useRealTimers();
    expectNote("agents", "starting a session took too long");
    expect(log()).toHaveLength(1);
    expect(props("ErrorNotice").message).toBeTruthy();
  });
});

describe("a chat", () => {
  const messages = [{ id: "m", role: "assistant", parts: [{ type: "text", text: "typed words" }] }];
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
  const setMessages = vi.fn();
  beforeEach(() => setMessages.mockClear());

  it("notes a reply that failed, and still clears what was waiting", async () => {
    await open();
    const [options] = called("useChat")[0] as [{ onError(error: Error): void }];
    setMessages.mockClear();
    await act(async () => options.onError(failure));
    expectKind("chat", "a reply failed", failure);
    expect(setMessages).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log())).not.toContain("typed words");
  });

  describe("with a voice call that lost its screen", () => {
    const busy = { useMobileVoice: { busy: true, available: true, status: "listening", cleanupPending: false } };
    afterEach(() => endHeldVoiceCall("signed out"));

    it.each([
      ["load", { isPending: true }, false],
      ["fail to load", { error: failure }, true],
    ])("shows the call's End button while the messages %s, and takes them afterwards", async (_, query, failed) => {
      const { nextChatSeed } = await vi.importActual<typeof import("@/lib/chat/chatSeed")>("@/lib/chat/chatSeed");
      holdCall();
      await open({ ...busy, nextChatSeed, useAwaitingServer: false, useChatMessages: failing(query) });
      expect(props("Composer")).toMatchObject({ voiceActive: true, endVoiceDisabled: false });
      expect(fakes.drawn.some(({ name }) => name === "ErrorNotice")).toBe(failed);

      const [first, spoken] = [{ id: "first" }, { id: "spoken" }];
      const answer = failing({ data: { messages: [first] } });
      fakes.answers.useChatMessages = answer;
      setMessages.mockClear();
      const { default: Screen } = await import("@/app/(authed)/(drawer)/chat");
      await show(<Screen />);
      const take = setMessages.mock.calls[0][0] as (current: object[]) => object[];
      expect(take([spoken])).toEqual([first, spoken]);
    });

    it("waits for the messages of any other chat", async () => {
      await open({ ...busy, useChatMessages: failing({ isPending: true }) });
      expect(fakes.drawn.some(({ name }) => name === "Composer")).toBe(false);
    });
  });

  it("notes a reply that could not be stopped", async () => {
    await open();
    await use("Composer", "onStop");
    expectKind("chat", "could not stop a reply", failure);
    failedRequest("chat.errors.stopResponseTitle");
  });

  it("notes a chat that could not be forked", async () => {
    await open();
    await use("MessageList", "onFork", ["m"]);
    expectKind("chat", "could not fork a chat", failure);
    failedRequest("chat.messages.forkFailed");
  });

  it.each<[string, object]>([
    ["could not load the agents to hand off to", {}],
    ["could not hand off to an agent", {
      useQueryClient: { fetchQuery: async () => [], invalidateQueries: async () => {} },
      recentAgentSetups: () => { throw failure; },
    }],
  ])("notes: %s", async (what, answers) => {
    await open(answers);
    await use("MessageList", "onHandOff", ["m"]);
    expectKind("chat", what, failure);
    expect(called("toastError")).toEqual([[i18n.t("chat.messages.handOffFailed"), i18n.t("chat.errors.tryAgain")]]);
    expect(log()).toHaveLength(1);
  });
});

describe("signing in", () => {
  const sso = { password: true, sso: { name: "Acme" } };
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
  const twoFactor = {
    getAuthClient: {
      useSession: () => ({ error: null, refetch: async () => {} }),
      signIn: { email: async () => ({ data: { twoFactorRedirect: true, twoFactorMethods: [] } }) },
      twoFactor: { verifyTotp: async () => ({ error: null }) },
    },
  };
  const buttons = () => fakes.drawn.filter((entry) => entry.name === "Pressable");

  it("notes a password sign-in that failed, without the address or password", async () => {
    await open();
    const { onChangeText } = fakes.drawn.find((entry) => entry.name === "TextInput")!.props;
    fakes.drawn = [];
    await act(async () => (onChangeText as (text: string) => void)("me@example.com"));
    await act(async () => (buttons()[0].props.onPress as () => Promise<void>)());
    expectKind("sign-in", "could not sign in with a password", failure);
    expect(JSON.stringify(log())).not.toContain("example.com");
    expect(shownText()).toContain(failure.message);
  });

  it("notes a provider sign-in that failed", async () => {
    await open();
    await act(async () => (buttons()[1].props.onPress as () => Promise<void>)());
    expectKind("sign-in", "could not sign in with the provider", failure);
    expect(shownText()).toContain(failure.message);
  });

  it("notes why the provider refused, but not that the person closed it", async () => {
    await open({ signInWithProvider: async () => ({ ok: false, error: "expired" }) });
    await act(async () => (buttons()[1].props.onPress as () => Promise<void>)());
    expectNote("sign-in", "the provider sign-in failed", { code: "expired" });
    await reset();
    startLog();
    await open({ signInWithProvider: async () => ({ ok: false, error: "access_denied" }) });
    await act(async () => (buttons()[1].props.onPress as () => Promise<void>)());
    expect(log()).toEqual([]);
  });

  it("notes a code that could not be checked", async () => {
    await open({ getAuthClient: { ...twoFactor.getAuthClient, twoFactor: { verifyTotp: fail } } });
    await act(async () => (buttons()[0].props.onPress as () => Promise<void>)());
    await use("TextInput", "onSubmitEditing");
    expectKind("sign-in", "could not check the code", failure);
    expect(shownText()).toContain(failure.message);
  });

  it("signs in although the last method can't be read or saved", async () => {
    const refetch = vi.fn(async () => {});
    await open({
      getAuthClient: { ...twoFactor.getAuthClient, useSession: () => ({ error: null, refetch }),
        signIn: { email: async () => ({ data: { twoFactorRedirect: true, twoFactorMethods: [SIGN_IN_APPROVAL_METHOD] } }) } },
      getItem: () => { throw failure; },
      setItem: () => { throw failure; },
    });
    await act(async () => (buttons()[0].props.onPress as () => Promise<void>)());
    expectNote("sign-in", "could not read the last two-factor method", { code: "E_TEST" });
    await use("SignInApprovalStep", "onApproved");
    expectNote("sign-in", "could not save the two-factor method", { code: "E_TEST" });
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

describe("choosing a server", () => {
  async function connect(answer: typeof fetch) {
    const { default: Screen } = await import("@/app/server");
    await show(<Screen />);
    vi.stubGlobal("fetch", answer);
    await act(async () => {
      (fakes.drawn.find((entry) => entry.name === "Pressable")!.props.onPress as () => void)();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }

  it.each<[string, typeof fetch, object, string]>([
    ["the address answered with an error", async () => new Response(null, { status: 503 }), { status: 503 }, "503"],
    ["the address is not an OvertChat server", async () => Response.json({ ok: true, name: "other" }), {}, "OvertChat"],
    ["could not reach the server", fail, { error: "RangeError: ", code: "E_TEST" }, ""],
  ])("notes: %s", async (what, answer, details, shown) => {
    await connect(answer);
    expectNote("server", what, details);
    expect(log()).toHaveLength(1);
    expect(shownText()).toContain(shown || i18n.t("app.mobile.server.errors.unreachable"));
    expect(JSON.stringify(log())).not.toMatch(/chat\.example|private words/);
  });

  it("notes a server that does not answer in time", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { default: Screen } = await import("@/app/server");
    await show(<Screen />);
    vi.stubGlobal("fetch", (_: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted")))));
    await act(async () => {
      (fakes.drawn.find((entry) => entry.name === "Pressable")!.props.onPress as () => void)();
      await vi.advanceTimersByTimeAsync(15_000);
    });
    vi.useRealTimers();
    expectNote("server", "the server did not answer in time");
    expect(log()).toHaveLength(1);
    expect(shownText()).toContain(i18n.t("app.mobile.server.errors.unreachable"));
  });
});

describe("settings", () => {
  const signOut = vi.fn(async () => ({}));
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

  it("notes that notifications stayed on, and signs out all the same", async () => {
    const { default: Screen } = await import("@/app/(authed)/settings/index");
    await show(<Screen />);
    await use("Row", "onPress", [], i18n.t("auth.actions.signOut"));
    expectKind("notifications", "could not turn off notifications on sign-out", failure);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("does the same when the server is changed", async () => {
    const { default: Screen } = await import("@/app/(authed)/settings/server");
    await show(<Screen />);
    const row = fakes.drawn.findLast((entry) => typeof entry.props.onPress === "function")!;
    vi.mocked(Alert.alert).mockClear();
    await act(async () => (row.props.onPress as () => void)());
    const go = vi.mocked(Alert.alert).mock.calls[0][2]![1];
    await act(async () => { go.onPress!(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    expectKind("notifications", "could not turn off notifications on sign-out", failure);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(called("clearServerUrl")).toHaveLength(1);
  });

  it("notes an order of models that could not be saved", async () => {
    fakes.answers.useSettingsQuery = failing({ data: { modelConfigs: ["a", "b"].map((id) => ({ id, label: id, model: id })) } });
    fakes.answers.useReorderSettingsModels = failing({ reset() {} });
    const { default: Screen } = await import("@/app/(authed)/settings/models/index");
    await show(<Screen />);
    await press(i18n.t("models.mobile.list.reorderLabel"));
    const down = fakes.drawn.filter((entry) => entry.props.accessibilityLabel === i18n.t("models.item.moveDownLabel", { label: "a" }) || entry.props.label === i18n.t("models.item.moveDownLabel", { label: "a" }));
    await act(async () => { (down.at(-1)!.props.onPress as () => void)(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    expectKind("settings", "could not reorder the models", failure);
  });

  it("notes a store page that could not be opened", async () => {
    const { default: Screen } = await import("@/app/(authed)/settings/about");
    await show(<Screen />);
    for (const { props: { onPress } } of [...fakes.drawn].filter((entry) => entry.props.onPress))
      await act(async () => { await (onPress as () => unknown)(); });
    expectKind("links", "could not open a link", failure, { from: "store review" });
  });
});

it("notes personalization that could not be opened on the web", async () => {
  fakes.answers = { usePersonalization: failing({ error: new Error("no") }) };
  const { default: Screen } = await import("@/app/(authed)/personalization");
  await show(<Screen />);
  await press(i18n.t("personalization.mobile.openOnWeb"));
  expectKind("links", "could not open a link", failure, { from: "personalization" });
  expect(JSON.stringify(log())).not.toContain("chat.example");
});

it("notes a sign-in request that could not be answered", async () => {
  fakes.answers = {
    useLocalSearchParams: { id: "r" },
    useSignInRequests: { data: [{ id: "r", device: "Phone of words", choices: [12, 34] }] },
    useQueryClient: { invalidateQueries: async () => {} },
    decideSignInRequest: fail,
  };
  const { default: Screen } = await import("@/app/(authed)/sign-in-request");
  await show(<Screen />);
  await press("12");
  expectKind("sign-in", "could not answer a sign-in request", failure);
  expect(JSON.stringify(log())).not.toContain("Phone of words");
  failedRequest("auth.signInRequest.toast.errorTitle");
});

it("starts although the sound and the background can't be set", async () => {
  vi.stubGlobal("__DEV__", false);
  fakes.answers = {
    useServerUrl: () => null,
    useFonts: [true, null],
    setAudioModeAsync: fail,
    setBackgroundColorAsync: fail,
    getChatQueueStore: { clear() {} },
  };
  const { default: Layout } = await import("@/app/_layout");
  await show(<Layout />);
  expectNote("app", "could not set up sound", { error: "RangeError: private words" });
  expectNote("app", "could not set the background color", { error: "RangeError: private words" });
  expect(props("Stack.Screen")).toBeTruthy();

  // Android built the window again, perhaps during a voice call.
  await show(null);
  await show(<Layout />);
  expect(called("setAudioModeAsync")).toHaveLength(1);
});

/** A voice call that lost its screen. */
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

it("ends a call that goes on without its screen when the person is signed out", async () => {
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
  // The check of the session is not an answer yet.
  Object.assign(auth, { data: null, isPending: true });
  await show(<Layout />);
  expect(end).not.toHaveBeenCalled();
  auth.isPending = false;
  await show(<Layout />);
  expect(end).toHaveBeenCalledExactlyOnceWith("signed out");
});
