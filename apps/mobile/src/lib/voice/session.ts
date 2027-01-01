/**
 * One voice call on the phone, from the button to the end, across as many
 * connections as it takes.
 *
 * A call and a connection are different things here. The call has a chat, a
 * microphone and a state for the screen, and it lasts until somebody ends it. A
 * connection (a `Line`) can be lost at any time, and is then replaced by a new
 * one while the microphone stays on. Lost connections are told by sound,
 * because the call also goes on with the screen off.
 *
 * This module knows nothing about screens or about Android. It gets the
 * network, the sound and the voice client from outside, which is also how the
 * tests replace them.
 */

import { CALL_SIGNAL_MS, CallAudio, OvertChatVoiceClient, textOf, type VoiceClientCallbacks, type VoiceClientStatus } from "@overtchat/voice-client";
import type { ChatReasoningLevel, VoiceSessionGrant } from "@overtchat/shared";
import type { UIMessage } from "ai";
import { note, noteError, wantsFullErrors, type NoteDetails } from "@overtchat/shared/diagnostics";
import { i18n } from "@overtchat/shared/i18n";
import { VoiceAudioError, VoiceCallError } from "./errors";
import { noteErrorKind } from "@/lib/noteFailures";

/**
 * What the screen shows of a call.
 *
 * `status` adds four values to those of a connection: "idle" (no call),
 * "ending" (waiting for the server), "reconnecting" (trying by itself) and
 * "disconnected" (gave up; only the person can ask for another try). `error`
 * ends a call or explains its end, `warning` doesn't. The levels go from 0 to
 * 1. `pendingText` is a typed message that is still on its way.
 * `cleanupPending` says that the end is still running.
 */
export type VoiceState = {
  status: VoiceClientStatus | "idle" | "ending" | "reconnecting" | "disconnected";
  muted: boolean;
  error: string | null;
  warning: string | null;
  inputLevel: number;
  outputLevel: number;
  pendingText: string | null;
  cleanupPending: boolean;
};
export type VoiceOptions = {
  chatId: string;
  projectId: string | null;
  modelConfigId: string;
  webSearchEnabled: boolean;
  openuiEnabled?: boolean;
  /** How much the model thinks before it answers. */
  reasoningLevel: ChatReasoningLevel;
  timeZone: string;
};
/** What the sound itself reports, whichever connection it is used by. */
type AudioCallbacks = Pick<VoiceClientCallbacks, "onStatus" | "onInputLevel" | "onOutputLevel" | "onError" | "onWarning">;
type VoiceAudio = ReturnType<CallAudio["forConnection"]>;
/**
 * Why a call ended, for the log. The words are read by people. They also decide
 * whether the end was expected, see `UNEXPECTED_ENDS`.
 */
export type CallEndReason =
  | "pressed End in the chat"
  | "pressed End in the notification"
  | "the app was swiped away"
  | "Android stopped the call service"
  | "asked to end from outside the app"
  | "the screen lost focus"
  | "something covered the chat too long"
  | "the chat closed"
  | "another chat was opened"
  | "another call took its place"
  | "no screen took the call over"
  | "left the app without a background call"
  | "changed the model"
  | "signed out"
  | "the server changed"
  | "the call was over"
  | "failed";

/** Nobody chose these, so the person hears that the call is over, and reads it later. */
const UNEXPECTED_ENDS = new Set<CallEndReason>([
  "failed",
  "Android stopped the call service",
  "asked to end from outside the app",
  "something covered the chat too long",
  "no screen took the call over",
]);

type Client = Pick<OvertChatVoiceClient, "connect" | "close" | "setMuted" | "sendMessage" | "setActiveTurn" | "interrupt" | "setReasoningLevel">;
/**
 * What a call needs from outside.
 *
 * `request` reaches the server the call began with. `createAudio` makes the
 * sound for the whole call, and `createClient` one connection that uses it.
 * `onMessage` brings a single new message, `onRefresh` the whole chat, and
 * `onPersisted` says that the server has saved something, so lists of chats are
 * out of date.
 */
export type VoiceDependencies = {
  request: (path: string, init?: RequestInit) => Promise<Response>;
  createAudio: (callbacks: AudioCallbacks) => Pick<CallAudio, "forConnection" | "signal" | "close">;
  createClient: (grant: VoiceSessionGrant, callbacks: VoiceClientCallbacks, audio: VoiceAudio) => Client;
  onMessage: (message: UIMessage) => void;
  onRefresh: (messages: UIMessage[]) => void;
  onPersisted: () => void;
  /**
   * What the phone is doing that can end or silence a call, such as saving
   * battery. It goes into the notes about the call. It must not throw.
   */
  describePhone?: () => NoteDetails;
};
const initial: VoiceState = { status: "idle", muted: false, error: null, warning: null, inputLevel: 0, outputLevel: 0, pendingText: null, cleanupPending: false };

/**
 * The pause before each try to reconnect, the first one included. The last one
 * repeats.
 */
const RECONNECT_WAITS_MS = [500, 1_000, 2_000, 3_000, 5_000];

/**
 * How long a call tries to reconnect by itself. After this, the person has to
 * ask for another try, since the microphone should not stay on for nobody.
 */
const GIVE_UP_AFTER_MS = 5 * 60_000;

/**
 * How long a new connection has to last before the call counts it as good. One
 * that drops sooner counts as another failed try, so a network that comes and
 * goes still reaches the longer pauses and the end of the five minutes.
 */
const STEADY_AFTER_MS = 10_000;

/**
 * How long the voice client may take to connect, once there are a ticket and an
 * event stream. While reconnecting, `RECONNECT_TIMEOUT_MS` ends the whole try
 * sooner.
 */
const CONNECT_TIMEOUT_MS = 30_000;

/**
 * How long one try to reconnect may take. Shorter than for the first
 * connection: a try that began without a network can hang long after it is
 * back.
 */
const RECONNECT_TIMEOUT_MS = 10_000;

/** Somebody who keeps talking to a dropped call hears it again this often. */
const REMIND_EVERY_MS = 20_000;

/**
 * How long an event stream may be silent, on servers that don't say how often
 * it speaks. After that, the connection counts as lost.
 */
const DEFAULT_SILENCE_MS = 45_000;
/**
 * On servers that do say it, the stream counts as lost after this many of its
 * regular signs of life are missing. One can be late on a bad network.
 */
const MISSED_HEARTBEATS = 3;

/**
 * One connection of a call. After a drop, the same call goes on with a new one.
 *
 * `events` stops its event stream and its requests, `connected` is true once
 * speaking works, and `lost` is true from the moment it is given up. A line
 * never comes back from that, so anything that arrives late from an old line
 * can be told apart and ignored.
 */
type Line = {
  events: AbortController;
  client: Client | null;
  connected: boolean;
  lost: boolean;
};

/**
 * How often a running call says in the log that it is still there. An app that
 * Android kills can't say goodbye, so the last of these notes tells to the
 * minute until when the call worked, and in which state the phone was.
 */
const PULSE_EVERY_MS = 60_000;

/** How long ending a call waits for the server's answer. */
const RELEASE_TIMEOUT_MS = 4_000;

/**
 * After a call ended without a network, the server is told again after these
 * waits, about sixteen minutes in all.
 */
const RELEASE_AGAIN_AFTER_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 240_000, 480_000];

/**
 * The network is gone: there was no answer at all, not even a refusal. Ending a
 * call then finishes without the server, while a refusal is shown to the
 * person.
 */
class NoAnswerError extends VoiceCallError {}

/**
 * The server says no, so asking again would not help. It ends the tries to
 * reconnect; its message is written for the person.
 */
class VoiceRefusedError extends Error {}

/**
 * Notes a failure that may come from a request to the server.
 *
 * What the app says in its own words is kept, as it tells the causes apart. Of
 * any other error only the kind remains, because on Android its message names
 * the server and both addresses. That also goes for the reason behind one of
 * our own errors. Whole messages are kept if the administrator wants them.
 *
 * @param what - what failed, in fixed words.
 * @param error - whatever was caught.
 * @param details - more facts for the note.
 */
function noteFailed(what: string, error: unknown, details?: NoteDetails): void {
  const own = error instanceof VoiceCallError || error instanceof VoiceAudioError;
  if (!own || wantsFullErrors()) {
    noteErrorKind("voice", what, error, details);
    return;
  }
  const { message, name, stack, cause } = error;
  noteError("voice", what, Object.assign(new Error(message), { name, stack }),
    { ...details, ...(cause instanceof Error ? { cause: cause.name } : {}) });
}

/**
 * One explicit foreground call at a time. Closing also fences late grants,
 * audio, and history reads.
 *
 * It can be used for one call after the other, until `dispose`. Three things
 * keep old work from touching a newer state, since every request can answer
 * late: `stopped` says that the call is over, `round` changes with every start,
 * loss, retry and end, and each connection has its own `Line`. What waited for
 * an answer checks one of them before it changes anything.
 *
 * On the way out, the connection and the microphone are closed before anything
 * that waits for the network. After an end that nobody asked for, the sound
 * stays open just long enough for the signal.
 */
export class MobileVoiceSession {
  private state: VoiceState = initial;
  private listeners = new Set<() => void>();
  /**
   * The server's permission for the current connection: its ticket, and the id
   * of the session.
   */
  private grant: VoiceSessionGrant | null = null;
  private line: Line | null = null;
  /** The sound of the whole call. It stays open while connections change. */
  private audio: ReturnType<VoiceDependencies["createAudio"]> | null = null;
  /** What the call was started with, for the next connection. */
  private options: VoiceOptions | null = null;
  /** The server may still hold this session, until it hears that it is over. */
  private heldSessionId: string | null = null;
  /**
   * Changes with every start, loss, retry and end, and when the call gives up,
   * which stops older reconnect loops.
   */
  private round = 0;
  /**
   * How many tries to reconnect there were since the last steady connection. It
   * picks the next pause.
   */
  private tries = 0;
  /** When to stop trying, or null while no connection is missing. */
  private giveUpAt: number | null = null;
  /** Runs `forgetTries` once a new connection has lasted. */
  private steadyTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Whether anything was said in this call. Only then does the server have a
   * new chat.
   */
  private spoken = false;
  /**
   * The first server session of the call. A reconnect gets a new session, so
   * this is the one name that the phone, the app server and the voice server
   * all use for the whole call. Null until the first session is granted.
   */
  private callId: string | null = null;
  /** When `start` was called, in milliseconds since 1970. */
  private startedAt = 0;
  /** When the microphone last brought more than digital silence. */
  private heardAt: number | null = null;
  /** When the phone last played something that could be heard. */
  private playedAt: number | null = null;
  /** The timer of the regular sign of life, while there is one. */
  private pulse: ReturnType<typeof setInterval> | undefined;
  /**
   * Why the call ended, or null while it hasn't. It is sent to the server, which
   * otherwise can't tell a failed call from an ended one.
   */
  private endReason: CallEndReason | null = null;
  /**
   * Whether this call was ever connected. An end before that plays no signal,
   * since the person is looking at the button.
   */
  private everConnected = false;
  /**
   * Counts the messages that came in, so that `refresh` can tell whether its
   * answer is older than one of them.
   */
  private messagesSeen = 0;
  /** Ends the wait for the last signal. */
  private audioTimer: ReturnType<typeof setTimeout> | undefined;
  /** Stops waiting for the last signal to be heard. */
  private cutSignal: (() => void) | null = null;
  /** The phone has one sound engine, so the next call waits for this. */
  private audioClosed: Promise<void> = Promise.resolve();
  /** Repeats the signal for a lost connection. */
  private reminder: ReturnType<typeof setInterval> | undefined;
  private starting: Promise<void> = Promise.resolve();
  private ending: Promise<void> | null = null;
  private stopped = true;
  private disposed = false;
  private pendingSend = false;
  private heartbeat: ReturnType<typeof setTimeout> | undefined;
  private releasePromise: Promise<void> | null = null;
  private hasEndingError = false;
  constructor(private readonly deps: VoiceDependencies) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private patch(change: Partial<VoiceState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
  private active = () => !this.stopped && !this.disposed;

  /**
   * What every important note about the call holds, so that a call that ended
   * by itself can be explained from its last notes alone.
   *
   * The ids match the notes of both servers. The seconds since the last sound
   * in each direction tell a call that went quiet from one that was cut off:
   * they are missing when there never was any, and the microphone's go up while
   * it is muted. The phone's own state comes last.
   *
   * @returns Numbers, ids and states only, never something that was said.
   */
  private describeCall(): NoteDetails {
    const now = Date.now();
    const secondsSince = (time: number | null) => time === null ? undefined : Math.round((now - time) / 1_000);
    return {
      callId: this.callId, sessionId: this.grant?.sessionId, callSeconds: secondsSince(this.startedAt),
      secondsSinceMicrophone: secondsSince(this.heardAt), secondsSinceSpeaker: secondsSince(this.playedAt),
      muted: this.state.muted, ...this.deps.describePhone?.(),
    };
  }

  /**
   * Starts the regular sign of life, unless it runs already: a note every
   * `PULSE_EVERY_MS`, with the state of the call. It goes on while the call
   * reconnects, and stops when the call gives up or ends.
   *
   * `lateSeconds` is how much later than planned a note comes. Android can
   * freeze an app with its screen off, and JavaScript then notices nothing but
   * this gap once it goes on.
   */
  private startPulse(): void {
    if (this.pulse) return;
    let last = Date.now();
    this.pulse = setInterval(() => {
      const late = Math.round((Date.now() - last - PULSE_EVERY_MS) / 1_000);
      last = Date.now();
      note("voice", "the call goes on", { status: this.state.status, lateSeconds: Math.max(0, late), ...this.describeCall() });
    }, PULSE_EVERY_MS);
  }

  /** Ends the regular sign of life. Without one, it does nothing. */
  private stopPulse(): void {
    clearInterval(this.pulse);
    this.pulse = undefined;
  }

  /**
   * Starts a call. Does nothing if one is running or ending, or after
   * `dispose`.
   *
   * What a call before this one left behind is cleared, including a last signal
   * that may still be playing. Only the id of a session that the server may
   * still hold is kept, because this call replaces that session. If the call
   * cannot start, it ends itself and the error stays in the state. The phone's
   * own problems and a chat that is in use elsewhere (409) are named to the
   * person; any other error gets a general text, because its message is
   * technical.
   *
   * @param options - the chat, the model and its settings.
   * @returns when the call is connected, has failed, or was ended meanwhile. It
   *   never fails itself; the state says what happened.
   */
  start(options: VoiceOptions): Promise<void> {
    if (this.disposed || this.state.status !== "idle" || this.ending) return Promise.resolve();
    // The last call may still be playing the signal that it is over.
    void this.closeAudio().catch(error => noteError("voice", "could not close the sound", error));
    this.stopped = false;
    this.options = options;
    this.spoken = false;
    this.everConnected = false;
    this.callId = null;
    this.startedAt = Date.now();
    this.heardAt = null;
    this.playedAt = null;
    this.endReason = null;
    this.forgetTries();
    this.round++;
    this.hasEndingError = false;
    this.patch({ ...initial, status: "connecting" });
    note("voice", "call starts");
    this.starting = this.connect(options).then(() => {
      if (this.line?.connected) note("voice", "call connected", this.describeCall());
    }).catch(async (error) => {
      noteFailed("call could not start", error, this.describeCall());
      if (!this.active()) return;
      if (!this.state.error) {
        this.patch({ error: error instanceof VoiceAudioError ? error.message : i18n.t("chat.mobile.voice.startFailed") });
      }
      // Do not await end here: it waits for this startup operation to release late grants.
      // Whatever goes wrong while ending has been noted there.
      void this.end("failed").catch(() => {});
    });
    return this.starting;
  }

  /**
   * Makes one connection: gets a ticket, opens the event stream, starts the
   * voice client, and waits until speaking works.
   *
   * The event stream comes before the sound, because it brings the messages,
   * and nothing that is said may be missing from the chat. In detail:
   *
   * 1. Ask for a session. For the log, the phone's time goes along, and the id
   *    of the call if it has one already. The answer, the grant, has the ticket
   *    and is checked for being complete and for this chat.
   * 2. Remember the grant, so that ending the call can release the session. The
   *    first one also names the call. Only a try to reconnect whose line has
   *    been replaced doesn't do that: it gives the session back at once, since
   *    the server would keep the chat locked for it, and returns.
   * 3. Open the event stream with the ticket.
   * 4. Take the sound of the call, or open it for the first connection, and
   *    make a client that uses it. The client gets the mute and a thinking
   *    level that was changed since the start.
   * 5. Read the event stream in the background, and connect the client, for at
   *    most `CONNECT_TIMEOUT_MS`.
   *
   * After 2, 3 and 5 it checks whether the call still goes on and this is still
   * its line. If the call was ended, it closes the stream or the client that it
   * has just opened and returns normally, without a working line. If only the
   * line was lost, it throws.
   *
   * The server allows one session for a chat. If it may still hold an old one,
   * of this call or of the last one, its id is sent along, and the new session
   * takes its place instead of being refused.
   *
   * @param options - as the call was started.
   * @param reconnecting - whether this replaces a lost connection. Then the
   *   request can be stopped, the state stays "reconnecting" until the line
   *   works, and a refusal is only final if asking again can't help (400, 401,
   *   403, 404). A conflict (409) can: it goes away once the server has let go
   *   of the old session and has finished the last answer.
   * @throws VoiceRefusedError as described, and only while reconnecting.
   * @throws VoiceAudioError if the phone's sound is the problem.
   * @throws Error for everything else that kept the line from working.
   */
  private async connect(options: VoiceOptions, reconnecting = false) {
    const line: Line = { events: new AbortController(), client: null, connected: false, lost: false };
    this.line = line;
    /**
     * Whether this line still belongs to a running call. False after an end, a
     * newer line, or a loss, and then nothing it brings may reach the screen.
     */
    const usable = () => this.active() && this.line === line && !line.lost;
    const response = await this.deps.request("/api/voice/session", {
      method: "POST", headers: { "Content-Type": "application/json" },
      // The time lets the server note how far the two clocks are apart. An older server ignores both additions.
      body: JSON.stringify({
        ...options, clientTime: Date.now(),
        ...(this.callId ? { callId: this.callId } : {}),
        ...(this.heldSessionId ? { replacesSessionId: this.heldSessionId } : {}),
      }),
      ...(reconnecting ? { signal: line.events.signal } : {}),
    });
    if (!response.ok) {
      const message = response.status === 409
        ? i18n.t("chat.mobile.voice.conflict")
        : i18n.t("chat.mobile.voice.startFailed");
      if (reconnecting) {
        if ([400, 401, 403, 404].includes(response.status)) throw new VoiceRefusedError(message);
      } else if (this.active()) this.patch({ error: message });
      throw new VoiceCallError("Voice session unavailable");
    }
    const grant = await response.json() as VoiceSessionGrant;
    if (!grant.token || !grant.sessionId || grant.chatId !== options.chatId || grant.endpoint !== "/api/voice/realtime") {
      throw new VoiceCallError("Invalid voice session");
    }
    // A call that ended during a reconnect no longer waits for this answer.
    if (reconnecting && this.line !== line) {
      // The server holds the chat for this answer all the same, so it is given back.
      // A newer session is safe, because this names only the late one.
      void this.askToRelease(grant.sessionId, "its grant came too late").catch(error =>
        noteFailed("could not give back a late session", error, { callId: this.callId, sessionId: grant.sessionId }));
      return;
    }
    this.grant = grant;
    this.heldSessionId = grant.sessionId;
    this.callId ??= grant.sessionId;
    this.releasePromise = null;
    if (line.lost && this.active()) throw new VoiceCallError("Voice connection lost");
    if (!usable()) return;
    const stream = await this.deps.request("/api/voice/events", {
      headers: { "X-OvertChat-Voice-Ticket": grant.token }, signal: line.events.signal,
    });
    if (!usable()) {
      await stream.body?.cancel();
      if (line.lost && this.active()) throw new VoiceCallError("Voice connection lost");
      return;
    }
    if (!stream.ok || !stream.body) throw new VoiceCallError("Voice history unavailable");
    const audio = this.audio ??= this.openAudio();
    const callbacks: VoiceClientCallbacks = {
      onStatus: status => {
        // Until the line works, the call keeps saying that it is reconnecting.
        if (usable() && status !== "closed" && (line.connected || !reconnecting)) this.patch({ status });
      },
      onInputLevel: inputLevel => { if (usable()) this.patch({ inputLevel }); },
      onOutputLevel: outputLevel => { if (usable()) this.patch({ outputLevel }); },
      onWarning: warning => { if (usable()) this.patch({ warning }); },
      onError: error => {
        if (!usable()) return;
        if (error instanceof VoiceAudioError) this.fail(error.message, "the phone's sound");
        else this.lose(line, "the sound connection closed");
      },
    };
    line.client = this.deps.createClient(grant, callbacks, audio.forConnection());
    if (this.state.muted) line.client.setMuted(true);
    // It may have been changed while the call was being set up.
    if (this.options && this.options.reasoningLevel !== options.reasoningLevel)
      void this.setReasoningLevel(this.options.reasoningLevel);
    void this.readEvents(line, grant, stream.body);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        line.client.connect(),
        new Promise<never>((_, reject) => {
          line.events.signal.addEventListener("abort", () => reject(new VoiceCallError("Voice connection lost")), { once: true });
          timeout = setTimeout(() => reject(new VoiceCallError("Voice connection timed out")), CONNECT_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
    if (line.lost && this.active()) throw new VoiceCallError("Voice connection lost");
    if (!usable()) { await line.client.close(); return; }
    line.connected = true;
    this.everConnected = true;
    this.startPulse();
    if (reconnecting) this.patch({ status: "listening" });
  }

  /**
   * Makes the sound for the whole call.
   *
   * What it reports is checked against the call and not against a connection,
   * because it outlives them. The levels are only passed on while a line works:
   * the microphone stays on during a reconnect, but a moving level would look as
   * if somebody were listening. When something was last heard and played is
   * remembered also without a line, for `describeCall`. An error of the sound ends the call, since a new connection
   * would not repair it.
   */
  private openAudio() {
    const audio = this.deps.createAudio({
      onStatus: () => {},
      onInputLevel: inputLevel => {
        if (!current()) return;
        // Noted without a connection too: it shows that the phone still hears.
        if (inputLevel > 0) this.heardAt = Date.now();
        if (this.connected()) this.patch({ inputLevel });
      },
      onOutputLevel: outputLevel => {
        if (!current()) return;
        if (outputLevel > 0) this.playedAt = Date.now();
        if (this.connected()) this.patch({ outputLevel });
      },
      onWarning: warning => { if (current()) this.patch({ warning }); },
      onError: error => {
        if (current()) this.fail(error instanceof VoiceAudioError ? error.message : i18n.t("chat.mobile.voice.disconnected"), "the phone's sound");
      },
    });
    /**
     * Whether the call still uses this sound. Defined after `audio`, which it
     * needs; the callbacks only run later.
     */
    const current = () => this.active() && this.audio === audio;
    return audio;
  }

  /**
   * Stops the repeated signal for a lost connection, because it is back, or
   * because nobody is trying any more. Safe when none is running.
   */
  private stopReminding() {
    clearInterval(this.reminder);
  }

  /**
   * Makes the next loss begin again with the shortest pause and the full five
   * minutes. Called once a new connection has lasted, and at the start, at a
   * retry and at the end of a call.
   */
  private forgetTries() {
    clearTimeout(this.steadyTimer);
    this.tries = 0;
    this.giveUpAt = null;
  }

  /**
   * The connection is gone, but the call is not over.
   *
   * Several places notice the same loss, often one right after the other: the
   * event stream, its missing signs of life, and the voice client. Only the
   * first counts. The line is closed, and if it had been working, the call
   * begins to reconnect.
   *
   * @param line - the connection. An old one is ignored.
   * @param reason - what was noticed, for the log.
   */
  private lose(line: Line, reason: string) {
    if (line !== this.line || line.lost) return;
    note("voice", "connection lost", { reason, wasConnected: line.connected, status: this.state.status, ...this.describeCall() });
    this.closeLine(line);
    // A line that never worked is dealt with by whoever is connecting it.
    if (line.connected && this.active()) void this.reconnect();
  }

  /**
   * Closes one connection for good: marks it as lost, stops its event stream
   * and a try to reconnect that is under way, and closes its client. Errors are
   * only noted, since it is given up anyway. The microphone stays on, see
   * `CallAudio`. Can be called twice, and without a line.
   */
  private closeLine(line: Line | null) {
    if (line) line.lost = true;
    line?.events.abort();
    void line?.client?.close().catch(error => noteError("voice", "could not close a connection", error, { callId: this.callId }));
  }

  /**
   * Tries to get a lost connection back, with growing pauses, for up to five
   * minutes.
   *
   * It first tells the person by sound, and again every 20 seconds: with the
   * screen off, somebody would otherwise go on talking to nobody. Then it
   * waits, tries, and waits longer. The first pause is short, so that a loss of
   * a moment is hardly noticed.
   *
   * When it works, another sound says so, and the chat is loaded again, for
   * what was saved in between. If that fails, it is noted and the call goes on.
   * If the chat then turns out to be gone although
   * something had been said, the call ends with an error. A refusal by the
   * server and a problem with the phone's sound end the tries at once. After
   * five minutes, `giveUp`.
   *
   * Each run has its own number in `round`. An end, a retry or another loss
   * changes that number, so an older run stops at its next step and doesn't try
   * again. The five minutes count from the first loss and go on over a
   * connection that did not last.
   */
  private async reconnect() {
    const round = ++this.round;
    /** Whether this run is still the one that counts. */
    const current = () => this.active() && this.round === round;
    clearTimeout(this.steadyTimer);
    this.giveUpAt ??= Date.now() + GIVE_UP_AFTER_MS;
    this.patch({ status: "reconnecting", error: null, inputLevel: 0, outputLevel: 0 });
    this.stopReminding();
    this.audio?.signal("lost");
    this.reminder = setInterval(() => this.audio?.signal("lost"), REMIND_EVERY_MS);
    while (current()) {
      const wait = RECONNECT_WAITS_MS[Math.min(this.tries++, RECONNECT_WAITS_MS.length - 1)];
      await new Promise(resolve => setTimeout(resolve, wait));
      if (!current()) return;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        // Not every step of a try can be stopped, so the wait for it ends here in any case.
        await Promise.race([
          this.connect(this.options!, true),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => {
              this.closeLine(this.line);
              reject(new VoiceCallError("Voice connection timed out"));
            }, RECONNECT_TIMEOUT_MS);
          }),
        ]).finally(() => clearTimeout(timeout));
        if (!current()) return;
        this.stopReminding();
        this.audio?.signal("back");
        note("voice", "reconnected", { tries: this.tries, ...this.describeCall() });
        this.steadyTimer = setTimeout(() => this.forgetTries(), STEADY_AFTER_MS);
        // Fetch what was said and saved while the connection was gone.
        const exists = await this.refresh(true).catch(error => {
          noteFailed("could not load what was said meanwhile", error, { callId: this.callId });
          return true;
        });
        if (current() && !exists && this.spoken) this.fail(i18n.t("chat.mobile.voice.lostConnection"), "the server no longer has the chat");
        return;
      } catch (error) {
        if (!current()) return;
        noteFailed("could not reconnect", error, { tries: this.tries, callId: this.callId });
        this.closeLine(this.line);
        if (error instanceof VoiceRefusedError) return this.fail(error.message, "the server refused to go on");
        if (error instanceof VoiceAudioError) return this.fail(error.message, "the phone's sound");
      }
      if (Date.now() >= this.giveUpAt!) return this.giveUp();
    }
  }

  /**
   * Stops trying, and lets go of the microphone until the person asks for more.
   * It is closed as soon as the signal has played.
   *
   * The state becomes "disconnected", in which the screen shows a Retry button.
   * The call is not over: its chat, its mute and its settings stay for `retry`.
   * A signal says that nobody is trying any more.
   */
  private giveUp() {
    this.round++;
    this.line = null;
    this.stopReminding();
    this.stopPulse();
    note("voice", "gave up reconnecting", { tries: this.tries, ...this.describeCall() });
    void this.closeAudioAfterSignal().catch(error => noteError("voice", "could not close the sound", error));
    this.patch({ status: "disconnected", warning: null });
  }

  /**
   * Closes the sound of the call at once, and with it the microphone.
   *
   * A last signal that is still being waited for is cut off. The sound is
   * forgotten before it is closed, so nothing can use it meanwhile, and a
   * second call of this has nothing to do.
   *
   * @throws whatever closing the platform's sound throws.
   */
  private async closeAudio(): Promise<void> {
    clearTimeout(this.audioTimer);
    this.cutSignal?.();
    this.cutSignal = null;
    const { audio } = this;
    this.audio = null;
    await audio?.close();
  }

  /**
   * Plays the signal for the end, and switches the microphone off once it has
   * been heard.
   *
   * The signal needs the sound engine, and closing that would cut it off. So
   * this waits for `CALL_SIGNAL_MS`, or until `closeAudio` is called by
   * somebody who can't wait, such as a new call. If the signal fails, the sound
   * is closed at once. What the microphone hears meanwhile goes nowhere,
   * because the caller has closed the line.
   */
  private async closeAudioAfterSignal(): Promise<void> {
    const { audio } = this;
    if (!audio) return;
    try {
      audio.signal("over");
      await new Promise<void>(resolve => {
        this.cutSignal = resolve;
        this.audioTimer = setTimeout(resolve, CALL_SIGNAL_MS);
      });
    } catch (error) {
      // The sound may be what failed. The microphone has to go off all the same.
      noteError("voice", "could not play the signal", error);
    }
    if (this.audio === audio) await this.closeAudio();
  }

  /**
   * Tries again after the call gave up. Does nothing in any other state.
   *
   * It gets a fresh five minutes. The sound of before is closed, so no signal
   * says that the connection is lost; the next try that gets that far opens a
   * new one.
   */
  retry = () => {
    if (!this.active() || this.state.status !== "disconnected") return;
    note("voice", "retry pressed");
    this.forgetTries();
    // It may still be on, if the person is quicker than the signal.
    void this.closeAudio().catch(error => noteError("voice", "could not close the sound", error));
    void this.reconnect();
  };

  /**
   * Ends the call because of an error that nothing can repair, notes the cause,
   * and keeps the text for the person. Ignored if the call is already over.
   *
   * @param message - what the person reads, in their language.
   * @param cause - the same for the log, always in English, so that one kind of
   *   failure is found whatever language the phone speaks.
   */
  private fail(message: string, cause: "the phone's sound" | "the server refused to go on" | "the server no longer has the chat") {
    if (!this.active()) return;
    note("voice", "call failed", { cause, message, callId: this.callId });
    this.hasEndingError = false;
    this.patch({ error: message });
    void this.end("failed").catch(() => { /* Noted there, and shown to the person. */ });
  }
  /**
   * Reads what the server says about this call until the line is gone.
   *
   * The stream is made of text events with a blank line between them. A
   * "message" is what the person said, as the server has saved it; it goes to
   * the screen and tells the client what is being answered now. "settled" says
   * that the answer is complete and saved. The stream doesn't bring its text,
   * so the chat is loaded again. "error" is only a warning, and the call goes
   * on. Lines that don't begin with "data: " are the signs of life.
   *
   * A connection that dies without a word looks just like one where nobody
   * talks. The server therefore sends a sign of life at regular intervals, and
   * if three of them are missing, the line is given up. Handling an event
   * doesn't count as silence, so the watch only runs while waiting for more.
   *
   * It never throws. An error, the end of the stream, and an event of over 2
   * million characters, which can only be a fault, all count as a lost line. If
   * the line was closed on purpose, nothing is reported.
   *
   * @param line - the connection it belongs to.
   * @param grant - says how often the server gives a sign of life, if it is new
   *   enough.
   * @param body - the open stream. It is closed at the end.
   */
  private async readEvents(line: Line, grant: VoiceSessionGrant, body: ReadableStream<Uint8Array>) {
    const signal = line.events.signal;
    const silence = grant.heartbeatMs ? grant.heartbeatMs * MISSED_HEARTBEATS : DEFAULT_SILENCE_MS;
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let heartbeat: ReturnType<typeof setTimeout> | undefined;
    try {
      while (this.active() && !signal.aborted) {
        clearTimeout(heartbeat);
        heartbeat = setTimeout(() => {
          if (!signal.aborted) this.lose(line, "the server went silent");
        }, silence);
        this.heartbeat = heartbeat;
        const { value, done } = await reader.read();
        // Handling what came in is not silence.
        clearTimeout(heartbeat);
        if (!this.active() || signal.aborted) break;
        if (done) throw new VoiceCallError("Voice stream ended");
        pending += decoder.decode(value, { stream: true });
        if (pending.length > 2_000_000) throw new VoiceCallError("Voice event too large");
        let boundary: number;
        while (this.active() && !signal.aborted && (boundary = pending.indexOf("\n\n")) !== -1) {
          const frame = pending.slice(0, boundary);
          pending = pending.slice(boundary + 2);
          if (!frame.startsWith("data: ")) continue;
          const event = JSON.parse(frame.slice(6));
          if (event.type === "message") {
            this.spoken = true;
            this.messagesSeen++;
            this.deps.onMessage(event.message);
            if (event.message.role === "user") {
              line.client?.setActiveTurn(event.message.id, textOf(event.message));
              this.deps.onPersisted();
            }
          } else if (event.type === "settled") {
            line.client?.setActiveTurn(null);
            // The call goes on meanwhile, with or without it.
            void this.refresh(true).catch(error => {
              if (this.active()) noteFailed("could not load the finished reply", error);
            });
          } else if (event.type === "error") {
            this.patch({ warning: i18n.t("chat.mobile.voice.responseFailed") });
          }
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        noteFailed("event stream ended", error);
        this.lose(line, "the event stream ended");
      }
    } finally {
      clearTimeout(heartbeat);
      if (this.heartbeat === heartbeat) this.heartbeat = undefined;
      // The stream is given up here, and it may already have failed.
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  /**
   * Whether something was said in this call. If so, the server has the chat,
   * even if it was a new one.
   */
  get hasSpoken(): boolean {
    return this.spoken;
  }

  /**
   * For a screen that takes the call over: brings what was said while there was
   * none, by loading the chat again. Does nothing if nothing was said or the
   * call is over. A failure is only noted, since the chat is loaded again after
   * the next answer.
   */
  async catchUp(): Promise<void> {
    if (!this.spoken || !this.active()) return;
    await this.refresh(true).catch(error => noteFailed("could not load what was said meanwhile", error));
  }

  /**
   * Loads the whole chat and hands it to the screen.
   *
   * During a call, the answer is dropped if a message came in while it was on
   * its way, because it would erase that message from the screen until the next
   * load. It is also dropped if the call has a new connection or its owner is
   * gone.
   *
   * @param activeOnly - true during a call. False for the last load after its
   *   end, when no newer message can be lost.
   * @returns whether the chat exists, also if its content was dropped. True as
   *   well without a session, when nothing is asked. A new chat in which
   *   nothing was said doesn't exist.
   * @throws Error if the server can't be reached or refuses with anything but
   *   404.
   */
  private async refresh(activeOnly = false): Promise<boolean> {
    if (!this.grant) return true;
    const grant = this.grant;
    const seen = this.messagesSeen;
    const response = await this.deps.request(`/api/chat/${encodeURIComponent(this.grant.chatId)}/messages?openui=1&tracksSeen=1`);
    if (response.status === 404) return false;
    if (!response.ok) throw new VoiceCallError("Could not refresh conversation");
    const body = await response.json();
    // It must not erase a message that came in since; the next one brings that too.
    const isOld = activeOnly && seen !== this.messagesSeen;
    if (!isOld && !this.disposed && this.grant === grant && (!activeOnly || this.active())) {
      this.deps.onRefresh(body.messages);
      this.deps.onPersisted();
    }
    return true;
  }
  /**
   * Tells the server that this session is over, so that it lets go of the chat.
   *
   * Asked twice, it sends one request and gives both the same answer. After a
   * failure the next one tries again. Without a session, there is nothing to
   * do.
   *
   * @throws NoAnswerError without an answer.
   * @throws Error if the server refuses.
   */
  private release(): Promise<void> {
    if (!this.grant) return Promise.resolve();
    const { sessionId } = this.grant;
    return this.releasePromise ??= this.askToRelease(sessionId).then(response => {
      if (!response.ok) throw new VoiceCallError("Could not end voice");
      if (this.heldSessionId === sessionId) this.heldSessionId = null;
    }).catch(error => { this.releasePromise = null; throw error; });
  }

  /**
   * Sends one request to end a session, and waits at most four seconds.
   *
   * The time is limited twice: the request is stopped, and the wait ends by
   * itself, because without a network a stopped request may not come back
   * either.
   *
   * @param sessionId - the session, which need not be the current one.
   * @param reason - why the call ends, for the server's log. Without one, the
   *   reason of the call's own end is sent, or null if it hasn't ended.
   * @returns the server's answer, also if it is a refusal.
   * @throws NoAnswerError if there was none, whatever the reason.
   */
  private async askToRelease(sessionId: string, reason: string | null = this.endReason): Promise<Response> {
    const abort = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.deps.request("/api/voice/session", {
          method: "DELETE", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, reason }), signal: abort.signal,
        }),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            abort.abort();
            reject(new VoiceCallError("Ending voice timed out"));
          }, RELEASE_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      throw new NoAnswerError("No answer about ending voice", { cause: error });
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Tells the server until it answers. Otherwise it could keep the chat locked
   * for a phone that is gone. It names the old session, so a newer call is
   * safe.
   *
   * The first try is at once, then after growing pauses for about sixteen
   * minutes. It stops when the server answers with anything but an error of its
   * own, since a refusal means that it doesn't know the session any more, or
   * when a newer call has taken the session's place. Only giving up after the
   * last try is noted. It never throws.
   */
  private async releaseLater(sessionId: string): Promise<void> {
    for (const wait of [0, ...RELEASE_AGAIN_AFTER_MS]) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      // A newer call has replaced it.
      if (this.grant && this.grant.sessionId !== sessionId) return;
      // Without a network, every try fails. Only giving up is worth a note.
      const response = await this.askToRelease(sessionId).catch(() => null);
      if (response && response.status < 500) return;
    }
    note("voice", "the server never heard that the call ended", { sessionId });
  }

  /**
   * Ends the call.
   *
   * The order matters. Everything that could reconnect is stopped. Then the
   * line closes, so that nothing of the microphone is sent from then on, and
   * the microphone itself, both without waiting for the network. After an end
   * that nobody chose, the sound stays open for up to `CALL_SIGNAL_MS`, for the
   * signal, if the call had been working at all.
   *
   * Without a connection, that is already the end: nobody could be told, so the
   * server is told later. Otherwise the state is "ending" while the server lets
   * go of the session, a last answer is saved (asked every 150 milliseconds,
   * for up to 15 seconds), and the chat is loaded for the last time. If the
   * network goes away during that, it ends like a call without a connection.
   *
   * If the server refuses, or still writes the last answer after 15 seconds,
   * the state stays "ending" with an error, and ending can be tried again. When
   * that works, the error is cleared. If the server doesn't answer the release
   * within four seconds, the call ends as without a network.
   *
   * @param reason - for the log here and on the server, and to know whether the
   *   person expects this.
   * @returns when the call is over and the sound is closed. A second call while
   *   one is running gets the same promise.
   * @throws Error if the server could not end the call properly.
   */
  end = (reason: CallEndReason): Promise<void> => {
    if (this.ending) return this.ending;
    if (this.state.status === "idle") return this.audioClosed;
    const offline = this.state.status === "reconnecting" || this.state.status === "disconnected";
    const line = this.line;
    note("voice", "call ends", { reason, status: this.state.status, ...this.describeCall() });
    this.endReason = reason;
    this.stopPulse();
    this.stopReminding();
    this.stopped = true;
    this.round++;
    this.forgetTries();
    clearTimeout(this.heartbeat);
    line?.events.abort();
    const unexpected = UNEXPECTED_ENDS.has(reason);
    if (unexpected && !this.state.error) this.patch({ error: i18n.t("chat.mobile.voice.disconnected") });
    // Close native devices without awaiting network or pending startup. The line
    // goes first: from then on nothing of the microphone is sent.
    const lineClosed = line?.client?.close();
    const audioClosed = unexpected && this.everConnected ? this.closeAudioAfterSignal() : this.closeAudio();
    // Otherwise the steps below wait for the sound too, and note its error.
    this.audioClosed = audioClosed.catch(error => {
      if (offline) noteError("voice", "could not close the sound", error, { callId: this.callId });
    });
    if (offline) return this.endOffline(lineClosed);
    this.patch({ status: "ending", muted: false, inputLevel: 0, outputLevel: 0, pendingText: null, cleanupPending: true });
    this.ending = (async () => {
      await lineClosed;
      await this.starting;
      await this.line?.client?.close();
      await this.release();
      if (this.grant) {
        const deadline = Date.now() + 15_000;
        while (true) {
          const response = await this.deps.request(`/api/chat/${encodeURIComponent(this.grant.chatId)}/stream/status`)
            .catch(error => { throw new NoAnswerError("No answer about the reply", { cause: error }); });
          if (response.status === 404) break;
          if (!response.ok) throw new VoiceCallError("Could not settle voice");
          if (!(await response.json()).active) break;
          if (Date.now() >= deadline) throw new VoiceCallError("Voice is still stopping");
          await new Promise(resolve => setTimeout(resolve, 150));
        }
        // The call is over for the server too, so nothing depends on this any more.
        await this.refresh().catch(error => noteFailed("could not load the chat after the call", error));
      }
      await audioClosed;
      this.line = null;
      this.grant = null;
      const clearEndingError = this.hasEndingError;
      this.hasEndingError = false;
      this.patch({ status: "idle", error: clearEndingError ? null : this.state.error, warning: null, pendingText: null });
    })().catch(async error => {
      noteFailed("could not end the call", error, { callId: this.callId, sessionId: this.heldSessionId });
      await this.audioClosed;
      if (error instanceof NoAnswerError) return this.finishOffline();
      this.hasEndingError = true;
      this.patch({ error: i18n.t("chat.mobile.voice.endingError") });
      throw error;
    }).finally(() => {
      this.ending = null;
      this.patch({ cleanupPending: false });
    });
    return this.ending;
  };
  /**
   * Ends a call that has no connection. Nobody can be told that the call is
   * over, so ending it may not wait for that. The server notices by itself, and
   * a next call replaces this one.
   *
   * @param lineClosed - the closing of the last line. Its errors are only
   *   noted.
   * @returns when the sound is closed.
   */
  private endOffline(lineClosed: Promise<void> | undefined): Promise<void> {
    void lineClosed?.catch(error => noteError("voice", "could not close a connection", error, { callId: this.callId }));
    this.finishOffline();
    return this.audioClosed;
  }

  /**
   * Puts the call back to "idle" without the server's answer, keeps the error
   * for the person, and goes on telling the server in the background.
   *
   * `heldSessionId` stays, so that the next call can replace what is left of
   * this one.
   */
  private finishOffline(): void {
    const sessionId = this.heldSessionId;
    this.line = null;
    this.grant = null;
    this.releasePromise = null;
    this.hasEndingError = false;
    this.patch({ ...initial, error: this.state.error });
    if (sessionId) void this.releaseLater(sessionId);
  }
  /** Whether speaking and typing work right now. */
  private connected = () => this.active() && Boolean(this.line?.connected && !this.line.lost);
  /**
   * Mutes or unmutes the call. Does nothing while it has no working connection,
   * so the choice of before stays, and a new connection gets it too.
   */
  toggleMute = () => {
    if (!this.connected()) return;
    const muted = !this.state.muted;
    this.line?.client?.setMuted(muted);
    this.patch({ muted });
  };
  /**
   * Silences the answer that is being spoken and stops it on the server. Does
   * nothing while the call has no working connection.
   */
  interrupt = () => { if (this.connected()) this.line?.client?.interrupt(); };
  /**
   * Sends a typed message into the call, one at a time.
   *
   * The text is in the state while it is on its way, so that the screen can
   * show it. Without a connection, or while another one is being sent, nothing
   * happens, and the screen keeps the text in its field.
   *
   * @param text - what was typed.
   * @returns whether the chat has the message. After a failure, a warning says
   *   that it is not confirmed; it may have arrived all the same. The failure
   *   is noted with the length of the text. It never throws.
   */
  async sendMessage(text: string): Promise<boolean> {
    const trimmed = text.trim();
    const client = this.line?.client;
    if (!client || !this.connected() || this.pendingSend || !trimmed) return false;
    this.pendingSend = true;
    this.patch({ pendingText: trimmed, warning: null });
    try {
      await client.sendMessage(text);
      if (this.active()) this.patch({ pendingText: null });
      return true;
    } catch (error) {
      noteFailed("a typed message was not confirmed", error, { callId: this.callId, length: trimmed.length });
      if (this.active()) this.patch({ pendingText: null, warning: i18n.t("chat.mobile.voice.messageNotConfirmed") });
      return false;
    } finally { this.pendingSend = false; }
  }
  /**
   * Changes how much the model thinks, from the next answer on.
   *
   * The level is kept for the next connection of the same call as well. If the
   * server doesn't take it for the running one, a warning says that it applies
   * from the next call. No warning if the connection was replaced meanwhile,
   * because the new one already has it.
   */
  async setReasoningLevel(reasoningLevel: ChatReasoningLevel): Promise<void> {
    if (this.options) this.options = { ...this.options, reasoningLevel };
    const client = this.line?.client;
    if (!client || await client.setReasoningLevel(reasoningLevel)) return;
    if (this.active() && this.line?.client === client)
      this.patch({ warning: i18n.t("chat.effort.nextCall") });
  }
  /** For a new screen of a chat whose last call ended while nobody saw it. */
  showError = (error: string) => this.patch({ error });
  dismissError = () => { this.hasEndingError = false; this.patch({ error: null }); };
  dismissWarning = () => this.patch({ warning: null });
  /**
   * Ends the call and makes this object unusable, because its owner is gone.
   * Late answers no longer reach the screen. A failure to end is ignored here;
   * `end` has noted it.
   *
   * @param reason - for the log, as in `end`.
   */
  dispose(reason: CallEndReason) {
    this.disposed = true;
    void this.end(reason).catch(() => { /* Noted there, and no screen is left to show it. */ });
  }
}
