"use client";

import { ApiError, apiError, getErrorMessage } from "@overtchat/shared";
import { i18n } from "@overtchat/shared/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { speechPieces } from "@overtchat/shared/speech-pieces";
import { apiUrl } from "@/lib/api-url";

export type SpeechStatus = "idle" | "loading" | "playing" | "paused";

const MIME = "audio/mpeg";

type MSCtor = typeof MediaSource & { isTypeSupported(t: string): boolean };

// Safari 17.1+ only streams audio through ManagedMediaSource, not MediaSource.
function getMediaSourceCtor(): MSCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    ManagedMediaSource?: MSCtor;
    MediaSource?: MSCtor;
  };
  const C = w.ManagedMediaSource ?? w.MediaSource;
  if (!C || typeof C.isTypeSupported !== "function") return null;
  return C.isTypeSupported(MIME) ? C : null;
}

/**
 * Reads one message aloud at a time.
 *
 * `activeId`, `status`, `canSeek` and the error are state, because the buttons
 * and the player show them. Everything that belongs to the running playback is
 * in refs, so that `teardown` can end it at any moment: the audio element,
 * which the caller puts on the page, the address of the sound, the source that
 * is being filled, and what stops the requests.
 *
 * - `play` starts a message, or stops it if it is the one that plays. It ends
 *   the previous one first. A message without anything to say does no more than
 *   that. The sound is played while it still arrives. Browsers that can't do
 *   that get the whole message at once. It must be called directly in the tap,
 *   without waiting for anything before, or a phone's browser refuses the
 *   sound.
 * - `stop` ends the playback, clears the error and forgets the message, so
 *   `retry` has nothing to repeat. The end of the sound and leaving the page do
 *   the same.
 * - `retry` starts the last message again after a failure, which doesn't forget
 *   it.
 * - `canSeek` turns true when all of the sound is there. It stays false for a
 *   message so long that its beginning had to be given up.
 *
 * The player's own buttons work directly on the audio element. Its events keep
 * `status` right.
 *
 * A playback that doesn't start is noted in the log and shown to the person.
 * One that is ended before the browser has begun to play it is neither: that is
 * a stop and no failure.
 *
 * @returns The state, the functions above, and `audioRef` for the `<audio>`
 *   element. `canRetry` is false when only an administrator can solve the
 *   problem: reading aloud is switched off or not set up, or the service
 *   refuses the key.
 */
export function useSpeech() {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [status, setStatus] = useState<SpeechStatus>("idle");
  // While streaming, audio.duration is Infinity and seeking corrupts the
  // source buffer; flips true once endOfStream() (or the blob load) completes.
  const [canSeek, setCanSeek] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string>();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const mediaSourceRef = useRef<MediaSource | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastPlayedRef = useRef<{ id: string; text: string } | null>(null);

  const teardown = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    const ms = mediaSourceRef.current;
    if (ms && ms.readyState === "open") {
      try {
        ms.endOfStream();
      } catch {
        // Not noted: the source may already be closing, which is what is wanted.
      }
    }
    mediaSourceRef.current = null;
    const audio = audioRef.current;
    if (audio) {
      // Clear before pause()/load() so teardown's pause event doesn't bounce
      // status back to "paused" after we set "idle".
      audio.onended = null;
      audio.onerror = null;
      audio.onpause = null;
      audio.onplay = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    setActiveId(null);
    setStatus("idle");
    setCanSeek(false);
  }, []);

  const stop = useCallback(() => {
    teardown();
    setError(null);
    setErrorCode(undefined);
    lastPlayedRef.current = null;
  }, [teardown]);

  useEffect(() => stop, [stop]);

  // Must run synchronously in a user-gesture handler — mobile browsers reject
  // Audio.play() if any await lands between the tap and the call.
  const play = useCallback(
    (id: string, text: string) => {
      if (activeId === id) {
        stop();
        return;
      }
      stop();
      if (!speechPieces(text).length) return;
      const audio = audioRef.current;
      if (!audio) {
        console.warn("useSpeech: audioRef not attached");
        return;
      }

      lastPlayedRef.current = { id, text };

      const ac = new AbortController();
      abortRef.current = ac;
      setActiveId(id);
      setStatus("loading");

      const fail = (msg: string, code?: string) => {
        teardown();
        setError(msg);
        setErrorCode(code);
      };

      // Wired once so external controls (media-chrome's pause button) keep
      // status in sync.
      audio.onended = () => stop();
      audio.onerror = () => fail(i18n.t("chat.speech.playbackFailed"));
      audio.onpause = () => {
        if (audio.src && !audio.ended) setStatus("paused");
      };
      audio.onplay = () => setStatus("playing");

      const MSCtor = getMediaSourceCtor();
      if (!MSCtor) {
        // iOS < 17.1: no MSE, so play() can't fire inside the gesture and
        // mobile autoplay will likely block. Unavoidable.
        void playBlobFallback(audio, text, ac, {
          setUrl: (u) => (urlRef.current = u),
          onComplete: () => setCanSeek(true),
          onError: fail,
        });
        return;
      }

      const mediaSource = new MSCtor();
      mediaSourceRef.current = mediaSource;
      const url = URL.createObjectURL(mediaSource);
      urlRef.current = url;

      audio.src = url;
      audio.play().catch((error) => {
        // Stopped meanwhile: the browser refuses a start that was taken back.
        // That is no failure, and `fail` would end what is played by now.
        if (ac.signal.aborted) return;
        noteErrorKind("speech", "starting the playback failed", error);
        fail(i18n.t("chat.speech.startPlaybackFailed"));
      });

      void streamIntoMediaSource(audio, mediaSource, text, ac, {
        onComplete: () => setCanSeek(true),
        onError: fail,
      });
    },
    [activeId, stop, teardown],
  );

  const retry = useCallback(() => {
    const last = lastPlayedRef.current;
    if (!last) return;
    play(last.id, last.text);
  }, [play]);

  return {
    activeId,
    status,
    canSeek,
    error,
    canRetry: ![
      "speech_disabled",
      "speech_not_configured",
      "speech_provider_auth",
    ].includes(errorCode ?? ""),
    play,
    stop,
    retry,
    audioRef,
  };
}

/** How much of what was heard stays when room is needed. */
const KEEP_HEARD_SECONDS = 20;

/**
 * Asks the server for the sound of one piece of a message.
 *
 * @param piece - Its text. The server takes at most 5,000 characters.
 * @param ac - Stops the request when the playback ends.
 * @returns The answer. Its body may still be arriving.
 * @throws {ApiError} When the server refuses, with its message and code.
 * @throws {unknown} The browser's own error: an `AbortError` when it was
 *   stopped, a `TypeError` when the server can't be reached.
 */
async function fetchPiece(piece: string, ac: AbortController): Promise<Response> {
  const res = await fetch(apiUrl("/api/tts"), {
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
  return res;
}

/**
 * Plays a message while its sound still arrives.
 *
 * The message is read in pieces: a long one takes a while to turn into sound,
 * and the server takes only 5,000 characters at a time. The next piece is asked
 * for when the one before has arrived completely. It doesn't wait until that
 * one has been heard, so that the sound can be there in time.
 *
 * 1. Waits until the source can be filled. A stop is silent, during this wait
 *    and later.
 * 2. Puts the sound of all pieces, one after another, into `queue`. The buffer
 *    takes one chunk at a time, so `pump` hands over the next when it is ready.
 * 3. When the last piece is through and the queue is empty, it closes the
 *    source, so that the player knows the length.
 *
 * A browser holds only so much sound. When it is full, `pump` puts the chunk
 * back and removes what was heard longer than 20 seconds ago. If there is
 * nothing to remove yet, it waits until the player has moved on.
 *
 * @param audio - The player. Its position tells what was heard.
 * @param mediaSource - The source that the player already has.
 * @param text - The message with its Markdown. It must have something to say.
 * @param ac - Ends everything when the playback is stopped.
 * @param h - `onComplete` is called when all of the sound is in the buffer and
 *   none was given up. `onError` gets a message for the person and the server's
 *   code, and the failure is noted in the log.
 * @returns Resolves when all sound has arrived, or after a stop or a failure.
 *   What still waits in the queue then is handed over afterwards. Never
 *   rejects.
 */
async function streamIntoMediaSource(
  audio: HTMLAudioElement,
  mediaSource: MediaSource,
  text: string,
  ac: AbortController,
  h: { onComplete: () => void; onError: (msg: string, code?: string) => void },
): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      if (mediaSource.readyState === "open") return resolve();
      mediaSource.addEventListener("sourceopen", () => resolve(), {
        once: true,
      });
      mediaSource.addEventListener(
        "error",
        () => reject(new Error("MediaSource error")),
        { once: true },
      );
      ac.signal.addEventListener(
        "abort",
        // The reason a stopped request gives too, so the check below knows both.
        () => reject(ac.signal.reason),
        { once: true },
      );
    });
    if (ac.signal.aborted) return;

    const pieces = speechPieces(text);
    let res = await fetchPiece(pieces[0]!, ac);
    if (!res.body) throw new Error("The speech service returned empty audio.");

    const sb = mediaSource.addSourceBuffer(MIME);
    const queue: BufferSource[] = [];
    let closing = false;
    // Whether the beginning was removed. The person can't go back to it, so the
    // player must not offer to seek.
    let forgotten = false;

    const pump = () => {
      if (sb.updating || queue.length === 0) return;
      const chunk = queue.shift()!;
      try {
        sb.appendBuffer(chunk);
      } catch (error) {
        if (error instanceof DOMException && error.name === "QuotaExceededError") {
          // A browser holds only so much sound, and a long story is more. What
          // was heard makes room for the rest.
          queue.unshift(chunk);
          const heard = audio.currentTime - KEEP_HEARD_SECONDS;
          if (heard > 0 && sb.buffered.length > 0 && sb.buffered.start(0) < heard) {
            forgotten = true;
            sb.remove(0, heard);
          } else audio.addEventListener("timeupdate", pump, { once: true, signal: ac.signal });
          return;
        }
        noteErrorKind("speech", "playing a piece of audio failed", error);
        h.onError(i18n.t("chat.speech.audioBufferError"));
      }
    };
    sb.addEventListener("updateend", () => {
      if (queue.length > 0) pump();
      else if (closing && mediaSource.readyState === "open") {
        try {
          mediaSource.endOfStream();
          if (!forgotten) h.onComplete();
        } catch {
          // Not noted: already closed, so the sound has its end.
        }
      }
    });

    let reader = res.body.getReader();
    let piece = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (ac.signal.aborted) return;
      // This piece is through. The next one's sound goes into the same buffer.
      if (done && ++piece < pieces.length) {
        res = await fetchPiece(pieces[piece]!, ac);
        if (!res.body) throw new Error("The speech service returned empty audio.");
        reader = res.body.getReader();
        continue;
      }
      if (done) {
        closing = true;
        if (!sb.updating && queue.length === 0 && mediaSource.readyState === "open") {
          try {
            mediaSource.endOfStream();
            if (!forgotten) h.onComplete();
          } catch {
            // Not noted: already closed, so the sound has its end.
          }
        }
        return;
      }
      if (value) {
        queue.push(value as BufferSource);
        pump();
      }
    }
  } catch (err) {
    if (ac.signal.aborted) return;
    noteErrorKind("speech", "reading aloud failed", err);
    console.error("TTS stream error:", err);
    h.onError(
      networkErrorMessage(err),
      err instanceof ApiError ? err.code : undefined,
    );
  }
}

/**
 * Plays a message after all of its sound has arrived, for browsers that can't
 * play it earlier.
 *
 * The pieces are asked for one after another and put together into one sound,
 * which works because MP3 files can simply follow each other. The person waits
 * longer than with `streamIntoMediaSource`, but can seek from the start.
 *
 * @param audio - The player.
 * @param text - The message with its Markdown.
 * @param ac - Stops the requests when the playback ends.
 * @param h - `setUrl` gets the address of the sound, so that it can be released
 *   later. `onComplete` is called when it is ready. `onError` gets a message
 *   for the person and the server's code, and the failure is noted in the log.
 * @returns Resolves when the playback has started, or after a stop or a
 *   failure. Never rejects.
 */
async function playBlobFallback(
  audio: HTMLAudioElement,
  text: string,
  ac: AbortController,
  h: {
    setUrl: (u: string) => void;
    onComplete: () => void;
    onError: (msg: string, code?: string) => void;
  },
): Promise<void> {
  try {
    const sounds: Blob[] = [];
    for (const piece of speechPieces(text)) {
      sounds.push(await (await fetchPiece(piece, ac)).blob());
    }
    const blob = new Blob(sounds, { type: MIME });
    if (ac.signal.aborted) return;
    const url = URL.createObjectURL(blob);
    h.setUrl(url);
    audio.src = url;
    h.onComplete();
    await audio.play();
  } catch (err) {
    if (ac.signal.aborted) return;
    noteErrorKind("speech", "reading aloud failed", err);
    console.error("TTS error:", err);
    h.onError(
      networkErrorMessage(err),
      err instanceof ApiError ? err.code : undefined,
    );
  }
}

function networkErrorMessage(err: unknown): string {
  return getErrorMessage(err, i18n.t("chat.speech.playFailed"));
}
