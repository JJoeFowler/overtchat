import React, { act } from "react";
import { createAudioPlayer } from "expo-audio";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@overtchat/shared/i18n";
import { useSpeech } from "@/lib/useSpeech";
import { fail, failure, reset, show } from "@/testing/fakes";
import { expectKind, expectNote, log, startLog } from "@/testing/notes";

const { request, file } = vi.hoisted(() => ({
  request: vi.fn(),
  file: { create: vi.fn(), writeSync: vi.fn(), delete: vi.fn() },
}));
vi.mock("react-native", async () => (await import("@/testing/fakes")).reactNative());
vi.mock("@/lib/api", () => ({ authFetch: request, getApiBase: () => "https://chat.example" }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("expo-audio", () => ({ createAudioPlayer: vi.fn(), setAudioModeAsync: async () => {} }));
vi.mock("expo-file-system", () => ({
  File: class {
    uri = "file:///cache/private.mp3";
    create = file.create;
    writeSync = file.writeSync;
    delete = file.delete;
  },
  Paths: {},
}));

/**
 * Fails at once, as a call to the player or to a file does. `fail` from the
 * shared fakes is its counterpart for calls that answer later.
 */
const refuse = () => {
  throw failure;
};
/**
 * The phone's player. It does nothing by itself; a test reports what a real one
 * would, through the listener that was given to it.
 */
const player = {
  play: vi.fn(),
  pause: vi.fn(),
  remove: vi.fn(),
  seekTo: vi.fn(),
  addListener: vi.fn(),
  replace: vi.fn(),
  setActiveForLockScreen: vi.fn(),
};
let speech: ReturnType<typeof useSpeech>;
/**
 * A component that only uses the hook, since a hook can't run without one.
 * `speech` always holds its newest result.
 */
function Host() {
  speech = useSpeech();
  return null;
}
/**
 * Does something and waits until React has drawn the result, so that the lines
 * after it see the new state.
 */
const run = (work: () => unknown) =>
  act(async () => {
    await work();
  });

beforeEach(async () => {
  startLog();
  vi.resetAllMocks();
  request.mockImplementation(async () => new Response("sound"));
  player.addListener.mockReturnValue({ remove() {} });
  vi.mocked(createAudioPlayer).mockReturnValue(player as never);
  await show(<Host />);
});
// After every test, the whole log is searched for the message and the file's
// name. What somebody has read aloud is private, and an error can repeat it.
afterEach(async () => {
  await reset();
  expect(JSON.stringify(log())).not.toMatch(/words to say|private\.mp3/);
});

/**
 * A failure has to leave enough in the log to find the reason, and may not
 * leave the message itself there. Its length is the most that can be said.
 */
it("notes a message it could not play by its size, and says so", async () => {
  // Arrange: a phone without a connection.
  request.mockImplementation(fail);
  // Act: read a message with spaces around it.
  await run(() => speech.play("a", " words to say "));
  // Assert: the kind of error and a length of 14, which is how much was given
  // and not how much is spoken. The person reads that it failed, and nothing is
  // left running.
  expectKind("speech", "could not play a message", failure, { size: 14 });
  expect(speech).toMatchObject({ status: "idle", activeId: null, error: i18n.t("chat.speech.playFailed") });
});

/**
 * A server that answers when the test says so. Each request waits in the list,
 * with the signal that shows whether it was stopped.
 *
 * The device's fetch rejects a stopped request with a plain error, and not with
 * the usual AbortError, so code that only looks at the error's name would take
 * it for a lost connection.
 */
const answers = () => {
  const waiting: { answer: (response: Response) => void; stopped: AbortSignal }[] = [];
  request.mockImplementation(
    (_: string, { signal }: { signal: AbortSignal }) =>
      new Promise<Response>((answer, reject) => {
        signal.addEventListener("abort", () => reject(new Error("fetch failed: The operation was aborted.")));
        waiting.push({ answer, stopped: signal });
      }),
  );
  return waiting;
};

/**
 * Stopping also fails the request that is under way. That is no failure, and
 * must neither be shown nor noted.
 */
it("stops while a message loads without an error", async () => {
  // Arrange: a request that is still waiting.
  answers();
  await run(() => void speech.play("a", "words to say"));
  // Assert: the screen shows that it is loading.
  expect(speech.status).toBe("loading");
  // Act: the person stops it.
  await run(() => speech.stop());
  // Assert: no error on the screen, and an empty log.
  expect(speech).toMatchObject({ status: "idle", activeId: null, error: null });
  expect(log()).toEqual([]);
});

/**
 * Somebody can press play on another message while the first is still loading.
 * The end of the first comes later, and could then clean up the second one.
 */
it("goes on with a newer message when the one before it is stopped", async () => {
  // Arrange and Act: two messages, one right after the other.
  const waiting = answers();
  await run(() => void speech.play("a", "words to say"));
  await run(() => void speech.play("b", "words to say"));
  // Assert: only the first request was stopped, and the second message is the
  // current one without an error.
  expect(waiting[0].stopped.aborted).toBe(true);
  expect(waiting[1].stopped.aborted).toBe(false);
  expect(speech).toMatchObject({ status: "loading", activeId: "b", error: null });
  // Act: the second one's sound arrives.
  await run(() => waiting[1].answer(new Response("sound")));
  // Assert: it plays, once, and nothing was noted about the first.
  expect(player.play).toHaveBeenCalledTimes(1);
  expect(log()).toEqual([]);
});

/**
 * The phone's player can throw at any call, for example after Android has taken
 * it away. Each button must then leave the app in a state that makes sense, and
 * a note with the reason. "E_TEST" is the code of the error that the test
 * causes.
 */
describe("while a message plays", () => {
  // Arrange, for all of them: a short message is playing.
  beforeEach(() => run(() => speech.play("a", "words to say")));

  /**
   * A player that ignores "pause" goes on talking. Closing it is the only way
   * left to make it silent, although that tries to pause it first and fails the
   * same way.
   */
  it("notes a player that can't be paused, and closes it", async () => {
    // Act: the person presses pause, and the player refuses.
    player.pause.mockImplementation(refuse);
    await run(() => speech.pause());
    // Assert: both attempts are noted, and in spite of the second one, the
    // player was removed.
    expectNote("speech", "could not pause", { code: "E_TEST" });
    expectNote("speech", "could not pause before closing", { code: "E_TEST" });
    expect(speech.activeId).toBeNull();
    expect(player.remove).toHaveBeenCalledTimes(1);
  });

  /** A player that can't go on would leave a play button that does nothing. */
  it("notes a player that can't go on, and closes it", async () => {
    // Act: the person presses play again, and the player refuses.
    player.play.mockImplementation(refuse);
    await run(() => speech.resume());
    // Assert: noted, and closed, so that the next press starts anew.
    expectNote("speech", "could not go on playing", { code: "E_TEST" });
    expect(speech.activeId).toBeNull();
  });

  /**
   * Here the sound is still fine, only the jump failed. Ending the reading for
   * that would be worse than staying where it was.
   */
  it("notes a place it can't move to, and plays on", async () => {
    // Act: the person moves the slider, and the player refuses.
    player.seekTo.mockImplementation(refuse);
    await run(() => speech.seek(4));
    // Assert: noted, and the message is still being read.
    expectNote("speech", "could not move to another place", { code: "E_TEST" });
    expect(speech.activeId).toBe("a");
  });

  /**
   * Cleaning up has several steps. The first one that fails must not keep the
   * others from running, or the screen would show a message as playing for
   * good.
   */
  it("notes a player that can't be closed and a file that stays, and ends all the same", async () => {
    // Act: everything refuses while the person stops the reading.
    player.remove.mockImplementation(refuse);
    file.delete.mockImplementation(refuse);
    await run(() => speech.stop());
    // Assert: one note for each failure. The one about the file has no code or
    // message, because the name of a file is private.
    expectNote("speech", "could not close the player", { code: "E_TEST" });
    expectNote("speech", "could not remove the sound file", { error: "RangeError: " });
    // Assert: the screen is back to normal, without an error, since the person
    // got what they asked for.
    expect(speech).toMatchObject({ status: "idle", activeId: null, error: null });
  });
});

/**
 * The reading can be stopped while its sound is being written to a file. That
 * file isn't in the list of files yet, so the usual cleanup doesn't know it.
 */
it("notes a file that stays when it was stopped just as the sound arrived", async () => {
  // Arrange: it is stopped in the middle of writing, and the file can't be
  // deleted.
  file.writeSync.mockImplementation(() => speech.stop());
  file.delete.mockImplementation(refuse);
  // Act: read a message.
  await run(() => speech.play("a", "words to say"));
  // Assert: it was tried to delete the file, as the note shows, and nothing
  // plays after the stop.
  expectKind("speech", "could not remove the sound file", failure);
  expect(player.play).not.toHaveBeenCalled();
});

/**
 * A long message is read in pieces that arrive while others play. The times
 * that the screen shows must look like one message all the same.
 */
describe("a long message", () => {
  // 200, 400 and 800 characters at the most, so this makes three pieces.
  const long = "Some words to say. ".repeat(40);
  /**
   * Lets the player report something, as it does several times a second. It
   * speaks to the newest listener, the one of the piece that plays now.
   */
  const tell = (status: object) =>
    run(() => player.addListener.mock.lastCall![1]({ isLoaded: true, ...status }));

  /**
   * One reading from beginning to end, with a piece that comes too late in the
   * middle. Waiting for the whole message before the first word would take far
   * too long for a long one.
   */
  it("starts with the first piece, and goes on with each when the one before it ends", async () => {
    // Arrange: a server that answers when the test says so.
    const waiting = answers();
    // Act: read the message. Only the first piece is asked for. Then its sound
    // arrives.
    await run(() => void speech.play("a", long));
    expect(waiting).toHaveLength(1);
    await run(() => waiting[0].answer(new Response("x".repeat(100))));
    // Assert: it plays at once, and the next one is already being loaded.
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(waiting).toHaveLength(2);

    // Act: the player is near the end of the first piece.
    await tell({ playing: true, currentTime: 9, duration: 10 });
    // Assert: the position is right, and the length is still unknown.
    expect(speech).toMatchObject({ status: "playing", currentTime: 9, duration: 0 });

    // The next one isn't ready in time.
    await tell({ didJustFinish: true });
    expect(speech).toMatchObject({ status: "loading", activeId: "a" });
    // Act: the second piece arrives late.
    await run(() => waiting[1].answer(new Response("x".repeat(200))));
    // Assert: it plays by itself.
    expect(player.play).toHaveBeenCalledTimes(2);
    // Act: the third arrives in time.
    await run(() => waiting[2].answer(new Response("x".repeat(300))));
    // Assert: it waits for its turn and doesn't interrupt the second.
    expect(player.play).toHaveBeenCalledTimes(2);

    // Every piece is there, so the whole length is known: 10 + 20 + about 30 seconds.
    await tell({ playing: true, currentTime: 5, duration: 20 });
    // Assert: 10 seconds of the first piece and 5 of this one. The third is
    // estimated from its size: 100 and 200 bytes took 10 and 20 seconds, so 300
    // take 30.
    expect(speech).toMatchObject({ status: "playing", currentTime: 15, duration: 60 });

    // Act: the second piece ends.
    await tell({ didJustFinish: true });
    // Assert: the third begins without waiting.
    expect(player.play).toHaveBeenCalledTimes(3);
    // Act: the last piece plays to its end.
    await tell({ playing: true, currentTime: 1, duration: 30 });
    await tell({ didJustFinish: true });
    // Assert: everything is over, and none of the three files is left on the
    // phone.
    expect(speech).toMatchObject({ status: "idle", activeId: null, error: null });
    expect(file.delete).toHaveBeenCalledTimes(3);
  });

  /**
   * The slider covers the whole message, while the player only knows its
   * current piece. A place in another piece has to be translated, and must not
   * open a second player, which Android wouldn't start behind a locked screen.
   */
  it("moves to a place in the same piece or in another one", async () => {
    // Arrange: pieces of 100, 200 and 300 bytes, and a first one of 10 seconds.
    // That makes 10, 20 and 30 seconds.
    let size = 0;
    request.mockImplementation(async () => new Response("x".repeat((size += 100))));
    await run(() => speech.play("a", long));
    await tell({ playing: true, currentTime: 0, duration: 10 });
    // Act: a place in the first piece, which is playing.
    await run(() => speech.seek(4));
    // Assert: the player just moves.
    expect(player.seekTo).toHaveBeenLastCalledWith(4);
    expect(createAudioPlayer).toHaveBeenCalledTimes(1);
    // Act: second 35, which lies in the third piece.
    await run(() => speech.seek(35));
    // Assert: 35 less 10 and 20 is second 5 of that piece.
    expect(player.seekTo).toHaveBeenLastCalledWith(5);
    // The same player goes on, which Android allows behind a locked screen.
    expect(createAudioPlayer).toHaveBeenCalledTimes(1);
    expect(player.replace).toHaveBeenCalledTimes(1);
  });

  /**
   * A pause can fall between two pieces. Catches: the next piece starting by
   * itself when it arrives, although the person has just paused.
   */
  it("stays paused when the next piece arrives, and starts it when asked", async () => {
    // Arrange: the first piece has been read, and the second is still loading.
    const waiting = answers();
    await run(() => void speech.play("a", long));
    await run(() => waiting[0].answer(new Response("sound")));
    await tell({ playing: true, currentTime: 1, duration: 10 });
    await tell({ didJustFinish: true });

    // Act: pause, and only then does it arrive.
    await run(() => speech.pause());
    await run(() => waiting[1].answer(new Response("sound")));

    // Assert: it is ready but silent, until the person goes on.
    expect(player.replace).toHaveBeenCalledTimes(1);
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(speech.status).toBe("paused");
    await run(() => speech.resume());
    expect(player.play).toHaveBeenCalledTimes(2);
  });

  /**
   * After the end of a piece, the player goes on reporting that it stands still.
   * Catches: a reading that waits for its next piece and is shown as paused, as
   * if the person had to do something.
   */
  it("shows that it is loading while the player stands still between two pieces", async () => {
    const waiting = answers();
    await run(() => void speech.play("a", long));
    await run(() => waiting[0].answer(new Response("sound")));
    await tell({ playing: true, currentTime: 9, duration: 10 });
    await tell({ didJustFinish: true });
    await tell({ playing: false, currentTime: 10, duration: 10 });
    expect(speech.status).toBe("loading");
  });

  /**
   * The lock screen starts the player directly, and the app only hears of it.
   * Catches: an app that still takes the reading for paused, so that it falls
   * silent at the end of the piece.
   */
  it("goes on to the next piece after it was started again on the lock screen", async () => {
    // Arrange: paused in the app while the first of three pieces is read.
    await run(() => speech.play("a", long));
    await tell({ playing: true, currentTime: 1, duration: 10 });
    await run(() => speech.pause());
    // Act: started on the lock screen, and read to the end.
    await tell({ playing: true, currentTime: 2, duration: 10 });
    await tell({ didJustFinish: true });
    // Assert: once at the beginning, and once for the second piece.
    expect(player.replace).toHaveBeenCalledTimes(1);
    expect(player.play).toHaveBeenCalledTimes(2);
  });

  /** Going on before the piece is there must not play the old one a second time. */
  it("waits for the next piece when it goes on too early", async () => {
    const waiting = answers();
    await run(() => void speech.play("a", long));
    await run(() => waiting[0].answer(new Response("sound")));
    await tell({ didJustFinish: true });

    await run(() => speech.pause());
    await run(() => speech.resume());

    expect(speech.status).toBe("loading");
    expect(player.play).toHaveBeenCalledTimes(1);
    await run(() => waiting[1].answer(new Response("sound")));
    expect(player.play).toHaveBeenCalledTimes(2);
  });

  /**
   * A place in another piece means opening that piece. Catches: opening it and
   * playing it at once, although the reading was paused.
   */
  it.each([
    ["in the app", () => run(() => speech.pause())],
    // The lock screen talks to the player itself, and the app only sees the result.
    ["on the lock screen", () => tell({ playing: false, currentTime: 2, duration: 10 })],
  ])("stays paused at the new place when it was paused %s", async (_where, pause) => {
    await run(() => speech.play("a", long));
    await tell({ playing: true, currentTime: 1, duration: 10 });
    await pause();

    await run(() => speech.seek(12));

    expect(player.replace).toHaveBeenCalledTimes(1);
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(speech.status).toBe("paused");
  });

  /**
   * The player answers a move later. If nobody waited for that, a refusal would
   * be an error without an owner. Catches: only looking at an error thrown at once.
   */
  it.each([["the same piece", 4], ["another piece", 12]])("notes a move within %s that the player refuses later", async (_where, seconds) => {
    await run(() => speech.play("a", long));
    await tell({ playing: true, currentTime: 1, duration: 10 });
    player.seekTo.mockImplementation(fail);
    await run(() => speech.seek(seconds));
    expectNote("speech", "could not move to another place", { code: "E_TEST" });
    expect(speech.activeId).toBe("a");
  });

  /** Catches: a player that plays on without reports, so the slider and the buttons stand still. */
  it("ends and says so when another piece can't be opened", async () => {
    await run(() => speech.play("a", long));
    await tell({ playing: true, currentTime: 1, duration: 10 });
    player.replace.mockImplementation(refuse);
    await run(() => speech.seek(12));
    expectKind("speech", "could not play a message", failure, { size: long.length });
    expect(speech).toMatchObject({ status: "idle", error: i18n.t("chat.speech.playFailed") });
  });

  /**
   * A long story takes half an hour to read, and the connection can fail for a
   * moment in that time. As long as there is sound left, nobody has to notice.
   */
  it("asks again for a piece that didn't come while there is sound left", async () => {
    // Only the clock is under the test's control and not the timers, because
    // the code under test may not use any.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // Arrange: the first piece plays, and the second is refused by a busy
      // server.
      const waiting = answers();
      await run(() => void speech.play("a", long));
      await run(() => waiting[0].answer(new Response("sound")));
      await run(() => waiting[1].answer(new Response("busy", { status: 502 })));
      // Act: one second of playing.
      await tell({ playing: true, currentTime: 1, duration: 10 });
      // Assert: it doesn't ask again at once, which would only add to the
      // server's load.
      expect(waiting).toHaveLength(2);
      // Act: five seconds later, the player reports its position.
      vi.advanceTimersByTime(5_000);
      await tell({ playing: true, currentTime: 6, duration: 10 });
      // Assert: now it asks again, and the person has noticed nothing.
      expect(waiting).toHaveLength(3);
      expect(speech).toMatchObject({ status: "playing", error: null });

      // Everything was read by now, so it can only say that it failed.
      // Act: the first piece ends, and the second is refused again.
      await tell({ didJustFinish: true });
      await run(() => waiting[2].answer(new Response("busy", { status: 502 })));
      // Assert: with nothing left to play, the person is told, and the log has
      // the reason and which piece it was.
      expect(speech.status).toBe("idle");
      expect(speech.error).toBeTruthy();
      expectNote("speech", "asks again for a piece of a message", { error: "ApiError: ", piece: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * A file can arrive in full and still not be playable. The player doesn't
   * throw then, it only reports it, so a missing check would leave a message
   * that is "playing" in silence.
   */
  it("says so when the player can't play the sound", async () => {
    // Arrange: a message is being read.
    await run(() => speech.play("a", long));
    // Act: the player reports an error.
    await tell({ error: "Source error" });
    // Assert: noted with the piece and its size, which shows whether the file
    // was empty. The person reads that it failed.
    expectNote("speech", "the player could not play a message", { piece: 0, bytes: 5 });
    expect(speech).toMatchObject({ status: "idle", error: i18n.t("chat.speech.playFailed") });
  });
});
