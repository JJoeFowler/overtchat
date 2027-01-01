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
import { useCallback, useState } from "react";
import { authFetch, getApiBase } from "@/lib/api";
import { noteErrorKind } from "@/lib/noteFailures";

export type DictationStatus = "idle" | "recording" | "transcribing";

export type DictationError =
  | { kind: "permission" }
  | { kind: "unsupported" }
  | { kind: "stt_unavailable"; role?: "admin" | "user"; code?: SpeechErrorCode }
  | { kind: "empty" }
  | { kind: "other"; message: string };

export function useDictation(onResult: (text: string) => void) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [status, setStatus] = useState<DictationStatus>("idle");
  const [error, setError] = useState<DictationError | null>(null);

  const start = useCallback(async () => {
    setError(null);
    const perm = await requestRecordingPermissionsAsync().catch((error) => {
      noteError("dictation", "could not ask for the microphone", error);
      return null;
    });
    if (!perm?.granted) {
      setError({ kind: "permission" });
      return;
    }

    try {
      await setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: true,
      });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setStatus("recording");
    } catch (e) {
      noteError("dictation", "could not start recording", e);
      await setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: false,
      }).catch((error) => noteError("dictation", "could not set the sound back", error));
      setError({
        kind: "other",
        message: getErrorMessage(
          e,
          i18n.t("chat.mobile.dictation.startFailed"),
        ),
      });
      setStatus("idle");
    }
  }, [recorder]);

  const stop = useCallback(async () => {
    if (status !== "recording") return;
    try {
      await recorder.stop();
    } catch (e) {
      noteError("dictation", "could not stop recording", e);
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
      form.append("file", fsFile as unknown as Blob, "dictation.m4a");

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
      try {
        if (uri) new FsFile(uri).delete();
      } catch (e) {
        noteErrorKind("dictation", "could not remove the recording", e);
        // best-effort cleanup
      }
    }
  }, [recorder, onResult, status]);

  return {
    status,
    error,
    start,
    stop,
    clearError: () => setError(null),
  };
}
