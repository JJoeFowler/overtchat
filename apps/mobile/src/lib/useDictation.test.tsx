import React, { act } from "react";
import { requestRecordingPermissionsAsync, setAudioModeAsync } from "expo-audio";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@overtchat/shared/i18n";
import { useDictation } from "@/lib/useDictation";
import { fail, failure, reset, show } from "@/testing/fakes";
import { expectKind, expectNote, log, startLog } from "@/testing/notes";

const { request, remove, recorder } = vi.hoisted(() => ({
  request: vi.fn(),
  remove: vi.fn(),
  recorder: {
    uri: null as string | null,
    prepareToRecordAsync: vi.fn(),
    record: vi.fn(),
    stop: vi.fn(),
  },
}));
vi.mock("react-native", async () => (await import("@/testing/fakes")).reactNative());
vi.mock("@/lib/api", () => ({ authFetch: request, getApiBase: () => "https://chat.example" }));
vi.mock("expo-audio", () => ({
  RecordingPresets: {},
  requestRecordingPermissionsAsync: vi.fn(),
  setAudioModeAsync: vi.fn(),
  useAudioRecorder: () => recorder,
}));
vi.mock("expo-file-system", () => ({
  File: class extends Blob {
    constructor() {
      super();
    }
    delete = remove;
  },
}));

const heard = vi.fn();
let dictation: ReturnType<typeof useDictation>;
function Host() {
  dictation = useDictation(heard);
  return null;
}
const start = () => act(() => dictation.start());
const stop = () => act(() => dictation.stop());

beforeEach(async () => {
  startLog();
  vi.resetAllMocks();
  recorder.uri = "file:///cache/private.m4a";
  vi.mocked(requestRecordingPermissionsAsync).mockResolvedValue({ granted: true } as never);
  vi.mocked(setAudioModeAsync).mockResolvedValue(undefined);
  request.mockImplementation(async () => Response.json({ text: "words said" }));
  await show(<Host />);
});
afterEach(async () => {
  await reset();
  expect(JSON.stringify(log())).not.toMatch(/words said|private\.m4a/);
});

it("notes a microphone it could not ask for", async () => {
  vi.mocked(requestRecordingPermissionsAsync).mockRejectedValue(failure);
  await start();
  expectNote("dictation", "could not ask for the microphone", { code: "E_TEST" });
  expect(dictation).toMatchObject({ status: "idle", error: { kind: "permission" } });
});

it("notes a recording that does not start and a sound mode that stays, and says so", async () => {
  recorder.prepareToRecordAsync.mockImplementation(fail);
  vi.mocked(setAudioModeAsync).mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure);
  await start();
  expectNote("dictation", "could not start recording", { code: "E_TEST" });
  expectNote("dictation", "could not set the sound back", { code: "E_TEST" });
  expect(dictation).toMatchObject({ status: "idle", error: { kind: "other", message: i18n.t("chat.mobile.dictation.startFailed") } });
});

it("sends what was recorded although stopping, the sound mode and the clean-up fail", async () => {
  await start();
  recorder.stop.mockImplementation(fail);
  vi.mocked(setAudioModeAsync).mockRejectedValue(failure);
  remove.mockImplementation(() => {
    throw failure;
  });
  await stop();
  expectNote("dictation", "could not stop recording", { code: "E_TEST" });
  expectNote("dictation", "could not set the sound back", { code: "E_TEST" });
  expectNote("dictation", "could not remove the recording", { error: "RangeError: " });
  expect(heard).toHaveBeenCalledExactlyOnceWith("words said");
  expect(dictation).toMatchObject({ status: "idle", error: null });
});

it("notes that there was no recording", async () => {
  await start();
  recorder.uri = null;
  await stop();
  expectNote("dictation", "there was no recording");
  expect(request).not.toHaveBeenCalled();
  expect(dictation.status).toBe("idle");
});

it("notes a recording it could not send, and says so", async () => {
  await start();
  request.mockImplementation(fail);
  await stop();
  expectKind("dictation", "could not send the recording", failure);
  expect(dictation).toMatchObject({ status: "idle", error: { kind: "other", message: i18n.t("chat.dictation.errors.transcribeFailed") } });
});

it("notes an answer it could not read, without the answer", async () => {
  await start();
  request.mockImplementation(async () => new Response("words said"));
  await stop();
  expectNote("dictation", "could not read the answer", { error: "SyntaxError: " });
  expect(dictation).toMatchObject({ status: "idle", error: { kind: "other" } });
  expect(heard).not.toHaveBeenCalled();
});
