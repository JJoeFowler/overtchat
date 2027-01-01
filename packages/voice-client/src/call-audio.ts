import type { VoiceAudio } from "./index";
import { callSignal, type CallSignal } from "./call-signal";

/**
 * Keeps the microphone and the sound open for a whole call, while its
 * connections come and go. A phone may not switch the microphone on again while
 * its screen is off, so a lost connection must not switch it off.
 *
 * Each connection gets a stand-in for the real sound from `forConnection`, and
 * may close that while the microphone stays on for the others. Only `close` on
 * this class closes the real one. Between two connections, what the microphone
 * hears goes nowhere.
 */
export class CallAudio {
  /**
   * The real sound being opened, or null before. Opened once for all
   * connections, so a failure is also the same for all: a call whose sound
   * failed needs a new `CallAudio`.
   */
  private started: Promise<void> | null = null;
  /** Who gets what the microphone hears: the newest connection, or nobody. */
  private receive: ((data: ArrayBuffer) => void) | null = null;

  constructor(private readonly audio: VoiceAudio) {}

  /**
   * The sound for one connection. Closing it leaves the microphone on.
   *
   * The first one to start opens the real sound; later ones take over the
   * microphone from the one before. After a stand-in was closed, it neither
   * plays, mutes nor silences anything, and its `start` returns without doing
   * anything or saying so, because a connection that is given up can still call
   * it much later, when a newer one is speaking. For the same reason it only
   * silences the speaker if it has played something itself: otherwise closing
   * it could cut off the signal that tells the person about the lost
   * connection.
   *
   * @returns a `VoiceAudio` as `OvertChatVoiceClient` expects it. Its `start`
   *   fails if the real sound cannot be opened, unless it was closed before.
   */
  forConnection(): VoiceAudio {
    let over = false;
    let played = false;
    let receive: ((data: ArrayBuffer) => void) | null = null;
    return {
      start: async (onAudio) => {
        if (over) return;
        receive = onAudio;
        this.receive = onAudio;
        this.started ??= this.audio.start((data) => this.receive?.(data));
        await this.started;
      },
      setMuted: (muted) => { if (!over) this.audio.setMuted(muted); },
      isPaused: () => this.audio.isPaused?.() ?? false,
      play: (data) => {
        if (over) return;
        played = true;
        this.audio.play(data);
      },
      clear: () => { if (!over && played) this.audio.clear(); },
      close: async () => {
        if (over) return;
        over = true;
        if (receive && this.receive === receive) this.receive = null;
        // Another connection, or a signal, may be playing by now.
        if (played) this.audio.clear();
      },
    };
  }

  /**
   * Lets somebody who isn't looking hear what happened to the connection.
   * Without an open sound, nothing is heard.
   *
   * @param kind - what happened: the connection was lost, it is back, or the
   *   call is over.
   */
  signal(kind: CallSignal): void {
    if (this.started) this.audio.play(callSignal(kind));
  }

  /**
   * The call is over: closes the real microphone and speaker. The microphone is
   * cut off first, so that nothing is passed on while they close.
   */
  async close(): Promise<void> {
    this.receive = null;
    await this.audio.close();
  }
}
