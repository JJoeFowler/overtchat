/**
 * The longest silence that still belongs to one message. The voice engine goes
 * on with the same message after a pause this long, if it had no answer yet.
 */
const PAUSE_IN_MESSAGE_MS = 7_000;

/**
 * The engine reports half a second of sound from before the first word, and
 * notices the end a tenth of a second after the last one.
 */
const AROUND_SPEECH_MS = 600;

/** Less than this left to play is the end of a reply, and not a cut. */
const CUT_AFTER_MS = 500;

/**
 * How long one message was spoken, and its reply heard, both in milliseconds.
 * `id` is the message's id in the chat.
 */
export type SpokenTurn = {
  id: string;
  userMs: number;
  assistantMs: number;
  /** Nobody spoke the words of this message. */
  typed?: true;
  /** The reply has words that were never heard. */
  cut?: true;
};

/**
 * The totals of a call in milliseconds, and each message, in the order in which
 * they were accepted. This is what the server gets.
 */
export type SpokenSoFar = {
  userMs: number;
  assistantMs: number;
  turns: SpokenTurn[];
};

/**
 * From the start to the end of one piece of speech, as positions in the
 * recorded sound in milliseconds.
 */
type Stretch = { from: number; to: number };

/**
 * Adds up how long both sides of one call spoke. The person's time runs from
 * the first to the last word of a message, with the short pauses in it. It
 * counts once the message is accepted, so that noise the engine took for speech
 * doesn't. A reply counts for as long as it is heard, not for as long as it is.
 *
 * Two clocks are in use, and they are never mixed. Speech is measured in
 * positions of the recorded sound, as the engine gives them, which leaves out
 * the delay of the network. Playing is measured with the time of day, which the
 * caller passes in as `now`, so that tests need no waiting.
 */
export class SpeakingClock {
  private readonly turns: SpokenTurn[] = [];
  /** Finished speech that no message has claimed yet, oldest first. */
  private unclaimed: Stretch[] = [];
  /** Where the person began to speak, or null while they are silent. */
  private talkingSince: number | null = null;
  /**
   * The sound that is being heard: since when, until when it lasts, and which
   * reply it belongs to. Null when nothing has been queued since the last
   * count.
   */
  private playing: { from: number; until: number; turn: SpokenTurn } | null = null;

  /**
   * The person began to speak. A second start without a stop in between is
   * ignored, so that the time runs from the first.
   *
   * @param atMs - the position in the recorded sound, as the engine gives it.
   */
  speechStarted(atMs: number): void {
    this.talkingSince ??= atMs;
  }

  /**
   * The person stopped speaking. The stretch waits until a message is accepted,
   * because only then is it known to have been speech. A stop without a start
   * is ignored.
   *
   * @param atMs - the position in the recorded sound. One before the start
   *   counts as the start.
   */
  speechStopped(atMs: number): void {
    if (this.talkingSince === null) return;
    this.unclaimed.push({ from: this.talkingSince, to: Math.max(atMs, this.talkingSince) });
    this.talkingSince = null;
  }

  /**
   * The chat has a new message, and what was said before belongs to it.
   *
   * A typed message gets no time, and leaves waiting speech alone, since that
   * belongs to a spoken message that is still on its way. A spoken one takes
   * the newest speech, and older stretches are dropped as noise. From here on,
   * sound counts for the reply to this message.
   *
   * @param id - the message's id in the chat.
   * @param typed - whether it was typed.
   */
  messageAccepted(id: string, typed: boolean): void {
    if (typed) {
      this.turns.push({ id, userMs: 0, assistantMs: 0, typed: true });
      return;
    }
    // Somebody who is already talking again says the next message.
    this.turns.push({ id, userMs: this.lastSpeech(), assistantMs: 0 });
    this.unclaimed = [];
  }

  /**
   * The length of the newest speech in milliseconds, with the pauses in it.
   *
   * It walks backward from the last stretch, and stops at the first pause that
   * is too long to be inside one message. Anything older was only noise, or
   * somebody else in the room. The time that the engine adds around the words
   * is taken off once, since in between it is part of a pause that counts
   * anyway.
   *
   * @returns 0 if there was no speech, or only a sound too short to be a word.
   */
  private lastSpeech(): number {
    let from: number | undefined;
    for (const stretch of [...this.unclaimed].reverse()) {
      if (from !== undefined && from - stretch.to > PAUSE_IN_MESSAGE_MS) break;
      from = stretch.from;
    }
    const last = this.unclaimed.at(-1);
    if (from === undefined || !last) return 0;
    return Math.max(0, last.to - from - AROUND_SPEECH_MS);
  }

  /**
   * A piece of the reply was handed to the speaker.
   *
   * Sound arrives faster than it is heard, so it lines up behind what is
   * playing: a piece that comes while something plays only makes the end later.
   * If everything was already heard, or a new reply begins, what was playing is
   * counted first and a new stretch begins now. The silence in between counts
   * for nobody. Sound before the first message is ignored.
   *
   * @param durationMs - how long the piece takes to hear.
   * @param now - the time of day in milliseconds.
   */
  soundQueued(durationMs: number, now: number): void {
    const turn = this.turns.at(-1);
    if (!turn) return;
    if (!this.playing || now > this.playing.until || this.playing.turn !== turn) {
      this.settle(now);
      this.playing = { from: now, until: now, turn };
    }
    this.playing.until += durationMs;
  }

  /**
   * The sound was silenced, because the person interrupted, typed, or ended the
   * call.
   *
   * The reply counts up to now. It is marked as cut if more of it was coming,
   * or if more than half a second was left to play; less than that is only the
   * end of its last word. After a reply that was heard completely, nothing is
   * marked.
   *
   * @param now - the time of day in milliseconds.
   * @param unfinished - whether more of the reply was coming.
   */
  soundStopped(now: number, unfinished: boolean): void {
    const turn = this.playing?.turn ?? this.turns.at(-1);
    const left = this.playing ? this.playing.until - now : 0;
    if (turn && (unfinished || left > CUT_AFTER_MS)) turn.cut = true;
    this.settle(now);
  }

  /**
   * The times up to now, including the part of the current reply that was heard
   * already. It changes nothing, so it can be asked at any time.
   *
   * @param now - the time of day in milliseconds.
   * @returns whole milliseconds. The totals are the sums of the rounded times,
   *   so that they always match the list.
   */
  soFar(now: number): SpokenSoFar {
    const turns = this.turns.map((turn) => ({
      ...turn,
      userMs: Math.round(turn.userMs),
      assistantMs: Math.round(turn.assistantMs + (this.playing?.turn === turn ? this.heardOfCurrent(now) : 0)),
    }));
    return {
      userMs: turns.reduce((sum, turn) => sum + turn.userMs, 0),
      assistantMs: turns.reduce((sum, turn) => sum + turn.assistantMs, 0),
      turns,
    };
  }

  /**
   * Counts what was heard of the current sound for its reply, and forgets the
   * rest. Called whenever the sound stops or a new stretch of it begins, so
   * that nothing counts twice.
   */
  private settle(now: number): void {
    if (this.playing) this.playing.turn.assistantMs += this.heardOfCurrent(now);
    this.playing = null;
  }

  /**
   * How much of the current sound has been heard, in milliseconds. Never more
   * than there was, however late this is asked.
   */
  private heardOfCurrent(now: number): number {
    if (!this.playing) return 0;
    return Math.max(0, Math.min(now, this.playing.until) - this.playing.from);
  }
}
