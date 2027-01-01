/**
 * One connection of a live voice call, for the web page and the phone app
 * alike.
 *
 * It carries the microphone to the voice server and the answer back, tells the
 * screen what is going on, lets a typed message interrupt speech, and measures
 * how long both sides spoke. The microphone and the speaker themselves come
 * from outside as a `VoiceAudio`, since a browser and a phone reach them
 * differently. What happens after a lost connection is decided by whoever holds
 * the client.
 */

import {
  OpenAIRealtimeWebSocket,
  RealtimeAgent,
  RealtimeSession,
  type TransportEvent,
} from "@openai/agents-realtime";
import type { VoiceSessionGrant } from "@overtchat/shared";
import { note, noteError, wantsFullErrors } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { i18n } from "@overtchat/shared/i18n";
import { SpeakingClock } from "./speaking-clock";

export { CallAudio } from "./call-audio";
export { CALL_SIGNAL_MS } from "./call-signal";

/**
 * What the text parts of a message say, one below the other. Parts of other
 * kinds, such as files and tool calls, are left out.
 *
 * @param message - a chat message, or anything with parts like one.
 * @returns the text, empty if there is none.
 */
export function textOf(message: { parts: { type: string; text?: string }[] }): string {
  return message.parts.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("\n");
}

export type VoiceClientStatus =
  | "connecting"
  | "listening"
  | "user-speaking"
  | "thinking"
  | "assistant-speaking"
  | "closed";

export interface VoiceClientCallbacks {
  onStatus: (status: VoiceClientStatus) => void;
  onInputLevel: (level: number) => void;
  onOutputLevel: (level: number) => void;
  onError: (error: Error) => void;
  onWarning?: (message: string | null) => void;
  /**
   * The server has new speaking times for this chat, so a screen that shows
   * them can load them again.
   */
  onSpeakingSaved?: () => void;
}

/**
 * How many samples a second has in both directions. The voice server and the
 * phone's audio module use the same number.
 */
export const AUDIO_SAMPLE_RATE = 24_000;

/** How long a call may hear nothing at all before it says so. */
const SILENT_MICROPHONE_MS = 8_000;

/**
 * How often a call sends its speaking times. An app that crashes loses only
 * what came after the last one that arrived.
 */
const SAVE_SPEAKING_EVERY_MS = 10_000;

/**
 * The waits before each try to send the last times of a call, which are often
 * sent while the connection is gone. The first is at once, and after almost
 * eight minutes there are no more.
 */
const SAVE_LAST_AGAIN_AFTER_MS = [0, 5_000, 15_000, 30_000, 60_000, 120_000, 240_000];

/** Sound is 16-bit, which is two bytes for each sample. */
const BYTES_PER_SAMPLE = 2;

export interface VoiceAudio {
  start(onAudio: (data: ArrayBuffer) => void): Promise<void>;
  setMuted(muted: boolean): void;
  /**
   * Whether another app has the sound for a moment, so that silence is
   * expected. Left out where that cannot happen or cannot be known.
   */
  isPaused?(): boolean;
  play(data: ArrayBuffer): void;
  clear(): void;
  close(): Promise<void>;
}

export interface VoiceClientPlatform {
  audio: VoiceAudio;
  websocketUrl: (path: string) => string;
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
  createWebSocket?: (options: { url: string; apiKey: string }) => Promise<WebSocket>;
}

export class OvertChatVoiceClient {
  private readonly grant: VoiceSessionGrant;
  private readonly callbacks: VoiceClientCallbacks;
  private session: RealtimeSession | null = null;
  private transport: OpenAIRealtimeWebSocket | null = null;
  private muted = false;
  private closing = false;
  /**
   * The connection was gone before this side ended the call. Losing it also ends
   * the call, so `closing` alone would say that we had wanted to.
   */
  private lost = false;
  private activeTurnId: string | null = null;
  private responseId: string | null = null;
  private playableResponseId: string | null = null;
  private suppressPlayback = false;
  private switchingTurns = false;
  private submissions: Promise<void> = Promise.resolve();
  private readonly changes = new Set<() => void>();
  /**
   * Whether the microphone has delivered anything but zeros in this connection.
   * It stays true from then on.
   */
  private heardSound = false;
  /**
   * Whether the person was told that the microphone is silent, so that only our
   * own warning is taken back.
   */
  private silenceWarned = false;
  private silenceTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly speaking = new SpeakingClock();
  private speakingTimer: ReturnType<typeof setInterval> | undefined;
  /**
   * The last speaking times that the server confirmed, as they were sent. The
   * same times are not sent twice.
   */
  private savedSpeaking = "";
  /**
   * The last message that the server accepted. Unlike `activeTurnId`, it stays
   * when the answer is finished.
   */
  private acceptedTurnId: string | null = null;
  /** A typed message whose text the server hasn't confirmed yet. */
  private typedText: string | null = null;
  /**
   * The server refused the speaking times for good, so nothing more is sent.
   */
  private savingIsPointless = false;
  /**
   * The voice server has begun a session, which an opened connection alone does
   * not mean.
   */
  private accepted = false;
  /**
   * The last times are being sent, so that closing twice does not send them
   * twice.
   */
  private savingLast = false;
  /** The thinking level that was chosen last. */
  private wantedLevel?: string;
  /**
   * The running `sendLevel`, which also takes care of a level chosen meanwhile.
   */
  private sendingLevel?: Promise<boolean>;

  constructor(grant: VoiceSessionGrant, callbacks: VoiceClientCallbacks, private readonly platform: VoiceClientPlatform) {
    this.grant = grant;
    this.callbacks = callbacks;
  }

  /**
   * Opens the microphone and then the connection, and returns once the voice
   * server has really begun a session.
   *
   * The microphone comes first, because a phone may ask for permission or
   * refuse it, and there is no use in a connection without it. What it hears is
   * dropped until the session exists, and always while the call is muted.
   *
   * An open connection is not enough: the voice server also opens one that it
   * then refuses. So this waits for its `session.created`, and only then says
   * that it is listening, begins to watch for a silent microphone, and sends
   * the speaking times every ten seconds.
   *
   * If the call is closed while this runs, the microphone is closed again. If
   * connecting fails, the caller has to call `close`, which also closes the
   * microphone. A connection that drops later is reported through `onError`. How
   * the connection closed is noted in every case, see `noteSocketClose`.
   *
   * @throws Error if the microphone or the connection cannot be opened, if the
   *   server does not begin a session within 15 seconds, or if the call was
   *   closed while waiting for that.
   */
  async connect(): Promise<void> {
    this.callbacks.onStatus("connecting");
    await this.platform.audio.start((data) => {
      if (this.muted || this.closing) return;
      if (!this.heardSound && hasSound(data)) this.onFirstSound();
      this.session?.sendAudio(data);
    });
    if (this.closing) {
      await this.platform.audio.close();
      return;
    }

    // The SDK's declarations resolve its Node shim, but its transport uses the
    // standard WebSocket interface supplied by browsers and React Native.
    type SocketFactory = NonNullable<ConstructorParameters<typeof OpenAIRealtimeWebSocket>[0]>["createWebSocket"];
    this.transport = new OpenAIRealtimeWebSocket({ useInsecureApiKey: true,
      createWebSocket: this.platform.createWebSocket as unknown as SocketFactory });
    const agent = new RealtimeAgent({
      name: "OvertChat",
      voice: this.grant.voice,
      // Tools execute once in the shared server generation, never in the browser.
      tools: [],
    });
    this.session = new RealtimeSession(agent, {
      transport: this.transport,
      model: this.grant.token,
      tracingDisabled: true,
      config: {
        outputModalities: ["audio"],
        audio: {
          input: {
            format: { type: "audio/pcm", rate: AUDIO_SAMPLE_RATE },
            transcription: { model: "parakeet-tdt-0.6b-v3" },
            turnDetection: { type: "server_vad", interruptResponse: true },
            noiseReduction: null,
          },
          output: {
            format: { type: "audio/pcm", rate: AUDIO_SAMPLE_RATE },
            speed: 1,
          },
        },
      },
    });
    this.transport.on("*", (event) => this.onTransportEvent(event));
    this.transport.on("connection_change", (status) => {
      // The library says that the socket is gone, but not why.
      if (status === "connecting") this.noteSocketClose(this.transport?.connectionState.websocket as WebSocket | undefined);
      if (status === "disconnected" && !this.closing) {
        this.lost = true;
        this.callbacks.onError(new Error("The voice connection closed unexpectedly."));
        void this.close();
      }
    });
    this.session.on("audio", (event) => this.onAudio(event.data, event.responseId));
    this.session.on("audio_interrupted", () => this.clearPlayback());
    this.session.on("error", (event) => {
      // Provider error payloads can contain request bodies or credentials.
      noteErrorKind("voice", "the voice engine reported an error", event.error, { sessionId: this.grant.sessionId, ...engineErrorType(event.error) });
      this.callbacks.onWarning?.("The voice response failed. Please try speaking again.");
    });

    await this.session.connect({
      apiKey: this.grant.token,
      model: this.grant.token,
      url: this.platform.websocketUrl(this.grant.endpoint),
    });
    // The voice server also opens a connection that it then refuses, for
    // example while an older one still has the only place.
    await this.waitFor(() => this.accepted);
    if (this.closing) {
      await this.close();
      return;
    }
    this.callbacks.onStatus("listening");
    this.watchForSilence();
    this.speakingTimer = setInterval(() => void this.saveSpeaking(), SAVE_SPEAKING_EVERY_MS);
  }

  /**
   * Notes how the sound connection ended. The code is what tells the causes
   * apart: 1006 is a connection that just vanished, 1000 and 1005 a normal end,
   * 1008 a refused ticket, 1011 a voice server that failed, 1012 its restart.
   * `byUs` says whether this side had already decided to end. A connection that
   * breaks sends "error" first and "close" after it, and this side ends the call
   * between the two, which doesn't count.
   *
   * Listens from before the socket opens, so that a refusal is noted too. The
   * reason in words can name the server's address, so it is only kept when the
   * administrator wants whole errors.
   *
   * @param socket - the connection of this client. A test's stand-in may have
   *   none, and then nothing is noted.
   */
  private noteSocketClose(socket: Pick<WebSocket, "addEventListener"> | undefined): void {
    const since = Date.now();
    socket?.addEventListener("close", ({ code, wasClean, reason }) => {
      note("voice", "the sound connection closed", {
        sessionId: this.grant.sessionId, code, clean: wasClean, byUs: this.closing && !this.lost,
        seconds: Math.round((Date.now() - since) / 1_000), ...(wantsFullErrors() && reason ? { reason } : {}),
      });
    });
  }

  /**
   * Warns the person, and notes it, if nothing but zeros, or nothing at all, has
   * come from the microphone eight seconds from now. Once for each call of this
   * function.
   *
   * A working microphone always picks up some noise. Nothing but zeros means
   * that it is blocked, switched off or the wrong one, which otherwise looks
   * exactly like a call that is listening.
   *
   * Each call of this starts the eight seconds anew. It does nothing once a
   * sound was heard, since the microphone works then, nor while muted or after
   * the end. So a microphone that is taken away later in the call isn't noticed
   * here. While another app has the sound, silence is expected, so it waits
   * another round instead of warning. The first sound takes the warning back,
   * see `onFirstSound`.
   */
  private watchForSilence(): void {
    clearTimeout(this.silenceTimer);
    if (this.heardSound || this.closing || this.muted) return;
    this.silenceTimer = setTimeout(() => {
      if (this.platform.audio.isPaused?.()) {
        this.watchForSilence();
        return;
      }
      this.silenceWarned = true;
      note("voice", "the microphone brings no sound", { sessionId: this.grant.sessionId });
      this.callbacks.onWarning?.(i18n.t("chat.voice.silentMicrophone"));
    }, SILENT_MICROPHONE_MS);
  }

  /**
   * Notes that the microphone works, stops the watch for silence, and takes our
   * warning back if it was shown. There is room for one warning only, so one
   * that has replaced ours since then goes away as well. If ours was never
   * shown, nothing is cleared.
   */
  private onFirstSound(): void {
    this.heardSound = true;
    clearTimeout(this.silenceTimer);
    if (this.silenceWarned) this.callbacks.onWarning?.(null);
  }

  /**
   * Switches the microphone off or on for the person.
   *
   * What is heard while muted is not sent, even if the platform still delivers
   * some. The watch for a silent microphone stops while muted. It begins again
   * afterwards if nothing was heard before, so a microphone that stays silent
   * can be warned about more than once. Before the call is connected, only the
   * wish is kept and passed on.
   *
   * @param muted - true to send nothing.
   */
  setMuted(muted: boolean): void {
    this.muted = muted;
    this.platform.audio.setMuted(muted);
    if (this.session) this.watchForSilence();
  }

  interrupt(): void {
    this.suppressPlayback = true;
    this.clearPlayback();
    // The SDK's interrupt() is a no-op until it has received audio. Explicit
    // cancellation also stops thinking/TTS, without truncating canonical text.
    this.transport?.sendEvent({ type: "response.cancel" });
    void this.cancelGeneration();
    this.callbacks.onStatus("listening");
  }

  /**
   * Sends a typed message into the call, in place of whatever is being said.
   *
   * The old answer is silenced at once. Then the message waits for its turn:
   * typed messages are sent one after the other, and each waits until the
   * server has stopped the old answer and the voice server has ended it.
   * Otherwise the new answer would be spoken behind the old one, or the old one
   * would go on into the new turn. After that, sound is allowed again and the
   * message goes out. Its text is kept until the server confirms it, so that
   * the speaking times count it as typed and not as spoken.
   *
   * A failed message does not hold up the next one.
   *
   * @param text - what was typed. Space around it is removed.
   * @returns when the chat has the message, so that the screen can show it as
   *   "being sent" until then.
   * @throws Error if there is no call or no text, if the call ends meanwhile,
   *   if the old answer cannot be stopped, or if an answer takes more than 15
   *   seconds. The message may still have arrived in that last case.
   */
  sendMessage(text: string): Promise<void> {
    const value = text.trim();
    if (!value || !this.session || this.closing) return Promise.reject(new Error("Voice is not connected."));
    this.switchingTurns = true;
    this.suppressPlayback = true;
    this.clearPlayback();
    this.callbacks.onWarning?.(null);
    // Serialize rapid sends: each new turn must be accepted before another
    // submission can interrupt it. Never enqueue a response behind old speech.
    const submission = this.submissions.then(async () => {
      if (this.closing || !this.session) throw new Error("Voice has ended.");
      const responseId = this.responseId;
      const previousTurnId = this.activeTurnId;
      this.switchingTurns = true;
      this.suppressPlayback = true;
      this.clearPlayback();
      this.transport?.sendEvent({ type: "response.cancel" });
      await Promise.all([
        this.cancelGeneration(true),
        this.waitFor(() => !responseId || this.responseId !== responseId),
      ]);
      if (this.closing || !this.session) throw new Error("Voice has ended.");
      this.playableResponseId = null;
      this.switchingTurns = false;
      this.suppressPlayback = false;
      this.callbacks.onStatus("thinking");
      this.typedText = value;
      this.session.sendMessage(value);
      // Keep the submitted text visible until the canonical user event arrives.
      await this.waitFor(() => this.activeTurnId !== null && this.activeTurnId !== previousTurnId);
    });
    this.submissions = submission.catch(() => {
      this.switchingTurns = false;
      this.typedText = null;
    });
    return submission;
  }

  /**
   * Waits until something has become true in this call.
   *
   * Nothing is asked again and again: `notifyChange` runs the check after each
   * change of the state it can depend on.
   *
   * @param ready - the check. It is made at once and after every change, and
   *   must have no effects.
   * @throws Error if the call ends first, or after 15 seconds.
   */
  private waitFor(ready: () => boolean): Promise<void> {
    if (this.closing) return Promise.reject(new Error("Voice has ended."));
    if (ready()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        this.changes.delete(check);
        if (error) reject(error); else resolve();
      };
      const check = () => {
        if (this.closing) finish(new Error("Voice has ended."));
        else if (ready()) finish();
      };
      const timer = setTimeout(() => finish(new Error("Voice did not answer in time.")), 15_000);
      this.changes.add(check);
    });
  }

  private notifyChange(): void {
    for (const changed of this.changes) changed();
  }

  /**
   * Ends the connection and closes the microphone. It can be called twice.
   *
   * First everybody who waits is told, and the microphone's sound isn't sent
   * any more. The microphone is closed even if the connection fails to close: a
   * person who ends a call must be able to rely on that. Stopping the sound
   * comes before the last speaking times are sent, because it settles how much
   * of the answer was heard. Sending them goes on after this returns, since it
   * can take minutes without a network.
   *
   * @throws whatever closing the platform's sound throws.
   */
  async close(): Promise<void> {
    this.closing = true;
    clearTimeout(this.silenceTimer);
    clearInterval(this.speakingTimer);
    this.notifyChange();
    // The microphone must stop even if the connection fails to close cleanly.
    try {
      this.session?.close();
    } catch (error) {
      // The connection is gone either way.
      noteError("voice", "could not close the sound connection", error, { sessionId: this.grant.sessionId });
    }
    this.session = null;
    this.transport = null;
    this.clearPlayback();
    void this.saveLastSpeaking();
    await this.platform.audio.close();
    this.callbacks.onInputLevel(0);
    this.callbacks.onOutputLevel(0);
    this.callbacks.onStatus("closed");
  }

  /**
   * Tells the call which message is being answered now. The caller hears that
   * from the server, not from the voice server.
   *
   * It ends the wait in `sendMessage`. A new message also claims its speaking
   * time, and the totals are sent at once. The same message, reported again in
   * a row, counts once.
   *
   * @param id - the message, or null when its answer is finished.
   * @param text - what the accepted message says, which tells a typed one from
   *   one that was spoken at the same moment. Without it, the next message
   *   after a typed one counts as typed.
   */
  setActiveTurn(id: string | null, text?: string): void {
    this.activeTurnId = id;
    this.notifyChange();
    if (id === null || id === this.acceptedTurnId) return;

    this.acceptedTurnId = id;
    const typed = this.typedText !== null && (text === undefined || text.trim() === this.typedText);
    this.speaking.messageAccepted(id, typed);
    if (typed) this.typedText = null;
    void this.saveSpeaking();
  }

  /**
   * Sends how long both sides have spoken in this call.
   *
   * These are always the call's totals and not what is new, so that a lost
   * request is made up for by the next. Nothing is sent before the first
   * message, when nothing has changed, or once the server has refused. A
   * refusal (400 to 499) comes from an older server or a deleted chat, and
   * would come every time.
   *
   * @returns true if there is nothing left to do, which includes a refusal;
   *   false if it should be tried again. It never throws.
   */
  private async saveSpeaking(): Promise<boolean> {
    const body = JSON.stringify(this.speaking.soFar(Date.now()));
    if (this.savingIsPointless || body === this.savedSpeaking || !this.acceptedTurnId) return true;

    const response = await this.platform.fetch("/api/voice/speaking", {
      method: "POST",
      headers: { "X-OvertChat-Voice-Ticket": this.grant.token, "Content-Type": "application/json" },
      body,
      // Lets it finish when the page closes. Browsers refuse it for more than 64 KB.
      keepalive: body.length < 60_000,
    }).catch(() => undefined); // It is sent again with the next totals. `saveLastSpeaking` notes the final loss.
    if (response && response.status >= 400 && response.status < 500) {
      // An older server, or a deleted chat. It would say no every time.
      this.savingIsPointless = true;
      return true;
    }
    if (!response?.ok) return false;

    this.savedSpeaking = body;
    this.callbacks.onSpeakingSaved?.();
    return true;
  }

  /**
   * Sends the final times after a call has ended, and tries again for almost
   * eight minutes if they don't get through. A call often ends because the
   * network is gone, and there is no next request that would make up for this
   * one. If every try fails, that is noted once. A second call does nothing.
   */
  private async saveLastSpeaking(): Promise<void> {
    if (this.savingLast) return;
    this.savingLast = true;
    for (const wait of SAVE_LAST_AGAIN_AFTER_MS) {
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      if (await this.saveSpeaking()) return;
    }
    note("voice", "the last speaking times were never saved", { sessionId: this.grant.sessionId });
  }

  /**
   * Changes how much the model thinks, from the next answer on. The call goes
   * on.
   *
   * @param reasoningLevel - a level that the chat's model knows.
   * @returns whether the server took the last level that was chosen. False
   *   usually means a lost connection or an older server. It never throws.
   */
  setReasoningLevel(reasoningLevel: string): Promise<boolean> {
    this.wantedLevel = reasoningLevel;
    return (this.sendingLevel ??= this.sendLevel().finally(() => { this.sendingLevel = undefined; }));
  }

  /**
   * Sends the chosen level, and then again if another was chosen meanwhile.
   *
   * One at a time, so that the last choice is also the last to arrive. Two
   * requests at once could overtake each other and leave the older choice in
   * place. Of the levels that are chosen while a request runs, only the last is
   * sent.
   *
   * @returns whether the server took the last one.
   */
  private async sendLevel(): Promise<boolean> {
    let sent: string | undefined;
    let done = false;
    while (this.wantedLevel !== sent) {
      sent = this.wantedLevel;
      done = await this.patchLevel(sent!);
    }
    return done;
  }

  /**
   * Sends one level to the server.
   *
   * @returns whether the server took it. A lost connection counts as no. Both a
   *   refusal and a lost connection are noted, under different names.
   */
  private async patchLevel(reasoningLevel: string): Promise<boolean> {
    const response = await this.platform.fetch("/api/voice/session", {
      method: "PATCH",
      headers: { "X-OvertChat-Voice-Ticket": this.grant.token, "Content-Type": "application/json" },
      body: JSON.stringify({ reasoningLevel }),
    }).catch((error) => {
      noteErrorKind("voice", "changing the thinking level got no answer", error, { sessionId: this.grant.sessionId });
      return undefined;
    });
    if (response && !response.ok) note("voice", "the server refused the thinking level", { sessionId: this.grant.sessionId, status: response.status });
    return response?.ok === true;
  }

  /**
   * Asks the server to stop the answer it is working on. Does nothing if there
   * is none.
   *
   * A refusal and a missing answer are noted under different names. Mostly
   * nobody waits for this, and then that is all: the answer is silenced here
   * anyway.
   *
   * @param waitForCompletion - whether the server should answer only when the
   *   old answer has really ended, so that a new message can follow it.
   * @throws Error if that was asked for and the server didn't confirm it.
   */
  private async cancelGeneration(waitForCompletion = false): Promise<void> {
    if (!this.activeTurnId) return;
    const clientRequestId = this.activeTurnId;
    const response = await this.platform.fetch("/api/voice/interrupt", {
      method: "POST", headers: { "X-OvertChat-Voice-Ticket": this.grant.token, "Content-Type": "application/json" },
      body: JSON.stringify({ clientRequestId, waitForCompletion }),
    }).catch((error) => {
      noteErrorKind("voice", "stopping an answer got no answer", error, { sessionId: this.grant.sessionId });
      return undefined;
    });
    if (response && !response.ok) note("voice", "the server did not stop an answer", { sessionId: this.grant.sessionId, status: response.status });
    if (waitForCompletion && !response?.ok) throw new Error("Could not stop the previous response.");
  }

  /**
   * Plays a piece of the answer and counts how long it takes to hear.
   *
   * Sound of any answer but the current one is dropped. It can still arrive
   * after the person interrupted, and would then be heard over the new turn.
   *
   * @param buffer - 16-bit samples at `AUDIO_SAMPLE_RATE`.
   * @param responseId - the answer it belongs to.
   */
  private onAudio(buffer: ArrayBuffer, responseId: string): void {
    if (this.closing || this.suppressPlayback || responseId !== this.playableResponseId) return;
    this.platform.audio.play(buffer);
    this.speaking.soundQueued(
      (buffer.byteLength / BYTES_PER_SAMPLE / AUDIO_SAMPLE_RATE) * 1_000,
      Date.now(),
    );
    this.callbacks.onStatus("assistant-speaking");
  }

  /**
   * Silences the answer at once, and notes how much of it was heard. An answer
   * that the voice server has not finished counts as cut off, even if
   * everything that had arrived was played.
   */
  private clearPlayback(): void {
    this.platform.audio.clear();
    this.speaking.soundStopped(Date.now(), this.responseId !== null);
  }

  /**
   * Follows the voice server's events and turns them into what the screen
   * shows.
   *
   * - Session created: `connect` may go on.
   * - The person starts to speak: the answer is silenced and stopped, both here
   *   and on the server, and an old warning goes away.
   * - The person stops: the model is thinking.
   * - Speech that could not be understood: a note, a warning, and listening
   *   again.
   * - An answer begins: from now on only its sound is played, unless a typed
   *   message is about to replace it.
   * - An answer ends: listening again, with a note and a warning if the voice
   *   server says that it failed. The end of an older answer is ignored, as it would hide
   *   that a new one is running.
   *
   * The times of speech go to the clock as the server measured them, in
   * milliseconds of recorded sound. Our own clock would add the delay of the
   * network.
   */
  private onTransportEvent(event: TransportEvent): void {
    switch (event.type) {
      case "session.created":
        this.accepted = true;
        this.notifyChange();
        break;
      case "input_audio_buffer.speech_started": {
        this.callbacks.onWarning?.(null);
        this.suppressPlayback = true;
        this.clearPlayback();
        void this.cancelGeneration();
        this.callbacks.onStatus("user-speaking");
        this.speaking.speechStarted(event.audio_start_ms);
        break;
      }
      case "input_audio_buffer.speech_stopped":
        this.speaking.speechStopped(event.audio_end_ms);
        this.callbacks.onStatus("thinking");
        break;
      case "conversation.item.input_audio_transcription.failed":
        note("voice", "speech could not be transcribed", { sessionId: this.grant.sessionId });
        this.callbacks.onWarning?.("Your speech could not be transcribed. Please try speaking again.");
        this.callbacks.onStatus("listening");
        break;
      case "response.created":
        this.responseId = event.response.id;
        this.playableResponseId = event.response.id;
        this.suppressPlayback = this.switchingTurns;
        this.notifyChange();
        this.callbacks.onStatus("thinking");
        break;
      case "response.done":
        if (event.response.id !== this.responseId) break;
        this.responseId = null;
        this.notifyChange();
        if (event.response?.status === "failed") {
          note("voice", "an answer failed", { sessionId: this.grant.sessionId, responseId: event.response.id });
          this.callbacks.onWarning?.("The voice response failed. Please try speaking again.");
        }
        this.callbacks.onStatus("listening");
        break;
    }
  }

}

/**
 * The engine's own names for an error, such as "invalid_request_error". The
 * library wraps the engine's answer once more, so every layer is looked at, and
 * the names of the innermost one count. The message is left out, because it can
 * repeat a request or a key.
 *
 * @param error - what the library reported, of any kind.
 * @returns only the names that were found.
 */
function engineErrorType(error: unknown): { type?: string; code?: string } {
  if (typeof error !== "object" || error === null) return {};
  const { type, code, error: inner } = error as { type?: unknown; code?: unknown; error?: unknown };
  return {
    ...(typeof type === "string" ? { type } : {}), ...(typeof code === "string" ? { code } : {}),
    ...engineErrorType(inner),
  };
}

/**
 * Whether a piece of recorded sound holds anything but digital silence. Only
 * exact zeros count as silence, since a working microphone in a quiet room
 * still delivers small numbers.
 */
function hasSound(data: ArrayBuffer): boolean {
  return new Uint8Array(data).some((byte) => byte !== 0);
}
