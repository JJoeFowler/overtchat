import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSpeech } from "./useSpeech";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";

const notes = collectNotes();

let root: Root;
let speech: ReturnType<typeof useSpeech>;
function Probe() {
  const playback = useSpeech();
  const { audioRef } = playback;
  useLayoutEffect(() => { speech = playback; });
  return <audio ref={audioRef} />;
}
beforeEach(async () => {
  const { window } = parseHTML(
    '<html><body><div id="root"></div></body></html>',
  );
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", window.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(
    window.document.getElementById("root") as unknown as HTMLElement,
  );
  await act(async () => root.render(<Probe />));
  Object.assign(speech.audioRef.current!, {
    pause: vi.fn(),
    load: vi.fn(),
    play: vi.fn(async () => {}),
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it.each([
  [503, "speech_disabled", false, "turned off"],
  [503, "speech_not_configured", false, "hasn't been set up"],
  [502, "speech_provider_auth", false, "server's credentials"],
  [502, "speech_unreachable", true, "Couldn't reach"],
  [504, "speech_timeout", true, "too long"],
])(
  "offers playback retry only when it can help: %s %s",
  async (status, code, canRetry, message) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ code }, { status: status as number })),
    );
    await act(async () => {
      speech.play("message", "Hello");
    });
    expect(speech.error).toContain(message);
    expect(speech.canRetry).toBe(canRetry);
    await act(async () => speech.stop());
    expect(speech.error).toBeNull();
  },
);

it("retries the same message after an outage", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ code: "speech_unreachable" }, { status: 502 }),
  );
  vi.stubGlobal("fetch", fetch);
  await act(async () => {
    speech.play("message", "Hello");
  });
  await act(async () => {
    speech.retry();
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetch.mock.calls[0]?.[1]?.body as string)).toEqual({
    text: "Hello",
  });
  expect(JSON.parse(fetch.mock.calls[1]?.[1]?.body as string)).toEqual({
    text: "Hello",
  });
  // The retry worked and cleared the message on the page. The log still has the
  // outage with its code.
  expectNote(notes, "speech", "reading aloud failed", {
    error: "ApiError", code: "speech_unreachable", status: 502,
  });
});

/** A browser that can play a sound while it arrives, and whose source never opens by itself. */
class Source extends EventTarget {
  static isTypeSupported = () => true;
  readyState = "closed";
  endOfStream() {}
}

/**
 * Stopping is what people do all the time. It can come before the browser has
 * opened the sound, and the browser then answers with an error. Noted as a
 * failure, it would hide the real ones, and the late error would end whatever is
 * played next.
 * Catches: telling a stop by the name of an error, in either of the two places.
 */
it.each([
  ["the sound has not opened", async () => {}],
  ["the browser takes the start back", async () => {
    throw new DOMException("The play() request was interrupted", "AbortError");
  }],
])("takes a stop for a stop while %s", async (_when, start) => {
  // Arrange: the first start is answered only after the stop.
  Object.assign(window, { MediaSource: Source });
  const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  const play = vi.fn(async () => {}).mockImplementationOnce(() => answered.then(start));
  Object.assign(speech.audioRef.current!, { play });
  await act(async () => speech.play("first", "Hello"));

  // Act: stop, and play another message before the browser has answered.
  await act(async () => speech.stop());
  await act(async () => speech.play("second", "Hello again"));
  await act(async () => answer());

  // Assert: nothing went wrong, and the second message still plays.
  expect(notes).toEqual([]);
  expect(speech.error).toBeNull();
  expect(speech.activeId).toBe("second");
  url.mockRestore();
  revoke.mockRestore();
});

/**
 * Some browsers can't play a sound while it arrives, so they get the whole
 * message at once, in code of its own. Catches: a stop during that which is noted
 * and shown as a failure, and which ends the message that plays by then.
 */
it("takes a stop for a stop in a browser that needs the whole sound first", async () => {
  // Arrange: no `MediaSource`, and a server that never answers by itself.
  Object.assign(window, { MediaSource: undefined });
  vi.stubGlobal("fetch", vi.fn((_: string, { signal }: RequestInit) => new Promise((_resolve, reject) => {
    signal!.addEventListener("abort", () => reject(signal!.reason));
  })));
  await act(async () => speech.play("first", "Hello"));

  // Act: play another message, which stops the first one. The error of that
  // comes after the second has begun.
  await act(async () => speech.play("second", "Hello again"));

  // Assert
  expect(notes).toEqual([]);
  expect(speech.error).toBeNull();
  expect(speech.activeId).toBe("second");
});
