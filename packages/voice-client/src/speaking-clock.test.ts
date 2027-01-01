import { describe, expect, it } from "vitest";
import { SpeakingClock } from "./speaking-clock";

/**
 * Lets the person say something from `from` to `to`, in milliseconds. The clock
 * gets what the engine really reports: a start half a second before the first
 * word and an end a tenth of a second after the last one. So the tests can name
 * the times of the words themselves, and a clock that forgets to take these 600
 * milliseconds off fails.
 */
function say(clock: SpeakingClock, from: number, to: number) {
  clock.speechStarted(from - 500);
  clock.speechStopped(to + 100);
}

/**
 * How long somebody spoke is shown with the chat and used to work out the speed
 * of speaking. The engine only reports stretches of sound, so what belongs to
 * one message has to be worked out, and each test here is one way to get it
 * wrong.
 */
describe("the person's time", () => {
  /**
   * A short pause for breath splits one message into two stretches. Adding up
   * only the stretches would lose the pause and make the person look faster
   * than they are.
   */
  it("runs from the first to the last word, with the pauses between", () => {
    // Arrange: two stretches of four seconds with two seconds between them.
    const clock = new SpeakingClock();
    say(clock, 1_000, 5_000);
    say(clock, 7_000, 11_000);
    // Act: one message is accepted for both.
    clock.messageAccepted("one", false);

    // Assert: 4 + 2 + 4 seconds. Leaving out the pause would give 8, and taking
    // the engine's margin off twice would give less than 10.
    expect(clock.soFar(0).userMs).toBe(10_000);
  });

  /**
   * A long message has longer pauses. The limit is about the pause and not
   * about the length of the message, so three minutes of speech must not be
   * dropped because of four seconds of thinking.
   */
  it("keeps a long message together across a pause to think", () => {
    // Arrange: three minutes, a pause of four seconds, which is below the limit
    // of seven, and six more seconds.
    const clock = new SpeakingClock();
    say(clock, 1_000, 181_000);
    say(clock, 185_000, 191_000);
    // Act: one message is accepted for all of it.
    clock.messageAccepted("one", false);

    // Assert: 180 + 4 + 6 seconds. Counting only the last stretch would give 6.
    expect(clock.soFar(0).userMs).toBe(190_000);
  });

  /**
   * A cough or a voice in the background counts as speech for the engine, but
   * never becomes a message. Without the limit for pauses, it would add a whole
   * minute of silence to the next one.
   */
  it("leaves out noise that never became a message", () => {
    // Arrange: a stretch that no message claimed, and almost a minute later two
    // seconds that do become one.
    const clock = new SpeakingClock();
    say(clock, 1_000, 9_000);
    say(clock, 60_000, 62_000);
    // Act: the message is accepted.
    clock.messageAccepted("one", false);

    // Assert: only the two seconds next to it. From the start of the noise, it
    // would be 61 seconds.
    expect(clock.soFar(0).userMs).toBe(2_000);
  });

  /**
   * The server needs a moment to accept a message, and the person may go on
   * talking by then. That new speech belongs to the next message and must
   * neither be added to this one nor erase it.
   */
  it("keeps the time of a message that is accepted while they talk again", () => {
    // Arrange: 20 seconds of speech, and then a new start before the message
    // comes in.
    const clock = new SpeakingClock();
    say(clock, 1_000, 21_000);
    clock.speechStarted(23_000);
    // Act: the first message is accepted in the middle of the new speech.
    clock.messageAccepted("one", false);
    // Assert: it has its own 20 seconds.
    expect(clock.soFar(0).userMs).toBe(20_000);

    // Act: the new speech ends after a moment and turns out to be noise, and
    // the next real message follows more than half a minute later.
    clock.speechStopped(23_300);
    say(clock, 60_000, 65_000);
    clock.messageAccepted("two", false);
    // Assert: both messages have their own time, and the noise is in neither.
    expect(clock.soFar(0)).toMatchObject({
      userMs: 25_000,
      turns: [{ id: "one", userMs: 20_000 }, { id: "two", userMs: 5_000 }],
    });
  });

  /**
   * Somebody can type while their last spoken message is still being
   * recognized. The typed one is accepted first, and would take the time of the
   * spoken one if it claimed everything that is waiting.
   */
  it("doesn't count a typed message, and keeps speech that is still on its way", () => {
    // Arrange: two seconds of speech that no message has claimed.
    const clock = new SpeakingClock();
    say(clock, 1_000, 3_000);
    // Act: the typed message overtakes the spoken one.
    clock.messageAccepted("typed", true);
    clock.messageAccepted("spoken", false);

    // Assert: the typed one has no time and is marked as typed, and the spoken
    // one still finds its two seconds.
    expect(clock.soFar(0).turns).toMatchObject([
      { id: "typed", userMs: 0, typed: true },
      { id: "spoken", userMs: 2_000 },
    ]);
  });
});

/**
 * A reply arrives much faster than it is spoken, and often somebody interrupts
 * it. What counts is what was heard, so these tests pass their own time of day
 * and compare it with the length of the sound.
 */
describe("the replies' time", () => {
  /**
   * A clock with one message that is waiting for its reply. It has no spoken
   * time of its own, so that every number in these tests comes from the reply.
   */
  function answered() {
    const clock = new SpeakingClock();
    clock.messageAccepted("one", false);
    return clock;
  }

  /**
   * Counting the sound when it arrives would give ten seconds for a reply of
   * which four were heard, which is what happens each time somebody interrupts.
   */
  it("counts what was heard, and marks a reply that was cut short", () => {
    const clock = answered();
    // Ten seconds of sound arrive at once, and are cut off after four.
    for (let i = 0; i < 10; i++) clock.soundQueued(1_000, 0);
    // Assert: while it plays, only what was heard by then counts.
    expect(clock.soFar(3_000)).toMatchObject({ assistantMs: 3_000 });

    // Act: the person interrupts after four seconds. No more sound was coming,
    // so only the six seconds that are left can tell that it was cut.
    clock.soundStopped(4_000, false);
    // Assert: four seconds, marked as cut, and no more a minute later. The
    // exact list also shows that nothing else is sent.
    expect(clock.soFar(60_000).turns).toEqual([
      { id: "one", userMs: 0, assistantMs: 4_000, cut: true },
    ]);
  });

  /**
   * The model can be slower than the speaker. Then everything that has arrived
   * was heard, and the reply is cut short all the same.
   */
  it("marks a reply that was stopped while it was still being written", () => {
    // Arrange: one second of sound, which has long been heard after five.
    const clock = answered();
    clock.soundQueued(1_000, 0);
    // Act: it is stopped, and the caller says that more was coming.
    clock.soundStopped(5_000, true);
    // Assert: cut, although nothing was left to play, and with one second of
    // time and not five.
    expect(clock.soFar(9_000).turns[0]).toMatchObject({ assistantMs: 1_000, cut: true });
  });

  /**
   * The counterpart to the two tests above: the person's next words silence the
   * speaker too, long after the reply is over. A clock that marks every reply
   * as cut would pass those.
   */
  it("doesn't mark one that was heard to its end", () => {
    // Arrange: a reply of five seconds.
    const clock = answered();
    clock.soundQueued(5_000, 0);
    // Act: the speaker is silenced 15 seconds after its end.
    clock.soundStopped(20_000, false);
    // Assert: it carries no mark.
    expect(clock.soFar(20_000).turns[0].cut).toBeUndefined();
  });

  /**
   * A reply can pause, for example while the model searches the web. The time
   * from the first to the last sound would then count silence as speech. A
   * second reply shows that each has its own count.
   */
  it("leaves out silence, and gives each reply its own time", () => {
    // Arrange: 2 seconds, eight seconds of silence, 3 seconds; then a new
    // message whose reply lasts one second.
    const clock = answered();
    clock.soundQueued(2_000, 0);
    clock.soundQueued(3_000, 10_000);
    clock.messageAccepted("two", false);
    clock.soundQueued(1_000, 60_000);

    // Act and Assert: asked long after everything was heard, the first reply
    // has 2 + 3 seconds, the second one, and the total is their sum.
    expect(clock.soFar(90_000)).toMatchObject({
      assistantMs: 6_000,
      turns: [{ assistantMs: 5_000 }, { assistantMs: 1_000 }],
    });
  });
});
