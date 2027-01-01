import { expect, it, vi } from "vitest";
import { CallAudio } from "./call-audio";

/**
 * A lost connection is replaced by a new one while the phone's screen is off,
 * and the phone may not open the microphone again then. If closing the old
 * connection closed the real microphone, the call would come back and hear
 * nothing. If the old connection still heard or played something, both would
 * talk at once.
 */
it("keeps one microphone on while connections come and go", async () => {
  // Arrange: a phone whose microphone the test speaks into, and two connections
  // that overlap as in a reconnect: the second starts before the first is
  // closed. That order is the hard one, since closing the first must not take
  // the microphone from the second.
  let microphone!: (data: ArrayBuffer) => void;
  const phone = {
    start: vi.fn(async (onAudio: (data: ArrayBuffer) => void) => { microphone = onAudio; }),
    setMuted: vi.fn(), play: vi.fn(), clear: vi.fn(), close: vi.fn(async () => {}),
  };
  const call = new CallAudio(phone);
  const heardFirst = vi.fn(), heardSecond = vi.fn();
  const first = call.forConnection();
  await first.start(heardFirst);
  const second = call.forConnection();
  await second.start(heardSecond);
  // Act: the old connection goes away and still tries to play a late piece of
  // sound, and then the person speaks.
  await first.close();
  first.play(new ArrayBuffer(2));
  microphone(new ArrayBuffer(4));

  // Assert: the microphone was opened once and never closed, the late sound was
  // dropped, and only the new connection heard the person.
  expect(phone.start).toHaveBeenCalledOnce();
  expect(phone.close).not.toHaveBeenCalled();
  expect(phone.play).not.toHaveBeenCalled();
  expect(heardFirst).not.toHaveBeenCalled();
  expect(heardSecond).toHaveBeenCalledOnce();

  // Act: the call ends, and the phone still delivers a last piece.
  await call.close();
  microphone(new ArrayBuffer(4));
  // Assert: nobody hears that piece, and now the real sound is closed. Without
  // this, a class that never closes anything would pass.
  expect(heardSecond).toHaveBeenCalledOnce();
  expect(phone.close).toHaveBeenCalledOnce();
});
