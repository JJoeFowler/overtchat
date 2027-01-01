/**
 * Reads a message aloud on the phone.
 *
 * The server turns text into sound, but takes a while for it and accepts only
 * so much at a time. So a message is read in pieces: the first one is short and
 * soon there, and the others are loaded while the ones before them play. It all
 * has to work with the screen off, where Android neither runs JavaScript's
 * timers nor lets an app begin to play, which explains most of what looks
 * roundabout here.
 */

import { ApiError, apiError, getErrorMessage } from "@overtchat/shared";
import { i18n } from "@overtchat/shared/i18n";
import { note, noteError } from "@overtchat/shared/diagnostics";
import { speechPieces } from "@overtchat/shared/speech-pieces";
import { requireOptionalNativeModule } from "expo";
import { type AudioPlayer, createAudioPlayer, setAudioModeAsync } from "expo-audio";
import { File as FsFile, Paths } from "expo-file-system";
import { useCallback, useEffect, useRef, useState } from "react";
import { authFetch, getApiBase } from "@/lib/api";
import { noteErrorKind } from "@/lib/noteFailures";
import { useOnScreenState } from "@/lib/onScreen";

/**
 * What the player shows: nothing, waiting for sound, reading, or paused by the
 * person.
 */
export type SpeechStatus = "idle" | "loading" | "playing" | "paused";

/**
 * The app's own sound module, or null in a build without it. Its function keeps
 * the phone awake while a message is read, as it could otherwise fall asleep
 * between two pieces. Only the Android version has it, so it is always called
 * with `?.`.
 */
const native = requireOptionalNativeModule<{ keepAwakeForReading?(on: boolean): void }>("ExpoTwoWayAudio");

/**
 * How long to wait before asking again for a piece that didn't come, in
 * milliseconds.
 */
const RETRY_MS = 5_000;

/**
 * One piece of a message as sound: its file, how big it is, and how long it
 * takes to hear, which is only known once the player has opened it.
 */
type Sound = { file: FsFile; bytes: number; seconds?: number };

/**
 * Reads messages aloud, one at a time, and tells the screen how far it is.
 *
 * **In pieces.** `play` splits the message, loads the pieces one after the
 * other into files, and starts with the first as soon as it is there. When a
 * piece ends, the next one begins. If it isn't there yet, the state goes back
 * to "loading", and it begins when it arrives, unless the reading was paused
 * meanwhile. After the last one, everything is cleaned up.
 *
 * **One player for all of them.** Android lets a player that is already running
 * go on behind a locked screen, but not a new one start, so the same player
 * gets one file after the other.
 *
 * **One line of time.** The screen sees a single message with one position. The
 * position is the length of all earlier pieces plus the place in the current
 * one, and `seek` works the same way backward. The whole length is 0 until
 * every piece has arrived, since a length that keeps growing would mislead.
 *
 * **When something fails.** A piece that can't be loaded is asked for again as
 * long as there is sound left to play. If there is none, or the player fails,
 * reading ends, and `error` holds a text for the person. `canRetry` is false
 * for errors that only an administrator can repair. Failures are noted with the
 * length of the message and not with its text.
 *
 * **What is kept where.** What the screen shows is state. The status and the
 * times change with every report of the player, also with the screen off, so
 * they are drawn only while the app can be seen. The player, the files
 * and the running requests are refs, since the player's callbacks must see the
 * newest ones, and changing them should draw nothing. The requests and waits of
 * one reading end through one `AbortController`, so an old reading can't
 * disturb a newer one. When the screen goes away, reading stops.
 *
 * @returns the message that is read (`activeId`), its state and times in
 *   seconds, the error, and the controls. `play` with the message that is
 *   already being read stops it.
 */
export function useSpeech() {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [status, setStatus] = useOnScreenState<SpeechStatus>("idle");
  const [currentTime, setCurrentTime] = useOnScreenState(0);
  const [duration, setDuration] = useOnScreenState(0);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string>();

  const playerRef = useRef<AudioPlayer | null>(null);
  const soundsRef = useRef<Sound[]>([]);
  const seekRef = useRef<((seconds: number) => void) | null>(null);
  /**
   * The person wants it to be quiet. The player alone can't say so: between two
   * pieces, and when moved to another one, it is started anew.
   */
  const pausedRef = useRef(false);
  /**
   * Asks the running reading whether everything there is has been read and the
   * next piece still loads. `resume` must not start the old piece again then.
   */
  const waitsRef = useRef<() => boolean>(() => false);
  const abortRef = useRef<AbortController | null>(null);
  const subRef = useRef<{ remove: () => void } | null>(null);
  const lastPlayedRef = useRef<{ id: string; text: string } | null>(null);

  /**
   * Closes the player, if there is one. Each step is tried on its own, because
   * a player that can't be paused must still be removed, or it would go on
   * playing with nobody able to stop it.
   */
  const closePlayer = useCallback(() => {
    subRef.current?.remove();
    subRef.current = null;
    if (playerRef.current) {
      try {
        playerRef.current.pause();
      } catch (error) {
        noteError("speech", "could not pause before closing", error);
        // ignore
      }
      try {
        playerRef.current.remove();
      } catch (error) {
        noteError("speech", "could not close the player", error);
        // ignore
      }
      playerRef.current = null;
    }
  }, []);

  /**
   * Ends the current reading and cleans up everything of it: requests, player,
   * files, the lock that keeps the phone awake, and what the screen shows. The
   * error and the last message stay, for `fail` and `retry`.
   */
  const teardown = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    seekRef.current = null;
    closePlayer();
    native?.keepAwakeForReading?.(false);
    for (const { file } of soundsRef.current) {
      try {
        file.delete();
      } catch (error) {
        noteErrorKind("speech", "could not remove the sound file", error);
        // best-effort cleanup
      }
    }
    soundsRef.current = [];
    setActiveId(null);
    setStatus("idle");
    setCurrentTime(0);
    setDuration(0);
  }, [closePlayer]);

  /**
   * Ends the reading because somebody wants it to end, or because it is
   * finished. The last error goes away as well, and the last message is
   * forgotten, so `retry` does nothing afterwards.
   */
  const stop = useCallback(() => {
    teardown();
    setError(null);
    setErrorCode(undefined);
    lastPlayedRef.current = null;
  }, [teardown]);

  useEffect(() => stop, [stop]);

  /**
   * Reads a message from its beginning, or stops it if it is the one being
   * read.
   *
   * @param id - the message's id, which also names its files.
   * @param text - the message as Markdown. One with nothing to say, such as
   *   only a picture, isn't read, but still ends what was being read.
   */
  const play = useCallback(
    async (id: string, text: string) => {
      if (activeId === id) {
        stop();
        return;
      }
      stop();
      const pieces = speechPieces(text);
      if (!pieces.length) return;

      lastPlayedRef.current = { id, text };
      pausedRef.current = false;

      const ac = new AbortController();
      abortRef.current = ac;
      setActiveId(id);
      setStatus("loading");

      /**
       * Ends the reading with a message for the person. The error stays on the
       * screen until something is played or stopped, and `retry` can still read
       * the same message again.
       *
       * @param msg - in the person's language.
       * @param code - the server's code for the error, for `canRetry`.
       */
      const fail = (msg: string, code?: string) => {
        teardown();
        setError(msg);
        setErrorCode(code);
      };

      const sounds: Sound[] = [];
      soundsRef.current = sounds;
      // The piece that the player has now.
      let current = 0;
      let waiting = true; // for the sound of the next piece
      waitsRef.current = () => waiting;
      // Whether the last piece has arrived. Only then does a piece without a
      // next one mean the end.
      let allLoaded = false;
      // Told of every sign of life from the player, which also come with the screen off.
      let onPlayer: (() => void) | null = null;

      /**
       * How long each piece takes in seconds, in order.
       *
       * The player knows the length of a piece only after opening it. One that
       * was never opened is judged by its size, compared with those that are
       * known. This takes for granted that all pieces have the same quality, so
       * that twice the size is about twice the time. Before any length is
       * known, all are 0.
       */
      const lengths = () => {
        const known = sounds.filter((sound) => sound.seconds);
        const bytes = known.reduce((sum, sound) => sum + sound.bytes, 0);
        const seconds = known.reduce((sum, sound) => sum + sound.seconds!, 0);
        return sounds.map((sound) => sound.seconds ?? (bytes ? (sound.bytes * seconds) / bytes : 0));
      };
      /**
       * Adds up numbers; 0 for none. Used for the time before a piece and for
       * the length of the whole message.
       */
      const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);

      /**
       * Moves within the piece that is open. The player answers later, so its
       * refusal has to be caught here: `seek` is long done by then. A refusal is
       * noted, and the reading goes on.
       *
       * @param player - the player with the piece.
       * @param at - the place within the piece, in seconds.
       */
      const moveTo = async (player: AudioPlayer, at: number) => {
        try {
          await player.seekTo(at);
        } catch (error) {
          // It plays on where it was, and its next report corrects the slider.
          noteError("speech", "could not move to another place", error);
        }
      };

      /**
       * Plays a piece from a given place, in the one player there is.
       *
       * While the reading is paused, the piece is opened but not started: it
       * waits at its place until `resume`.
       *
       * The phone is kept awake anew for each piece, since the lock for that
       * runs out after some minutes. The first time, the player is made and
       * given to the lock screen, where it can then be paused. After that, only
       * its file changes. The listener is replaced as well, so that late news
       * about the piece before isn't taken for news about this one.
       *
       * The listener does the rest: it goes to the next piece, keeps the times
       * on the screen up to date, and ends the reading if the player can't go
       * on. A start or a pause on the lock screen reaches the app only through
       * it.
       *
       * @param index - which piece. It must have been loaded.
       * @param at - where to begin, in seconds.
       * @throws whatever the player throws when it can't open the file.
       */
      const open = (index: number, at = 0) => {
        subRef.current?.remove();
        current = index;
        waiting = false;
        const sound = sounds[index]!;
        native?.keepAwakeForReading?.(true);
        // One player reads every piece. Android lets it go on behind a locked
        // screen, but wouldn't let a second one start there.
        const player = playerRef.current ?? createAudioPlayer(sound.file.uri);
        if (playerRef.current) player.replace(sound.file.uri);
        else {
          playerRef.current = player;
          player.setActiveForLockScreen(true, { title: "OvertChat" });
        }
        subRef.current = player.addListener("playbackStatusUpdate", (s) => {
          onPlayer?.();
          if (s.error) {
            note("speech", "the player could not play a message", { piece: index, bytes: sound.bytes });
            fail(i18n.t("chat.speech.playFailed"));
            return;
          }
          if (s.didJustFinish) {
            if (index + 1 < sounds.length) next(index + 1);
            else if (allLoaded) stop();
            else {
              waiting = true;
              if (!pausedRef.current) setStatus("loading");
              onPlayer?.();
            }
            return;
          }
          if (typeof s.duration === "number" && s.duration > 0) sound.seconds = s.duration;
          const all = lengths();
          if (typeof s.currentTime === "number")
            setCurrentTime(sum(all.slice(0, index)) + s.currentTime);
          // How long it takes is known only when every piece is there.
          if (allLoaded) setDuration(sum(all));
          if (s.playing) {
            // It may also have been started from the lock screen.
            pausedRef.current = false;
            setStatus("playing");
          } else if (s.isLoaded && !waiting) {
            setStatus((prev) =>
              prev === "loading" || prev === "playing" ? "paused" : prev,
            );
          }
        });
        if (at > 0) void moveTo(player, at);
        if (pausedRef.current) setStatus("paused");
        else player.play();
      };
      /**
       * Opens the piece after the one that has ended, or the one that holds the
       * place somebody moved to.
       *
       * An error is noted and ends the reading here, with a text for the
       * person. The player's listener, which calls this, has nobody to catch
       * it, and by then the listener of the old piece is gone, so the player
       * could go on without any reports to the screen.
       *
       * @param index - which piece. It must have been loaded.
       * @param at - where to begin, in seconds.
       */
      const next = (index: number, at = 0) => {
        try {
          open(index, at);
        } catch (error) {
          noteErrorKind("speech", "could not play a message", error, { size: text.length });
          fail(networkErrorMessage(error));
        }
      };
      // Finds the piece in which that time lies, by taking off the length of
      // one piece after the other. The last one takes whatever is left, so a
      // place behind the end, or in a piece that hasn't arrived, is in the last
      // piece there is. In the current piece, the player only has to move, unless
      // it has already ended: then it is opened again.
      seekRef.current = (seconds) => {
        const all = lengths();
        let index = 0;
        let at = seconds;
        while (index < all.length - 1 && at >= all[index]!) at -= all[index++]!;
        if (index !== current || waiting) next(index, at);
        else if (playerRef.current) void moveTo(playerRef.current, at);
      };

      /**
       * Waits a while, or until everything there is has been read.
       *
       * A timer would be the plain way to wait, but Android stops timers when
       * the screen is off. The player goes on reporting its position there, so
       * each of its reports is used to look at the clock. The wait ends with
       * the first report after `RETRY_MS`, or at once if the sound runs out or
       * the reading is stopped.
       *
       * @param since - when the piece was asked for, in milliseconds since
       * 1970. A request that took long before it failed has used up part of the
       *       wait already.
       */
      const whileReading = (since: number) =>
        new Promise<void>((resolve) => {
          onPlayer = () => {
            if (!waiting && !ac.signal.aborted && Date.now() - since < RETRY_MS) return;
            onPlayer = null;
            resolve();
          };
          ac.signal.addEventListener("abort", () => onPlayer?.(), { once: true });
          onPlayer();
        });

      /**
       * Asks the server for one piece as sound.
       *
       * @param piece - plain text, at most as long as `speechPieces` makes
       *   them.
       * @returns the sound as an MP3 file.
       * @throws ApiError if the server refuses, with its code.
       * @throws whatever the request throws without a connection or when it is
       *   stopped.
       */
      const load = async (piece: string) => {
          const res = await authFetch(`${getApiBase()}/api/tts`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: piece }),
            signal: ac.signal,
          });
          if (!res.ok)
            throw apiError(
              res.status,
              await res.text().catch(() => ""),
              i18n.t("chat.speech.playFailed"),
              "tts",
            );
          return res.arrayBuffer();
      };

      try {
        // With the screen off, too, and nothing else playing over it.
        await setAudioModeAsync({
          playsInSilentMode: true,
          allowsRecording: false,
          shouldPlayInBackground: true,
          interruptionMode: "doNotMix",
        }).catch((error) => noteError("speech", "could not set the sound for the background", error));
        if (ac.signal.aborted) return;

        for (const [index, piece] of pieces.entries()) {
          let buf: ArrayBuffer | undefined;
          while (!buf) {
            const asked = Date.now();
            try {
              buf = await load(piece);
            } catch (error) {
              // A lost connection must not end a long story: there is still
              // sound to play, and time to ask again.
              if (ac.signal.aborted || waiting) throw error;
              noteErrorKind("speech", "asks again for a piece of a message", error, { piece: index });
              await whileReading(asked);
            }
            if (ac.signal.aborted) return;
          }

          const file = new FsFile(
            Paths.cache,
            `tts-${id.replace(/[^a-zA-Z0-9_-]/g, "_")}-${Date.now()}-${index}.mp3`,
          );
          try {
            file.create();
          } catch {
            // file may already exist after a prior leak; overwrite via write below
          }
          file.writeSync(new Uint8Array(buf));
          if (ac.signal.aborted) {
            try {
              file.delete();
            } catch (error) {
              noteErrorKind("speech", "could not remove the sound file", error);
              // ignore
            }
            return;
          }
          sounds.push({ file, bytes: buf.byteLength });
          allLoaded = sounds.length === pieces.length;
          if (waiting) open(index);
        }
      } catch (err) {
        // It was stopped, and another message may be playing by now.
        if (ac.signal.aborted) return;
        noteErrorKind("speech", "could not play a message", err, { size: text.length });
        fail(
          networkErrorMessage(err),
          err instanceof ApiError ? err.code : undefined,
        );
      }
    },
    [activeId, closePlayer, stop, teardown],
  );

  /**
   * Pauses the reading. Pieces that are missing go on loading. While the next
   * piece is still awaited, the pause lasts too: that piece then waits at its
   * start until `resume`.
   *
   * If the player refuses, the whole reading ends, because the voice would
   * otherwise go on in spite of the button. When nothing is being read, it does
   * nothing.
   */
  const pause = useCallback(() => {
    // Nothing is being read.
    if (!abortRef.current) return;
    pausedRef.current = true;
    try {
      playerRef.current?.pause();
      setStatus("paused");
    } catch (error) {
      noteError("speech", "could not pause", error);
      stop();
    }
  }, [stop]);

  /**
   * Goes on where it was paused. While the next piece is still loading, there is
   * nothing to play yet, so the status says "loading" and the piece starts by
   * itself once it is there.
   *
   * If the player refuses, the reading ends, so that the next press on the
   * message starts it anew. When nothing is being read, it does nothing.
   */
  const resume = useCallback(() => {
    if (!abortRef.current) return;
    pausedRef.current = false;
    if (waitsRef.current()) {
      setStatus("loading");
      return;
    }
    const p = playerRef.current;
    if (!p) return;
    try {
      p.play();
      setStatus("playing");
    } catch (error) {
      noteError("speech", "could not go on playing", error);
      stop();
    }
  }, [stop]);

  /**
   * Moves to a place in the message, in seconds from its beginning. The screen
   * shows it at once, without waiting for the player's next report.
   *
   * In the piece that is open, only the player moves. If it refuses, that is
   * noted and the reading goes on where it was. A place in another piece opens
   * that piece. If that fails, the reading ends with a text for the person.
   *
   * What was paused stays paused at the new place, even if that is in another
   * piece, and even if it was the lock screen that paused it, which only the
   * shown status tells.
   */
  const seek = useCallback((seconds: number) => {
    if (!seekRef.current) return;
    if (status === "paused") pausedRef.current = true;
    try {
      seekRef.current(seconds);
      setCurrentTime(seconds);
    } catch (error) {
      noteError("speech", "could not move to another place", error);
      // ignore — next status update will reconcile
    }
  }, [status]);

  /**
   * Reads the last message again from its beginning, after an error. Does
   * nothing if there is none.
   */
  const retry = useCallback(() => {
    const last = lastPlayedRef.current;
    if (!last) return;
    void play(last.id, last.text);
  }, [play]);

  return {
    activeId,
    status,
    currentTime,
    duration,
    error,
    canRetry: ![
      "speech_disabled",
      "speech_not_configured",
      "speech_provider_auth",
    ].includes(errorCode ?? ""),
    play,
    pause,
    resume,
    seek,
    stop,
    retry,
  };
}

function networkErrorMessage(err: unknown): string {
  return getErrorMessage(err, i18n.t("chat.speech.playFailed"));
}
