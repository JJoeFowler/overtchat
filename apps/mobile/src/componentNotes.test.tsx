import React, { act, createRef, useEffect, type ReactElement } from "react";
import { AccessibilityInfo, Alert, AppState } from "react-native";
import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@overtchat/shared/i18n";
import { AgentComposer } from "@/components/agents/AgentComposer";
import { AgentImage } from "@/components/agents/AgentImage";
import { AgentInteraction } from "@/components/agents/AgentInteraction";
import { AgentCopyButton } from "@/components/agents/AgentMessageActions";
import { copyToClipboard } from "@/components/agents/AgentSessionHeaderMenu";
import { AgentDetailSections } from "@/components/agents/AgentToolDetails";
import { AgentTranscript } from "@/components/agents/AgentTranscript";
import { ChainOfThought } from "@/components/chat/ChainOfThought";
import { useSaveFile } from "@/components/chat/CodeExecutionFiles";
import { DocumentViewer } from "@/components/chat/DocumentViewer";
import { GeneratedImageCard } from "@/components/chat/GeneratedImageCard";
import { GmailEmailCard } from "@/components/chat/GmailEmailCard";
import { MarkdownBody } from "@/components/chat/MarkdownBody";
import { MessageBubble } from "@/components/chat/MessageBubble";
import { ModelPickerSheet } from "@/components/chat/ModelPickerSheet";
import { OpenUICard } from "@/components/chat/OpenUICard";
import { ShareChatModal } from "@/components/chat/ShareChatModal";
import { Sources } from "@/components/chat/Sources";
import { AgentsDrawer } from "@/components/drawer/AgentsDrawer";
import { AppDrawer } from "@/components/drawer/AppDrawer";
import { MemoryEditorSheet, type MemoryEditorSheetRef } from "@/components/personalization/MemoryEditorSheet";
import { MemoryManager } from "@/components/personalization/MemoryManager";
import { PersonalizationProfile } from "@/components/personalization/PersonalizationProfile";
import { ProjectFilesSection } from "@/components/projects/ProjectFilesSection";
import { ProjectInstructionsSheet } from "@/components/projects/ProjectInstructionsSheet";
import { RequiredTwoFactorNotice } from "@/components/RequiredTwoFactorNotice";
import { RouteErrorBoundary } from "@/components/RouteErrorBoundary";
import { ServerQrScanner } from "@/components/ServerQrScanner";
import { SignInApprovalStep } from "@/components/SignInApprovalStep";
import { Row, useAction, WebRow } from "@/components/settings/SettingsUI";
import { snapshot } from "@/lib/agents/test-fixtures";
import { called, fail, failing, failure, fakes, press, props, reset, show, shownText, use } from "@/testing/fakes";
import { expectKind, expectNote, log, startLog } from "@/testing/notes";

// Every component that notes a failure, with the device and the queries
// standing in: each test causes the failure, then reads the log.
const { pick, download } = vi.hoisted(() => ({ pick: vi.fn(), download: vi.fn() }));
beforeEach(() => {
  startLog();
  pick.mockReset().mockImplementation(fail);
  download.mockReset().mockImplementation(fail);
});
vi.mock("react-native", async () => (await import("@/testing/fakes")).reactNative());
vi.mock("expo-router", async () => (await import("@/testing/fakes")).router());
vi.mock("react-native-popover-view", async () => (await import("@/testing/fakes")).fakeModule({ PopoverPlacement: {} }));
vi.mock("@tanstack/react-query", async () => (await import("@/testing/fakes")).fakeModule({ QueryClient: class {} }));
vi.mock("react-native-reanimated", async () => {
  const effect = { duration: () => effect, reduceMotion: () => effect };
  return (await import("@/testing/fakes")).fakeModule({ FadeIn: effect, FadeOut: effect, LinearTransition: effect, ReduceMotion: {} });
});
vi.mock("@/lib/queries/project-files", async () => (await import("@/testing/fakes")).fakeModule({ MAX_PROJECT_FILES: 20 }));
vi.mock("@sentry/react-native", async () => (await import("@/testing/fakes")).sentry());
vi.mock("@shopify/flash-list", async () => (await import("@/testing/fakes")).fakeModule({ useLayoutState: React.useState }));
vi.mock("expo-file-system", () => ({
  Directory: { pickDirectoryAsync: pick },
  File: class {
    static downloadFileAsync = download;
    size = 5;
  },
  Paths: {},
}));
vi.mock("expo-secure-store", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-paste-input", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-network", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-notifications", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-sharing", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-constants", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-audio", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-application", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo/fetch", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-web-browser", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-store-review", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-sqlite", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@react-native-community/slider", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-crypto", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-clipboard", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-paste-input", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-image", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-camera", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-localization", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-haptics", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-image-picker", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-document-picker", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-router/drawer", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-router/react-navigation", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("expo-video", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("react-native-webview", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("react-native-image-viewing", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("react-native-enriched-markdown", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("react-native-svg", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("react-native-safe-area-context", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("react-native-keyboard-controller", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("react-native-gesture-handler", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@gorhom/bottom-sheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@expo/vector-icons", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/theme", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/toast", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/api", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/server-url", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/languagePref", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/auth/client", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/auth/useAuthCookie", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/useSpeech", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/useDictation", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chatPreferences", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/chat/session", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/useAppActive", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/windowControls", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/agents/sidebarMode", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/agents", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/chats", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/capabilities", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/modelPreferences", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/personalization", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/projects", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/scheduledTasks", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/shares", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/I18nProvider", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/GmailLogo", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/CalendarLogo", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ui/ConfirmSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ui/SelectionSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ui/UserAvatar", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/ui/useMeasuredPopoverAnchor", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentPrimitives", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentMenu", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentProviderIcon", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/useChatActions", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/MessageActions", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/MessageMenu", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/AttachmentChip", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/chat/CodeBlock", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/drawer/ChatRowMenu", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/drawer/CreateProjectSheet", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/drawer/DrawerModeToggle", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/projects/ProjectIcon", async () => (await import("@/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentAttachSheet", async () => (await import("@/testing/fakes")).fakeModule());

afterEach(reset);

const page = "https://private.example/page?private=1";
const text = "text of a person";
const assistant = (...parts: object[]) => ({ id: "m", role: "assistant", parts }) as unknown as UIMessage;
const document = (type: string) =>
  assistant({
    type: "tool-create_document",
    toolCallId: "d",
    state: "output-available",
    input: { title: text, type, content: text },
    output: { documentId: "x", version: 1, title: text, type, content: text },
  });
const viewer = (type: string) => (
  <DocumentViewer messages={[document(type)]} toolCallId="d" streaming={false} onSelect={() => {}} onClose={() => {}} />
);
const card = (
  <OpenUICard
    messageId="m"
    streaming={false}
    part={{ type: "tool-render_ui", toolCallId: "t", state: "output-available", input: { ui: "root = Card()" } } as never}
  />
);
const steps = (part: object) => <ChainOfThought parts={[{ toolCallId: "t", state: "output-available", ...part }] as never} active />;
/** Unfolds the steps, then presses the row that shows the text. */
const openStep = async () => {
  await use("Pressable", "onPress");
  await press((shown) => shown.includes(text));
};
const say = (data: string) => ({ nativeEvent: { data } });

describe("a link the device can't open", () => {
  it.each<[string, () => Promise<void>, () => ReactElement]>([
    ["message", () => use("EnrichedMarkdownText", "onLinkPress", [{ url: page }]), () => <MarkdownBody text={text} />],
    ["document", () => use("WebView", "onShouldStartLoadWithRequest", [{ url: page }]), () => viewer("html")],
    ["card", () => use("WebView", "onMessage", [say(JSON.stringify({ type: "open-url", url: page }))]), () => card],
    ["shared chat", () => press(i18n.t("chat.share.viewShared")), () => <ShareChatModal chatId="c" open onClose={() => {}} />],
    ["two-factor setup", () => use("Pressable", "onPress", [], i18n.t("auth.mobile.requiredTwoFactor.setupOnWeb")), () => <RequiredTwoFactorNotice onCheckAgain={() => {}} />],
    ["agent sign-in", () => press(i18n.t("agents.dialogs.openAuthPage"), "AgentButton"), () => (
      <AgentInteraction request={{ id: "i", method: "external", url: page } as never} visible pending={false} onClose={() => {}} onRespond={() => {}} />
    )],
    ["settings", () => use("Pressable", "onPress"), () => <WebRow title="Web" path="/settings/account" />],
    ["search result", openStep, () => steps({ type: "tool-web_search", input: { query: "words" }, output: [{ title: text, link: page, snippet: text }] })],
    ["page read", openStep, () => steps({ type: "tool-fetch_url", input: { url: page }, output: { url: page, title: text, content: text, wordCount: 3 } })],
    ["page read", openStep, () => steps({ type: "tool-fetch_url", input: { url: page }, output: { kind: "image", url: page, title: text, filename: text, uploadUrl: "/api/uploads/u" } })],
    ["calendar", openStep, () => steps({ type: "tool-calendar_list_events", input: {}, output: { account: "person@example.test", events: [{ id: "e", title: text, start: "2026-01-02T10:00:00Z", end: "2026-01-02T11:00:00Z", link: "https://www.google.com/calendar/event?eid=1" }] } })],
    ["mail", () => use("Pressable", "onPress"), () => (
      <GmailEmailCard canSend={false} part={{ type: "tool-gmail_compose", toolCallId: "g", state: "output-available", input: { to: [text], subject: text, body: text }, output: { emailId: "e", account: "person@example.test", sent: { messageId: "1", threadId: "2", at: "2026-01-02T10:00:00Z" } } } as never} />
    )],
  ])("notes where it was, not what it was: %s", async (from, open, screen) => {
    fakes.answers = { useChatShare: { data: { share: { id: "s", url: page } } }, useSharePreview: {}, useChangeChatShare: {}, getAuthClient: { useSession: () => ({}) } };
    await show(screen());
    await open();
    expectKind("links", "could not open a link", failure, { from });
    expect(JSON.stringify(log())).not.toMatch(/private\.example|google|example\.test|text of a person/);
  });

  it("notes a source, and says so beside the ones that have their own message", async () => {
    await show(<Sources message={assistant({ type: "tool-web_search", toolCallId: "t", state: "output-available", input: { query: text }, output: [{ title: text, link: page, snippet: text }] }, { type: "text", text: "Words [1]" })} />);
    await use("Pressable", "onPress");
    await use("Pressable", "onPress");
    expectKind("links", "could not open a link", failure, { from: "sources" });
  });
});

describe("a copy the device refuses", () => {
  it.each<[string, string, object, () => Promise<void>, () => ReactElement]>([
    ["agents", "could not copy a message", {}, () => use("AgentIconButton", "onPress"), () => <AgentCopyButton text={text} />],
    ["agents", "could not copy tool details", {}, () => press("Label"), () => <AgentDetailSections sections={[{ label: "Label", value: text, kind: "code" }] as never} />],
    ["files", "could not copy a document", {}, () => press(i18n.t("chat.documents.copyDocument")), () => viewer("markdown")],
    ["chat", "could not copy a message", { size: text.length }, () => use("MessageActions", "onCopy"), () => (
      <MessageBubble message={assistant({ type: "text", text })} streaming={false} editing={false} speech={{ activeId: null, status: "idle", play: async () => {} } as never}
        onStartEdit={() => {}} onCancelEdit={() => {}} onSaveEdit={() => {}} onRegenerate={() => {}} />
    )],
  ])("notes %s: %s %o", async (area, what, details, copy, screen) => {
    fakes.answers = { useChatPreferences: {}, setStringAsync: fail };
    await show(screen());
    if (what.includes("tool details")) {
      const button = fakes.drawn.findLast((entry) => entry.name === "Pressable" && String(entry.props.accessibilityLabel).includes("Label"))!;
      await act(async () => (button.props.onPress as () => void)());
    } else await copy();
    expectKind(area, what, failure, details);
    expect(JSON.stringify(log())).not.toContain(text);
    // A message in a chat shows its tick at once, as before; the others say so.
    expect(called("toastError")).toHaveLength(what === "could not copy a message" && area === "chat" ? 0 : 1);
  });

  it("notes which detail of a session it was, not its value", async () => {
    fakes.answers = { setStringAsync: fail };
    await copyToClipboard("/home/private/folder", "workspacePath");
    expectKind("agents", "could not copy a session detail", failure, { kind: "workspacePath" });
    expect(JSON.stringify(log())).not.toContain("/home/private");
    expect(called("toastError")).toHaveLength(1);
  });
});

describe("files", () => {
  it("notes a document that could not be saved", async () => {
    await show(viewer("code"));
    await press(i18n.t("chat.mobile.documents.saveTitle"));
    expectKind("files", "could not save a document", failure);
    expect(called("toastError")).toEqual([[i18n.t("chat.mobile.documents.saveFailed"), failure]]);
  });

  it("does not note a folder picker the person closed", async () => {
    pick.mockRejectedValueOnce(new Error("The picker was cancelled"));
    await show(viewer("code"));
    await press(i18n.t("chat.mobile.documents.saveTitle"));
    expect(log()).toEqual([]);
    expect(called("toastError")).toEqual([]);
  });

  it("notes a document that could not be shared", async () => {
    await show(viewer("code"));
    await press(i18n.t("chat.mobile.documents.share"));
    expectKind("files", "could not share a document", failure);
  });

  it("notes a run's file by its size", async () => {
    fakes.answers = { authFetch: async () => new Response("x") };
    let save: ReturnType<typeof useSaveFile>["save"] | undefined;
    function Host() {
      const saving = useSaveFile();
      useEffect(() => { save = saving.save; });
      return null;
    }
    await show(<Host />);
    await act(() => save!({ id: "f", name: `${text}.txt`, url: "/f", mediaType: "text/plain", size: 7 } as never));
    expectKind("files", "could not save a file from a run", failure, { size: 7 });
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toHaveLength(1);
  });

  const image = () => (
    <GeneratedImageCard streaming={false} part={{ type: "tool-generate_image", toolCallId: "i", state: "output-available", input: { prompt: text }, output: { model: "m", size: "auto", quality: "auto", images: [{ id: "00000000-0000-4000-8000-000000000000", url: "/api/uploads/00000000-0000-4000-8000-000000000000", filename: "a.png", mediaType: "image/png", size: 5 }] } } as never} />
  );
  it("notes a picture that could not be saved", async () => {
    await show(image());
    await press(i18n.t("common.actions.download"));
    expectKind("files", "could not save a picture", failure);
    expect(called("toastError")).toHaveLength(1);
  });

  it("notes a temporary picture left behind, and still says it was saved", async () => {
    pick.mockResolvedValueOnce({});
    download.mockResolvedValueOnce({ copy: async () => {}, delete: () => { throw failure; } });
    await show(image());
    await press(i18n.t("common.actions.download"));
    expectKind("files", "could not remove a temporary picture", failure);
    expect(log()).toHaveLength(1);
    expect(called("toastSuccess")).toHaveLength(1);
  });
});

describe("a card", () => {
  it.each<[string, string, unknown[], object]>([
    ["a card could not load", "onError", [{ nativeEvent: { code: -2, url: page, description: text } }], { code: -2 }],
    ["a card was refused", "onHttpError", [{ nativeEvent: { statusCode: 502, url: page } }], { status: 502 }],
    ["a card was ended by the system", "onContentProcessDidTerminate", [], {}],
  ])("notes: %s", async (what, handler, args, details) => {
    await show(card);
    await use("WebView", handler, args);
    expectNote("chat", what, details);
    expect(JSON.stringify(log())).not.toMatch(/private\.example|text of a person/);
    expect(shownText()).toContain(i18n.t("chat.mobile.openui.unavailableFallback"));
  });

  it("notes a message it can't read, without the message, and stays", async () => {
    await show(card);
    await use("WebView", "onMessage", [say(`{ ${text}`)]);
    expectNote("chat", "could not handle a message from a card", { error: "SyntaxError: " });
    expect(JSON.stringify(log())).not.toContain(text);
    expect(shownText()).not.toContain(i18n.t("chat.mobile.openui.unavailableFallback"));
  });
});

it("notes a share sheet that does not open", async () => {
  fakes.answers = { useChatShare: { data: { share: { id: "s", url: page } } }, useSharePreview: {}, useChangeChatShare: {} };
  await show(<ShareChatModal chatId="c" open onClose={() => {}} />);
  await press(i18n.t("chat.mobile.share.shareLink"));
  expectKind("chat", "could not open the share sheet", failure);
  expect(shownText()).toContain(i18n.t("chat.mobile.share.openShareFailed"));
});

it("notes a default model that could not be saved", async () => {
  fakes.answers = { useModelPreferences: failing({ data: {} }) };
  const models = [{ id: "a", label: text, model: "a", displayProvider: "p" }] as never;
  await show(<ModelPickerSheet models={models} selectedId="a" reasoningLevel="default" onSelect={() => {}} onSelectReasoningLevel={() => {}} />);
  await press(i18n.t("app.modelPicker.setAsDefault"));
  expectKind("settings", "could not save the default model", failure);
  expect(vi.mocked(Alert.alert).mock.calls.at(-1)).toEqual([i18n.t("models.preferences.saveDefaultFailed"), failure.message]);
});

it("notes a settings action that failed, and shows why", async () => {
  function Host() {
    const { error, run } = useAction();
    return <><Row title="Go" onPress={() => void run(fail)} />{error}</>;
  }
  await show(<Host />);
  await press("Go", "Pressable").catch(() => use("Pressable", "onPress"));
  expectKind("settings", "a settings action failed", failure);
  expect(shownText()).toContain(failure.message);
});

describe("a screen", () => {
  it("notes what could not be drawn, and offers to try again", async () => {
    const broken = new TypeError("undefined is not a function");
    const retry = vi.fn(async () => {});
    await show(<RouteErrorBoundary error={broken} retry={retry} />);
    expectNote("screen", "a screen could not be drawn", { error: "TypeError: ", stack: expect.stringMatching(/^at /) });
    await press(i18n.t("common.actions.tryAgain"));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe("signing in from another device", () => {
  it("notes that waiting for an approval failed", async () => {
    vi.stubGlobal("fetch", fail);
    fakes.answers = { getAuthClient: { twoFactor: { sendOtp: fail } } };
    await show(<SignInApprovalStep onApproved={() => {}} onRestart={() => {}} onUnavailable={() => {}} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expectKind("sign-in", "could not wait for an approval", failure);
    expect(shownText()).toContain(i18n.t("auth.twoFactor.approval.networkError"));
  });

  it("notes nothing when the person went back meanwhile", async () => {
    let refuse = () => {};
    fakes.answers = { getAuthClient: { twoFactor: { sendOtp: () => new Promise((_, reject) => { refuse = () => reject(new Error("fetch failed")); }) } } };
    await show(<SignInApprovalStep onApproved={() => {}} onRestart={() => {}} onUnavailable={() => {}} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    await show(null);
    refuse();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(log()).toEqual([]);
  });
});

describe("the camera", () => {
  it("notes a permission that could not be asked for", async () => {
    fakes.answers = { useCameraPermissions: [{ granted: false, canAskAgain: true }, fail, fail] };
    await show(<ServerQrScanner onScan={() => {}} onClose={() => {}} />);
    await press(i18n.t("app.mobile.qrScanner.allowCamera"));
    expectNote("server", "could not ask for the camera", { code: "E_TEST" });
    expect(shownText()).toContain(i18n.t("app.mobile.qrScanner.errors.openPermissions"));
  });

  it("notes a permission that could not be checked on return", async () => {
    const listen = vi.spyOn(AppState, "addEventListener");
    fakes.answers = { useCameraPermissions: [{ granted: false, canAskAgain: true }, fail, fail] };
    await show(<ServerQrScanner onScan={() => {}} onClose={() => {}} />);
    await act(async () => listen.mock.calls.at(-1)![1]("active"));
    listen.mockRestore();
    expectNote("server", "could not check the camera permission", { code: "E_TEST" });
    expect(shownText()).toContain(i18n.t("app.mobile.qrScanner.errors.checkPermission"));
  });
});

describe("agents", () => {
  const composer = (more: object = {}) => (
    <AgentComposer draft={{ message: text, images: [] }} setDraft={() => {}} commands={[]} supportsImages disabled={false} sending={false} running={false}
      modelLabel="M" onSettings={() => {}} onSend={() => {}} onStop={() => {}} isAdmin {...more} />
  );
  it.each([true, false])("notes pictures that could not be picked, camera %s", async (camera) => {
    fakes.answers = { requestCameraPermissionsAsync: async () => ({ granted: true }), launchCameraAsync: fail, launchImageLibraryAsync: fail };
    await show(composer());
    await use("AgentAttachSheet", "onPick", [camera]);
    expectKind("uploads", "could not pick pictures for an agent", failure, { camera });
    expect(shownText() + JSON.stringify(fakes.drawn.map((entry) => entry.props.message))).toContain(failure.message);
  });

  it("notes how many pictures could not be attached, not their names", async () => {
    fakes.answers = {
      launchImageLibraryAsync: async () => ({ canceled: false, assets: [1, 2].map((n) => ({ uri: `file:///${text}${n}.png`, fileName: `${text}${n}.png`, mimeType: "image/png" })) }),
      uploadFile: fail,
    };
    await show(composer());
    await use("AgentAttachSheet", "onPick", [false]);
    expectKind("uploads", "could not attach pictures for an agent", failure, { count: 2 });
    expect(JSON.stringify(log())).not.toContain(text);
  });

  it("notes a picture that does not show, and offers it again", async () => {
    await show(<AgentImage url="/api/uploads/00000000-0000-4000-8000-000000000000" label={text} />);
    await use("Image", "onError");
    expectNote("agents", "could not show a picture");
    expect(JSON.stringify(log())).not.toMatch(/text of a person|uploads/);
    expect(props("Pressable").accessibilityLabel).toBe(i18n.t("agents.mobile.image.previewFailed", { label: text }));
  });

  it("notes that the screen reader could not be asked for", async () => {
    vi.mocked(AccessibilityInfo.isScreenReaderEnabled).mockRejectedValueOnce(failure);
    await show(<AgentTranscript {...({ snapshot: snapshot(), speech: { play() {} }, onImplementPlan() {}, disabled: false, sessionId: "s" } as never as Parameters<typeof AgentTranscript>[0])} />);
    expectNote("agents", "could not ask for the screen reader", { code: "E_TEST" });
  });

  const drawer = () => <AgentsDrawer connections={failing({ data: [] }) as never} pathname="/agents" onNavigate={() => {}} />;
  it("notes groups that can't be read, and shows them all", async () => {
    fakes.answers = { getItem: (key: string) => (key.includes("ollapsed") ? `{ ${text}` : null) };
    await show(drawer());
    expect(log().map((entry) => entry.what)).toEqual(["could not read which groups are folded"]);
    expectNote("agents", "could not read which groups are folded", { error: "SyntaxError: " });
    expect(JSON.stringify(log())).not.toContain(text);
  });

  it("notes sessions that could not be refreshed, and groups that could not be saved", async () => {
    fakes.answers = { getItem: null, setItem: () => { throw failure; } };
    await show(drawer());
    const items = () => fakes.drawn.flatMap(({ props }) => (props.sections ?? []) as { items: { key: string; onSelect(): void }[] }[]).flatMap((section) => section.items);
    await act(async () => items().findLast((item) => item.key === "refresh")!.onSelect());
    expectKind("agents", "could not refresh the sessions", failure);
    expect(called("toastError")).toHaveLength(1);
    await act(async () => items().findLast((item) => item.key === "group-workspace")!.onSelect());
    expectNote("settings", "could not save a preference", { code: "E_TEST", key: expect.any(String) });
    // The choice holds for this session: the menu now offers the way back.
    expect(items().at(-1) && items().findLast((item) => item.key.startsWith("group-"))!.key).toBe("group-status");
  });
});

describe("projects", () => {
  it("notes one that could not be created", async () => {
    fakes.answers = {
      getAuthClient: { useSession: () => ({ data: null }) }, useChatSession: {}, useSidebarMode: "chat", useDrawerStatus: "open",
      useChatActions: { sheets: null }, usePathname: "/chat", useAppActive: true, useWindowControlsInset: 0, useQueryClient: { invalidateQueries: async () => {}, refetchQueries: async () => {} },
    };
    await show(<AppDrawer {...({ navigation: { closeDrawer() {} } } as never as Parameters<typeof AppDrawer>[0])} />);
    await use("CreateProjectSheet", "onSubmit", [{ name: text }]);
    expectKind("projects", "could not create a project", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toEqual([[i18n.t("sidebar.mobile.createProjectError"), failure]]);
  });

  it("notes the kind of a file that could not be added, not its name", async () => {
    fakes.answers = { getDocumentAsync: async () => ({ canceled: false, assets: [{ uri: "file:///x", name: `${text}.pdf`, mimeType: "application/pdf" }] }) };
    await show(<ProjectFilesSection projectId="p" onOpenChat={() => {}} />);
    await press(i18n.t("projects.files.addFiles"));
    expectKind("uploads", "could not add a file to a project", failure, { type: "application/pdf" });
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toHaveLength(1);
  });

  it("notes a file that could not be removed", async () => {
    fakes.answers = { useProjectFiles: { data: [{ uploadId: "u", filename: text, mediaType: "text/plain", size: 1 }] } };
    await show(<ProjectFilesSection projectId="p" onOpenChat={() => {}} />);
    await press(i18n.t("projects.files.removeFileLabel", { filename: text }));
    await use("ConfirmSheet", "onConfirm");
    expectKind("projects", "could not remove a file from a project", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toHaveLength(1);
  });

  it("notes instructions that could not be saved", async () => {
    await show(<ProjectInstructionsSheet project={{ id: "p", name: text, instructions: null } as never} />);
    await use("BottomSheetTextInput", "onChangeText", [text]);
    await press(i18n.t("projects.mobile.instructions.saveLabel"));
    expectKind("projects", "could not save the instructions of a project", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toHaveLength(1);
  });
});

describe("personalization", () => {
  it("notes a profile that could not be saved, and shows why", async () => {
    await show(<PersonalizationProfile personalization={{ enabled: true, preferredName: null, occupation: null, about: null } as never} />);
    await use("TextInput", "onChangeText", [text]);
    const save = fakes.drawn.filter((entry) => entry.name === "Pressable").at(-1)!;
    await act(async () => (save.props.onPress as () => Promise<void>)());
    expectKind("personalization", "could not save the profile", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(shownText()).toContain(failure.message);
  });

  it("notes a memory that could not be saved, and shows why", async () => {
    const ref = createRef<MemoryEditorSheetRef>();
    await show(<MemoryEditorSheet ref={ref} />);
    await act(async () => ref.current!.present({ id: "m", key: "old", value: text } as never));
    await use("BottomSheetTextInput", "onChangeText", ["new"], i18n.t("personalization.memories.dialog.keyAriaLabel"));
    const save = fakes.drawn.filter((entry) => entry.name === "Pressable").at(-1)!;
    await act(async () => (save.props.onPress as () => Promise<void>)());
    expectKind("personalization", "could not save a memory", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(shownText()).toContain(failure.message);
  });

  it("notes memories that could not be deleted", async () => {
    await show(<MemoryManager memories={[{ id: "m", key: "old", value: text }] as never} usage={{ bytes: 1, limit: 10, entries: 1, entryLimit: 10 } as never} />);
    await press(i18n.t("personalization.memories.deleteDialog.ariaLabel", { key: "old" }));
    await act(async () => {
      for (const { props } of fakes.drawn.filter((entry) => entry.name === "ConfirmSheet").slice(-2)) (props.onConfirm as () => void)();
    });
    expectKind("personalization", "could not delete a memory", failure);
    expectKind("personalization", "could not clear the memories", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toHaveLength(2);
  });
});
