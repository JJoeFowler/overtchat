/**
 * Tests of the words shown while recording. The recording is a list of made-up
 * ADTS frames that grows between rounds, as the phone's file does, and the
 * clock is a fake one. Whether the speech program understands such pieces can't
 * be shown here, only that the right bytes are sent at the right time.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { followRecording, wholeFrames } from "@/lib/liveDictation";
import { log, startLog } from "@/testing/notes";

// `recording` is the file as it is now, `sent` is what was last written to be
// sent, and `reads` holds where each round began to read.
const { disk, request, reads } = vi.hoisted(() => ({
  disk: { recording: new Uint8Array(0), sent: new Uint8Array(0) },
  request: vi.fn(),
  reads: [] as number[],
}));
vi.mock("@/lib/api", () => ({ authFetch: request, getApiBase: () => "https://chat.example" }));
// One class stands for both files: the recording, which is only opened, and the
// small file, which is only written.
vi.mock("expo-file-system", () => ({
  FileMode: { ReadOnly: "r" },
  Paths: { cache: "cache" },
  File: class extends Blob {
    constructor() {
      super();
    }
    exists = true;
    create() {}
    delete() {}
    write(bytes: Uint8Array<ArrayBuffer>) {
      disk.sent = bytes;
    }
    open() {
      const handle = {
        offset: 0,
        close() {},
        async readBytes(length: number) {
          reads.push(handle.offset);
          return disk.recording.slice(handle.offset, handle.offset + length);
        },
      };
      return handle;
    }
  },
}));

/**
 * Frames of 200 bytes, about 0.02 seconds each. Only the headers are real: the
 * mark at the start and the length, written into the bits where ADTS has it.
 *
 * @param count - How many whole frames.
 * @returns The start of a recording made of them.
 */
function frames(count: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(count * 200);
  for (let i = 0; i < count; i++)
    bytes.set([0xff, 0xf1, 0x50, 0x40, 200 >> 3, (200 & 7) << 5, 0xfc], i * 200);
  return bytes;
}

beforeEach(() => {
  startLog();
  vi.useFakeTimers();
  reads.length = 0;
  request.mockReset();
});
afterEach(() => vi.useRealTimers());

/**
 * A file read while it grows nearly always ends in the middle of a frame.
 * Sending the cut one could make the speech program refuse the piece.
 */
it("leaves out the frame that is still being written", () => {
  // Arrange, Act and Assert: three whole frames count fully. With the third cut
  // in the middle, the end is after the second. Bytes that are no frames give 0
  // and no endless loop.
  expect(wholeFrames(frames(3))).toBe(600);
  expect(wholeFrames(frames(3).slice(0, 450))).toBe(400);
  expect(wholeFrames(new Uint8Array(50))).toBe(0);
});

/**
 * The whole way of a preview over three rounds. Two mistakes are likely:
 * sending the whole recording each time, which gets slower and dearer with
 * every second, and losing or repeating words where two pieces meet.
 */
it("shows the words while recording, and sends what is settled only once", async () => {
  // Arrange: a server that answers whatever the test says next.
  const shown = vi.fn();
  let answer = "one";
  request.mockImplementation(async () => Response.json({ text: answer }));
  const stop = followRecording("file:///recording.aac", shown);

  // Act: a first short recording, with its last frame cut.
  disk.recording = frames(100).slice(0, -30);
  await vi.advanceTimersByTimeAsync(2_000);

  // Assert: its words are shown, and only the 99 whole frames were sent.
  expect(shown).toHaveBeenLastCalledWith("one");
  expect(disk.sent).toHaveLength(99 * 200);

  // Act: 600 frames are exactly the 120,000 bytes that settle a piece. The
  // round after that has new sound with new words.
  disk.recording = frames(600);
  answer = "one two";
  await vi.advanceTimersByTimeAsync(2_000);
  disk.recording = frames(700);
  answer = "three";
  await vi.advanceTimersByTimeAsync(2_000);

  // Assert: the settled words stay in front of the new ones, and the third
  // round read from behind the settled piece. "One" isn't there twice, because
  // the second answer replaced the first.
  expect(shown).toHaveBeenLastCalledWith("one two three");
  expect(reads).toEqual([0, 0, 120_000]);

  // Act: end the recording, and let time pass for several more rounds.
  stop();
  await vi.advanceTimersByTimeAsync(10_000);

  // Assert: nothing more was sent.
  expect(request).toHaveBeenCalledTimes(3);
});

/**
 * A server without speech recognition refuses every request. Asking it every
 * two seconds through a long recording would be of no use to anybody.
 */
it("gives up after three failures, and notes them", async () => {
  // Arrange: enough sound to be sent, and a server that always fails.
  const shown = vi.fn();
  disk.recording = frames(100);
  request.mockImplementation(async () => new Response("", { status: 502 }));

  // Act: wait long enough for ten rounds.
  followRecording("file:///recording.aac", shown);
  await vi.advanceTimersByTimeAsync(20_000);

  // Assert: three requests and three notes, and nothing on the screen.
  expect(request).toHaveBeenCalledTimes(3);
  expect(shown).not.toHaveBeenCalled();
  expect(log().map((entry) => entry.what)).toEqual(
    Array(3).fill("could not show the words while recording"),
  );
});

/**
 * An answer can be on its way when the recording ends. Shown then, it would put
 * old words back on the screen after the final text.
 */
it("shows nothing that arrives after the recording ended", async () => {
  // Arrange: a request that stays open until the test answers it.
  const shown = vi.fn();
  disk.recording = frames(100);
  let answer: (response: Response) => void = () => {};
  request.mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
  const stop = followRecording("file:///recording.aac", shown);
  await vi.advanceTimersByTimeAsync(2_000);

  // Act: end first, and answer after.
  stop();
  answer(Response.json({ text: "late" }));
  await vi.advanceTimersByTimeAsync(5_000);

  // Assert: the late words never reached the screen. The fake request ignores
  // the stop signal on purpose, so it is the check after the answer that is
  // tested.
  expect(shown).not.toHaveBeenCalled();
});
