/**
 * The phone's diagnostic log: where the notes of
 * `@overtchat/shared/diagnostics` are kept, and how they reach the server.
 *
 * Every note is written to a file at once, so it survives a crash, and is sent
 * to the server a few seconds later. Notes stay in the file until it is
 * replaced, and the number of the last one sent is kept beside it, so a restart
 * goes on after that one. Notes can still be lost, when more than `MAX_WAITING`
 * wait or the files grow past their limit, and they are sent twice if the saved
 * number is lost. The module also notes what JavaScript can't see by itself:
 * errors nobody caught, why Android ended the app before, crashes in Java or
 * Kotlin and other notes of the native side, and changes of the network.
 *
 * Nothing here may break the app: a log that can't be read or written only
 * means fewer notes.
 */

import * as Application from "expo-application";
import { requireOptionalNativeModule } from "expo";
import { Directory, File, Paths } from "expo-file-system";
import * as Network from "expo-network";
import { AppState, Platform } from "react-native";
import {
  keepNotes, MAX_NOTES_PER_REQUEST, note, noteError, NOTES_PATH, setFullErrors, wantsFullErrors,
  type DiagnosticNote, type ErrorDetail, type NoteDetails,
} from "@overtchat/shared/diagnostics";
import { authFetch } from "@/lib/api";
import { noteErrorKind } from "@/lib/noteFailures";
import { notePromiseErrors } from "@/lib/promiseErrors";
import { getServerUrl } from "@/lib/server-url";

/**
 * The size at which the current file becomes the older one. With two files, the
 * log takes about 1 MB at most.
 */
const MAX_FILE_BYTES = 512 * 1024;

/**
 * How long a note waits before it is sent, so that several go in one request.
 */
const SEND_AFTER_MS = 5_000;

/** The wait after no answer, or after a server error that may pass. */
const SEND_AGAIN_AFTER_MS = 60_000;

/**
 * The wait after 401 or 403, for example after signing out. Asking every minute
 * would be pointless until somebody signs in.
 */
const SEND_REFUSED_AFTER_MS = 10 * 60_000;

/**
 * When a request is given up. After a lost connection it could otherwise wait
 * forever, and `sending` would block every later one.
 */
const SEND_TIMEOUT_MS = 20_000;

/** The most unsent notes held in memory. Beyond it, the oldest is dropped. */
const MAX_WAITING = 5_000;

/** The most earlier exits noted at one start, the newest ones. */
const MAX_EXITS = 5;

/** The most native notes taken over in one reading: all that NativeNotes.kt keeps, and the crash. */
const MAX_NATIVE_NOTES = 61;

/**
 * How often the native notes are fetched while JavaScript runs, which with the
 * screen off it only does during a call. Otherwise they would reach the server
 * only once the app is in front again, or never if it is killed for good.
 */
const READ_NATIVE_EVERY_MS = 60_000;

/**
 * A note with its number `n`, which only grows, also across restarts. The
 * numbers tell which notes the server already has.
 */
type NumberedNote = DiagnosticNote & { n: number };

/**
 * What a restart must remember: the number of the last note sent (`sent`), the
 * times of the last exit and the last native note taken over (`lastExit` and
 * `lastNative`, in milliseconds since 1970), and the server's choice about full
 * error messages, missing until a server has answered.
 */
type Progress = { sent: number; lastExit: number; lastNative: number; fullErrors?: boolean };

/**
 * Why Android ended the app before, from the system's own list. `at` is in
 * milliseconds since 1970; `status` and `importance` are Android's own numbers.
 */
type AppExit = { at: number; reason: string; status: number; importance: number; description: string | null; memoryMb: number };

/**
 * What NativeNotes.kt keeps, because JavaScript can be gone by then: `at` is in
 * milliseconds since 1970, `kind` is "crash" or a sentence such as "window
 * destroyed", and the rest depends on the kind.
 */
type NativeNote = { at: number; kind: string } & NoteDetails;

/**
 * The part of the native audio module this file uses. Every function is
 * optional, because iOS and older builds of the app don't have them.
 */
type NativeDiagnostics = {
  /**
   * The exits Android remembers. They come back at every call, so the caller
   * has to know which are new.
   */
  earlierExits?(): AppExit[];
  /** Each is a JSON text. They stay after reading. */
  nativeNotes?(): string[];
  /** Whether a crash note may hold the error's message. */
  keepCrashMessages?(keep: boolean): void;
};

/**
 * Where the log lives: the app's documents, which Android doesn't clear to make
 * room, as it may with a cache.
 */
const folder = new Directory(Paths.document, "diagnostics");

/**
 * The file being written, with one JSON object per line, so that adding a note
 * never rewrites the others.
 */
const current = new File(folder, "notes.jsonl");

/** The file before it, kept until the current one is full again. */
const older = new File(folder, "notes-older.jsonl");

/** The `Progress`, in a file of its own because it is rewritten each time. */
const progressFile = new File(folder, "progress.json");

/** The number the next note gets. */
let next = 1;

/** What `progressFile` holds, or the start values when there is none. */
let progress: Progress = { sent: 0, lastExit: 0, lastNative: 0 };

/** The planned next request, if any. There is never more than one. */
let timer: ReturnType<typeof setTimeout> | undefined;

/** The notes the server doesn't have yet, oldest first. */
let waiting: NumberedNote[] = [];

/** Whether a request is under way. A second one would send the same notes. */
let sending = false;

/**
 * The address of the server that last answered 404: an older one that has no
 * place for notes. Nothing more is sent to it, until the app is started again or
 * another server gives the same answer. A server that is chosen meanwhile gets
 * the notes. Null if none has refused.
 */
let unwantedBy: string | null = null;

/** Whether `startDiagnostics` already ran. */
let started = false;

/**
 * Whether the file ends within a line, because the app crashed or a write failed
 * in the middle of it. The next note then begins a new line.
 */
let lineIsOpen = false;

/**
 * Starts the log. Call it as early as possible, so that a failing start is
 * noted too. Calls after the first do nothing.
 *
 * 1. The files of the last run are read. The server's last choice about error
 *    messages is applied first, because the notes below already have to follow
 *    it. Numbering goes on after the highest number found in the notes or in
 *    the progress, and whatever is newer than the last sent note waits to be
 *    sent again. It also looks whether the last line was cut off.
 * 2. `write` becomes the place where notes go. This comes after reading,
 *    because a note written earlier would get a number that is already taken.
 *    Notes made before this are dropped. Only then does the native side get
 *    the choice about error messages, so that its failure can be noted.
 * 3. Uncaught errors are followed from here on.
 * 4. The start itself is noted, with the app's version and the system, and then
 *    what ended the app before and what the native side kept.
 * 5. Each change between front and background is noted. Coming to the front
 *    also reads the native notes again, and so does a timer, every
 *    `READ_NATIVE_EVERY_MS`.
 * 6. Changes of the phone's network are followed.
 *
 * If the files can't be read, the log starts empty rather than keeping the app
 * from opening.
 */
export function startDiagnostics(): void {
  if (started) return;
  started = true;
  try {
    folder.create({ idempotent: true, intermediates: true });
    progress = readProgress();
    setFullErrors(progress.fullErrors ?? false);
    const kept = read();
    next = kept.reduce((most, entry) => Math.max(most, entry.n), progress.sent) + 1;
    waiting = kept.filter((entry) => entry.n > progress.sent);
    lineIsOpen = current.exists && /[^\n]$/.test(current.textSync());
  } catch {
    // Without a readable log, this start begins a new one.
  }
  keepNotes(write);
  // Only now, because it can fail, and that has to reach the log.
  applyErrorDetail(progress.fullErrors ?? false);
  noteUncaughtErrors();

  note("app", "started", {
    version: Application.nativeApplicationVersion,
    build: Application.nativeBuildVersion,
    system: `${Platform.OS} ${Platform.Version}`,
    state: AppState.currentState,
  });
  noteEarlierExits();
  noteNativeNotes();
  AppState.addEventListener("change", (state) => {
    note("app", state === "active" ? "came to the front" : `went to ${state}`);
    // The window can have been destroyed meanwhile, with the app still running.
    if (state === "active") noteNativeNotes();
  });
  setInterval(noteNativeNotes, READ_NATIVE_EVERY_MS);
  noteNetworkChanges();
}

/**
 * Notes when the phone changes its network, for example from Wi-Fi to mobile
 * data on a walk. A connection that is lost at the same moment is explained by
 * it. Android reports the same network again and again, which is left out.
 *
 * The note has the kind of network, whether there is a connection, and whether
 * the internet can be reached, but no name of a network. If the phone can't be
 * asked, that is noted and the app starts all the same.
 */
function noteNetworkChanges(): void {
  let known: string | undefined;
  try {
    Network.addNetworkStateListener(({ type, isConnected, isInternetReachable }) => {
      const state = `${type} ${isConnected} ${isInternetReachable}`;
      if (state === known) return;
      known = state;
      note("network", "the phone's network changed", { type, connected: isConnected, internet: isInternetReachable });
    });
  } catch (error) {
    noteError("network", "could not follow the phone's network", error);
  }
}

/**
 * Keeps one note: the function that `keepNotes` calls for each. It runs
 * synchronously, so the note is on the phone before the code that made it goes
 * on, and a crash right after can't lose it.
 *
 * When the current file is over `MAX_FILE_BYTES`, it first replaces the older
 * one, so that the newest notes always stay, up to that size. Then the note
 * gets its number, joins the waiting ones (the oldest is dropped beyond
 * `MAX_WAITING`), is added as one line, and a request is planned. If the file
 * ends within a line, the note begins a new one.
 *
 * @param entry - The note, already cleaned of keys by the shared package.
 * @throws Whatever the file system throws. The shared `note` catches it,
 *   because a log that fails must not fail its caller.
 */
function write(entry: DiagnosticNote): void {
  if (current.exists && current.size > MAX_FILE_BYTES) {
    if (older.exists) older.delete();
    current.copySync(older);
    current.delete();
    lineIsOpen = false;
  }
  if (!current.exists) current.create();
  const numbered = { n: next++, ...entry };
  waiting.push(numbered);
  if (waiting.length > MAX_WAITING) waiting.shift();
  // Joined to half a line, this note could not be read either, and the one after
  // a crash is the one that matters most. The same goes for a write that fails.
  const start = lineIsOpen ? "\n" : "";
  lineIsOpen = true;
  current.write(`${start}${JSON.stringify(numbered)}\n`, { append: true });
  lineIsOpen = false;
  sendSoon(SEND_AFTER_MS);
}

/**
 * Reads the notes of both files, the older one first, so they come in the order
 * they were written. Lines that aren't JSON are left out: a crash can cut off
 * the last one, and the rest is still worth having.
 *
 * @returns The notes that could be read, sent or not. Empty if there are no
 *   files.
 * @throws If a file exists but can't be read. `startDiagnostics` handles that.
 */
function read(): NumberedNote[] {
  return [older, current].flatMap((file) => (file.exists ? file.textSync().split("\n") : []))
    .flatMap((line) => {
      // A crash can leave half a line behind.
      try {
        return line ? [JSON.parse(line) as NumberedNote] : [];
      } catch {
        return [];
      }
    });
}

/**
 * Reads the kept `Progress`. Fields that are missing, as in a file written by
 * an older version of the app, keep their start values.
 *
 * @returns The start values if there is no file or it is damaged. Notes still
 *   in the log are then sent a second time, which is better than losing any.
 */
function readProgress(): Progress {
  if (!progressFile.exists) return progress;
  try {
    return { ...progress, ...(JSON.parse(progressFile.textSync()) as Partial<Progress>) };
  } catch {
    return progress; // damaged: some notes are sent twice, but none is lost
  }
}

/**
 * Changes some fields of the progress, in memory and in its file, and leaves
 * the others as they are.
 *
 * @param change - Only the fields that are new.
 * @throws If the file can't be written. The memory has the change by then.
 */
function saveProgress(change: Partial<Progress>): void {
  progress = { ...progress, ...change };
  if (!progressFile.exists) progressFile.create();
  progressFile.write(JSON.stringify(progress));
}

/**
 * Plans the next request, unless one is planned or under way. A note that arrives in between needs no plan of its own:
 * `send` takes everything that waits, and plans again if something is left.
 *
 * @param wait - Milliseconds until the request.
 */
function sendSoon(wait: number): void {
  if (sending || timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    void send();
  }, wait);
}

/**
 * Sends the oldest waiting notes, at most `MAX_NOTES_PER_REQUEST`, and decides
 * from the answer what happens to them. It plans the next round while any are
 * left. Notes stay on the phone until the server has them.
 *
 * Without a server, or with one that has no place for notes, nothing is sent or
 * planned. The next note tries again, and by then another server may have been
 * chosen.
 *
 * - Accepted: they leave the queue, and the number of the last one is saved.
 *   The body of the answer holds the server's choice about full error messages,
 *   which is followed from then on.
 * - 400 or 413: treated as sent. The server would refuse the same notes every
 *   time, and those after them have to get through.
 * - 404: the server is too old for notes. It gets no more requests until the
 *   app is started again. The notes keep waiting, in case another server is
 *   chosen.
 * - 401 or 403: tried again after ten minutes.
 * - Anything else, or no answer within 20 seconds: tried again after one
 *   minute.
 *
 * Nothing in here may be noted, or throw: each failure would be a new note that
 * has to be sent as well, without end. Being offline is the usual reason.
 */
async function send(): Promise<void> {
  // Not `getApiBase`, which throws before a server is chosen.
  const base = getServerUrl();
  if (!base || base === unwantedBy) return;
  const batch = waiting.slice(0, MAX_NOTES_PER_REQUEST);
  if (!batch.length) return;

  sending = true;
  let wait = SEND_AFTER_MS;
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), SEND_TIMEOUT_MS);
  try {
    const response = await authFetch(`${base}${NOTES_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: Platform.OS, notes: batch }),
      signal: abort.signal,
    });
    const { ok, status } = response;
    if (ok || status === 400 || status === 413) {
      // Removed by number and not by count, because notes may have been added
      // or dropped during the request.
      const last = batch[batch.length - 1].n;
      waiting = waiting.filter((entry) => entry.n > last);
      saveProgress({ sent: last });
      if (ok) followErrorDetail(await response.json().catch(() => null));
    } else if (status === 404) {
      unwantedBy = base;
      return;
    }
    else wait = status === 401 || status === 403 ? SEND_REFUSED_AFTER_MS : SEND_AGAIN_AFTER_MS;
  } catch {
    // Being offline is the usual reason, and noting it here would never end.
    wait = SEND_AGAIN_AFTER_MS;
  } finally {
    clearTimeout(timeout);
    sending = false;
  }
  if (waiting.length) sendSoon(wait);
}

/**
 * Follows the server's setting for how much an error may say, and saves it, so
 * that the next start follows it from its first note, before the server has
 * answered. Called with the answer to sent notes, and by the settings page when
 * an administrator changes the setting.
 *
 * @param detail - The server's answer. `null`, or one without a yes or no,
 *   changes nothing: an older server answers without a body.
 */
export function followErrorDetail(detail: ErrorDetail | null): void {
  if (typeof detail?.fullErrors !== "boolean") return;
  applyErrorDetail(detail.fullErrors);
  if (detail.fullErrors !== (progress.fullErrors ?? false)) saveProgress({ fullErrors: detail.fullErrors });
}

/**
 * Passes the choice on to the two places that write errors: the shared package,
 * for JavaScript, and the native module, which has to know it before a crash
 * because it can't ask afterwards. If the native side fails, that is noted, and
 * JavaScript follows the choice all the same.
 *
 * @param full - Whether an error's whole message may be kept.
 */
function applyErrorDetail(full: boolean): void {
  setFullErrors(full);
  try {
    nativeDiagnostics()?.keepCrashMessages?.(full);
  } catch (error) {
    noteError("app", "could not pass on how much an error may say", error);
  }
}

/**
 * Finds the native module, which is the audio one: the Android code that keeps
 * notes of its own, NativeNotes.kt, is part of it.
 *
 * @returns `null` where it isn't part of the build, such as in Expo Go.
 */
function nativeDiagnostics(): NativeDiagnostics | null {
  return requireOptionalNativeModule<NativeDiagnostics>("ExpoTwoWayAudio");
}

/** React Native's own form of a handler for errors nobody caught. */
type ErrorHandler = (error: unknown, isFatal?: boolean) => void;

/**
 * Notes what nobody caught, and then lets it go on exactly as before.
 *
 * React Native's global handler is wrapped: the note is written first, because
 * the handler after it may end the app. An error reporter that starts later
 * wraps this one in turn, so both get the error. Promises have a way of their
 * own, see `notePromiseErrors`.
 *
 * Nobody expected these errors, so their messages can hold anything, also what
 * somebody wrote. They are only kept if the server's administrator wants whole
 * messages.
 *
 * `ErrorUtils` has no types and isn't there in every environment, for example
 * in tests. If it is missing, it is left out.
 */
function noteUncaughtErrors(): void {
  const errors = (globalThis as { ErrorUtils?: { getGlobalHandler(): ErrorHandler; setGlobalHandler(handler: ErrorHandler): void } }).ErrorUtils;
  if (errors) {
    const before = errors.getGlobalHandler();
    errors.setGlobalHandler((error, isFatal) => {
      noteErrorKind("app", isFatal ? "crashed" : "error nobody caught", error);
      before(error, isFatal);
    });
  }

  notePromiseErrors();
}

/**
 * Notes why Android ended the app before, which the app can't note itself when
 * it happens: running out of memory, a crash in native code, or somebody
 * closing it. Android gives the same list at every start, so only exits after
 * the last noted one count, oldest first and at most `MAX_EXITS`. A failure is
 * noted and changes nothing else, and the same exits are tried again at the
 * next start.
 */
function noteEarlierExits(): void {
  try {
    const exits = (nativeDiagnostics()?.earlierExits?.() ?? [])
      .filter((exit) => exit.at > progress.lastExit)
      .sort((a, b) => a.at - b.at)
      .slice(-MAX_EXITS);
    for (const { at, ...exit } of exits) {
      note("app", `Android ended it before: ${exit.reason}`, { ...exit, when: new Date(at).toISOString() });
    }
    if (exits.length) saveProgress({ lastExit: exits[exits.length - 1].at });
  } catch (error) {
    noteError("app", "could not read earlier exits", error);
  }
}

/**
 * Takes over what the native side kept: crashes in Java or Kotlin, what Android
 * did with the app's window, limits because of battery or memory, and calls that
 * were ended from outside the app. Called at the start, each time the app comes
 * to the front, and every `READ_NATIVE_EVERY_MS`, because all but the crashes
 * can happen while JavaScript goes on.
 *
 * Reading doesn't remove the notes, so the time of the newest one noted is
 * remembered, and older ones are passed over. They are noted oldest first, at
 * most `MAX_NATIVE_NOTES` at once. A failure is noted, and the next call tries
 * again.
 */
function noteNativeNotes(): void {
  try {
    const notes = (nativeDiagnostics()?.nativeNotes?.() ?? [])
      .flatMap(readNativeNote)
      .filter(({ at }) => at > progress.lastNative)
      .sort((a, b) => a.at - b.at)
      .slice(-MAX_NATIVE_NOTES);
    for (const { at, kind, message, ...details } of notes) {
      note("app", kind === "crash" ? "crashed in Java" : kind, {
        ...details,
        // It was kept under the setting of that time, which can have changed since.
        ...(wantsFullErrors() ? { message } : {}),
        when: new Date(at).toISOString(),
      });
    }
    if (notes.length) saveProgress({ lastNative: notes[notes.length - 1].at });
  } catch (error) {
    noteError("app", "could not read the native notes", error);
  }
}

/**
 * Reads one native note.
 *
 * @param text - One line of the native file.
 * @returns A list with the note, or an empty one for a damaged line, so that
 *   `flatMap` leaves it out.
 */
function readNativeNote(text: string): NativeNote[] {
  // The app can end while one is being written.
  try {
    return [JSON.parse(text) as NativeNote];
  } catch {
    return [];
  }
}
