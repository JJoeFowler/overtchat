/**
 * Tests of what a dictation does when a part of the phone or the server fails.
 * Somebody has just said something, so the first question is whether the words
 * survive, and the second is whether the log explains a failure without holding
 * what was said. After each test the whole log is searched for the words and
 * the file's name.
 *
 * The phone here is an Android one, so following the recording starts as well.
 * Its first round comes after two seconds, which no test here lasts; it has
 * tests of its own.
 */

import React, { act } from "react";
import { requestRecordingPermissionsAsync, setAudioModeAsync } from "expo-audio";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@overtchat/shared/i18n";
import { useDictation } from "@/lib/useDictation";
import { fail, failure, reset, show } from "@/testing/fakes";
import { expectKind, expectNote, log, startLog } from "@/testing/notes";

// The server, the removal of the file, and the recorder.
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

/** Receives the finished text, as the message box does. */
const heard = vi.fn();

/** What the hook returned when it was last drawn. */
let dictation: ReturnType<typeof useDictation>;

/**
 * The smallest component that uses the hook, because a hook can't run outside
 * of one. It keeps the result where the tests can reach it.
 */
function Host() {
  dictation = useDictation(heard);
  return null;
}

/** Starts a recording and waits until the component shows the new state. */
const start = () => act(() => dictation.start());

/** Ends the recording and waits until its text or an error is there. */
const stop = () => act(() => dictation.stop());

// Everything works at first, so each test breaks only what it is about.
beforeEach(async () => {
  startLog();
  vi.resetAllMocks();
  recorder.uri = "file:///cache/private.m4a";
  vi.mocked(requestRecordingPermissionsAsync).mockResolvedValue({ granted: true } as never);
  vi.mocked(setAudioModeAsync).mockResolvedValue(undefined);
  request.mockImplementation(async () => Response.json({ text: "words said" }));
  await show(<Host />);
});
// The promise of the log, checked for every test at once: neither what was said
// nor the file's name is ever in it.
afterEach(async () => {
  await reset();
  expect(JSON.stringify(log())).not.toMatch(/words said|private\.m4a/);
});

/**
 * Asking can fail by itself, which is not the same as a "no". Without a catch,
 * the button would do nothing at all and nobody would know why.
 */
it("notes a microphone it could not ask for", async () => {
  // Arrange: the question itself fails.
  vi.mocked(requestRecordingPermissionsAsync).mockRejectedValue(failure);

  // Act: tap the button.
  await start();

  // Assert: the note has the error's code, and the person sees the same as
  // after a "no", with the button ready again.
  expectNote("dictation", "could not ask for the microphone", { code: "E_TEST" });
  expect(dictation).toMatchObject({ status: "idle", error: { kind: "permission" } });
});

/**
 * Two failures at once: the recorder, and then the attempt to set the sound
 * back. The second must not hide the first, or the person would see a message
 * about the wrong thing.
 */
it("notes a recording that does not start and a sound mode that stays, and says so", async () => {
  // Arrange: the sound mode works the first time, for recording, and fails the
  // second time, for setting it back.
  recorder.prepareToRecordAsync.mockImplementation(fail);
  vi.mocked(setAudioModeAsync).mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure);

  // Act: tap the button.
  await start();

  // Assert: both are noted, and what is shown is about the recording.
  expectNote("dictation", "could not start recording", { code: "E_TEST" });
  expectNote("dictation", "could not set the sound back", { code: "E_TEST" });
  expect(dictation).toMatchObject({ status: "idle", error: { kind: "other", message: i18n.t("chat.mobile.dictation.startFailed") } });
});

/**
 * The button still shows "start" while the phone gets ready, so a quick second
 * tap is easy. Preparing the same recorder twice can break the first start.
 *
 * Catches: a second start beside the first, and a button that stays blocked
 * after a start that failed.
 */
it("starts one recording, however often start is tapped", async () => {
  // Arrange: a first attempt that failed.
  recorder.prepareToRecordAsync.mockImplementationOnce(fail);
  await start();
  recorder.prepareToRecordAsync.mockClear();

  // Act: two taps at once, and a third while the recording runs.
  await act(() => Promise.all([dictation.start(), dictation.start()]));
  await start();

  // Assert: the recorder was prepared and started once, and is recording.
  expect(recorder.prepareToRecordAsync).toHaveBeenCalledOnce();
  expect(recorder.record).toHaveBeenCalledOnce();
  expect(dictation.status).toBe("recording");
});

/**
 * The words must survive when only the things around them fail. Giving up at
 * the first of these errors would throw away what somebody just said.
 */
it("sends what was recorded although stopping, the sound mode and the clean-up fail", async () => {
  // Arrange: a running recording. Stopping, the sound mode and removing the
  // file all fail.
  await start();
  recorder.stop.mockImplementation(fail);
  vi.mocked(setAudioModeAsync).mockRejectedValue(failure);
  remove.mockImplementation(() => {
    throw failure;
  });

  // Act: end it.
  await stop();

  // Assert: three notes, the last without its message because that can name a
  // file. The text arrives exactly once, and nothing is shown as an error.
  expectNote("dictation", "could not stop recording", { code: "E_TEST" });
  expectNote("dictation", "could not set the sound back", { code: "E_TEST" });
  expectNote("dictation", "could not remove the recording", { error: "RangeError: " });
  expect(heard).toHaveBeenCalledExactlyOnceWith("words said");
  expect(dictation).toMatchObject({ status: "idle", error: null });
});

/**
 * Stopping takes a moment, in which the button can still say "stop". A second
 * tap must not send the recording again, or its text would come twice. Catches:
 * asking the shown status whether there is something to stop.
 */
it("sends a recording once, however often stop is tapped", async () => {
  await start();
  await act(async () => {
    await Promise.all([dictation.stop(), dictation.stop()]);
  });
  expect(recorder.stop).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledOnce();
  expect(heard).toHaveBeenCalledExactlyOnceWith("words said");
});

/**
 * Catches: a phone that stays set up for recording, so that sound stays quiet
 * or comes from the wrong speaker, and a file with somebody's words that stays.
 */
it("sets the sound back and removes the recording when the screen is left", async () => {
  await start();
  vi.mocked(setAudioModeAsync).mockClear();
  await show(null);
  await act(async () => {});
  expect(setAudioModeAsync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ allowsRecording: false }));
  expect(remove).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  expectNote("dictation", "the screen was left while recording");
});

/**
 * Preparing takes a moment, in which somebody can already go somewhere else.
 *
 * Catches: a microphone that is switched on for a screen that is gone, a file
 * that stays, a phone that stays set up for recording, and a log that calls this
 * a failure.
 */
it("records nothing when the screen is left while the recorder is prepared", async () => {
  // Arrange: a recorder that is ready when the test says so.
  let ready!: () => void;
  recorder.prepareToRecordAsync.mockImplementation(() => new Promise<void>((resolve) => { ready = resolve; }));
  let starting!: Promise<void>;
  await act(async () => { starting = dictation.start(); });

  // Act: leave, and only then does it get ready.
  await show(null);
  await act(async () => { ready(); await starting; });

  // Assert
  expect(recorder.record).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledOnce();
  expect(setAudioModeAsync).toHaveBeenLastCalledWith(expect.objectContaining({ allowsRecording: false }));
  expectNote("dictation", "the screen was left before the recording began");
  expect(log()).toHaveLength(1);
});

/** Catches: a phone that is set up for recording after the screen has gone. */
it("begins nothing when the screen is left while the phone asks for the microphone", async () => {
  let allow!: () => void;
  vi.mocked(requestRecordingPermissionsAsync).mockImplementation(() =>
    new Promise((resolve) => { allow = () => resolve({ granted: true } as never); }));
  let starting!: Promise<void>;
  await act(async () => { starting = dictation.start(); });
  await show(null);
  await act(async () => { allow(); await starting; });
  expect(setAudioModeAsync).not.toHaveBeenCalled();
  expect(recorder.prepareToRecordAsync).not.toHaveBeenCalled();
});

/**
 * A recorder can stop without leaving a file. Sending would then fail in a
 * confusing place, and the button must not stay in "transcribing".
 */
it("notes that there was no recording", async () => {
  // Arrange: a recording whose file is gone by the time it ends.
  await start();
  recorder.uri = null;

  // Act: end it.
  await stop();

  // Assert: it is noted, nothing was sent, and the button is ready again.
  expectNote("dictation", "there was no recording");
  expect(request).not.toHaveBeenCalled();
  expect(dictation.status).toBe("idle");
});

/**
 * Losing the connection while dictating is common. The person must be told,
 * because the text will not come.
 */
it("notes a recording it could not send, and says so", async () => {
  // Arrange: a recording, and then no connection.
  await start();
  request.mockImplementation(fail);

  // Act: end it.
  await stop();

  // Assert: the note says what kind of error it was, and the person sees that
  // transcribing failed.
  expectKind("dictation", "could not send the recording", failure);
  expect(dictation).toMatchObject({ status: "idle", error: { kind: "other", message: i18n.t("chat.dictation.errors.transcribeFailed") } });
});

/**
 * A proxy can answer with a page instead of JSON. The engine's own error quotes
 * the text it could not read, which here is what was said.
 */
it("notes an answer it could not read, without the answer", async () => {
  // Arrange: an answer that is only the words, not JSON.
  await start();
  request.mockImplementation(async () => new Response("words said"));

  // Act: end it.
  await stop();

  // Assert: the note has the kind of error and nothing of the text, an error is
  // shown, and no half result reached the message box.
  expectNote("dictation", "could not read the answer", { error: "SyntaxError: " });
  expect(dictation).toMatchObject({ status: "idle", error: { kind: "other" } });
  expect(heard).not.toHaveBeenCalled();
});
