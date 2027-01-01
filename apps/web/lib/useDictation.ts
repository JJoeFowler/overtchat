"use client";

import {
  apiError,
  getErrorMessage,
  isSpeechErrorCode,
  speechErrorMessage,
  type SpeechErrorCode,
} from "@overtchat/shared";
import { i18n } from "@overtchat/shared/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { apiUrl } from "@/lib/api-url";

/**
 * What the microphone button shows. "starting" lasts from the press until the
 * browser has opened the microphone, which takes as long as the person needs to
 * answer its question. Nothing is recorded then, but it can be stopped.
 */
export type DictationStatus = "idle" | "starting" | "recording" | "transcribing";

export type DictationError =
  | { kind: "permission" }
  | { kind: "insecure_context" }
  | { kind: "unsupported" }
  | { kind: "stt_unavailable"; role?: "admin" | "user"; code?: SpeechErrorCode }
  | { kind: "empty" }
  | { kind: "other"; message: string };

/** Handle returned by {@link useDictation}. */
export interface Dictation {
  status: DictationStatus;
  error: DictationError | null;
  start: () => Promise<void>;
  stop: () => void;
  cancel: () => void;
  clearError: () => void;
}

/**
 * The kinds of recording that are tried, best first. The first one that the
 * browser can make is used.
 */
const PREFERRED_MIME = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
];

function pickMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  for (const m of PREFERRED_MIME) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return undefined;
}

/**
 * Records what the person says and has it turned into text after the recording.
 *
 * `status` and `error` are state, because the buttons show them. The recorder,
 * the microphone and the recorded pieces are refs: they change while nothing
 * has to be drawn, and the recorder's handlers need them as they are at that
 * moment.
 *
 * 1. `start` checks that the browser can record. Without a secure address it
 *    can't, and that has an error of its own (`insecure_context`), since the
 *    person can do something about it. Without a microphone interface or a kind
 *    of recording from `PREFERRED_MIME`, the error is `unsupported`. Then it
 *    opens the microphone, with one channel and the browser's removal of echo
 *    and noise and its level control. Whatever keeps the microphone from
 *    opening is shown as `permission`. A recorder that then doesn't start is
 *    `other`, and the microphone is switched off again.
 * 2. `stop` ends the recording. The recorder hands over its last piece, the
 *    microphone is switched off, and the whole recording goes to
 *    `/api/transcribe` as the file `dictation.webm`, `.m4a` or `.ogg`. While the
 *    browser still asks for the microphone there is no recording yet, so `stop`
 *    then means that there won't be one.
 * 3. The text goes to `onResult`. A recording without any sound or without
 *    words is the error `empty`. A refusal with one of the speech codes is
 *    `stt_unavailable`, and everything else is `other` with a message, also an
 *    answer without a text.
 *
 * `cancel` ends the recording and throws it away, and so does leaving the page.
 * All three also work while the browser still asks for the microphone. Once the sound
 * is on its way to the server, neither stops it: its text still goes to
 * `onResult`.
 *
 * What goes wrong is shown with `error`. A microphone that doesn't open, a
 * recorder that doesn't start, an answer that isn't JSON and a request that fails are also noted in the log. A
 * refusal by the server is only shown.
 *
 * @param onResult - Takes the recognized text, without spaces around it.
 * @returns The state and the functions for the buttons.
 */
export function useDictation(onResult: (text: string) => void): Dictation {
  const [status, setStatus] = useState<DictationStatus>("idle");
  const [error, setError] = useState<DictationError | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  /**
   * The number of the newest recording that is still wanted. Each start takes
   * the next number and compares it later: "Cancel", leaving the page, a stop
   * before the recording began and another start all count up, so an older one
   * knows that it is over. That also
   * works while the browser still asks for the microphone, when there is no
   * recorder yet that could be stopped.
   */
  const attemptRef = useRef(0);

  const cleanupStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    recorderRef.current = null;
    chunksRef.current = [];
  }, []);

  // Leaving the page is a "Cancel". Letting go of the microphone also ends the
  // recorder, which then hands over its last piece and would send it.
  useEffect(
    () => () => {
      attemptRef.current += 1;
      cleanupStream();
    },
    [cleanupStream],
  );

  /**
   * Asks for the microphone and records until `stop` or `cancel`. The recorder's
   * end sends the sound and passes the text to `onResult`, unless the recording
   * was cancelled before the recorder ended. This never rejects, because its callers don't
   * wait for it: whatever fails ends up in `error`, with the microphone off.
   *
   * The state is "starting" while the browser asks, so that the button offers to
   * stop. Whoever ends the attempt meanwhile sets the state back, and this then
   * leaves it alone, as a newer attempt may already have its own.
   */
  const start = useCallback(async () => {
    setError(null);
    if (typeof window !== "undefined" && window.isSecureContext === false) {
      setError({ kind: "insecure_context" });
      return;
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      setError({ kind: "unsupported" });
      return;
    }
    const mimeType = pickMime();
    if (!mimeType) {
      setError({ kind: "unsupported" });
      return;
    }

    const attempt = ++attemptRef.current;
    setStatus("starting");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      noteErrorKind("dictation", "opening the microphone failed", error);
      // Nobody waits for this microphone any more, so there is nothing to say.
      if (attempt !== attemptRef.current) return;
      setStatus("idle");
      setError({ kind: "permission" });
      return;
    }

    // Allowed too late: the browser has already turned the microphone on.
    if (attempt !== attemptRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    chunksRef.current = [];
    streamRef.current = stream;

    /**
     * The microphone is on by now, so a recorder that can't be made or started
     * has to turn it off again. The person can try once more.
     */
    const failToStart = (error: unknown) => {
      noteErrorKind("dictation", "starting the recording failed", error);
      cleanupStream();
      setStatus("idle");
      setError({ kind: "other", message: i18n.t("chat.mobile.dictation.startFailed") });
    };

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType });
    } catch (error) {
      failToStart(error);
      return;
    }
    recorderRef.current = recorder;

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };

    recorder.onstop = async () => {
      const blob = new Blob(chunksRef.current, { type: mimeType });
      cleanupStream();

      const cancelled = attempt !== attemptRef.current;
      if (cancelled || blob.size === 0) {
        setStatus("idle");
        if (blob.size === 0 && !cancelled) {
          setError({ kind: "empty" });
        }
        return;
      }

      setStatus("transcribing");
      try {
        const ext = mimeType.includes("webm")
          ? "webm"
          : mimeType.includes("mp4")
            ? "m4a"
            : "ogg";
        const fd = new FormData();
        fd.append("file", blob, `dictation.${ext}`);
        const res = await fetch(apiUrl("/api/transcribe"), {
          method: "POST",
          body: fd,
        });

        if (!res.ok) {
          const failure = apiError(
            res.status,
            await res.text().catch(() => ""),
            i18n.t("chat.dictation.errors.transcribeFailed"),
            "stt",
          );
          setError(
            isSpeechErrorCode(failure.code)
              ? { kind: "stt_unavailable", code: failure.code }
              : { kind: "other", message: failure.message },
          );
          setStatus("idle");
          return;
        }

        const j = (await res.json().catch((error) => {
          noteErrorKind("dictation", "the transcript could not be read", error, { status: res.status });
          return null;
        })) as {
          text?: unknown;
        } | null;
        if (typeof j?.text !== "string") {
          setError({
            kind: "other",
            message: speechErrorMessage("stt", i18n.t, "speech_invalid_response"),
          });
          return;
        }
        const out = j.text.trim();
        if (out) onResult(out);
        else setError({ kind: "empty" });
      } catch (e) {
        noteErrorKind("dictation", "transcribing failed", e);
        setError({
          kind: "other",
          message: getErrorMessage(
            e,
            i18n.t("chat.dictation.errors.transcribeFailed"),
          ),
        });
      } finally {
        setStatus("idle");
      }
    };

    try {
      recorder.start();
    } catch (error) {
      failToStart(error);
      return;
    }
    setStatus("recording");
  }, [cleanupStream, onResult]);

  /**
   * Ends the recording, which is then sent. Without a recorder, the browser may
   * still be asking for the microphone. The attempt is then given up: `start`
   * sees by its number that it is over, and switches off a microphone that is
   * allowed later. While a recording is being sent, it does nothing.
   */
  const stop = useCallback(() => {
    const r = recorderRef.current;
    if (r) {
      if (r.state !== "inactive") r.stop();
      return;
    }
    attemptRef.current += 1;
    setStatus((current) => (current === "starting" ? "idle" : current));
  }, []);

  /**
   * Throws the recording away, also one that still waits for the microphone, and
   * clears the error. A sound that is already being sent isn't stopped.
   */
  const cancel = useCallback(() => {
    attemptRef.current += 1;
    const r = recorderRef.current;
    if (r && r.state !== "inactive") r.stop();
    setStatus("idle");
    setError(null);
  }, []);

  return {
    status,
    error,
    start,
    stop,
    cancel,
    clearError: () => setError(null),
  };
}
