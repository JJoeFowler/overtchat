import { Ionicons } from "@expo/vector-icons";
import { useChat } from "@ai-sdk/react";
import {
  ChatReplyTransport,
  buildChatHandoffContext,
  chatMcpServers,
  hasScheduledTaskChange,
  hasSuccessfulMemoryMutation,
  modelSupportsChatReasoningLevel,
  modelSupportsToolCalling,
  toggleChatMcpServer,
  type OpenUIAction,
  type ChatReasoningLevel,
  type ChatRequestAction,
} from "@overtchat/shared";
import { i18n } from "@overtchat/shared/i18n";
import { useTranslation } from "react-i18next";
import type { BottomSheetModal } from "@gorhom/bottom-sheet";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as DocumentPicker from "expo-document-picker";
import * as Crypto from "expo-crypto";
import * as ImagePicker from "expo-image-picker";
import { useHeaderHeight, useIsFocused } from "expo-router/react-navigation";
import type { FileUIPart, UIMessage } from "ai";
import { router, useNavigation } from "expo-router";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Alert,
  ActivityIndicator,
  AppState,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  KeyboardAvoidingView,
  useKeyboardState,
} from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AddToChatSheet } from "@/components/chat/AddToChatSheet";
import {
  McpServersSheet,
  type McpServersSheetRef,
} from "@/components/chat/McpServersSheet";
import { ChatUsageButton } from "@/components/chat/ChatUsageButton";
import {
  ChatUsageSheet,
  type ChatUsageSheetRef,
} from "@/components/chat/ChatUsageSheet";
import { ErrorNotice } from "@/components/ErrorNotice";
import { VoiceControls } from "@/components/chat/VoiceControls";
import { ProjectIcon } from "@/components/projects/ProjectIcon";
import { heldVoiceState } from "@/lib/voice/heldCall";
import { useMobileVoice } from "@/lib/voice/useMobileVoice";
import { Composer } from "@/components/chat/Composer";
import { ChatHeaderMenu } from "@/components/chat/ChatHeaderMenu";
import { ShareChatModal } from "@/components/chat/ShareChatModal";
import { useChatActions } from "@/components/chat/useChatActions";
import type { ChatRowAction } from "@/components/drawer/ChatRowMenu";
import { useChats, useForkChat, useReadChatReplies } from "@/lib/queries/chats";
import { MessageList } from "@/components/chat/MessageList";
import { DocumentViewer } from "@/components/chat/DocumentViewer";
import { DocumentViewerProvider } from "@/components/chat/DocumentViewerContext";
import { MiniSpeechPlayer } from "@/components/chat/MiniSpeechPlayer";
import {
  ModelPickerSheet,
  reasoningOptionsForControls,
  type ModelPickerSheetRef,
} from "@/components/chat/ModelPickerSheet";
import { authFetch, getApiBase } from "@/lib/api";
import { useAuthSession } from "@/lib/auth/client";
import { useCapabilities } from "@/lib/queries/capabilities";
import { useSettingsQuery } from "@/lib/queries/settings";
import type { AvailableMcpServer } from "@overtchat/shared/admin-settings";
import { useChatUsageSummary } from "@/lib/chat/useChatUsageSummary";
import { imageOptionsFromMetadata, imageRequestMetadata, imageRequestOf, type ImageGenerationOptions } from "@overtchat/shared";
import { effortOrder } from "@/lib/chat/effort";
import { useAttachments, type PickedFile } from "@/lib/chat/useAttachments";
import { pickedImage } from "@/lib/chat/pickedImage";
import { useChatSession } from "@/lib/chat/session";
import { heldSharedContent, releaseSharedContent } from "@/lib/chat/sharedContent";
import { useChatQueue } from "@/lib/chat/useChatQueue";
import { replyLifecycle } from "@/lib/chat/replyLifecycle";
import { nextChatSeed, type ChatSeed } from "@/lib/chat/chatSeed";
import { useChatGeneration } from "@/lib/chat/useChatGeneration";
import {
  isChatGone,
  useChatMessages,
  type ChatMessagesResponse,
} from "@/lib/queries/chatMessages";
import { fetchAgentConnections } from "@/lib/queries/agents";
import { hasSeveralAgentFolders, recentAgentSetups } from "@/lib/agents/setups";
import { writeAgentDraft } from "@/lib/agents/drafts";
import { composerColumn } from "@/lib/layout";
import { useModelConfigs } from "@/lib/queries/modelConfigs";
import { useOptionalProject } from "@/lib/queries/projects";
import type { ChatListItem } from "@/lib/queries/chats";
import { deviceCacheOf } from "@/lib/queries/deviceCache";
import { queryKeys } from "@/lib/queries/keys";
import { useAwaitingServer } from "@/lib/queries/useAwaitingServer";
import { useReadScheduledResults } from "@/lib/queries/scheduledTasks";
import { useSelectedModel } from "@/lib/modelPreferences";
import {
  setReasoningLevel,
  useReasoningLevels,
} from "@/lib/reasoningPreferences";
import { useOpenUIEnabled, useWebSearchEnabled } from "@/lib/toolPreferences";
import { recordReply, useStoreReviewPrompt } from "@/lib/storeReview";
import { useSpeech } from "@/lib/useSpeech";
import { useStableEvent } from "@/lib/useStableEvent";
import { useTheme } from "@/lib/theme";
import { toastError } from "@/lib/toast";
import { noteErrorKind } from "@/lib/noteFailures";
import {
  CONTEXT_STATUS_DATA_TYPE,
  isContextStatus,
  type ContextStatus,
} from "@overtchat/shared";

function subscribeToAppState(onChange: () => void) {
  const subscription = AppState.addEventListener("change", onChange);
  return () => subscription.remove();
}

// One empty list for every render, so the picker is not handed a new one each time.
const NO_MODELS: NonNullable<ReturnType<typeof useModelConfigs>["data"]> = [];

export default function ChatScreen() {
  const { activeChatId, isNewChat, activeProjectId } = useChatSession();
  const focused = useIsFocused();
  const appState = useSyncExternalStore(subscribeToAppState, () => AppState.currentState);
  const watching = focused && appState === "active" && !isNewChat;
  useReadScheduledResults(activeChatId, watching);
  useReadChatReplies(activeChatId, watching);
  return (
    <ChatGate
      key={activeChatId}
      chatId={activeChatId}
      isNew={isNewChat}
      newChatProjectId={activeProjectId}
    />
  );
}

/** How long a chat may take to load before the wait is shown. */
const GATE_SPINNER_DELAY_MS = 200;

/**
 * Decides what the chat screen shows while its messages load: a blank page, an
 * error with a button, or the chat itself.
 *
 * The copy on the phone is shown at once, although the server may know more.
 * `seed` counts how often the messages had to be replaced since: `nextChatSeed`
 * compares the copy with the server's answer, and a new round tells
 * `ChatSurface` to take it. Until the server has answered, the chat can only be
 * read.
 *
 * A chat with a call that goes on without its screen is the exception. Its End
 * button is needed at once, so it opens without waiting for the messages, even
 * if loading them fails, unless the chat is gone. If it started empty, the
 * first messages count as a round of their own. Both facts are taken once, when
 * the screen opens, as they describe its beginning.
 *
 * If the server no longer has the chat, its copy is deleted and the error
 * shown. If it only can't be reached, the copy stays readable, with the error
 * above the message box. The wait shows a spinner after 0.2 seconds only,
 * because the copy is usually faster and a spinner would just flicker.
 *
 * @param chatId - The chat. The caller gives this component a new key for each
 *   one, so no state is carried over from another chat.
 * @param isNew - Whether the server doesn't know it yet. Nothing is loaded
 *   then.
 * @param newChatProjectId - The project a new chat belongs to, or null.
 */
function ChatGate({
  chatId,
  isNew,
  newChatProjectId,
}: {
  chatId: string;
  isNew: boolean;
  newChatProjectId: string | null;
}) {
  const { colors, fonts } = useTheme();
  const { t } = useTranslation();
  const {
    data: hydration,
    isPending,
    error,
    refetch,
  } = useChatMessages(isNew ? null : chatId);
  const qc = useQueryClient();
  const messagesKey = queryKeys.chatMessages(chatId);
  // The device's copy of the chat shows at once, but it may be behind the
  // server, so nothing can be sent or changed until the server has answered.
  const awaitingServer = useAwaitingServer(messagesKey);
  const [seeded, setSeeded] = useState<ChatSeed<ChatMessagesResponse>>();
  const seed = nextChatSeed(seeded, hydration, awaitingServer);
  if (seed !== seeded) setSeeded(seed);
  // A chat the server no longer has is not shown from its copy, and the copy
  // goes with it.
  const gone = isChatGone(error);
  useEffect(() => {
    if (gone) void deviceCacheOf(qc)?.remove(queryKeys.chatMessages(chatId));
  }, [gone, qc, chatId]);
  // A voice call that goes on without a screen needs its End button at once,
  // so its chat does not wait for the messages. They come as a later round.
  const [hasCall] = useState(() => heldVoiceState(chatId) !== null);
  const [startedEmpty] = useState(!hydration);
  const waiting = !isNew && (awaitingServer || !hydration);
  // The device's copy of a chat arrives within a few frames. A spinner shown
  // for that long is only a flicker, so it waits for a load that is slow.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), GATE_SPINNER_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!isNew && isPending && !hasCall) {
    return (
      <View style={[styles.gate, { backgroundColor: colors.background }]}>
        {slow && <ActivityIndicator color={colors.mutedForeground} />}
      </View>
    );
  }

  // A copy that could not be refreshed is still shown, to read: only a chat
  // with nothing to show, or one that is gone, is an error.
  if (!isNew && error && (gone || (!hydration && !hasCall))) {
    return (
      <View style={[styles.gate, { backgroundColor: colors.background }]}>
        <Text
          style={[
            styles.gateError,
            { color: colors.destructive, fontFamily: fonts.sansRegular },
          ]}
        >
          {error.message || t("chat.mobile.loadChatFailed")}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => refetch()}
          style={({ pressed }) => [
            styles.gateRetry,
            {
              backgroundColor: colors.primary,
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <Text
            style={[
              styles.gateRetryText,
              {
                color: colors.primaryForeground,
                fontFamily: fonts.sansSemiBold,
              },
            ]}
          >
            {t("common.actions.tryAgain")}
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <ChatSurface
      chatId={chatId}
      isNew={isNew}
      initialMessages={hydration?.messages}
      initialModelId={hydration?.modelConfigId}
      initialMcpServerIds={hydration?.mcpServerIds}
      projectId={isNew ? newChatProjectId : (hydration?.projectId ?? null)}
      seedRound={seed ? seed.round + (hasCall && startedEmpty ? 1 : 0) : 0}
      awaitingServer={waiting}
      refreshError={waiting ? error : null}
      onRetryRefresh={refetch}
    />
  );
}

/**
 * The open chat. It connects the messages, the message box, the header, the
 * sheets, the queue, reading aloud and calls, which each live in a hook or
 * component of their own, and decides when which of them may act. The rules
 * stand beside the code; this is the overview.
 *
 * **Three states lock things.** `held` means that the server's messages aren't
 * taken over yet: nothing can be sent or changed. `streaming` means that a
 * reply is being written: a message goes into the queue. `voice.busy` means a
 * call: typed text goes to the call, and changing old messages is locked, as is
 * adding files, for which the sheet says why.
 *
 * **What happens, in order, when a chat opens:**
 *
 * 1. It starts with the messages it was given, perhaps from the phone's copy.
 * 2. If the server's answer differs, a new `seedRound` replaces them.
 * 3. Then a reply that is still running is looked for, and read on.
 *
 * **The header** is made again when something in it changes. The chip with the
 * costs stands on the left with the project's name. Beside "New chat", a tap
 * that misses it would leave the chat.
 *
 * **The handlers** for the list and the message box keep their identity through
 * `useStableEvent`, so that each new word of a reply doesn't redraw everything.
 *
 * @param initialMessages - The messages to begin with; undefined for a new
 *   chat, or one whose call goes on.
 * @param initialModelId - The model that this chat used last.
 */
function ChatSurface({
  initialModelId,
  initialMcpServerIds,
  chatId,
  isNew,
  initialMessages,
  projectId,
  seedRound,
  awaitingServer,
  refreshError,
  onRetryRefresh,
}: {
  chatId: string;
  isNew: boolean;
  initialMessages: UIMessage[] | undefined;
  initialModelId?: string | null;
  /** The MCP servers the user chose for this chat, once they have. */
  initialMcpServerIds?: string[];
  projectId: string | null;
  /**
   * Goes up when the chat opened from the device's copy and the server's
   * answer, now in the `initial` values, differs from it.
   */
  seedRound: number;
  /**
   * The messages are the device's copy and the server has not answered yet.
   * They can be read; sending, editing and joining a reply wait.
   */
  awaitingServer: boolean;
  /** Why the server's answer did not come, while the copy is still shown. */
  refreshError: Error | null;
  onRetryRefresh: () => void;
}) {
  const { colors, fonts } = useTheme();
  const { t } = useTranslation();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const focused = useIsFocused();
  const { startNewChat, openChat } = useChatSession();
  const forkChat = useForkChat();
  const handingOff = useRef(false);
  const qc = useQueryClient();
  const baseURL = useMemo(() => getApiBase(), []);
  const session = useAuthSession();
  const isAdmin =
    (session.data?.user as { role?: string | null } | undefined)?.role ===
    "admin";
  const speech = useSpeech();

  const {
    data: models,
    isPending: modelsPending,
    error: modelsRefreshError,
  } = useModelConfigs();
  // A refresh that fails leaves the models it was refreshing in use.
  const modelsError = models ? null : modelsRefreshError;
  const [hasSavedHistory, setHasSavedHistory] = useState(!isNew);
  const {
    data: savedHistory,
    refreshing: refreshingMessages,
    refresh: refreshMessages,
  } = useChatMessages(hasSavedHistory ? chatId : null);
  // A reply that finishes here is stamped with the clock so its time shows at
  // once; the saved time replaces the stamp when the history reloads.
  const [finishedTimes, setFinishedTimes] = useState<Record<string, number>>({});
  const savedTimes = savedHistory?.messageTimes;
  const messageTimes = useMemo(
    () => ({ ...finishedTimes, ...savedTimes }),
    [finishedTimes, savedTimes],
  );

  const { data: project } = useOptionalProject(projectId);
  const [selectedId, setSelectedId] = useSelectedModel(
    models,
    initialModelId,
    projectId,
  );
  const [searchRequested, setSearchRequested] = useState(false);
  const [openuiRequested, setOpenuiRequested] = useState(false);
  const [imageOptions, setImageOptions] = useState<ImageGenerationOptions>();
  const { data: capabilitiesData } = useCapabilities();
  const imageCapability = capabilitiesData?.capabilities.images;
  const [chatPersisted, setChatPersisted] = useState(!isNew);
  const pinningSupported = capabilitiesData?.capabilities.chatPinning === true;
  const copyable = capabilitiesData?.capabilities.chatMarkdownExport === true;
  const forkingSupported = capabilitiesData?.capabilities.chatForking === true;
  // A chat follows the MCP servers the user has on in their settings until
  // they switch one here. The chat then keeps its own list, which the next
  // message saves with it. A server from before this would ignore the
  // choice, so none is offered there.
  const mcpChoiceSupported =
    capabilitiesData?.capabilities.chatMcpServers === true;
  const { data: mcpPreferences } = useSettingsQuery<{
    mcpServers: AvailableMcpServer[];
  }>("/mcp-server-preferences");
  const [mcpChoice, setMcpChoice] = useState<readonly string[] | null>(
    initialMcpServerIds ?? null,
  );
  const mcpServers = useMemo(
    () =>
      mcpChoiceSupported
        ? chatMcpServers(mcpPreferences?.mcpServers ?? [], mcpChoice)
        : [],
    [mcpChoice, mcpChoiceSupported, mcpPreferences],
  );
  const { data: chatList } = useChats();
  // The drawer's list is the source for title, pin state, and project. A chat
  // that just persisted may not be listed yet; fall back to what we know.
  const chatItem = useMemo(
    () =>
      chatList?.find((c) => c.id === chatId) ?? {
        id: chatId,
        title: null,
        pinned: false,
        projectId,
      },
    [chatList, chatId, projectId],
  );
  const scheduledTaskName = chatList?.find((c) => c.id === chatId)?.scheduledTaskName;
  const chatActions = useChatActions();
  const { copyChat, openRename, togglePin, openMove, openDeleteConfirm } = chatActions;
  const [shareOpen, setShareOpen] = useState(false);
  const webSearchEnabled = useWebSearchEnabled();
  const openuiEnabled = useOpenUIEnabled();
  const reasoningLevels = useReasoningLevels();
  const pickerRef = useRef<ModelPickerSheetRef>(null);
  const addSheetRef = useRef<BottomSheetModal>(null);
  const mcpSheetRef = useRef<McpServersSheetRef>(null);
  const usageSheetRef = useRef<ChatUsageSheetRef>(null);

  const transport = useMemo(
    () =>
      new ChatReplyTransport({
        api: `${baseURL}/api/chat`,
        fetch: (url, init) => authFetch(url, init),
        lifecycle: replyLifecycle,
        prepareBody: ({ messages, body, trigger, messageId }) => ({
          ...body,
          messages,
          trigger,
          messageId,
        }),
      }),
    [baseURL],
  );

  const [contextStatus, setContextStatus] = useState<ContextStatus | null>(
    null,
  );
  const {
    messages,
    setMessages,
    sendMessage,
    regenerate,
    status,
    stop,
    error,
    resumeStream,
    clearError,
  } = useChat({
    id: chatId,
    // Rendering every provider delta makes the React Native tree contend with
    // scrolling and touch handling. The AI SDK coalesces subscriber updates.
    throttle: 60,
    resume: false,
    transport,
    messages: initialMessages,
    onData: (part) => {
      if (
        part.type === CONTEXT_STATUS_DATA_TYPE &&
        isContextStatus(part.data)
      ) {
        setContextStatus(part.data);
      }
    },
    // A reply that failed is noted without its text, and the temporary line of
    // a compaction is taken away. `error` stays set and is shown below.
    onError: (error) => {
      noteErrorKind("chat", "a reply failed", error);
      setContextStatus(null);
      setMessages((current) =>
        current.filter(
          (m) =>
            (m.metadata as { contextStatus?: string } | undefined)
              ?.contextStatus !== "manual-compacting",
        ),
      );
    },
    // Runs after every reply, in this order: the temporary line of a compaction
    // goes, and the lists of tasks and memories are read again if the reply
    // changed them. A reply that was stopped ends here. For any other, it is
    // counted for the rating. One that is complete gets the phone's time. Then
    // the chat list, the messages and the costs are read again.
    onFinish: ({ message, isAbort, isError, isDisconnect }) => {
      setMessages((current) =>
        current.filter(
          (m) =>
            (m.metadata as { contextStatus?: string } | undefined)
              ?.contextStatus !== "manual-compacting",
        ),
      );
      setContextStatus(null);
      if (hasScheduledTaskChange(message)) {
        void qc.invalidateQueries({ queryKey: queryKeys.scheduledTasksRoot() });
      }
      if (hasSuccessfulMemoryMutation(message)) {
        void qc.invalidateQueries({ queryKey: queryKeys.personalization() });
      }
      if (isAbort) return;
      recordReply(!isError);
      if (!isError && !isDisconnect) {
        setHasSavedHistory(true);
        setFinishedTimes((times) => ({ ...times, [message.id]: Date.now() }));
      }
      setChatPersisted(true);
      void qc.invalidateQueries({ queryKey: queryKeys.chats() });
      void qc.invalidateQueries({ queryKey: queryKeys.chatMessages(chatId) });
      void qc.invalidateQueries({ queryKey: queryKeys.chatUsage(chatId) });
    },
  });

  /**
   * Reads everything again after the server has saved something that this
   * screen didn't receive as an ordinary reply: one whose end was taken from
   * the server's record, or the messages of a call.
   */
  const handleGenerationSettled = useCallback(() => {
    setHasSavedHistory(true);
    setChatPersisted(true);
    void qc.invalidateQueries({ queryKey: queryKeys.chats() });
    void qc.invalidateQueries({ queryKey: queryKeys.chatMessages(chatId) });
    void qc.invalidateQueries({ queryKey: queryKeys.chatUsage(chatId) });
  }, [chatId, qc]);
  /**
   * The speaking times of a call are part of the chat's usage and are saved
   * after its messages. So the numbers in the header are read once more then.
   */
  const handleSpeakingSaved = useCallback(() => {
    void qc.invalidateQueries({ queryKey: queryKeys.chatUsage(chatId) });
  }, [chatId, qc]);
  const voice = useMobileVoice({
    chatId,
    projectId,
    isNew: !chatPersisted,
    onMessage: message => setMessages(current => current.some(item => item.id === message.id)
      ? current.map(item => item.id === message.id ? message : item)
      : [...current, message]),
    onRefresh: setMessages,
    onPersisted: handleGenerationSettled,
    onSpeakingSaved: handleSpeakingSaved,
  });
  // Read by a refresh that finishes later. Updated after each render rather
  // than during it, which the React Compiler requires of a ref.
  const voiceBusyRef = useRef(voice.busy);
  useEffect(() => {
    voiceBusyRef.current = voice.busy;
  });
  // What the chat was seeded with came from the device's copy and the server
  // answered with something else: its answer is taken. Nothing could be sent
  // or edited in between. A model or MCP server picked meanwhile stays.
  const [taken, setTaken] = useState(seedRound);
  const [picked, setPicked] = useState({ model: false, mcp: false });
  const held = awaitingServer || taken !== seedRound;
  useEffect(() => {
    if (taken === seedRound) return;
    // Messages that both sides know stand where the server has them.
    const answer = initialMessages ?? [];
    // What was said in a call since the server was asked is not in its answer.
    setMessages((current) => voice.busy
      ? [...answer, ...current.filter((item) => !answer.some(({ id }) => id === item.id))]
      : answer);
    if (!picked.model) setSelectedId(initialModelId ?? "");
    if (!picked.mcp) setMcpChoice(initialMcpServerIds ?? null);
    setTaken(seedRound);
  }, [
    taken,
    seedRound,
    setMessages,
    initialMessages,
    voice.busy,
    picked,
    setSelectedId,
    initialModelId,
    initialMcpServerIds,
  ]);
  const {
    generation,
    reconnecting,
    reconnect: lookForReply,
  } = useChatGeneration({
    baseURL,
    chatId,
    transport,
    // A reply is looked for once the history it belongs to is on screen.
    enabled: chatPersisted && !voice.busy && !held,
    suspended: voice.busy,
    status,
    resumeOnMount: !isNew,
    stopLocalStream: stop,
    resumeStream,
    clearError,
    setMessages,
    onSettled: handleGenerationSettled,
  });

  const chatQueue = useChatQueue({
    chatId,
    userId: session.data?.user.id,
    // A queued message waits like a typed one while the chat is held.
    status: voice.busy || held ? "submitted" : status,
    sendMessage: (message, options) => {
      setLocalAnchorRequestKey((key) => key + 1);
      return sendMessage(message, options);
    },
    generation,
  });

  /**
   * Stops the reply, and the queue with it, or the next waiting message would
   * go out at once. A failure is noted and shown.
   */
  const handleStop = useCallback(() => {
    chatQueue.queue.pause();
    void generation
      .cancel()
      .catch((error) => {
        noteErrorKind("chat", "could not stop a reply", error);
        toastError(i18n.t("chat.errors.stopResponseTitle"), error);
      });
  }, [generation, chatQueue.queue]);

  // From the moment of sending on, before the first word.
  const streaming = status === "streaming" || status === "submitted";
  // Tool call whose document version the viewer shows.
  const [documentTarget, setDocumentTarget] = useState<string | null>(null);
  // Left to the React Compiler, which memoizes both. It rejects the whole
  // component when these are wrapped by hand.
  const closeDocument = () => setDocumentTarget(null);
  const documentViewer = { activeToolCallId: documentTarget, open: setDocumentTarget };
  const configured = Boolean(selectedId);
  const modelLoading =
    modelsPending || (!modelsError && (models?.length ?? 0) > 0 && !selectedId);
  const selectedModel = models?.find((m) => m.id === selectedId) ?? null;
  const usage = useChatUsageSummary({
    chatId,
    persisted: chatPersisted,
    messages,
    contextWindow: selectedModel?.contextWindow,
  });
  const reasoningControls = selectedModel?.capabilities?.reasoningControls;
  const storedReasoningLevel = selectedId
    ? reasoningLevels[selectedId]
    : undefined;
  // The level saved on this phone for this model, if the model still offers it.
  // Otherwise the model's own default, or "default" if it names none.
  const reasoningLevel: ChatReasoningLevel =
    storedReasoningLevel !== "default" &&
    modelSupportsChatReasoningLevel(
      selectedModel?.capabilities,
      storedReasoningLevel,
    )
      ? storedReasoningLevel
      : (reasoningControls?.defaultLevel ?? "default");
  const effortLevels = effortOrder(reasoningOptionsForControls(reasoningControls));
  // Pictures, web searches and cards are tools, so each needs a model that can
  // call tools. Pictures also need the server to offer them, and searches the
  // switch in the settings.
  const imageAvailable = Boolean(imageCapability?.available && modelSupportsToolCalling(selectedModel));
  const searchAvailable =
    webSearchEnabled && modelSupportsToolCalling(selectedModel);
  const searchUnavailableReason = !webSearchEnabled
    ? t("chat.composer.unavailable.searchDisabled")
    : t("chat.mobile.unavailableForModel");
  const openuiAvailable = modelSupportsToolCalling(selectedModel);
  const openuiUnavailableReason = t("chat.mobile.unavailableForModel");
  const voiceCapability = capabilitiesData?.capabilities.voice;
  const voiceInstalled = Boolean(voiceCapability?.installed);
  const [editingId, setEditingId] = useState<string | null>(null);
  // A rating is only asked for while the person is looking at a finished reply:
  // this screen is in front, and nobody types, speaks, edits, reads a document
  // or waits for a queued message.
  useStoreReviewPrompt(
    Math.max(0, ...Object.values(finishedTimes)),
    focused &&
      !keyboardVisible &&
      !streaming &&
      !voice.busy &&
      !editingId &&
      !documentTarget &&
      chatQueue.messages.length === 0,
  );
  // Whether the button for a call may show at all. It gives way to whatever a
  // call would lose: an edit, a waiting message, or a switch for a picture, a
  // search or cards.
  const voiceEligible = Boolean(
    !held &&
      !editingId &&
      !imageOptions &&
      !searchRequested &&
      !openuiRequested &&
      chatQueue.messages.length === 0,
  );
  // Whether the button works. If not, it is grey, and a tap says why: the app
  // is too old for calls, there is no model, or what the server says is
  // missing. The first of these that applies is told.
  const voiceAvailable = Boolean(
    voice.available &&
      voiceCapability?.available &&
      configured &&
      voiceEligible,
  );
  const voiceUnavailableReason = !voice.available
    ? t("chat.mobile.voice.requiresUpdate")
    : !configured
      ? modelLoading
        ? t("chat.composer.loadingModelPlaceholder")
        : t("chat.composer.unavailable.configureModelBeforeVoice")
      : voiceCapability?.unavailableReason === "stt-unavailable"
        ? t("chat.composer.unavailable.sttDisabled")
        : voiceCapability?.unavailableReason === "tts-unavailable"
          ? t("chat.composer.unavailable.ttsDisabled")
          : voiceCapability?.unavailableReason === "not-configured"
            ? t("chat.composer.unavailable.voiceAuthNotConfigured")
            : t("chat.composer.unavailable.voiceUnavailable");

  const {
    attachments,
    attachmentMeta,
    uploading,
    error: uploadError,
    addFiles,
    addReference,
    remove: removeAttachment,
    clear: clearAttachments,
    dismissError: dismissUploadError,
  } = useAttachments();

  // A new chat opened by sharing from another app starts with what was
  // shared: the files upload as picked ones do, the text waits in the box.
  const [sharedText] = useState(() =>
    isNew ? heldSharedContent(chatId)?.text : undefined,
  );
  useEffect(() => {
    const shared = releaseSharedContent(chatId);
    if (shared?.files.length) void addFiles(shared.files);
  }, [chatId, addFiles]);

  const onNewChat = useCallback(() => {
    startNewChat();
  }, [startNewChat]);

  const onHeaderAction = useCallback(
    (action: ChatRowAction) => {
      Keyboard.dismiss();
      if (action === "share") setShareOpen(true);
      else if (action === "copy") void copyChat(chatItem);
      else if (action === "rename") openRename(chatItem);
      else if (action === "pin" || action === "unpin") togglePin(chatItem);
      else if (action === "move") openMove(chatItem);
      else if (action === "delete") openDeleteConfirm(chatItem);
    },
    [copyChat, openRename, togglePin, openMove, openDeleteConfirm, chatItem],
  );

  /**
   * Takes a picture and adds it to the message. Without the permission, a
   * message says so.
   */
  const pickFromCamera = useCallback(async () => {
    addSheetRef.current?.dismiss();
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      toastError(i18n.t("chat.mobile.cameraPermissionRequired"));
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ["images"],
      quality: 0.9,
    });
    if (result.canceled) return;
    void addFiles(result.assets.map(pickedImage));
  }, [addFiles]);

  /**
   * Adds pictures from the phone's library. Without the permission, a message
   * says so.
   */
  const pickFromPhotos = useCallback(async () => {
    addSheetRef.current?.dismiss();
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      toastError(i18n.t("chat.mobile.photoLibraryPermissionRequired"));
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsMultipleSelection: true,
      quality: 0.9,
      // An iPhone hands over a HEIC photo as a JPEG, which the server can read.
      preferredAssetRepresentationMode:
        ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    });
    if (result.canceled) return;
    void addFiles(result.assets.map(pickedImage));
  }, [addFiles]);

  /**
   * Adds files to the message: documents, text, pictures and ZIP files. The
   * system's picker is asked for these kinds only. Closing it changes nothing.
   */
  const pickFromFiles = useCallback(async () => {
    addSheetRef.current?.dismiss();
    const result = await DocumentPicker.getDocumentAsync({
      multiple: true,
      copyToCacheDirectory: true,
      type: [
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.ms-excel",
        "text/*",
        "image/png",
        "image/jpeg",
        "image/gif",
        "image/webp",
        "application/zip",
      ],
    });
    if (result.canceled) return;
    const picked: PickedFile[] = result.assets.map((a) => ({
      uri: a.uri,
      name: a.name ?? "file",
      type: a.mimeType ?? "application/octet-stream",
    }));
    void addFiles(picked);
  }, [addFiles]);

  /**
   * Opens what was chosen in the sheet for adding files. If the phone can't open
   * it, that is noted with the kind and shown.
   */
  const onPickTool = useCallback(
    (tool: "camera" | "photos" | "files") => {
      const pick = { camera: pickFromCamera, photos: pickFromPhotos, files: pickFromFiles }[tool];
      // Closing it without a choice is no error. This is a phone that can't open it.
      pick().catch((error) => {
        noteErrorKind("uploads", "could not open the camera or the files", error, { from: tool });
        toastError(i18n.t("chat.mobile.pickerFailed"), i18n.t("chat.errors.tryAgain"));
      });
    },
    [pickFromCamera, pickFromPhotos, pickFromFiles],
  );

  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle:
        usage || project || scheduledTaskName
          ? () => (
              <View style={styles.headerChips}>
                {/* Not beside New chat, where a missed tap starts a new chat. */}
                {usage && (
                  <ChatUsageButton
                    usage={usage}
                    compact={!!project || !!scheduledTaskName}
                    onPress={() => {
                      Keyboard.dismiss();
                      usageSheetRef.current?.present();
                    }}
                  />
                )}
                {project && (
                  <Pressable
                    accessibilityRole="link"
                    accessibilityLabel={t("chat.mobile.openProject", { name: project.name })}
                    onPress={() => router.push(`/projects/${project.id}`)}
                    hitSlop={8}
                    style={({ pressed }) => [
                      styles.projectChip,
                      { backgroundColor: pressed ? colors.muted : "transparent" },
                    ]}
                  >
                    <ProjectIcon project={project} size="xs" />
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.projectChipText,
                        { color: colors.mutedForeground, fontFamily: fonts.sansMedium },
                      ]}
                    >
                      {project.name}
                    </Text>
                  </Pressable>
                )}
                {scheduledTaskName && (
                  // Where the chat came from, and the way back to the task.
                  <Pressable
                    accessibilityRole="link"
                    accessibilityLabel={t("chat.header.scheduledLabel", { name: scheduledTaskName })}
                    onPress={() => router.push("/scheduled")}
                    hitSlop={8}
                    style={({ pressed }) => [
                      styles.projectChip,
                      project && { flexShrink: 0 },
                      { backgroundColor: pressed ? colors.muted : "transparent" },
                    ]}
                  >
                    <Ionicons
                      name="calendar-outline"
                      size={15}
                      color={colors.mutedForeground}
                    />
                    {/* Beside a project there is room for the mark alone. */}
                    {!project && (
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.projectChipText,
                          { color: colors.mutedForeground, fontFamily: fonts.sansMedium },
                        ]}
                      >
                        {t("chat.header.scheduled")}
                      </Text>
                    )}
                  </Pressable>
                )}
              </View>
            )
          : "",
      headerRight: () => (
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("sidebar.nav.newChat")}
            onPress={onNewChat}
            hitSlop={10}
            style={styles.headerRight}
          >
            <Ionicons name="create-outline" size={22} color={colors.foreground} />
          </Pressable>
          <ChatHeaderMenu
            title={chatItem.title}
            pinned={!!chatItem.pinned}
            pinPending={chatActions.pinPending}
            pinningSupported={pinningSupported}
            copyable={copyable}
            disabled={!chatPersisted}
            disabledActions={streaming || voice.busy ? ["share", "copy", "delete"] : []}
            onSelect={onHeaderAction}
          />
        </View>
      ),
    });
  }, [
    navigation,
    colors,
    fonts,
    project,
    scheduledTaskName,
    onNewChat,
    onHeaderAction,
    chatItem,
    chatActions.pinPending,
    pinningSupported,
    copyable,
    chatPersisted,
    streaming,
    voice.busy,
    usage,
    t,
  ]);

  /**
   * Puts together what goes with every request to the server, beside the
   * messages.
   *
   * - `modelConfigId`, `reasoningLevel`: the model and how hard it thinks. The
   *   level is left out for a model without levels.
   * - `webSearchEnabled`, `openuiEnabled`: whether the model may search or
   *   answer with cards by itself.
   * - `forceSearch`, `forceOpenUI`: whether it has to, this time. Both are
   *   dropped if this model can't.
   * - The ones ending in "Supported": what this app can show, so that the
   *   server doesn't offer more to an older one.
   * - `clientRequestId`: a new number for each request.
   *
   * @param action - What is asked for, such as a new message, an edit or
   *   another answer.
   * @param forceSearch - Whether to search this time.
   * @param imageRequest - The size and quality, if a picture is asked for. It
   *   is dropped if the server or the model can't make one.
   * @param forceOpenUI - Whether to answer with a card this time.
   */
  function requestBody(
    action: ChatRequestAction,
    forceSearch = false,
    imageRequest?: ImageGenerationOptions,
    forceOpenUI = false,
  ) {
    const requested = searchAvailable && forceSearch;
    const requestedOpenUI = openuiAvailable && forceOpenUI;
    return {
      modelConfigId: selectedId,
      webSearchEnabled,
      forceSearch: requested,
      openuiSupported: true,
      openuiEnabled,
      forceOpenUI: requestedOpenUI,
      documentsSupported: true,
      codeExecutionSupported: true,
      gmailComposeSupported: true,
      scheduledTasksSupported: true,
      // Sent once the user has chosen for this chat, which then keeps it.
      ...(mcpChoice ? { mcpServerIds: mcpChoice } : {}),
      ...(imageAvailable && imageRequest ? { imageGeneration: imageRequest } : {}),
      // Older self-hosted servers only understand the persisted-toggle name.
      // New servers give `forceSearch` precedence and discard this alias.
      searchEnabled: requested,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      chatId,
      clientRequestId: Crypto.randomUUID(),
      projectId,
      temporary: false,
      action,
      ...(reasoningControls ? { reasoningLevel } : {}),
    };
  }

  const isNewRef = useRef(isNew);

  const [localAnchorRequestKey, setLocalAnchorRequestKey] = useState(0);

  const lastErrorRef = useRef<Error | undefined>(undefined);
  useEffect(() => {
    // A lost connection never gets here: the reader waits and reads on. What
    // does is what the server said, or a message that could not be sent.
    if (error && error !== lastErrorRef.current) {
      toastError(i18n.t("chat.mobile.chatError"), error);
    }
    lastErrorRef.current = error;
  }, [error]);

  /**
   * Reads the messages again after the list was pulled down. During a call it
   * does nothing, also if the call only began while the answer was on its way,
   * as the messages said in it would disappear. A failure is shown.
   */
  async function onRefreshMessages() {
    if (isNew || voice.busy) return;
    const res = await refreshMessages();
    if (res?.error) toastError(i18n.t("chat.mobile.refreshMessagesFailed"), res.error);
    else if (res?.data?.messages && !voiceBusyRef.current)
      setMessages(res.data.messages);
  }

  /**
   * Takes what the person sends, and decides where it goes: into the call, to
   * the server at once if it is "/compact", or into the queue, which sends it
   * right away when nothing else is running.
   *
   * In a call, nothing typed is a command: "/compact" is said like any text.
   * Otherwise "/compact" does nothing during a reply, without a model or in an
   * empty chat. With the first message, a new chat is put into the drawer's
   * list at once, without a title, because the list itself is only read again
   * after the reply. The switches for search, cards and pictures apply to one
   * message, so they go back afterwards. A button in a card uses none of them
   * and leaves them as they are.
   *
   * @param text - The text.
   * @param files - The attached files. A call can't take any.
   * @param openuiAction - The card's action, if a button in one sent this.
   * @returns False if it wasn't taken and has to stay in the box. In a call, a
   *   promise of whether the call took it. A "/compact" that can't start now
   *   returns nothing; the box keeps such a command back before it gets here.
   */
  function handleSubmit(text: string, files: FileUIPart[], openuiAction?: OpenUIAction) {
    if (held) return false;
    if (voice.busy) return files.length ? false : voice.sendMessage(text);
    Keyboard.dismiss();
    if (!openuiAction && text.trim().toLowerCase() === "/compact" && files.length === 0) {
      if (voice.busy || streaming || !configured || messages.length === 0) return;
      setContextStatus(null);
      setLocalAnchorRequestKey((key) => key + 1);
      void sendMessage(undefined, { body: requestBody({ type: "compact" }) });
      return;
    }
    const wasNew = isNewRef.current;
    if (wasNew) {
      isNewRef.current = false;
      setChatPersisted(true);
      qc.setQueryData<ChatListItem[]>(queryKeys.chats(), (prev) => {
        const next: ChatListItem = {
          id: chatId,
          title: null,
          kind: "text",
          pinned: false,
          projectId,
          updatedAt: Date.now(),
        };
        if (!prev) return [next];
        if (prev.some((c) => c.id === chatId)) return prev;
        return [next, ...prev];
      });
    }
    chatQueue.queue.enqueue({
      id: Crypto.randomUUID(),
      text,
      files,
      body: {
        ...requestBody(
          { type: "submit" },
          openuiAction ? false : searchRequested,
          openuiAction ? undefined : imageOptions,
          !openuiAction && openuiRequested,
        ),
        ...(openuiAction ? { openuiAction } : {}),
      },
    });
    if (!openuiAction) {
      setSearchRequested(false);
      setOpenuiRequested(false);
      setImageOptions(undefined);
      clearAttachments();
    }
  }

  /**
   * Has the model go on with its last reply, one that was cut off. Only the
   * newest message can be continued, and nothing happens while the chat is
   * held, in a call, during a reply or without a model.
   */
  function handleContinue(messageId: string) {
    if (held || voice.busy || streaming || !configured || messages.at(-1)?.id !== messageId) return;
    setContextStatus(null);
    setLocalAnchorRequestKey((key) => key + 1);
    void sendMessage(undefined, {
      body: requestBody({ type: "continue", targetAssistantMessageId: messageId }),
    });
  }

  /**
   * Asks for another answer in place of this one, under the same conditions as
   * `handleContinue`, but for any reply. If the old one was a picture that had
   * been asked for, the new one is too.
   */
  function handleRegenerate(messageId: string) {
    if (held || voice.busy || streaming || !configured) return;
    setLocalAnchorRequestKey((key) => key + 1);
    regenerate({
      messageId,
      body: requestBody(
        {
          type: "regenerate",
          targetAssistantMessageId: messageId,
        },
        false,
        imageOptionsFromMetadata(
          messages.find((message) => message.id === messageId)?.metadata,
        ),
      ),
    });
  }

  /**
   * Makes a new chat from the messages up to this one, and opens it. A failure
   * is noted and shown, and the old chat stays open.
   *
   * @param messageId - The last message to take along.
   */
  function handleFork(messageId: string) {
    if (held || voice.busy || streaming || !chatPersisted || forkChat.isPending) return;
    forkChat.mutate(
      { id: chatId, messageId },
      {
        onSuccess: ({ id }) => openChat(id),
        onError: (error) => {
          noteErrorKind("chat", "could not fork a chat", error);
          toastError(i18n.t("chat.messages.forkFailed"), error);
        },
      },
    );
  }

  // Handing off needs an agent to hand to. The drawer refreshes this list
  // while it is open; here it is read once, without polling.
  const { data: hasAgentSetups = false } = useQuery({
    queryKey: queryKeys.agentConnections(baseURL),
    queryFn: fetchAgentConnections,
    enabled: isAdmin,
    staleTime: Infinity,
    retry: false,
    select: (connections) =>
      connections.some((connection) => connection.workspaces.length > 0),
  });

  /**
   * Hands the conversation to an agent. `handingOff` lets only one through at a
   * time, since it takes a moment and shows nothing until the screen changes.
   * An unexpected failure is noted and shown.
   *
   * @param messageId - The last message to take along.
   */
  function handleHandOff(messageId: string) {
    if (held || voice.busy || streaming || !chatPersisted || handingOff.current) return;
    handingOff.current = true;
    void startHandOff(messageId)
      .catch((error) => {
        noteErrorKind("chat", "could not hand off to an agent", error);
        toastError(
          t("chat.messages.handOffFailed"),
          t("chat.errors.tryAgain"),
        );
      })
      .finally(() => {
        handingOff.current = false;
      });
  }

  /**
   * Loads the agents anew, takes the one that was used last, and opens the
   * new-session screen with the conversation as its history. The history
   * travels as a saved draft, because it is far too long for an address.
   *
   * It stops with a message if the agents can't be loaded, which is also noted,
   * if there are none, if the message is gone, or if the draft can't be saved.
   */
  async function startHandOff(messageId: string) {
    let connections: Awaited<ReturnType<typeof fetchAgentConnections>>;
    try {
      connections = await qc.fetchQuery({
        queryKey: queryKeys.agentConnections(baseURL),
        queryFn: fetchAgentConnections,
      });
    } catch (error) {
      noteErrorKind("chat", "could not load the agents to hand off to", error);
      toastError(
        t("chat.messages.handOffFailed"),
        t("chat.errors.tryAgain"),
      );
      return;
    }
    const setups = recentAgentSetups(connections, t);
    const target = setups[0];
    if (!target) {
      toastError(
        t("chat.messages.handOffNoAgents"),
        t("chat.messages.handOffNoAgentsHint"),
      );
      return;
    }
    const context = buildChatHandoffContext(
      messages,
      messageId,
      chatItem.title ?? undefined,
    );
    if (!context.ok) {
      toastError(
        t("chat.messages.handOffFailed"),
        t("chat.messages.handOffMessageMissing"),
      );
      return;
    }
    const draftId = Crypto.randomUUID();
    const stored = writeAgentDraft(`fork:${draftId}`, session.data?.user.id, {
      message: "",
      images: [],
      forkContext: {
        text: context.text,
        launchConfig: {},
        ...(context.title ? { title: context.title } : {}),
      },
    });
    if (!stored) {
      toastError(
        t("chat.messages.handOffFailed"),
        t("chat.errors.tryAgain"),
      );
      return;
    }
    router.navigate({
      pathname: "/agents",
      params: {
        workspace: target.workspaceId,
        provider: target.provider,
        fork: draftId,
        // The most recent folder is only a guess; offer the others, if any.
        chooseWorkspace: hasSeveralAgentFolders(setups) ? "1" : "0",
        handoff: "1",
      },
    });
  }

  /**
   * Sends a message in place of an earlier one. The server drops that message
   * and everything after it, and answers anew.
   *
   * The server is told which message stands before the changed one, so that it
   * can find the place even if it doesn't know the old message, for example
   * because sending it failed. A request for a picture stays one. The message
   * says so again, because the new one replaces the old one together with what
   * it carried, and this attempt can fail too.
   *
   * @param messageId - The message to replace.
   * @param text - The new text.
   * @param files - The files that remain.
   */
  function handleSaveEdit(
    messageId: string,
    text: string,
    files: FileUIPart[],
  ) {
    setEditingId(null);
    if (held || voice.busy || streaming || !configured) return;
    const trimmed = text.trim();
    if (!trimmed && files.length === 0) return;
    Keyboard.dismiss();
    setLocalAnchorRequestKey((key) => key + 1);
    const index = messages.findIndex((message) => message.id === messageId);
    const imageRequest = imageRequestOf(messages, messageId);
    sendMessage(
      { text: trimmed, files, messageId, metadata: imageRequestMetadata(imageRequest) },
      {
        body: requestBody(
          {
            type: "edit",
            targetUserMessageId: messageId,
            previousMessageId: messages[index - 1]?.id ?? null,
          },
          false,
          imageRequest,
        ),
      },
    );
  }

  // Handlers for the message list and the composer. Each keeps one identity, so
  // an update to the reply being written does not redraw every other message
  // and the composer along with it.
  // The button beside an error.
  const reconnect = useStableEvent(() => {
    if (voice.busy || streaming) return;
    // The reply may have gone on without this screen: join it, or take what
    // it left.
    lookForReply();
  });
  // Reading aloud and a call can't both use the sound, so in a call a message
  // says to end it first.
  const playMessage = useStableEvent(async (id: string, text: string) => {
    if (voice.busy) {
      toastError(i18n.t("chat.mobile.voice.endBeforePlayback"));
      return;
    }
    await speech.play(id, text);
  });
  const { activeId: speechActiveId, status: speechStatus } = speech;
  const messageSpeech = useMemo(
    () => ({ activeId: speechActiveId, status: speechStatus, play: playMessage }),
    [speechActiveId, speechStatus, playMessage],
  );
  const refreshNow = useStableEvent(onRefreshMessages);
  // A message only offers "Edit" while it can be sent. That can end while the
  // menu is open, so a tap that comes too late is ignored here.
  const startEdit = useStableEvent((id: string) => {
    if (!held && !voice.busy && !streaming) setEditingId(id);
  });
  const cancelEdit = useStableEvent(() => setEditingId(null));
  /**
   * Sends one of the person's messages again, changed or not. Everything after
   * it is replaced. If later messages would be lost, the person is asked first,
   * and after "Cancel" a changed message stays open with its text. For the last
   * message only its own answer is replaced, which is what was asked for, so it
   * goes out at once.
   *
   * Does nothing before the server's messages are taken over, during a call,
   * while a reply is being written, or without a usable model.
   */
  const sendAgain = useStableEvent((messageId: string, text: string, files: FileUIPart[]) => {
    if (held || voice.busy || streaming || !configured) return;
    const send = () => handleSaveEdit(messageId, text, files);
    // Only the last message can be sent again without losing a later one.
    const isLast = messages.findLast((message) => message.role === "user")?.id === messageId;
    if (isLast) return send();
    Alert.alert(t("chat.messages.sendAgainTitle"), t("chat.messages.sendAgainDescription"), [
      { text: t("common.actions.cancel"), style: "cancel" },
      { text: t("chat.messages.sendAgain"), style: "destructive", onPress: send },
    ]);
  });
  const regenerateMessage = useStableEvent(handleRegenerate);
  const continueMessage = useStableEvent(handleContinue);
  const forkMessage = useStableEvent(handleFork);
  const handOffMessage = useStableEvent(handleHandOff);
  const submitOpenUIAction = useStableEvent((action: OpenUIAction) =>
    handleSubmit(action.message, [], action),
  );
  // A picture taken as a start is attached, and the next message asks for a
  // picture.
  const referenceImage = useStableEvent((file: FileUIPart) => {
    addReference(file);
    setImageOptions({ size: "auto", quality: "auto" });
  });
  /**
   * Changes the model. The switches for one message go back, since the new
   * model may not have those tools.
   *
   * A call is made for one model, so it is ended first, and the model only
   * changes if it did end. The switch for cards stays as it is then.
   */
  const selectModel = useStableEvent((modelId: string) => {
    if (voice.busy) {
      void voice.end("changed the model").then((ended) => {
        if (!ended) return;
        setSearchRequested(false);
        setImageOptions(undefined);
        setSelectedId(modelId);
        setPicked((current) => ({ ...current, model: true }));
      });
      return;
    }
    setSearchRequested(false);
    setOpenuiRequested(false);
    setImageOptions(undefined);
    setSelectedId(modelId);
    setPicked((current) => ({ ...current, model: true }));
  });
  /**
   * Saves the level of thinking for this model, on this phone. In a call, the
   * new level goes to the call too, which goes on and uses it from its next
   * answer.
   */
  const selectReasoningLevel = useStableEvent((level: Parameters<typeof setReasoningLevel>[1]) => {
    if (!selectedId) return;
    setReasoningLevel(selectedId, level);
    // A call goes on, and thinks at the new level from its next answer.
    if (voice.busy) void voice.setReasoningLevel(level);
  });
  const submit = useStableEvent(handleSubmit);
  const stopSpeech = useStableEvent(() => speech.stop());
  const endVoice = useStableEvent(() => {
    void voice.end("pressed End in the chat");
  });
  /**
   * Starts a call with the chosen model, after stopping what is read aloud.
   * Nothing happens while the chat is held, without a model, during a reply or
   * another call, or with files or queued messages waiting, which a call
   * couldn't take along.
   */
  const startVoice = useStableEvent(() => {
    if (
      held ||
      !selectedId ||
      streaming ||
      voice.busy ||
      attachments.length ||
      uploading ||
      chatQueue.messages.length
    ) {
      return;
    }
    speech.stop();
    Keyboard.dismiss();
    void voice.start({
      chatId,
      projectId,
      modelConfigId: selectedId,
      webSearchEnabled: searchAvailable,
      openuiEnabled,
      reasoningLevel,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  });

  return (
    <DocumentViewerProvider value={documentViewer}>
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: colors.background }]}
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
      <MiniSpeechPlayer speech={speech} />
      {messages.length === 0 ? (
        <View
          style={[
            styles.empty,
            (voice.busy || keyboardVisible) && styles.emptyCompact,
          ]}
        >
          <Text
            style={[
              styles.emptyTitle,
              { color: colors.foreground, fontFamily: fonts.serifSemiBold },
            ]}
          >
            {modelsError
              ? t("chat.mobile.loadModelsFailed")
              : modelLoading
                ? t("chat.composer.loadingModelPlaceholder")
                : configured
                  ? t("chat.empty.title")
                  : t("chat.mobile.noModelsTitle")}
          </Text>
          {!configured && !modelsError && !modelLoading && (
            <Text
              style={[
                styles.emptySub,
                {
                  color: colors.mutedForeground,
                  fontFamily: fonts.sansRegular,
                },
              ]}
            >
              {t("chat.mobile.noModelsHint")}
            </Text>
          )}
          {modelsError && (
            <Text
              style={[
                styles.emptySub,
                { color: colors.destructive, fontFamily: fonts.sansRegular },
              ]}
            >
              {modelsError.message}
            </Text>
          )}
        </View>
      ) : (
        <MessageList
          contextStatus={contextStatus}
          messages={messages}
          messageTimes={messageTimes}
          streaming={streaming}
          status={status}
          error={error}
          reconnecting={reconnecting}
          onReconnect={reconnect}
          editingId={editingId}
          speech={messageSpeech}
          refreshing={refreshingMessages}
          onRefresh={isNew || voice.busy ? undefined : refreshNow}
          onStartEdit={startEdit}
          onCancelEdit={cancelEdit}
          onSaveEdit={sendAgain}
          onSendAgain={sendAgain}
          canResend={!held && !voice.busy && !streaming && configured}
          onOpenUIAction={
            !held && !voice.busy && !streaming && configured && chatQueue.messages.length === 0
              ? submitOpenUIAction
              : undefined
          }
          onRegenerate={regenerateMessage}
          onContinue={continueMessage}
          onFork={forkingSupported ? forkMessage : undefined}
          onHandOff={
            hasAgentSetups && chatPersisted ? handOffMessage : undefined
          }
          onImageReference={
            !voice.busy && imageAvailable && imageCapability?.supportsEditing !== false
              ? referenceImage
              : undefined
          }
          localAnchorRequestKey={localAnchorRequestKey}
        />
      )}

      <View
        style={[
          styles.composerWrap,
          { paddingBottom: keyboardVisible ? 8 : 12 + insets.bottom },
        ]}
      >
          {refreshError && (
            <ErrorNotice
              message={t("chat.mobile.loadChatFailed")}
              action={{
                label: t("common.actions.tryAgain"),
                onPress: onRetryRefresh,
              }}
            />
          )}
          {!voice.busy && voice.error && (
            <ErrorNotice
              message={voice.error}
              onDismiss={voice.dismissError}
            />
          )}
          {!voice.busy && voice.warning && (
            <ErrorNotice
              message={voice.warning}
              onDismiss={voice.dismissWarning}
            />
          )}
          {voice.busy && (
            <VoiceControls
              voice={voice}
              modelLabel={selectedModel?.label}
            />
          )}
          <Composer
            initialText={sharedText}
            voiceInstalled={voiceInstalled}
            voiceEligible={voiceEligible}
            voiceAvailable={voiceAvailable}
            voiceActive={voice.busy}
            voiceUnavailableReason={voiceUnavailableReason}
            textInputDisabled={voice.status === "ending"}
            sendDisabled={held}
            endVoiceDisabled={voice.cleanupPending}
            onStartVoice={startVoice}
            onEndVoice={endVoice}
            onBeforeDictate={stopSpeech}
            configured={configured}
            modelLoading={modelLoading}
            streaming={streaming}
            imageOptions={imageAvailable ? imageOptions : undefined}
            imageModel={imageCapability?.model}
            imageSupportsQuality={imageCapability?.supportsQuality}
            imageConfiguredSize={imageCapability?.configuredSize}
            onImageOptions={setImageOptions}
            searchAvailable={searchAvailable && !voice.busy}
            searchRequested={searchAvailable && !voice.busy && searchRequested}
            openuiRequested={openuiAvailable && !voice.busy && openuiRequested}
            modelLabel={selectedModel?.label}
            modelIconId={
              selectedModel?.modelIconId ?? selectedModel?.providerIconId
            }
            effortLevels={effortLevels}
            effort={reasoningLevel}
            onEffortChange={selectReasoningLevel}
            attachments={attachments}
            attachmentMeta={attachmentMeta}
            uploading={uploading}
            uploadError={uploadError}
            isAdmin={isAdmin}
            onClearSearch={() => setSearchRequested(false)}
            onClearOpenUI={() => setOpenuiRequested(false)}
            onOpenModelPicker={() => {
              Keyboard.dismiss();
              pickerRef.current?.present();
            }}
            onOpenAddSheet={() => {
              Keyboard.dismiss();
              addSheetRef.current?.present();
            }}
            commandActions={{
              searchUnavailableReason: searchAvailable
                ? undefined
                : searchUnavailableReason,
              onToggleSearch: () => setSearchRequested((on) => !on),
              openuiUnavailableReason: openuiAvailable
                ? undefined
                : openuiUnavailableReason,
              onToggleOpenUI: () => setOpenuiRequested((on) => !on),
              mcp:
                mcpServers.length > 0
                  ? {
                      unavailableReason: openuiAvailable
                        ? undefined
                        : t("chat.composer.unavailable.mcpModel"),
                      onOpen: () => {
                        Keyboard.dismiss();
                        mcpSheetRef.current?.present();
                      },
                    }
                  : undefined,
              compactUnavailableReason: held
                ? refreshError
                  ? t("chat.mobile.loadChatFailed")
                  : t("chat.messages.loadingMore")
                : streaming
                ? t("chat.composer.unavailable.waitForResponse")
                : messages.length === 0
                  ? t("chat.composer.unavailable.startConversationFirst")
                  : undefined,
              onNewChat,
              onSearchChats: () => {
                Keyboard.dismiss();
                router.push("/search");
              },
              onOpenSettings: () => {
                Keyboard.dismiss();
                router.push("/settings");
              },
            }}
            onRemoveAttachment={removeAttachment}
            onDismissUploadError={dismissUploadError}
            onPasteImages={(uris) => {
              void addFiles(uris.map(pastedImageToPickedFile));
            }}
            chatQueue={chatQueue}
            onSubmit={submit}
            onStop={handleStop}
          />
      </View>

      <ModelPickerSheet
        ref={pickerRef}
        models={models ?? NO_MODELS}
        selectedId={selectedId}
        loading={modelsPending}
        error={modelsError}
        reasoningControls={reasoningControls}
        reasoningLevel={reasoningLevel}
        onSelect={selectModel}
        onSelectReasoningLevel={selectReasoningLevel}
      />

      <AddToChatSheet
        ref={addSheetRef}
        imageAvailable={imageAvailable && !voice.busy}
        onCreateImage={() => {
          if (voice.busy) return;
          setImageOptions({ size: "auto", quality: "auto" });
          addSheetRef.current?.dismiss();
        }}
        searchAvailable={searchAvailable && !voice.busy}
        searchUnavailableReason={
          voice.busy
            ? t("chat.composer.unavailable.searchVoice")
            : searchUnavailableReason
        }
        searchRequested={searchAvailable && !voice.busy && searchRequested}
        onToggleSearchRequested={(next) => {
          if (!voice.busy) setSearchRequested(next);
        }}
        onPickTool={onPickTool}
        filesUnavailableReason={
          voice.busy ? t("chat.composer.unavailable.filesVoice") : undefined
        }
        openuiAvailable={openuiAvailable && !voice.busy}
        openuiUnavailableReason={voice.busy ? t("chat.composer.unavailable.openuiVoice") : openuiUnavailableReason}
        openuiRequested={openuiAvailable && !voice.busy && openuiRequested}
        onToggleOpenUIRequested={(next) => {
          if (!voice.busy) setOpenuiRequested(next);
        }}
        mcpServerCount={mcpServers.length}
        mcpActiveCount={mcpServers.filter((server) => server.active).length}
        mcpUnavailableReason={
          voice.busy
            ? t("chat.composer.unavailable.mcpVoice")
            : openuiAvailable
              ? undefined
              : t("chat.composer.unavailable.mcpModel")
        }
        onOpenMcpServers={() => {
          addSheetRef.current?.dismiss();
          mcpSheetRef.current?.present();
        }}
      />

      <McpServersSheet
        ref={mcpSheetRef}
        servers={mcpServers}
        onToggle={(id) => {
          setMcpChoice(toggleChatMcpServer(mcpServers, id));
          setPicked((current) => ({ ...current, mcp: true }));
        }}
      />

      <ChatUsageSheet ref={usageSheetRef} usage={usage} />
      {chatActions.sheets}
      <ShareChatModal
        chatId={chatId}
        open={shareOpen}
        onClose={() => setShareOpen(false)}
      />
    </KeyboardAvoidingView>
    {documentTarget ? (
      <DocumentViewer
        messages={messages}
        toolCallId={documentTarget}
        streaming={streaming}
        onSelect={setDocumentTarget}
        onClose={closeDocument}
      />
    ) : null}
    </DocumentViewerProvider>
  );
}

const styles = StyleSheet.create({
  headerChips: { flexDirection: "row", alignItems: "center", flexShrink: 1 },
  projectChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: 220,
    flexShrink: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  projectChipText: { fontSize: 14, flexShrink: 1 },
  root: { flex: 1 },
  headerRight: { paddingHorizontal: 12 },
  gate: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
    gap: 16,
  },
  gateError: { fontSize: 14, textAlign: "center" },
  gateRetry: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
  },
  gateRetryText: { fontSize: 14 },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
    gap: 16,
    paddingBottom: 60,
  },
  emptyCompact: {
    paddingBottom: 12,
  },
  emptyTitle: { fontSize: 24, textAlign: "center" },
  emptySub: { fontSize: 14, textAlign: "center" },
  composerWrap: {
    ...composerColumn,
    paddingHorizontal: 12,
    paddingTop: 8,
    gap: 8,
  },

});

function pastedImageToPickedFile(uri: string, index: number): PickedFile {
  const fallback = `pasted-image-${Date.now()}-${index}.png`;
  const name = uri.split("/").pop()?.split("?")[0] || fallback;
  const lower = name.toLowerCase();
  const type = lower.endsWith(".gif")
    ? "image/gif"
    : lower.endsWith(".jpg") || lower.endsWith(".jpeg")
      ? "image/jpeg"
      : "image/png";
  return { uri, name, type };
}
