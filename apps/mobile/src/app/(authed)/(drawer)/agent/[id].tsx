import {
  agentSessionCanPin,
  agentSessionIsPinned,
} from "@overtchat/shared/agent-attention";
import { resolveAgentSessionThinking } from "@overtchat/shared/agent-creation";
import { restoreAgentComposer } from "@overtchat/shared/agent-presentation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Alert, Keyboard, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Drawer } from "expo-router/drawer";
import { useHeaderHeight } from "expo-router/react-navigation";
import type { BottomSheetModal } from "@gorhom/bottom-sheet";
import {
  KeyboardAvoidingView,
  useKeyboardState,
} from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Crypto from "expo-crypto";
import {
  agentProviderMetadata,
  type AgentSessionCommand,
  type AgentUsageSnapshot,
} from "@overtchat/agent-bridge";
import {
  AgentFeedback,
  AgentNotice,
} from "@/components/agents/AgentPrimitives";
import { AgentSessionHeaderTitle } from "@/components/agents/AgentSessionHeader";
import { AgentSessionHeaderMenu } from "@/components/agents/AgentSessionHeaderMenu";
import { RenameSheet } from "@/components/ui/RenameSheet";
import { AgentContextSheet } from "@/components/agents/AgentContextUsage";
import { AgentUsageSheet } from "@/components/agents/AgentUsageSheet";
import { AgentComposer } from "@/components/agents/AgentComposer";
import { AgentConnectionFeedback } from "@/components/agents/AgentConnectionFeedback";
import {
  AgentControls,
  type AgentSettingsPanel,
} from "@/components/agents/AgentControls";
import { isAgentQuestion } from "@overtchat/shared/agent-interaction";
import { AgentQuestionCard } from "@/components/agents/AgentQuestionCard";
import { AgentInteraction } from "@/components/agents/AgentInteraction";
import { AgentTranscript } from "@/components/agents/AgentTranscript";
import { useAgentDraft } from "@/lib/agents/drafts";
import { useAgentTurnReview } from "@/lib/agents/turnReview";
import {
  prepareSubmission,
  sessionModel,
  sessionModes,
  submissionFingerprint,
  text,
  thinkingLabel,
} from "@/lib/agents/model";
import {
  useAgentCommand,
  useAgentSession,
  useAgentSessionListing,
  useAgentSessionUsage,
  useMarkAgentSessionSeen,
  useSetAgentSessionPin,
} from "@/lib/queries/agents";
import { ErrorNotice } from "@/components/ErrorNotice";
import { composerColumn } from "@/lib/layout";
import { useTheme } from "@/lib/theme";
import { toastError, toastSuccess } from "@/lib/toast";
import { useSpeech } from "@/lib/useSpeech";
import { MiniSpeechPlayer } from "@/components/chat/MiniSpeechPlayer";
import { getAuthClient } from "@/lib/auth/client";
import { noteErrorKind } from "@/lib/noteFailures";

export default function AgentSessionScreen() {
  const { id, workspace, name } = useLocalSearchParams<{
    id: string;
    workspace?: string;
    name?: string;
  }>();
  return <AgentSession key={id} id={id} workspace={workspace} name={name} />;
}

/**
 * The screen of one agent's conversation. It connects the parts, which are
 * components of their own: the transcript, the message box, the header's menu,
 * the settings, and the sheets for usage, context and the agent's questions.
 *
 * The session's state comes from `useAgentSession`, first from the copy on the
 * phone and then live from the server. Commands are possible only while it is
 * live and may be written to (`ready`), and one at a time. If the screen was
 * opened by a notification, only the id is known, and the list of sessions
 * fills in the folder.
 *
 * Kept here is what belongs to the open screen: which sheet is open, the last
 * error, the last notice, and the usage once it was asked for. The draft lives
 * in `useAgentDraft`, which saves it, so it is still there after the app was
 * closed. While the agent waits for an answer, the message box is locked, but
 * Stop isn't. Shortening the context asks first.
 *
 * Reading aloud stops when the screen is left. `mounted` keeps a late answer
 * from changing a screen that is gone.
 *
 * @param id - The session.
 * @param workspace - Its folder's id, if the caller knows it.
 * @param name - Its folder's name, if the caller knows it.
 */
function AgentSession({
  id,
  workspace: workspaceParam,
  name: nameParam,
}: {
  id: string;
  workspace?: string;
  name?: string;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  // A notification opens a session by id alone; the connection list fills in
  // its folder, and knows the provider's own session id for copying.
  const listing = useAgentSessionListing(id);
  const workspace = workspaceParam || listing?.item.workspaceId || "";
  const name =
    nameParam ?? listing?.group.name ?? t("agents.mobile.session.fallbackName");
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const keyboard = useKeyboardState((state) => state.isVisible);
  const session = useAgentSession(id);
  const speech = useSpeech();
  const stopSpeech = speech.stop;
  const authSession = getAuthClient().useSession();
  const isAdmin =
    (authSession.data?.user as { role?: string | null } | undefined)?.role ===
    "admin";
  useFocusEffect(useCallback(() => () => stopSpeech(), [stopSpeech]));
  const snapshot = session.snapshot;
  // The device's copy of a session shows before the stream connects, and what
  // it says of the session may be old: only the live session counts as seen.
  useMarkAgentSessionSeen(
    id,
    session.status === "connected" ? snapshot?.status : undefined,
  );
  const setPin = useSetAgentSessionPin();
  const mutation = useAgentCommand(id);
  const { draft, setDraft, storageError, saveDraftToSession } =
    useAgentDraft(id);
  const [settings, setSettings] = useState<AgentSettingsPanel | null>(null);
  const [followSignal, setFollowSignal] = useState(0);
  const [contextVisible, setContextVisible] = useState(false);
  const [interaction, setInteraction] = useState(false);
  const usageCommand = useAgentSessionUsage(id);
  const [usageOpen, setUsageOpen] = useState(false);
  const [usage, setUsage] = useState<AgentUsageSnapshot | null>(null);
  const [usageError, setUsageError] = useState<string>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A new question from the agent opens its sheet by itself, and an answered
  // one closes it. If the person closes the sheet, a notice above the box
  // offers to answer.
  const requestId = snapshot?.pendingInteraction?.id;
  useEffect(() => {
    setInteraction(!!requestId);
  }, [requestId]);
  const { id: modelId, model } = snapshot
    ? sessionModel(snapshot)
    : { id: "", model: undefined };
  const thinking =
    resolveAgentSessionThinking(model, snapshot?.state.thinkingLevel) ?? "";
  const modes = snapshot ? sessionModes(snapshot) : [];
  const modeId = text(snapshot?.state.modeId);
  const mode = modes.find((item) => item.id === modeId);
  // Whether the agent can be given commands. The phone's copy of a session can
  // only be read.
  const ready =
    session.status === "connected" && !!snapshot && !snapshot.readOnly;
  // Shortening the context counts as working too.
  const busy =
    snapshot?.status === "running" || snapshot?.state.isCompacting === true;
  const connected = session.status === "connected";
  // A rating is only asked for when the agent has finished and the person is
  // just looking: the keyboard is closed, no command or message is on its way,
  // there is no question, and no sheet for settings, context or usage is open.
  useAgentTurnReview(
    id,
    connected ? snapshot?.status : undefined,
    connected &&
      !keyboard &&
      !busy &&
      !mutation.isPending &&
      !snapshot?.pendingInteraction &&
      !snapshot?.queuedMessages.length &&
      settings === null &&
      !contextVisible &&
      !usageOpen,
  );

  /**
   * Sends one command to the agent and deals with whatever comes back.
   * Everything the screen asks of the agent goes through here, except the
   * account's usage. Pinning and copying don't concern the agent and don't.
   *
   * 1. Only one command runs at a time. `lock` is a ref, as two quick taps can
   *    come before React has drawn the first. Without a live session, only the
   *    attempt to get it back is let through.
   * 2. After a message that was accepted, the draft is emptied, but only if it
   *    is still that message. What was typed meanwhile stays, under a number of
   *    its own the next time.
   * 3. Then the answer is followed: a fork opens the new-session screen with
   *    the history as its draft, a rewind brings the old text back into the
   *    box, and an answer that names another session replaces this screen.
   * 4. Otherwise the session is read again, to show the change.
   *
   * A failure is noted without the command, shown above the box, and followed
   * by reading the session again too, because the command may have arrived
   * although its answer didn't.
   *
   * @param command - What the agent should do.
   * @param clearDraft - Whether the command is the draft itself.
   * @param chooseWorkspace - For a fork: whether to ask for another folder.
   * @returns Whether it was done while the screen was open. It never throws.
   */
  async function execute(
    command: AgentSessionCommand,
    clearDraft = false,
    chooseWorkspace = false,
  ): Promise<boolean> {
    if (lock.current || (!ready && command.type !== "retry_interactive"))
      return false;
    lock.current = true;
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await mutation.mutateAsync(command);
      if (clearDraft)
        setDraft((current) => {
          const sameIdentity =
            "clientMessageId" in command
              ? !!current.pending &&
                "clientMessageId" in current.pending.command &&
                command.clientMessageId ===
                  current.pending.command.clientMessageId
              : current === draft;
          if (!sameIdentity) return current;
          const unchanged =
            current.message === draft.message &&
            current.images.map((image) => image.uploadId).join() ===
              draft.images.map((image) => image.uploadId).join();
          return unchanged
            ? { message: "", images: [] }
            : { ...current, pending: undefined };
        }, true);
      if (!mounted.current) return false;
      if (command.type === "fork_message") {
        if (!result.forkContext || !snapshot)
          throw new Error(t("agents.session.noForkHistory"));
        const fork = Crypto.randomUUID();
        saveDraftToSession(`fork:${fork}`, {
          message: "",
          images: [],
          forkContext: result.forkContext,
        });
        // The new-session screen is the Agents home; it carries the history.
        router.push({
          pathname: "/agents",
          params: {
            workspace,
            provider: snapshot.provider,
            fork,
            chooseWorkspace: chooseWorkspace ? "1" : "0",
          },
        });
        return true;
      }
      if (command.type === "rewind" && result.draft !== undefined) {
        setDraft(
          (current) => ({
            ...current,
            message: restoreAgentComposer(current.message, result.draft!),
          }),
          true,
        );
      }
      if (result.notice) setNotice(result.notice.message);
      if (result.sessionId && result.sessionId !== id) {
        router.replace({
          pathname: "/agent/[id]",
          params: { id: result.sessionId, workspace, name },
        });
        return true;
      }
      session.reconnect();
      return true;
    } catch (cause) {
      noteErrorKind("agents", "could not send a command", cause);
      if (!mounted.current) return false;
      setError(
        cause instanceof Error
          ? cause.message
          : t("agents.mobile.errors.commandSendFailed"),
      );
      session.reconnect();
      return false;
    } finally {
      lock.current = false;
    }
  }

  /**
   * Sends the draft. Before that, it is saved together with its command and the
   * command's own number. If the answer gets lost, the next attempt uses the
   * same number, and the server knows that it is the same message. Otherwise it
   * could reach the agent twice.
   *
   * A draft that can't be turned into a command is noted without its text and
   * shown.
   *
   * @param asNew - Whether to send it under a new number, after the person was
   *   asked. The agent may then get it a second time.
   */
  function send(asNew = false) {
    if (!snapshot || !ready || lock.current) return;
    try {
      const images = draft.images.map(({ uploadId, filename, mediaType }) => ({
        uploadId,
        filename,
        mediaType,
      }));
      const { command, pending } = prepareSubmission(
        snapshot,
        draft.message,
        images,
        asNew ? undefined : draft.pending,
        Crypto.randomUUID,
      );
      if (pending) setDraft({ ...draft, pending }, true);
      setFollowSignal((value) => value + 1);
      void execute(command, true);
    } catch (cause) {
      noteErrorKind("agents", "could not prepare a message", cause);
      setError(
        cause instanceof Error
          ? cause.message
          : t("agents.mobile.errors.invalidCommand"),
      );
    }
  }

  const implementPlan = useCallback(
    (plan: string) => {
      Alert.alert(
        t("agents.mobile.session.implementPlanTitle"),
        t("agents.mobile.session.implementPlanDescription"),
        [
          { text: t("common.actions.cancel"), style: "cancel" },
          {
            text: t("agents.mobile.session.implementPlanConfirm"),
            onPress: () =>
              void execute({
                type: "implement_plan",
                plan,
                clientMessageId: Crypto.randomUUID(),
              }),
          },
        ],
      );
      // The callback reads the current session and command state.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [id, ready, mutation.mutateAsync, t],
  );

  /**
   * Opens the sheet and loads how much of the account is used. The numbers of
   * the last time are taken away first, so that old ones are never read as new.
   * A failure is noted and shown in the sheet.
   */
  async function showUsage() {
    if (usageCommand.isPending) return;
    setUsage(null);
    setUsageError(undefined);
    setUsageOpen(true);
    try {
      const result = await usageCommand.mutateAsync();
      if (mounted.current) setUsage(result);
    } catch (cause) {
      noteErrorKind("agents", "could not load the usage", cause);
      if (!mounted.current) return;
      setUsageError(
        cause instanceof Error
          ? cause.message
          : t("agents.errors.noAccountUsage"),
      );
    }
  }

  const renameRef = useRef<BottomSheetModal>(null);
  const sessionName = text(snapshot?.state.sessionName).trim();
  const title = sessionName || name;
  function confirmCompact() {
    Alert.alert(
      t("agents.dialogs.compactTitle"),
      t("agents.mobile.session.compactDescription"),
      [
        { text: t("common.actions.cancel"), style: "cancel" },
        {
          text: t("agents.dialogs.compactAction"),
          onPress: () => void execute({ type: "compact" }),
        },
      ],
    );
  }
  // Whether the sheet of an open request was closed without an answer. A
  // question that is drawn in the transcript needs no such notice.
  const pendingResponse =
    snapshot?.pendingInteraction &&
    !isAgentQuestion(snapshot.pendingInteraction) &&
    !interaction;
  // Whether the box still holds a message that was sent without the server
  // confirming it. The person then says that it did arrive, which empties the
  // box, or sends it again as a new one after a warning. Once the text or the
  // pictures are changed, it is another message, and this ends.
  const unconfirmed =
    !!draft.pending &&
    !mutation.isPending &&
    draft.pending.fingerprint ===
      submissionFingerprint(draft.message, draft.images);

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
      <Drawer.Screen
        options={{
          headerTitle: () => (
            <AgentSessionHeaderTitle
              title={title}
              working={busy && session.status === "connected"}
              provider={snapshot?.provider}
              workspace={workspace}
              workspaceName={name}
            />
          ),
          headerRight: () => (
            <AgentSessionHeaderMenu
              title={title}
              disabled={!snapshot && !listing}
              renameSupported={
                !snapshot ||
                agentProviderMetadata(snapshot.provider).capabilities
                  .renameSession !== false
              }
              ready={ready}
              busy={busy}
              commandPending={mutation.isPending}
              usageSupported={snapshot?.capabilities.usage === true}
              usagePending={usageCommand.isPending}
              workspaceKnown={!!workspace}
              pinned={
                listing && agentSessionCanPin(listing.item.session)
                  ? agentSessionIsPinned(listing.item.session)
                  : undefined
              }
              onSetPinned={(pinned) =>
                setPin.mutate(
                  { sessionId: id, change: { pinned } },
                  {
                    onError: (error) =>
                      toastError(t("agents.errors.pinSaveFailed"), error),
                  },
                )
              }
              providerSessionId={listing?.item.session.providerSessionId ?? null}
              workspacePath={listing?.group.path ?? null}
              onRename={() => renameRef.current?.present()}
              onCompact={confirmCompact}
              onUsage={() => void showUsage()}
              onOpenWorkspace={() =>
                router.push({
                  pathname: "/agents/workspace",
                  params: { workspace, name },
                })
              }
            />
          ),
        }}
      />
      {snapshot ? (
        <>
          <AgentConnectionFeedback
            status={session.status}
            error={session.error}
            retry={session.reconnect}
          />
          <AgentTranscript
            history={{
              hasOlder: Boolean(snapshot.history?.beforeCursor),
              loading: session.history.isPending,
              error: session.history.error?.message,
              load: () => session.history.mutate(),
            }}
            onFork={async (messageId, chooseWorkspace) => {
              await execute(
                { type: "fork_message", messageId },
                false,
                chooseWorkspace,
              );
            }}
            onRewind={async (messageId, mode) => {
              await execute({ type: "rewind", messageId, mode });
            }}
            speech={speech}
            snapshot={snapshot}
            error={snapshot.error}
            followSignal={followSignal}
            question={
              isAgentQuestion(snapshot.pendingInteraction) &&
              snapshot.pendingInteraction ? (
                <AgentQuestionCard
                  key={snapshot.pendingInteraction.id}
                  request={snapshot.pendingInteraction}
                  pending={mutation.isPending || !ready}
                  error={error}
                  onRespond={(response) =>
                    void execute({
                      type: "interaction_response",
                      id: snapshot.pendingInteraction!.id,
                      ...response,
                    })
                  }
                />
              ) : undefined
            }
            disabled={!ready || mutation.isPending}
            onImplementPlan={implementPlan}
          />
        </>
      ) : session.status === "error" ? (
        <View style={{ flex: 1, justifyContent: "center" }}>
          <AgentFeedback error={session.error} retry={session.reconnect} />
        </View>
      ) : (
        <View
          style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
        >
          <ActivityIndicator
            accessibilityLabel={t("agents.mobile.session.loadingConversation")}
            color={colors.mutedForeground}
          />
        </View>
      )}
      <MiniSpeechPlayer speech={speech} />
      <RenameSheet
        ref={renameRef}
        targetId={id}
        initialTitle={sessionName || null}
        heading={t("agents.session.rename")}
        placeholder={t("agents.mobile.session.namePlaceholder")}
        maxLength={120}
        onSubmit={(_, next) =>
          void execute({ type: "set_session_name", name: next }).then(
            (sent) => {
              if (sent) toastSuccess(t("agents.mobile.session.renamedToast"));
            },
          )
        }
      />
      <View
        style={{
          ...composerColumn,
          paddingHorizontal: 12,
          paddingTop: 8,
          paddingBottom: keyboard ? 8 : 12 + insets.bottom,
          gap: 8,
        }}
      >
        {snapshot?.readOnly && (
          <AgentNotice
            icon="lock-closed-outline"
            message={snapshot.readOnly.reason}
            actions={
              snapshot.readOnly.retryable
                ? [
                    {
                      label: t("agents.mobile.session.retryInteractive"),
                      disabled:
                        mutation.isPending || session.status !== "connected",
                      onPress: () => void execute({ type: "retry_interactive" }),
                    },
                  ]
                : []
            }
          />
        )}
        {pendingResponse && (
          <AgentNotice
            icon="hand-left-outline"
            warning
            message={t("agents.mobile.session.waitingForResponse")}
            actions={[
              {
                label: t("agents.mobile.session.respond"),
                primary: true,
                onPress: () => {
                  Keyboard.dismiss();
                  setInteraction(true);
                },
              },
            ]}
          />
        )}
        {!!(error || storageError) && (
          <ErrorNotice
            message={error || storageError}
            onDismiss={error ? () => setError(undefined) : undefined}
          />
        )}
        {!!notice && (
          <AgentNotice message={notice} onDismiss={() => setNotice(undefined)} />
        )}
        {unconfirmed && (
          <AgentNotice
            icon="help-circle-outline"
            warning
            message={t("agents.mobile.session.deliveryNotConfirmed")}
            actions={[
              {
                label: t("agents.mobile.session.alreadyDelivered"),
                onPress: () =>
                  setDraft(
                    (current) =>
                      current === draft ? { message: "", images: [] } : current,
                    true,
                  ),
              },
              {
                label: t("agents.mobile.session.sendAgainEllipsis"),
                disabled: !ready,
                onPress: () =>
                  Alert.alert(
                    t("agents.mobile.session.sendAsNewTitle"),
                    t("agents.mobile.session.sendAsNewDescription"),
                    [
                      { text: t("common.actions.cancel"), style: "cancel" },
                      {
                        text: t("agents.mobile.session.sendAgain"),
                        onPress: () => send(true),
                      },
                    ],
                  ),
              },
            ]}
          />
        )}
        <AgentComposer
          draft={draft}
          setDraft={setDraft}
          commands={snapshot?.commands ?? []}
          queuedMessages={snapshot?.queuedMessages ?? []}
          supportsSteer={
            snapshot?.capabilities.steer === true &&
            snapshot.status === "running"
          }
          onEditQueued={(id) => execute({ type: "remove_queued_message", id })}
          onSteerQueued={(id) =>
            void execute({ type: "steer_queued_message", id })
          }
          onRemoveQueued={(id) =>
            void execute({ type: "remove_queued_message", id })
          }
          supportsImages={model?.input.includes("image") === true}
          disabled={!ready || !!snapshot?.pendingInteraction}
          canStop={ready}
          sending={mutation.isPending}
          running={busy}
          isAdmin={isAdmin}
          onBeforeDictate={stopSpeech}
          provider={snapshot?.provider}
          modelLabel={model?.label || modelId || t("agents.composer.model")}
          thinkingLabel={thinkingLabel(model, thinking)}
          permission={
            mode ? { label: mode.label, dangerous: mode.dangerous === true } : undefined
          }
          contextUsage={snapshot ? (snapshot.stats.contextUsage ?? null) : undefined}
          onContext={() => {
            Keyboard.dismiss();
            setContextVisible(true);
          }}
          onSettings={() => {
            Keyboard.dismiss();
            setSettings("settings");
          }}
          onPermissions={() => {
            Keyboard.dismiss();
            setSettings("permissions");
          }}
          onSend={() => send()}
          onStop={() => void execute({ type: "abort" })}
        />
      </View>
      <AgentControls
        visible={settings !== null}
        initialPanel={settings ?? "settings"}
        error={error}
        notice={notice}
        provider={snapshot?.provider}
        onClose={() => setSettings(null)}
        models={snapshot?.models ?? []}
        modelId={modelId}
        modes={modes}
        modeId={modeId}
        thinking={thinking}
        disabled={!ready || mutation.isPending}
        onModel={(model) =>
          void execute({ type: "set_model", modelId: model.id })
        }
        onMode={(mode) => void execute({ type: "set_mode", modeId: mode.id })}
        onThinking={(option) =>
          void execute({ type: "set_thinking_level", level: option.id })
        }
        planMode={snapshot?.state.collaborationMode === "plan"}
        onPlan={
          Array.isArray(snapshot?.state.collaborationModes) &&
          snapshot.state.collaborationModes.includes("plan")
            ? () =>
                void execute({
                  type: "set_collaboration_mode",
                  mode:
                    snapshot?.state.collaborationMode === "plan"
                      ? "default"
                      : "plan",
                })
            : undefined
        }
      />
      <AgentContextSheet
        usage={snapshot?.stats.contextUsage}
        visible={contextVisible}
        onClose={() => setContextVisible(false)}
        stale={!!snapshot && session.status !== "connected"}
      />
      {snapshot?.pendingInteraction && !isAgentQuestion(snapshot.pendingInteraction) && (
        <AgentInteraction
          key={snapshot.pendingInteraction.id}
          request={snapshot.pendingInteraction}
          visible={interaction}
          onClose={() => setInteraction(false)}
          pending={mutation.isPending || !ready}
          error={error}
          onRespond={(response) =>
            void execute({
              type: "interaction_response",
              id: snapshot.pendingInteraction!.id,
              ...response,
            })
          }
        />
      )}
      <AgentUsageSheet
        visible={usageOpen}
        providerLabel={
          snapshot ? agentProviderMetadata(snapshot.provider).label : ""
        }
        usage={usage}
        pending={usageCommand.isPending}
        error={usageError}
        onClose={() => setUsageOpen(false)}
      />
    </KeyboardAvoidingView>
  );
}
