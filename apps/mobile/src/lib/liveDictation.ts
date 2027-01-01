/**
 * The words of a dictation while it is still being recorded. The app's recorder
 * writes a file, and this module reads that file as it grows and has the newest
 * seconds transcribed, again two seconds after each answer. The text is only a
 * preview: when the recording ends, the whole of it is transcribed once more,
 * and that result is what counts.
 *
 * It needs a recording in ADTS, a form of AAC made of short frames that each
 * say how long they are, so that a file can be read before it is finished. An
 * .m4a file can't: its index is only written at the end.
 */

import { File as FsFile, FileMode, Paths } from "expo-file-system";
import { authFetch, getApiBase } from "@/lib/api";
import { noteErrorKind } from "@/lib/noteFailures";

/**
 * The pause between two requests, counted from the end of the last one, so a
 * slow server is never asked twice at a time.
 */
const EVERY_MS = 2_000;

/**
 * Less than about half a second of sound says nothing. At 64 kilobits a second,
 * a second takes 8,000 bytes.
 */
const MIN_BYTES = 4_000;

/**
 * About 15 seconds. Once a piece is this long, its words are settled and it
 * isn't sent again, so a long recording stays cheap.
 */
const PIECE_BYTES = 120_000;
/** After this many failures in a row the words only come at the end, as they always do. */
const MAX_FAILURES = 3;

/**
 * Finds where the last whole frame of an ADTS recording ends. The one after it
 * is still being written, and a cut frame could spoil the sound.
 *
 * Each frame starts with a header of at least 7 bytes. It begins with twelve
 * bits set to 1, which is how a frame is recognized, and holds the length of
 * the frame, header included, in 13 bits spread over bytes 3, 4 and 5. The
 * function goes from frame to frame by those lengths and stops at the first
 * that isn't complete or doesn't look like a frame.
 *
 * @param bytes - The recording from the start of a frame on.
 * @returns The number of bytes in whole frames, 0 if there is none.
 */
export function wholeFrames(bytes: Uint8Array): number {
  let end = 0;
  while (end + 7 <= bytes.length && bytes[end] === 0xff && (bytes[end + 1] & 0xf0) === 0xf0) {
    const length =
      ((bytes[end + 3] & 0x03) << 11) | (bytes[end + 4] << 3) | (bytes[end + 5] >> 5);
    if (length < 7 || end + length > bytes.length) break;
    end += length;
  }
  return end;
}

/**
 * Shows the words of a recording while it is made. It only reads the recording
 * and never changes it, so whatever goes wrong here can't harm the dictation
 * itself.
 *
 * It keeps the text of finished pieces (`settled`) and the place in the file
 * where the current piece starts (`offset`). Each round transcribes the current
 * piece again as it grows, because the end of a sentence can change the words
 * before it. A piece of 15 seconds is settled: its words stay, and the next one
 * starts after it.
 *
 * After three failures in a row it gives up for this recording, without a
 * message to the person. The words then come at the end, as they always do.
 * Each failure is noted, without what was said.
 *
 * @param uri - The recording being written, in ADTS.
 * @param onText - Called with everything said so far, not only what is new.
 *   Never called after the returned function.
 * @returns A function that ends it at once, including a request under way. It
 *   must be called when the recording ends or the screen goes away.
 */
export function followRecording(uri: string, onText: (text: string) => void): () => void {
  const stopped = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = "";
  let offset = 0;
  let failures = 0;

  /**
   * One round: reads what is new, sends it, and passes the words on.
   *
   * The file is opened anew each time and closed right away, as the recorder is
   * still writing it. Up to twice the size of a piece is read, so that sound
   * recorded during a slow request is included. The whole frames of it are
   * written to a small file of their own, because the form needs a file, and
   * that one is removed afterwards even after a failure.
   *
   * It returns without asking if there is too little sound yet, and without a
   * word if following was ended meanwhile.
   *
   * @throws If the file can't be read, there is no answer, or the server
   *   refuses. `wait` counts these.
   */
  async function next() {
    const source = new FsFile(uri).open(FileMode.ReadOnly);
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      source.offset = offset;
      bytes = await source.readBytes(PIECE_BYTES * 2);
    } finally {
      source.close();
    }
    bytes = bytes.slice(0, wholeFrames(bytes));
    if (bytes.length < MIN_BYTES || stopped.signal.aborted) return;

    const piece = new FsFile(Paths.cache, "live-dictation.aac");
    try {
      piece.create({ overwrite: true });
      piece.write(bytes);
      const form = new FormData();
      form.append("file", piece as unknown as Blob, "dictation.aac");
      const response = await authFetch(`${getApiBase()}/api/transcribe`, {
        method: "POST",
        body: form,
        signal: stopped.signal,
      });
      if (!response.ok) throw new Error(`status ${response.status}`);
      const { text } = (await response.json()) as { text?: unknown };
      if (stopped.signal.aborted || typeof text !== "string") return;
      // The words of the finished pieces come before those of this one.
      const words = [settled, text.trim()].filter(Boolean).join(" ");
      if (bytes.length >= PIECE_BYTES) {
        settled = words;
        offset += bytes.length;
      }
      if (words) onText(words);
    } finally {
      if (piece.exists) piece.delete();
    }
  }

  /**
   * Plans one round, and after it the next. A success sets the count of
   * failures back to 0, so only failures in a row count. The next round is
   * planned after the last has ended, never beside it.
   */
  function wait() {
    timer = setTimeout(() => {
      next()
        .then(() => {
          failures = 0;
        })
        .catch((error) => {
          if (stopped.signal.aborted) return;
          failures += 1;
          noteErrorKind("dictation", "could not show the words while recording", error);
        })
        .finally(() => {
          if (!stopped.signal.aborted && failures < MAX_FAILURES) wait();
        });
    }, EVERY_MS);
  }

  wait();
  return () => {
    clearTimeout(timer);
    stopped.abort();
  };
}
