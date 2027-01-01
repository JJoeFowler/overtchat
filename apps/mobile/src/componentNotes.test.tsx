/**
 * Tests of the components that note a failure. The device, the queries and many
 * of the other components stand in and fail unless a test says otherwise: each
 * test causes a failure the way a person would, then reads the log.
 *
 * A person who reports a problem can rarely say what went wrong, so the log has
 * to. A test here fails if a note is missing or has the wrong place. Most also
 * fail if it quotes something private: `text` and `page` stand for whatever a
 * person wrote or opened. Where the screen has a message of its own, the test
 * checks that too, because a note must not take its place.
 *
 * The long list of `vi.mock` replaces whole modules, so that a component can be
 * drawn without a phone. How the components work when nothing fails isn't the
 * subject here.
 */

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

// The folder picker and the download, which one test lets succeed. They are
// made with `vi.hoisted`, because `vi.mock` runs before the rest of this file.
const { pick, download } = vi.hoisted(() => ({ pick: vi.fn(), download: vi.fn() }));
// Both fail again before each test, whatever the last one chose.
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

/** An address that nobody else should learn, not even from the log. */
const page = "https://private.example/page?private=1";

/** Whatever a person wrote, or a file or chat is called. */
const text = "text of a person";

/** A reply with these parts. It is only as complete as the components need. */
const assistant = (...parts: object[]) => ({ id: "m", role: "assistant", parts }) as unknown as UIMessage;

/**
 * A reply that made a document, whose title and content are both private.
 *
 * @param type - The kind of document, which decides how the viewer shows it.
 */
const document = (type: string) =>
  assistant({
    type: "tool-create_document",
    toolCallId: "d",
    state: "output-available",
    input: { title: text, type, content: text },
    output: { documentId: "x", version: 1, title: text, type, content: text },
  });

/**
 * The viewer with that document open. The kind decides which buttons it has.
 */
const viewer = (type: string) => (
  <DocumentViewer messages={[document(type)]} toolCallId="d" streaming={false} onSelect={() => {}} onClose={() => {}} />
);

/**
 * A card, which is a small page drawn from what the model wrote. It runs in a
 * web view and talks to the app by messages.
 */
const card = (
  <OpenUICard
    messageId="m"
    streaming={false}
    part={{ type: "tool-render_ui", toolCallId: "t", state: "output-available", input: { ui: "root = Card()" } } as never}
  />
);

/**
 * The steps of a reply, with one tool call that has finished.
 *
 * @param part - The call, with its input and output.
 */
const steps = (part: object) => <ChainOfThought parts={[{ toolCallId: "t", state: "output-available", ...part }] as never} active />;
/** Unfolds the steps, then presses the row that shows the text. */
const openStep = async () => {
  await use("Pressable", "onPress");
  await press((shown) => shown.includes(text));
};

/** What a web view hands over when its page sends a message. */
const say = (data: string) => ({ nativeEvent: { data } });

/**
 * Links open outside the app, and the phone may refuse. The note names the
 * place in the app, so that the fault can be found, but never the address,
 * which would tell what the person reads.
 */
describe("a link the device can't open", () => {
  // Each row has the name in the note, the tap, and the component. There are
  // two for a page that was read, because a picture is shown differently from a
  // text.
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
    // Arrange: what the components ask for before they show a link. Opening one
    // fails here.
    fakes.answers = { useChatShare: { data: { share: { id: "s", url: page } } }, useSharePreview: {}, useChangeChatShare: {}, getAuthClient: { useSession: () => ({}) } };
    await show(screen());

    // Act: tap the link the way this component offers it.
    await open();

    // Assert: the place is noted, and nothing of the address, the account or
    // the text.
    expectKind("links", "could not open a link", failure, { from });
    expect(JSON.stringify(log())).not.toMatch(/private\.example|google|example\.test|text of a person/);
  });

  /**
   * The list of sources has its own way of opening a link, behind a button that
   * unfolds the list first.
   */
  it("notes a source, and says so beside the ones that have their own message", async () => {
    // Arrange: a reply that quotes one page.
    await show(<Sources message={assistant({ type: "tool-web_search", toolCallId: "t", state: "output-available", input: { query: text }, output: [{ title: text, link: page, snippet: text }] }, { type: "text", text: "Words [1]" })} />);

    // Act: unfold the sources, then open the page.
    await use("Pressable", "onPress");
    await use("Pressable", "onPress");

    // Assert: a note with this place.
    expectKind("links", "could not open a link", failure, { from: "sources" });
  });
});

/**
 * A copy that fails without a word looks like one that worked. What was to be
 * copied must stay out of the log.
 */
describe("a copy the device refuses", () => {
  // Each row has the area and text of the note, its details, the tap, and the
  // component.
  it.each<[string, string, object, () => Promise<void>, () => ReactElement]>([
    ["agents", "could not copy a message", {}, () => use("AgentIconButton", "onPress"), () => <AgentCopyButton text={text} />],
    ["agents", "could not copy tool details", {}, () => press("Label"), () => <AgentDetailSections sections={[{ label: "Label", value: text, kind: "code" }] as never} />],
    ["files", "could not copy a document", {}, () => press(i18n.t("chat.documents.copyDocument")), () => viewer("markdown")],
    ["chat", "could not copy a message", { size: text.length }, () => use("MessageActions", "onCopy"), () => (
      <MessageBubble message={assistant({ type: "text", text })} streaming={false} editing={false} speech={{ activeId: null, status: "idle", play: async () => {} } as never}
        onStartEdit={() => {}} onCancelEdit={() => {}} onSaveEdit={() => {}} onRegenerate={() => {}} />
    )],
  ])("notes %s: %s %o", async (area, what, details, copy, screen) => {
    // Arrange: a clipboard that refuses.
    fakes.answers = { useChatPreferences: {}, setStringAsync: fail };
    await show(screen());

    // Act: copy. For a tool's details, the button is looked up by its label in
    // the last drawing.
    if (what.includes("tool details")) {
      const button = fakes.drawn.findLast((entry) => entry.name === "Pressable" && String(entry.props.accessibilityLabel).includes("Label"))!;
      await act(async () => (button.props.onPress as () => void)());
    } else await copy();

    // Assert: the note is there without the text.
    expectKind(area, what, failure, details);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toHaveLength(1);
  });

  /**
   * A tick says "it's in your clipboard". Catches: showing it before the phone
   * has answered, which is wrong whenever the phone refuses.
   */
  it.each([[true, false], [false, true]])("shows the tick of a copied message only if it was copied, refused %s", async (refused, ticked) => {
    fakes.answers = { useChatPreferences: {}, setStringAsync: refused ? fail : async () => true };
    await show(<MessageBubble message={assistant({ type: "text", text })} streaming={false} editing={false} speech={{ activeId: null, status: "idle", play: async () => {} } as never}
      onStartEdit={() => {}} onCancelEdit={() => {}} onSaveEdit={() => {}} onRegenerate={() => {}} />);
    await use("MessageActions", "onCopy");
    expect(props("MessageActions").copied).toBe(ticked);
  });

  /**
   * A session's menu copies its folder or its id. The note says which of them
   * it was, but not its value: a folder's path often has the person's name in
   * it.
   */
  it("notes which detail of a session it was, not its value", async () => {
    // Arrange: a clipboard that refuses.
    fakes.answers = { setStringAsync: fail };

    // Act: copy the folder.
    await copyToClipboard("/home/private/folder", "workspacePath");

    // Assert: the kind is noted, the path isn't, and the person is told.
    expectKind("agents", "could not copy a session detail", failure, { kind: "workspacePath" });
    expect(JSON.stringify(log())).not.toContain("/home/private");
    expect(called("toastError")).toHaveLength(1);
  });
});

/** Saving and sharing files, whose names and contents stay out of the log. */
describe("files", () => {
  /** The picker for the folder fails for another reason than being closed. */
  it("notes a document that could not be saved", async () => {
    // Arrange: a document whose viewer has a button for saving.
    await show(viewer("code"));

    // Act: save it.
    await press(i18n.t("chat.mobile.documents.saveTitle"));

    // Assert: a note, and one message with the reason.
    expectKind("files", "could not save a document", failure);
    expect(called("toastError")).toEqual([[i18n.t("chat.mobile.documents.saveFailed"), failure]]);
  });

  /**
   * Closing the picker arrives as an error too. It is a decision and not a
   * fault, so a note or a message about it would be wrong.
   */
  it("does not note a folder picker the person closed", async () => {
    // Arrange: a picker that reports being closed.
    pick.mockRejectedValueOnce(new Error("The picker was cancelled"));
    await show(viewer("code"));

    // Act: begin to save, and close the picker.
    await press(i18n.t("chat.mobile.documents.saveTitle"));

    // Assert: silence.
    expect(log()).toEqual([]);
    expect(called("toastError")).toEqual([]);
  });

  /**
   * Sharing goes through the phone's own sheet, which has faults of its own.
   */
  it("notes a document that could not be shared", async () => {
    // Arrange: the same document.
    await show(viewer("code"));

    // Act: share it.
    await press(i18n.t("chat.mobile.documents.share"));

    // Assert: it isn't taken for a failed saving.
    expectKind("files", "could not share a document", failure);
  });

  /**
   * A file that the model made while running code. The note tells it apart by
   * its size, as its name may be private.
   */
  it("notes a run's file by its size", async () => {
    // Arrange: the server delivers the file, and the folder picker fails. The
    // hook runs in a component that hands its function out.
    fakes.answers = { authFetch: async () => new Response("x") };
    let save: ReturnType<typeof useSaveFile>["save"] | undefined;
    /**
     * Draws nothing. It gives the test the hook's `save` after each drawing,
     * since a hook can't be called outside a component.
     */
    function Host() {
      const saving = useSaveFile();
      useEffect(() => { save = saving.save; });
      return null;
    }
    await show(<Host />);

    // Act: save the file.
    await act(() => save!({ id: "f", name: `${text}.txt`, url: "/f", mediaType: "text/plain", size: 7 } as never));

    // Assert: the size, not the name, and one message.
    expectKind("files", "could not save a file from a run", failure, { size: 7 });
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toHaveLength(1);
  });

  /** The card of a finished picture, with its buttons. */
  const image = () => (
    <GeneratedImageCard streaming={false} part={{ type: "tool-generate_image", toolCallId: "i", state: "output-available", input: { prompt: text }, output: { model: "m", size: "auto", quality: "auto", images: [{ id: "00000000-0000-4000-8000-000000000000", url: "/api/uploads/00000000-0000-4000-8000-000000000000", filename: "a.png", mediaType: "image/png", size: 5 }] } } as never} />
  );
  /** Neither the picker nor the download works. */
  it("notes a picture that could not be saved", async () => {
    // Arrange: a finished picture.
    await show(image());

    // Act: save it.
    await press(i18n.t("common.actions.download"));

    // Assert: a note and one message.
    expectKind("files", "could not save a picture", failure);
    expect(called("toastError")).toHaveLength(1);
  });

  /**
   * The picture is loaded into a temporary file and copied to the chosen
   * folder, and the temporary file is deleted. If only the deleting fails, the
   * person has their picture and must not be told otherwise.
   */
  it("notes a temporary picture left behind, and still says it was saved", async () => {
    // Arrange: everything works but the deleting.
    pick.mockResolvedValueOnce({});
    download.mockResolvedValueOnce({ copy: async () => {}, delete: () => { throw failure; } });
    await show(image());

    // Act: save the picture.
    await press(i18n.t("common.actions.download"));

    // Assert: one note about what was left behind, and the message of success.
    expectKind("files", "could not remove a temporary picture", failure);
    expect(log()).toHaveLength(1);
    expect(called("toastSuccess")).toHaveLength(1);
  });
});

/**
 * A card runs in a web view, which is a small browser and reports its failures
 * through events.
 */
describe("a card", () => {
  // Each row has the note, the web view's event, what comes with it, and what
  // may be noted of that.
  it.each<[string, string, unknown[], object]>([
    ["a card could not load", "onError", [{ nativeEvent: { code: -2, url: page, description: text } }], { code: -2 }],
    ["a card was refused", "onHttpError", [{ nativeEvent: { statusCode: 502, url: page } }], { status: 502 }],
    ["a card was ended by the system", "onContentProcessDidTerminate", [], {}],
  ])("notes: %s", async (what, handler, args, details) => {
    // Arrange: a card.
    await show(card);

    // Act: the web view reports its fault.
    await use("WebView", handler, args);

    // Assert: the number, if there is one, is noted, the address and the
    // description aren't, and the person reads a sentence where the card was.
    expectNote("chat", what, details);
    expect(JSON.stringify(log())).not.toMatch(/private\.example|text of a person/);
    expect(shownText()).toContain(i18n.t("chat.mobile.openui.unavailableFallback"));
  });

  /**
   * A card can send anything. The error of a failed `JSON.parse` can quote the
   * text, so its message must not be noted.
   */
  it("notes a message it can't read, without the message, and stays", async () => {
    // Arrange: a card that works.
    await show(card);

    // Act: it sends half a piece of JSON.
    await use("WebView", "onMessage", [say(`{ ${text}`)]);

    // Assert: noted without the text, and the card stays, because one bad
    // message doesn't break it.
    expectNote("chat", "could not handle a message from a card", { error: "SyntaxError: " });
    expect(JSON.stringify(log())).not.toContain(text);
    expect(shownText()).not.toContain(i18n.t("chat.mobile.openui.unavailableFallback"));
  });
});

/**
 * A card's message is limited in size. If one over the limit just vanished, a
 * button in the card would do nothing and nobody could find out why. Catches: a
 * silent return, and a note that carries the message instead of its size.
 */
it("notes a message from a card that is too long, by its size, and says so", async () => {
  await show(card);
  await use("WebView", "onMessage", [say(text.repeat(70_000 / text.length + 1))]);
  expectNote("chat", "a message from a card was too long", { size: expect.any(Number) as never });
  expect(JSON.stringify(log())).not.toContain(text);
  expect(called("toastError")).toHaveLength(1);
});

/**
 * An administrator without two-factor sees only this page. If signing out of it
 * fails without a word, there is nothing left to try. The server refuses with an
 * answer, a lost connection with an error. Catches: looking at only one of the
 * two.
 */
it.each<[string, () => unknown, () => void]>([
  ["the connection was lost", fail, () => expectKind("auth", "could not sign out", failure)],
  ["the server refused", async () => ({ error: { status: 500 } }), () =>
    expectNote("auth", "could not sign out", { error: "Error: ", status: 500 })],
])("notes and shows a sign-out that failed on the two-factor page: %s", async (_why, signOut, expectNoted) => {
  fakes.answers = { getAuthClient: { useSession: () => ({ refetch: async () => {} }), signOut } };
  await show(<RequiredTwoFactorNotice onCheckAgain={() => {}} />);
  await press(i18n.t("auth.actions.signOut"));
  expectNoted();
  expect(called("toastError")).toHaveLength(1);
  // The button can be pressed again.
  expect(shownText()).toContain(i18n.t("auth.actions.signOut"));
});

/**
 * The menu of a long press and the buttons below a message must offer the same.
 * Without a model, or during a call, a changed message can't be sent. Catches:
 * a menu that offers "Edit" anyway.
 */
it.each([[true, ["copy", "edit"]], [false, ["copy"]]])("offers to change a message only if it can be sent: %s", async (canResend, offered) => {
  fakes.answers = { useChatPreferences: {} };
  await show(<MessageBubble message={{ id: "u", role: "user", parts: [{ type: "text", text }] }} canResend={canResend} streaming={false} editing={false}
    speech={{ activeId: null, status: "idle", play: async () => {} } as never} onStartEdit={() => {}} onCancelEdit={() => {}} onSaveEdit={() => {}} onRegenerate={() => {}} />);
  const menu = fakes.drawn.findLast((entry) => Array.isArray(entry.props.actions))!;
  expect(menu.props.actions).toEqual(offered);
});

/** A chat's link is shared through the phone's own sheet, which fails here. */
it("notes a share sheet that does not open", async () => {
  // Arrange: a chat that already has a link.
  fakes.answers = { useChatShare: { data: { share: { id: "s", url: page } } }, useSharePreview: {}, useChangeChatShare: {} };
  await show(<ShareChatModal chatId="c" open onClose={() => {}} />);

  // Act: share it.
  await press(i18n.t("chat.mobile.share.shareLink"));

  // Assert: a note, and a sentence in the window that is open anyway.
  expectKind("chat", "could not open the share sheet", failure);
  expect(shownText()).toContain(i18n.t("chat.mobile.share.openShareFailed"));
});

/**
 * The model that new chats begin with is saved by the server, which refuses
 * here.
 */
it("notes a default model that could not be saved", async () => {
  // Arrange: one model, which isn't the default yet.
  fakes.answers = { useModelPreferences: failing({ data: {} }) };
  const models = [{ id: "a", label: text, model: "a", displayProvider: "p" }] as never;
  await show(<ModelPickerSheet models={models} selectedId="a" reasoningLevel="default" onSelect={() => {}} onSelectReasoningLevel={() => {}} />);

  // Act: make it the default.
  await press(i18n.t("app.modelPicker.setAsDefault"));

  // Assert: a note, and a message with the reason.
  expectKind("settings", "could not save the default model", failure);
  expect(vi.mocked(Alert.alert).mock.calls.at(-1)).toEqual([i18n.t("models.preferences.saveDefaultFailed"), failure.message]);
});

/**
 * Settings pages run their changes with `useAction`, so this one note covers
 * many of them.
 */
it("notes a settings action that failed, and shows why", async () => {
  // Arrange: a page with one button, whose action fails, and the error below
  // it.
  function Host() {
    const { error, run } = useAction();
    return <><Row title="Go" onPress={() => void run(fail)} />{error}</>;
  }
  await show(<Host />);

  // Act: press it, by its title or, if that isn't found, as the only button.
  await press("Go", "Pressable").catch(() => use("Pressable", "onPress"));

  // Assert: a note, and the reason on the page.
  expectKind("settings", "a settings action failed", failure);
  expect(shownText()).toContain(failure.message);
});

/** What the person sees when a screen can't be drawn at all. */
describe("a screen", () => {
  /**
   * This is an error in the app's own code, so the note needs the places in the
   * code. Its message is left out like any other.
   */
  it("notes what could not be drawn, and offers to try again", async () => {
    // Arrange: an error in drawing, and a way to try again.
    const broken = new TypeError("undefined is not a function");
    const retry = vi.fn(async () => {});
    await show(<RouteErrorBoundary error={broken} retry={retry} />);

    // Assert: the type and the stack are noted.
    expectNote("screen", "a screen could not be drawn", { error: "TypeError: ", stack: expect.stringMatching(/^at /) });

    // Act: tap the button.
    await press(i18n.t("common.actions.tryAgain"));

    // Assert: the screen is tried once more.
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

/** Waiting until another device has approved the sign-in. */
describe("signing in from another device", () => {
  /**
   * Without the note, a person who can't sign in could say no more than that
   * nothing came.
   */
  it("notes that waiting for an approval failed", async () => {
    // Arrange: a server that can't be reached.
    vi.stubGlobal("fetch", fail);
    fakes.answers = { getAuthClient: { twoFactor: { sendOtp: fail } } };

    // Act: open the step, which asks by itself, and give it time to fail.
    await show(<SignInApprovalStep onApproved={() => {}} onRestart={() => {}} onUnavailable={() => {}} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });

    // Assert: a note, and a sentence about the network.
    expectKind("sign-in", "could not wait for an approval", failure);
    expect(shownText()).toContain(i18n.t("auth.twoFactor.approval.networkError"));
  });

  /**
   * Leaving ends the wait, and its request may fail a moment later. That isn't
   * a fault, and nobody is there to read about it.
   */
  it("notes nothing when the person went back meanwhile", async () => {
    // Arrange: a request that is still open, and a way to let it fail later.
    let refuse = () => {};
    fakes.answers = { getAuthClient: { twoFactor: { sendOtp: () => new Promise((_, reject) => { refuse = () => reject(new Error("fetch failed")); }) } } };
    await show(<SignInApprovalStep onApproved={() => {}} onRestart={() => {}} onUnavailable={() => {}} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });

    // Act: leave the step, and only then let the request fail.
    await show(null);
    refuse();
    await new Promise((resolve) => setTimeout(resolve, 5));

    // Assert: silence.
    expect(log()).toEqual([]);
  });
});

/**
 * The camera reads the server's address from a QR code, for which it needs a
 * permission.
 */
describe("the camera", () => {
  /**
   * The phone fails at the question itself, which is not the same as a person
   * who says no.
   */
  it("notes a permission that could not be asked for", async () => {
    // Arrange: no permission yet, and both functions of the camera's hook fail.
    fakes.answers = { useCameraPermissions: [{ granted: false, canAskAgain: true }, fail, fail] };
    await show(<ServerQrScanner onScan={() => {}} onClose={() => {}} />);

    // Act: allow the camera.
    await press(i18n.t("app.mobile.qrScanner.allowCamera"));

    // Assert: a note with the error's code, and a sentence for the person.
    expectNote("server", "could not ask for the camera", { code: "E_TEST" });
    expect(shownText()).toContain(i18n.t("app.mobile.qrScanner.errors.openPermissions"));
  });

  /**
   * A person can also allow the camera in the phone's settings, so the app
   * checks when they come back.
   */
  it("notes a permission that could not be checked on return", async () => {
    // Arrange: the scanner, and its listener for the app's return.
    const listen = vi.spyOn(AppState, "addEventListener");
    fakes.answers = { useCameraPermissions: [{ granted: false, canAskAgain: true }, fail, fail] };
    await show(<ServerQrScanner onScan={() => {}} onClose={() => {}} />);

    // Act: come back to the app.
    await act(async () => listen.mock.calls.at(-1)![1]("active"));
    listen.mockRestore();

    // Assert: a note of its own, so the two can be told apart.
    expectNote("server", "could not check the camera permission", { code: "E_TEST" });
    expect(shownText()).toContain(i18n.t("app.mobile.qrScanner.errors.checkPermission"));
  });
});

/** The parts of an agent's conversation, and the drawer with the sessions. */
describe("agents", () => {
  /**
   * The message box of an agent, with a text in it.
   *
   * @param more - Properties to replace.
   */
  const composer = (more: object = {}) => (
    <AgentComposer draft={{ message: text, images: [] }} setDraft={() => {}} commands={[]} supportsImages disabled={false} sending={false} running={false}
      modelLabel="M" onSettings={() => {}} onSend={() => {}} onStop={() => {}} isAdmin {...more} />
  );
  // From the camera and from the phone's pictures. The note says which, since
  // they are two different parts of the phone.
  it.each([true, false])("notes pictures that could not be picked, camera %s", async (camera) => {
    // Arrange: the camera may be used, but neither way gives a picture.
    fakes.answers = { requestCameraPermissionsAsync: async () => ({ granted: true }), launchCameraAsync: fail, launchImageLibraryAsync: fail };
    await show(composer());

    // Act: choose one of the two.
    await use("AgentAttachSheet", "onPick", [camera]);

    // Assert: a note, and the reason in a message on the screen.
    expectKind("uploads", "could not pick pictures for an agent", failure, { camera });
    expect(shownText() + JSON.stringify(fakes.drawn.map((entry) => entry.props.message))).toContain(failure.message);
  });

  /**
   * The number of pictures may explain the failure; their names are private.
   */
  it("notes how many pictures could not be attached, not their names", async () => {
    // Arrange: two pictures, and a server that takes none.
    fakes.answers = {
      launchImageLibraryAsync: async () => ({ canceled: false, assets: [1, 2].map((n) => ({ uri: `file:///${text}${n}.png`, fileName: `${text}${n}.png`, mimeType: "image/png" })) }),
      uploadFile: fail,
    };
    await show(composer());

    // Act: pick them.
    await use("AgentAttachSheet", "onPick", [false]);

    // Assert: the number is noted, the names aren't.
    expectKind("uploads", "could not attach pictures for an agent", failure, { count: 2 });
    expect(JSON.stringify(log())).not.toContain(text);
  });

  /**
   * A picture in the conversation comes from the server and can fail like any
   * request.
   */
  it("notes a picture that does not show, and offers it again", async () => {
    // Arrange: a picture with a private name.
    await show(<AgentImage url="/api/uploads/00000000-0000-4000-8000-000000000000" label={text} />);

    // Act: it can't be loaded.
    await use("Image", "onError");

    // Assert: noted without name or address, and the button in its place says
    // that it failed.
    expectNote("agents", "could not show a picture");
    expect(JSON.stringify(log())).not.toMatch(/text of a person|uploads/);
    expect(props("Pressable").accessibilityLabel).toBe(i18n.t("agents.mobile.image.previewFailed", { label: text }));
  });

  /**
   * The transcript asks the phone whether a screen reader is on. If the phone
   * doesn't answer, the conversation has to appear all the same.
   */
  it("notes that the screen reader could not be asked for", async () => {
    // Arrange: the phone refuses the question.
    vi.mocked(AccessibilityInfo.isScreenReaderEnabled).mockRejectedValueOnce(failure);

    // Act: open a conversation.
    await show(<AgentTranscript {...({ snapshot: snapshot(), speech: { play() {} }, onImplementPlan() {}, disabled: false, sessionId: "s" } as never as Parameters<typeof AgentTranscript>[0])} />);

    // Assert: the failure is noted, and drawing it threw nothing.
    expectNote("agents", "could not ask for the screen reader", { code: "E_TEST" });
  });

  /** The drawer with the sessions, of which there are none. */
  const drawer = () => <AgentsDrawer connections={failing({ data: [] }) as never} pathname="/agents" onNavigate={() => {}} />;
  /**
   * Which groups are folded is saved as JSON. If that text is damaged, showing
   * every group is the harmless way out.
   */
  it("notes groups that can't be read, and shows them all", async () => {
    // Arrange: a damaged text, with something private in it.
    fakes.answers = { getItem: (key: string) => (key.includes("ollapsed") ? `{ ${text}` : null) };

    // Act: open the drawer.
    await show(drawer());

    // Assert: one note, with the error's type and without the text.
    expect(log().map((entry) => entry.what)).toEqual(["could not read which groups are folded"]);
    expectNote("agents", "could not read which groups are folded", { error: "SyntaxError: " });
    expect(JSON.stringify(log())).not.toContain(text);
  });

  /**
   * Two choices of the drawer's menu. The first failure is told to the person,
   * because the list stays old. The second is only noted, because the choice
   * still works for now.
   */
  it("notes sessions that could not be refreshed, and groups that could not be saved", async () => {
    // Arrange: a phone that can't save. The queries fail anyway.
    fakes.answers = { getItem: null, setItem: () => { throw failure; } };
    await show(drawer());
    /**
     * The entries of the menu, from every drawing so far. The last one with a
     * key is the current one.
     */
    const items = () => fakes.drawn.flatMap(({ props }) => (props.sections ?? []) as { items: { key: string; onSelect(): void }[] }[]).flatMap((section) => section.items);

    // Act: refresh the sessions.
    await act(async () => items().findLast((item) => item.key === "refresh")!.onSelect());

    // Assert: a note and a message.
    expectKind("agents", "could not refresh the sessions", failure);
    expect(called("toastError")).toHaveLength(1);

    // Act: group the sessions by folder.
    await act(async () => items().findLast((item) => item.key === "group-workspace")!.onSelect());

    // Assert: the failed saving is noted.
    expectNote("settings", "could not save a preference", { code: "E_TEST", key: expect.any(String) });
    // The choice holds for this session: the menu now offers the way back.
    expect(items().at(-1) && items().findLast((item) => item.key.startsWith("group-"))!.key).toBe("group-status");
  });
});

/**
 * Projects, their files and their instructions. The person sees a message each
 * time; names and contents stay out of the log.
 */
describe("projects", () => {
  /** The form for a new project belongs to the drawer. */
  it("notes one that could not be created", async () => {
    // Arrange: what the whole drawer needs in order to be drawn.
    fakes.answers = {
      getAuthClient: { useSession: () => ({ data: null }) }, useChatSession: {}, useSidebarMode: "chat", useDrawerStatus: "open",
      useChatActions: { sheets: null }, usePathname: "/chat", useAppActive: true, useWindowControlsInset: 0, useQueryClient: { invalidateQueries: async () => {}, refetchQueries: async () => {} },
    };
    await show(<AppDrawer {...({ navigation: { closeDrawer() {} } } as never as Parameters<typeof AppDrawer>[0])} />);

    // Act: fill in the form and send it.
    await use("CreateProjectSheet", "onSubmit", [{ name: text }]);

    // Assert: a note without the name, and a message.
    expectKind("projects", "could not create a project", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toEqual([[i18n.t("sidebar.mobile.createProjectError"), failure]]);
  });

  /**
   * The kind helps to understand the failure and gives nothing away. The name
   * would.
   */
  it("notes the kind of a file that could not be added, not its name", async () => {
    // Arrange: a PDF file is picked. Adding it fails.
    fakes.answers = { getDocumentAsync: async () => ({ canceled: false, assets: [{ uri: "file:///x", name: `${text}.pdf`, mimeType: "application/pdf" }] }) };
    await show(<ProjectFilesSection projectId="p" onOpenChat={() => {}} />);

    // Act: add it.
    await press(i18n.t("projects.files.addFiles"));

    // Assert: the kind, not the name, and one message.
    expectKind("uploads", "could not add a file to a project", failure, { type: "application/pdf" });
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toHaveLength(1);
  });

  /** Catches: a phone without a file picker, where the button seems to do nothing. */
  it("notes and shows a file picker that does not open", async () => {
    fakes.answers = { getDocumentAsync: fail };
    await show(<ProjectFilesSection projectId="p" onOpenChat={() => {}} />);
    await press(i18n.t("projects.files.addFiles"));
    expectKind("uploads", "could not open the camera or the files", failure, { from: "project" });
    expect(called("toastError")).toHaveLength(1);
  });

  /** Removing asks first, so the failure comes from the question's button. */
  it("notes a file that could not be removed", async () => {
    // Arrange: a project with one file.
    fakes.answers = { useProjectFiles: { data: [{ uploadId: "u", filename: text, mediaType: "text/plain", size: 1 }] } };
    await show(<ProjectFilesSection projectId="p" onOpenChat={() => {}} />);

    // Act: remove it, and answer the question with yes.
    await press(i18n.t("projects.files.removeFileLabel", { filename: text }));
    await use("ConfirmSheet", "onConfirm");

    // Assert: a note without the name, and one message.
    expectKind("projects", "could not remove a file from a project", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toHaveLength(1);
  });

  /** Instructions can be long, so losing them without a word would be bad. */
  it("notes instructions that could not be saved", async () => {
    // Arrange: a project without instructions.
    await show(<ProjectInstructionsSheet project={{ id: "p", name: text, instructions: null } as never} />);

    // Act: write some and save them.
    await use("BottomSheetTextInput", "onChangeText", [text]);
    await press(i18n.t("projects.mobile.instructions.saveLabel"));

    // Assert: a note without them, and one message.
    expectKind("projects", "could not save the instructions of a project", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toHaveLength(1);
  });
});

/**
 * What the person tells the app about themselves, and what it has remembered.
 * The notes may say what was tried, and nothing of the content.
 */
describe("personalization", () => {
  /** The profile is saved with a button at the end of the page. */
  it("notes a profile that could not be saved, and shows why", async () => {
    // Arrange: an empty profile.
    await show(<PersonalizationProfile personalization={{ enabled: true, preferredName: null, occupation: null, about: null } as never} />);

    // Act: write something, then press the last button, which saves.
    await use("TextInput", "onChangeText", [text]);
    const save = fakes.drawn.filter((entry) => entry.name === "Pressable").at(-1)!;
    await act(async () => (save.props.onPress as () => Promise<void>)());

    // Assert: a note without the text, and the reason on the page.
    expectKind("personalization", "could not save the profile", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(shownText()).toContain(failure.message);
  });

  /** A memory is changed in a sheet, which the page opens through a ref. */
  it("notes a memory that could not be saved, and shows why", async () => {
    // Arrange: the sheet, opened for one memory.
    const ref = createRef<MemoryEditorSheetRef>();
    await show(<MemoryEditorSheet ref={ref} />);
    await act(async () => ref.current!.present({ id: "m", key: "old", value: text } as never));

    // Act: give it another name, then press the last button, which saves.
    await use("BottomSheetTextInput", "onChangeText", ["new"], i18n.t("personalization.memories.dialog.keyAriaLabel"));
    const save = fakes.drawn.filter((entry) => entry.name === "Pressable").at(-1)!;
    await act(async () => (save.props.onPress as () => Promise<void>)());

    // Assert: a note without its content, and the reason in the sheet.
    expectKind("personalization", "could not save a memory", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(shownText()).toContain(failure.message);
  });

  /**
   * One memory or all of them: two questions on one page, and two different
   * notes.
   */
  it("notes memories that could not be deleted", async () => {
    // Arrange: one memory.
    await show(<MemoryManager memories={[{ id: "m", key: "old", value: text }] as never} usage={{ bytes: 1, limit: 10, entries: 1, entryLimit: 10 } as never} />);

    // Act: choose to delete it, then answer both questions with yes. They are
    // the last two that were drawn.
    await press(i18n.t("personalization.memories.deleteDialog.ariaLabel", { key: "old" }));
    await act(async () => {
      for (const { props } of fakes.drawn.filter((entry) => entry.name === "ConfirmSheet").slice(-2)) (props.onConfirm as () => void)();
    });

    // Assert: a note and a message for each, without the content.
    expectKind("personalization", "could not delete a memory", failure);
    expectKind("personalization", "could not clear the memories", failure);
    expect(JSON.stringify(log())).not.toContain(text);
    expect(called("toastError")).toHaveLength(2);
  });
});
