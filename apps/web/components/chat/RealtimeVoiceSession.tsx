"use client";

import { ErrorNotice } from "@/components/ui/error-notice";
import { getErrorMessage } from "@/lib/errors";
import { apiError, ApiError } from "@overtchat/shared";
import { useTranslation } from "react-i18next";
import { i18n } from "@overtchat/shared/i18n";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Mic, MicOff, Square } from "lucide-react";
import type {
  ChatReasoningLevel,
  VoiceSessionGrant,
} from "@overtchat/shared";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  OvertChatVoiceClient,
  VoiceClientStatus,
} from "@/lib/voice/client";
import { apiUrl } from "@/lib/api-url";
import type { UIMessage } from "ai";
import { fetchChatMessagesPage } from "@/lib/queries/chats";
import { note } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";

export interface RealtimeVoiceSessionHandle {
  /** False keeps the text in the composer until voice can accept it. */
  sendMessage: (text: string) => boolean;
  end: () => Promise<void>;
}

/**
 * What a call needs from its chat. The model and the settings for search and
 * interactive answers hold for a whole call; the level can change during it.
 */
interface Props {
  chatId: string;
  projectId: string | null;
  modelConfigId: string;
  modelLabel: string;
  webSearchEnabled: boolean;
  openuiEnabled: boolean;
  reasoningLevel: ChatReasoningLevel;
  onMessages: (messages: UIMessage[]) => void;
  onPersisted: () => void;
  /** The server has new speaking times. This can also come after the end. */
  onSpeakingSaved: () => void;
}

function friendlyError(error: unknown): string {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return i18n.t("chat.voice.permissionDenied");
  }
  if (!window.isSecureContext && window.location.hostname !== "localhost") {
    return i18n.t("chat.voice.httpsRequired");
  }
  return getErrorMessage(error, i18n.t("chat.voice.startFailed"));
}

const VOICE_STATUS_KEYS = {
  connecting: "chat.voice.status.connecting",
  "user-speaking": "chat.voice.status.userSpeaking",
  thinking: "chat.voice.status.thinking",
  "assistant-speaking": "chat.voice.status.assistantSpeaking",
  closed: "chat.voice.status.closed",
  listening: "chat.voice.status.listening",
} as const;

/**
 * A call inside a chat, and the bar that shows it. Mounting starts the call,
 * and the parent ends it through the ref's `end` before it removes the bar.
 *
 * @remarks
 * **Two connections.** The voice client carries the sound in both directions. A
 * separate stream of events carries the chat's messages as the server saves
 * them, so what's on screen is what was saved, not what the audio connection
 * heard. The stream is opened first, so that no message can be missed.
 *
 * **Starting:** wait for the last call's cleanup, ask the server for the call
 * (only one at a time is allowed for a chat), open the stream of events, and
 * only then the client with the microphone. After each wait the code checks
 * whether it is still wanted, because the person may have ended the call
 * meanwhile.
 *
 * **Giving the call back.** A call that the server has granted must be
 * released, or the chat stays blocked. The end, a failed start and React's
 * cleanup may all do so, and share one request, but a failed one can be tried
 * again. The request that asks for a call isn't cancelled, because the server
 * may already have granted it. Its answer is awaited and then released.
 *
 * **Ending** closes the sound, waits for the start to finish if it hasn't,
 * releases the call, and then asks every 150 milliseconds, for at most 15
 * seconds, until the last reply is saved. Only then may the chat be typed in.
 * After that the messages are loaded once more. If the reply still isn't saved
 * when the time is over, or the server can't say, `end` fails with an error. A
 * chat that the server doesn't know counts as saved.
 *
 * **When the stream of events breaks** during a call, the bar shows an error,
 * the client is closed, the call is released and the messages are loaded again.
 * Failures of the last two are only noted. The call isn't started again by
 * itself.
 *
 * **The level** is not among the things that start a new call. A new level is
 * sent to the running one and counts from its next answer. The ref keeps the
 * latest choice: while a call is being set up there is no client yet, so the
 * choice is compared once the client exists, and sent if it changed. If the
 * server refuses a change, a warning says that it counts from the next call on.
 *
 * **Callbacks** are read through a ref, so that a parent that draws again with
 * new functions doesn't restart the call.
 *
 * Typed messages stay in the bar until the server has accepted them, and a
 * failed one stays with a remark, so that its text isn't lost.
 *
 * **The log** gets a note when the call is connected, and one for each step that
 * fails, with the session's id and whether the page was visible. The words of
 * the chat are never in it.
 */
export const RealtimeVoiceSession = forwardRef<
  RealtimeVoiceSessionHandle,
  Props
>(function RealtimeVoiceSession(
  {
    chatId,
    projectId,
    modelConfigId,
    modelLabel,
    webSearchEnabled,
    openuiEnabled,
    reasoningLevel,
    onMessages,
    onPersisted,
    onSpeakingSaved,
  },
  ref,
) {
  const { t } = useTranslation();
  const clientRef = useRef<OvertChatVoiceClient | null>(null);
  const cleanupRef = useRef<Promise<void>>(Promise.resolve());
  const callbacksRef = useRef({ onMessages, onPersisted, onSpeakingSaved });
  useEffect(() => {
    callbacksRef.current = { onMessages, onPersisted, onSpeakingSaved };
  }, [onMessages, onPersisted, onSpeakingSaved]);
  const [turnWarning, setTurnWarning] = useState<string | null>(null);
  // A new level goes to the running call, which would otherwise start again.
  const levelRef = useRef(reasoningLevel);
  /**
   * Changes the level of the running call, and shows a warning if the server
   * didn't take it and it has to wait for the next call. Does nothing without a
   * client.
   */
  const sendLevel = useCallback((client: OvertChatVoiceClient | null, level: ChatReasoningLevel) => {
    void client?.setReasoningLevel(level).then((changed) => {
      if (!changed) setTurnWarning(i18n.t("chat.effort.nextCall"));
    });
  }, []);
  useEffect(() => {
    if (levelRef.current === reasoningLevel) return;
    levelRef.current = reasoningLevel;
    sendLevel(clientRef.current, reasoningLevel);
  }, [reasoningLevel, sendLevel]);
  const endRef = useRef<() => Promise<void>>(async () => {});
  const [status, setStatus] = useState<VoiceClientStatus>("connecting");
  const [inputLevel, setInputLevel] = useState(0);
  const [outputLevel, setOutputLevel] = useState(0);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submissions, setSubmissions] = useState<{ id: string; text: string; failed: boolean }[]>([]);

  useImperativeHandle(ref, () => ({
    end: () => endRef.current(),
    sendMessage(text) {
      const client = clientRef.current;
      if (!client || status === "connecting" || status === "closed" || error || !text.trim()) return false;
      const id = crypto.randomUUID();
      setSubmissions(current => [...current, { id, text: text.trim(), failed: false }]);
      void client.sendMessage(text).then(() => {
        setSubmissions(current => current.filter(item => item.id !== id));
      }).catch((reason) => {
        noteErrorKind("voice", "a typed message was not confirmed", reason, { length: text.trim().length });
        setSubmissions(current => current.map(item => item.id === id ? { ...item, failed: true } : item));
      });
      return true;
    },
  }));

  // Freeze model and search for this connection. The parent ends voice
  // before changing them, so the UI and signed ticket cannot silently diverge.
  useEffect(() => {
    let mounted = true;
    let stopping = false;
    let client: OvertChatVoiceClient | null = null;
    const previousCleanup = cleanupRef.current;
    const active = () => mounted && !stopping;
    let releasePromise: Promise<void> | null = null;
    let grant: VoiceSessionGrant | null = null;
    const events = new AbortController();
    /**
     * Makes a handler that notes a failed step after which the call can only be
     * over. What the person sees is up to the caller.
     *
     * @param what - What failed, in fixed words for the log.
     */
    const noteFailure = (what: string) => (reason: unknown) =>
      noteErrorKind("voice", what, reason, { sessionId: grant?.sessionId, visible: document.visibilityState === "visible" });
    /**
     * Gives the call back to the server, if it has granted one. Calls at the same
     * time share one request, and after a failure the next call tries again.
     *
     * @param reason - How the call ended, for the server's log. The first caller's
     *   counts.
     * @throws When the request fails or the server refuses.
     */
    const release = (reason: "ended by hand" | "it failed" | "the page was left"): Promise<void> => {
      if (!grant) return Promise.resolve();
      // End, startup failure, and effect cleanup may all release this lease.
      // Coalesce them without preventing a retry after a failed request.
      return releasePromise ??= fetch(apiUrl("/api/voice/session"), {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: grant.sessionId, reason }), keepalive: true,
      }).then(response => {
        if (!response.ok) throw new ApiError(i18n.t("chat.voice.endFailed"), response.status);
      }).catch(error => { releasePromise = null; throw error; });
    };
    const close = async () => {
      // An obsolete effect must never close a newer effect's client.
      await client?.close();
      if (clientRef.current === client) clientRef.current = null;
    };
    const refresh = async () => {
      const page = await fetchChatMessagesPage(chatId);
      if (page && mounted) {
        callbacksRef.current.onMessages(page.messages);
        callbacksRef.current.onPersisted();
      }
    };
    endRef.current = async () => {
      stopping = true;
      events.abort();
      await close();
      await starting;
      await release("ended by hand");
      // Ending voice must settle the shared generation before text can submit.
      const deadline = Date.now() + 15_000;
      while (true) {
        const response = await fetch(apiUrl(`/api/chat/${encodeURIComponent(chatId)}/stream/status`));
        if (response.status === 404) break;
        if (!response.ok) throw new Error(i18n.t("chat.voice.finishFailed"));
        if (!(await response.json()).active) break;
        if (Date.now() >= deadline) throw new Error(i18n.t("chat.voice.stillStopping"));
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      await refresh();
      events.abort();
    };
    async function start() {
      try {
        // Strict Mode replays effects; config changes can also replace an
        // in-flight grant. Finish the old cleanup before acquiring a new lease.
        await previousCleanup;
        if (!active()) return;
        // Only a voice session needs the realtime SDK, so it downloads here,
        // alongside the session's grant, instead of with every chat.
        const loading = import("@/lib/voice/client").catch((reason) => {
          noteFailure("could not load the voice code")(reason);
          return null;
        });
        setStatus("connecting");
        setError(null);
        setTurnWarning(null);
        // Remembered, to see below whether another level was chosen meanwhile.
        const startLevel = levelRef.current;
        const response = await fetch(apiUrl("/api/voice/session"), {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chatId, projectId, modelConfigId, webSearchEnabled, openuiEnabled, reasoningLevel: startLevel,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
        });
        const body = await response.json();
        if (!response.ok || !body.token) throw apiError(response.status, body, i18n.t("chat.voice.startRequestFailed"));
        grant = body as VoiceSessionGrant;
        if (!active()) return;
        const voice = await loading;
        if (!voice) throw new Error(i18n.t("chat.voice.startFailed"));
        if (!active()) return;
        // Subscribe before opening the microphone: no initial turn can race the
        // canonical message stream. The realtime transcript is audio-only.
        const eventResponse = await fetch(apiUrl("/api/voice/events"), {
          headers: { "X-OvertChat-Voice-Ticket": grant.token }, signal: events.signal,
        });
        if (!active()) return;
        if (!eventResponse.ok || !eventResponse.body) throw new ApiError(i18n.t("chat.voice.historyConnectFailed"), eventResponse.status);
        const reader = eventResponse.body.pipeThrough(new TextDecoderStream()).getReader();
        void (async () => {
          let pending = "";
          try {
            while (active()) {
              const { value, done } = await reader.read();
              if (!active()) break;
              if (done) throw new ApiError(i18n.t("chat.voice.connectionEnded"), 503);
              pending += value;
              let boundary: number;
              while ((boundary = pending.indexOf("\n\n")) !== -1) {
                const frame = pending.slice(0, boundary);
                pending = pending.slice(boundary + 2);
                if (!frame.startsWith("data: ")) continue;
                const event = JSON.parse(frame.slice(6));
                if (event.type === "message") {
                  callbacksRef.current.onMessages([event.message]);
                  if (event.message.role === "user") {
                    // The text tells the client whether this message was typed
                    // or spoken, which matters for the time and the pace of
                    // speaking.
                    client?.setActiveTurn(event.message.id, voice.textOf(event.message));
                    callbacksRef.current.onPersisted();
                  }
                } else if (event.type === "settled") {
                  client?.setActiveTurn(null);
                  await refresh();
                }
                else if (event.type === "error") setTurnWarning(event.message);
              }
            }
          } catch (reason) {
            if (!events.signal.aborted && active()) {
              noteFailure("event stream ended")(reason);
              setError(friendlyError(reason));
              await close();
              await release("it failed").catch(noteFailure("could not end the call"));
              await refresh().catch(noteFailure("could not load the chat after the call"));
            }
          } finally { reader.releaseLock(); }
        })();
        client = new voice.OvertChatVoiceClient(grant, {
          onStatus: (next) => active() && setStatus(next),
          onInputLevel: (level) => active() && setInputLevel(level),
          onOutputLevel: (level) => active() && setOutputLevel(level),
          onError: (nextError) => {
            if (active()) {
              noteFailure("the call broke off")(nextError);
              setError(friendlyError(nextError));
            }
            void release("it failed").catch(noteFailure("could not end the call"));
          },
          onWarning: (message) => active() && setTurnWarning(message),
          // Also after the call has ended, when its last seconds are saved.
          onSpeakingSaved: () => callbacksRef.current.onSpeakingSaved(),
        });
        clientRef.current = client;
        // It may have been changed while the call was being set up.
        if (levelRef.current !== startLevel) sendLevel(client, levelRef.current);
        await client.connect();
        if (active()) note("voice", "call connected", { sessionId: grant.sessionId });
      } catch (reason) {
        if (active()) noteFailure("call could not start")(reason);
        await close();
        await release(active() ? "it failed" : "the page was left").catch(noteFailure("could not end the call"));
        events.abort();
        if (active()) setError(friendlyError(reason));
      } finally {
        if (!active()) {
          await close();
          await release(mounted ? "ended by hand" : "the page was left").catch(noteFailure("could not end the call"));
        }
      }
    }
    const starting = start();
    return () => {
      mounted = false;
      events.abort();
      void close();
      // The POST cannot just be aborted: the server may already have granted
      // the lease. Await its response and release it before the next setup.
      cleanupRef.current = starting.then(async () => {
        await close();
        await release("the page was left");
      }).catch(noteFailure("could not end the call"));
    };
  }, [chatId, modelConfigId, projectId, webSearchEnabled, openuiEnabled, sendLevel]);

  const connected = status !== "connecting" && status !== "closed" && !error;
  const label = t(VOICE_STATUS_KEYS[status] ?? "chat.voice.status.listening");

  return (
    <div className="mb-3 overflow-hidden rounded-3xl border bg-background/95 shadow-sm">
      {submissions.map(item => (
        <div key={item.id} className="border-b px-4 py-2 text-sm" role="status">
          <p className="whitespace-pre-wrap">{item.text}</p>
          <p className="text-xs text-muted-foreground">
            {item.failed ? t("chat.voice.notConfirmedSent") : t("common.states.sending")}
          </p>
        </div>
      ))}
      <div className="flex min-h-28 items-center gap-3 px-3 py-2.5 sm:px-4">
        <VoiceOrb
          status={status}
          inputLevel={inputLevel}
          outputLevel={outputLevel}
          muted={muted}
          error={Boolean(error)}
        />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{error ?? label}</p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {error
              ? t("chat.voice.endAndRetry")
              : muted
                ? t("chat.voice.subtitleMuted", { model: modelLabel })
                : t("chat.voice.subtitleActive", { model: modelLabel })}
          </p>
          {turnWarning && (
            <ErrorNotice className="mt-1" message={turnWarning} onDismiss={() => setTurnWarning(null)} />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            disabled={!connected}
            onClick={() => {
              const next = !muted;
              setMuted(next);
              clientRef.current?.setMuted(next);
            }}
            aria-label={
              muted
                ? t("chat.voice.unmuteMicrophone")
                : t("chat.voice.muteMicrophone")
            }
          >
            {muted ? <MicOff /> : <Mic />}
          </Button>
          {connected && (status === "assistant-speaking" || status === "thinking") && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="rounded-full"
              onClick={() => clientRef.current?.interrupt()}
              aria-label={t("chat.voice.stopAssistant")}
            >
              <Square className="size-3 fill-current" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
});

function VoiceOrb({
  status,
  inputLevel,
  outputLevel,
  muted,
  error,
}: {
  status: VoiceClientStatus;
  inputLevel: number;
  outputLevel: number;
  muted: boolean;
  error: boolean;
}) {
  const measuredLevel =
    status === "assistant-speaking"
      ? outputLevel
      : muted
        ? 0
        : Math.min(1, inputLevel * 7);
  const level = Math.max(
    measuredLevel,
    status === "user-speaking" || status === "assistant-speaking" ? 0.06 : 0,
  );
  const color = error
    ? "var(--destructive)"
    : status === "thinking"
      ? "var(--context-warning)"
      : "var(--primary)";
  const style = {
    "--voice-level": level.toFixed(3),
    "--voice-color": color,
  } as CSSProperties;
  const bars = [0.48, 0.76, 1, 0.82, 0.58, 0.88, 0.52];

  return (
    <div
      className={cn("voice-orb", "voice-orb--composer")}
      data-status={error ? "error" : status}
      data-muted={muted || undefined}
      style={style}
      aria-hidden="true"
    >
      <span className="voice-orb__ambient" />
      <span className="voice-orb__arc" />
      <span className="voice-orb__ring voice-orb__ring--outer" />
      <span className="voice-orb__ring voice-orb__ring--inner" />
      <span className="voice-orb__satellite" />
      <span className="voice-orb__core">
        <span className="voice-orb__surface" />
        <span className="voice-orb__spectrum">
          {bars.map((weight, index) => (
            <span
              key={index}
              style={{
                height: `${3 + Math.max(0.08, level) * weight * 18}px`,
                animationDelay: `${index * 70}ms`,
              }}
            />
          ))}
        </span>
      </span>
    </div>
  );
}
