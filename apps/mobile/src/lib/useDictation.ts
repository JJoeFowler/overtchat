import {
  apiError,
  getErrorMessage,
  isSpeechErrorCode,
  speechErrorMessage,
  type SpeechErrorCode,
} from "@overtchat/shared";
import { i18n } from "@overtchat/shared/i18n";
import { note, noteError } from "@overtchat/shared/diagnostics";
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from "expo-audio";
import { File as FsFile } from "expo-file-system";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { authFetch, getApiBase } from "@/lib/api";
import { followRecording } from "@/lib/liveDictation";
import { noteErrorKind } from "@/lib/noteFailures";
import { useOnScreenState } from "@/lib/onScreen";

/**
 * Whether words can be shown while recording. That needs a recording in ADTS, a
 * format that can be read while it is still being written, and it is set up for
 * Android only.
 */
const isLive = Platform.OS === "android";

/**
 * How a dictation is recorded. On Android as AAC in ADTS, with one channel and
 * 64 kilobits a second: plenty for speech, and small enough to send every two
 * seconds. Elsewhere the library's own setting, an .m4a file.
 */
const RECORDING = isLive
  ? {
      ...RecordingPresets.HIGH_QUALITY,
      extension: ".aac",
      numberOfChannels: 1,
      bitRate: 64_000,
      android: { outputFormat: "aac_adts", audioEncoder: "aac" } as const,
    }
  : RecordingPresets.HIGH_QUALITY;

export type DictationStatus = "idle" | "recording" | "transcribing";

export type DictationError =
  | { kind: "permission" }
  | { kind: "unsupported" }
  | { kind: "stt_unavailable"; role?: "admin" | "user"; code?: SpeechErrorCode }
  | { kind: "empty" }
  | { kind: "other"; message: string };

/**
 * Removes a recording from the phone. It holds somebody's words, so it must not
 * stay longer than needed. A failure is only noted.
 *
 * @param uri - the address of its file, or empty if there is none.
 */
function removeRecording(uri: string): void {
  try {
    if (uri) new FsFile(uri).delete();
  } catch (error) {
    noteErrorKind("dictation", "could not remove the recording", error);
  }
}

/**
 * Records speech and turns it into text, for the microphone button of a message
 * box.
 *
 * The state goes from "idle" to "recording" (`start`), then to "transcribing"
 * (`stop`), and back. The recorder belongs to the hook, so leaving the screen
 * ends the recording with it. An effect then ends the live words, sets the sound
 * back and removes the file, so what was recorded is thrown away. A recording
 * that was stopped before that is still sent.
 *
 * Whatever the phone or the connection throws is noted, and `authFetch` notes a
 * refusal by the server. A failure that costs the person the text is also in
 * `error`, to be shown. The one exception is a recording that left no file,
 * which is only noted. The recording is removed from the phone after it was
 * sent, also when that failed.
 *
 * @param onResult - Called with the trimmed text, once for each recording in
 *   which words were recognized.
 * @returns `status`; `error`, until the next start or `clearError`; `liveText`,
 *   only a preview; and the functions `start`, `stop` and `clearError`.
 */
export function useDictation(onResult: (text: string) => void) {
  const recorder = useAudioRecorder(RECORDING);
  const [status, setStatus] = useState<DictationStatus>("idle");
  const [error, setError] = useState<DictationError | null>(null);
  const [liveText, setLiveText] = useOnScreenState("");
  // Ends the live words. A ref and not state, because nothing is drawn from it.
  const stopFollowing = useRef<(() => void) | null>(null);
  /**
   * The address of the recording that nobody has ended yet, or null. The shown
   * status comes too late for this: it only changes after stopping, so a second
   * tap would still see "recording". A recording without a file has an empty
   * address.
   */
  const running = useRef<string | null>(null);
  /** Whether a start is under way, from the tap until it records or has failed. */
  const starting = useRef(false);
  /** Whether the screen has been left, for a start that is still under way. */
  const gone = useRef(false);
  // Leaving the screen throws the recording away. The recorder ends by itself
  // then, but the phone would stay set up for recording, and the file on it.
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      stopFollowing.current?.();
      const uri = running.current;
      if (uri === null) return;
      running.current = null;
      note("dictation", "the screen was left while recording");
      void setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false })
        .catch((error) => noteError("dictation", "could not set the sound back", error))
        .then(() => removeRecording(uri));
    };
  }, []);

  /**
   * Asks for the microphone and starts recording. Does nothing while another
   * start is under way or a recording runs. The shown status stays "idle" until
   * the recording has begun, so a quick second tap gets here as well. It would
   * prepare the same recorder again, in the middle of the first start.
   *
   * 1. Permission comes first. Refused, or not even askable, ends in the error
   *    "permission".
   * 2. The phone's sound is set to recording, the recorder is prepared, and it
   *    starts. The words of the last recording are cleared.
   * 3. On Android, the live words begin. The address of the file is only known
   *    after preparing.
   *
   * If step 2 or 3 fails, the sound is set back, since the phone would
   * otherwise stay in its recording mode, and the error is noted and shown.
   *
   * The screen can also be left before the recording begins. Then nothing is
   * recorded, the sound is set back, and the file that preparing has made is
   * removed. That is noted as what it is and not as a failure. If the recorder
   * went away with the screen while it was being prepared, the address of its
   * file isn't known, and an empty file can stay in the app's cache.
   */
  const start = useCallback(async () => {
    if (starting.current || running.current !== null) return;
    starting.current = true;
    try {
      await begin();
    } finally {
      starting.current = false;
    }

    async function begin() {
      setError(null);
      const perm = await requestRecordingPermissionsAsync().catch((error) => {
        noteError("dictation", "could not ask for the microphone", error);
        return null;
      });
      // Left while the phone asked: nothing has begun yet.
      if (gone.current) return;
      if (!perm?.granted) {
        setError({ kind: "permission" });
        return;
      }

      let prepared = "";
      try {
        await setAudioModeAsync({
          playsInSilentMode: true,
          allowsRecording: true,
        });
        await recorder.prepareToRecordAsync();
        prepared = recorder.uri ?? "";
        // Left meanwhile: the block below sets the sound back.
        if (gone.current) throw new Error("the screen was left");
        recorder.record();
        running.current = prepared;
        setLiveText("");
        if (isLive && recorder.uri)
          stopFollowing.current = followRecording(recorder.uri, setLiveText);
        setStatus("recording");
      } catch (e) {
        const left = gone.current;
        if (left) note("dictation", "the screen was left before the recording began");
        else noteError("dictation", "could not start recording", e);
        await setAudioModeAsync({
          playsInSilentMode: true,
          allowsRecording: false,
        }).catch((error) => noteError("dictation", "could not set the sound back", error));
        removeRecording(prepared);
        if (left) return;
        setError({
          kind: "other",
          message: getErrorMessage(
            e,
            i18n.t("chat.mobile.dictation.startFailed"),
          ),
        });
        setStatus("idle");
      }
    }
  }, [recorder]);

  /**
   * Ends the recording and sends all of it to be transcribed. Does nothing if
   * there is no recording that nobody has ended yet. That is asked of `running`
   * and not of the state, which only changes after step 2, so a second tap
   * before that doesn't send the recording twice.
   *
   * 1. The live words end first, so that no late preview arrives after the
   *    final text.
   * 2. The recorder stops and the sound is set back. If either fails, that is
   *    noted and it goes on: what was recorded so far may still be fine, and it
   *    is all the person has.
   * 3. Without a file there is nothing to send, and it ends without a message.
   * 4. The file is sent. Its name tells the server the format. The server's
   *    reason for a refusal is shown, with a special error when speech
   *    recognition itself is the trouble, for example because it is switched
   *    off or can't be reached.
   * 5. The text goes to `onResult`. A recording without words gives the error
   *    "empty".
   *
   * In every case from step 4 on, the state goes back to "idle" and the
   * recording is removed.
   */
  const stop = useCallback(async () => {
    if (running.current === null) return;
    running.current = null;
    stopFollowing.current?.();
    stopFollowing.current = null;
    try {
      await recorder.stop();
    } catch (e) {
      noteError("dictation", "could not stop recording", e);
      // What was recorded so far may still be fine.
      // ignore — fall through to upload using whatever uri exists
    }
    await setAudioModeAsync({
      playsInSilentMode: true,
      allowsRecording: false,
    }).catch((e) => noteError("dictation", "could not set the sound back", e));

    const uri = recorder.uri;
    if (!uri) {
      note("dictation", "there was no recording");
      setStatus("idle");
      return;
    }

    setStatus("transcribing");

    try {
      const fsFile = new FsFile(uri);
      const form = new FormData();
      form.append("file", fsFile as unknown as Blob, isLive ? "dictation.aac" : "dictation.m4a");

      const res = await authFetch(`${getApiBase()}/api/transcribe`, {
        method: "POST",
        body: form,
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

      const j = (await res.json().catch((e) => {
        noteErrorKind("dictation", "could not read the answer", e);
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
      noteErrorKind("dictation", "could not send the recording", e);
      setError({
        kind: "other",
        message: getErrorMessage(
          e,
          i18n.t("chat.dictation.errors.transcribeFailed"),
        ),
      });
    } finally {
      setStatus("idle");
      removeRecording(uri);
    }
  }, [recorder, onResult]);

  return {
    status,
    error,
    /** What was said so far, until the text of the whole recording is there. */
    liveText: status === "idle" ? "" : liveText,
    start,
    stop,
    clearError: () => setError(null),
  };
}
