import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@overtchat/shared/i18n";
import { DictateButton } from "@/components/chat/DictateButton";
import { useDictation, type Dictation } from "./useDictation";
import { dictationErrorMessage } from "./chat/message";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";

// `DictateButton` is called as a plain function below, so its one hook has to
// work outside of a drawing.
vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: i18n.t }),
}));

const notes = collectNotes();

let root: Root;
let dictation: Dictation;
const result = vi.fn();
const releaseMicrophone = vi.fn();

class Recorder {
  static isTypeSupported() {
    return true;
  }
  state = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["recorded audio"]) });
    this.onstop?.();
  }
}
function Probe() {
  const current = useDictation(result);
  useLayoutEffect(() => { dictation = current; });
  return null;
}
beforeEach(async () => {
  vi.clearAllMocks();
  const { window } = parseHTML(
    '<html><body><div id="root"></div></body></html>',
  );
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", window.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: vi.fn(async () => ({
        getTracks: () => [{ stop: releaseMicrophone }],
      })),
    },
  });
  root = createRoot(
    window.document.getElementById("root") as unknown as HTMLElement,
  );
  await act(async () => root.render(<Probe />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
async function record(response: Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response),
  );
  await act(async () => {
    await dictation.start();
  });
  await act(async () => {
    dictation.stop();
  });
}

it.each([
  [503, { error: "stt_unavailable", role: "admin" }, "temporarily unavailable"],
  [502, { code: "speech_unreachable" }, "Couldn't reach"],
  [503, { code: "speech_disabled" }, "turned off"],
  [503, { code: "speech_not_configured" }, "hasn't been set up"],
  [401, { error: "Unauthorized" }, "Sign in to continue"],
])(
  "renders HTTP %s according to explicit reason, not status alone",
  async (status, body, message) => {
    await record(Response.json(body, { status: status as number }));
    expect(dictation.status).toBe("idle");
    expect(releaseMicrophone).toHaveBeenCalledOnce();
    expect(result).not.toHaveBeenCalled();
    expect(dictation.error).not.toBeNull();
    expect(dictationErrorMessage(dictation.error!, true, i18n.t)).toContain(message);
    expect(dictationErrorMessage(dictation.error!, true, i18n.t)).not.toContain(
      "overtchat setup",
    );
    await act(async () => dictation.clearError());
    expect(dictation.error).toBeNull();
  },
);

/**
 * Whoever leaves the page while speaking has not asked to send anything. The
 * browser ends the recorder when its microphone is let go, and the recorder
 * then hands over what it has. Catches: treating that like the "Done" button.
 */
it("sends nothing when the page is left while recording", async () => {
  // Arrange: like a browser, the recorder ends together with its microphone.
  const send = vi.fn(async () => Response.json({ text: "words" }));
  vi.stubGlobal("fetch", send);
  let recorder!: Recorder;
  vi.stubGlobal("MediaRecorder", class extends Recorder {
    constructor() {
      super();
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      recorder = this;
    }
  });
  releaseMicrophone.mockImplementationOnce(() => recorder.stop());
  await act(async () => dictation.start());

  // Act
  await act(async () => root.render(null));

  // Assert
  expect(releaseMicrophone).toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(result).not.toHaveBeenCalled();
});

/**
 * The question for the microphone can stay open while the person goes on to
 * another page. Catches: starting to record there after a late "Allow".
 */
it("does not record when the microphone is allowed after the page was left", async () => {
  let allow!: (stream: unknown) => void;
  vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValue(new Promise((resolve) => (allow = resolve as never)));
  const started = vi.spyOn(Recorder.prototype, "start");
  await act(async () => void dictation.start());
  await act(async () => root.render(null));
  await act(async () => allow({ getTracks: () => [{ stop: releaseMicrophone }] }));
  expect(started).not.toHaveBeenCalled();
  expect(releaseMicrophone).toHaveBeenCalledOnce();
  started.mockRestore();
});

/**
 * "Cancel" can come while the browser still asks for the microphone. Catches:
 * forgetting it when the answer arrives, so that a recording starts that nobody
 * wants and the microphone stays on.
 */
it("does not record when it was cancelled before the microphone was allowed", async () => {
  // Arrange: the question of the browser stays open.
  let allow!: (stream: unknown) => void;
  vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValueOnce(new Promise((resolve) => (allow = resolve as never)));
  const started = vi.spyOn(Recorder.prototype, "start");
  await act(async () => void dictation.start());

  // Act
  await act(async () => dictation.cancel());
  await act(async () => allow({ getTracks: () => [{ stop: releaseMicrophone }] }));

  // Assert
  expect(started).not.toHaveBeenCalled();
  expect(releaseMicrophone).toHaveBeenCalledOnce();
  expect(dictation).toMatchObject({ status: "idle", error: null });

  // The next recording is a new one and works.
  await act(async () => dictation.start());
  expect(dictation.status).toBe("recording");
  started.mockRestore();
});

/**
 * The button of the composers is the only one there is, so a press on it while
 * the browser still asks has to end the recording that hasn't begun.
 *
 * Catches: a stop that is forgotten, after which the microphone goes on as soon
 * as the person allows it, and a button that asks a second time instead.
 */
it("does not record when it was stopped before the microphone was allowed", async () => {
  // Arrange: the question of the browser stays open.
  let allow!: (stream: unknown) => void;
  vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValueOnce(new Promise((resolve) => (allow = resolve as never)));
  const started = vi.spyOn(Recorder.prototype, "start");
  const button = () => (DictateButton({ dictation }).props as { onClick(): void; disabled: boolean; "aria-label": string });
  await act(async () => button().onClick());
  expect(button()).toMatchObject({ disabled: false, "aria-label": i18n.t("chat.dictation.stop") });

  // Act: stop, and then allow the microphone after all.
  await act(async () => button().onClick());
  expect(button()["aria-label"]).toBe(i18n.t("chat.dictation.start"));
  await act(async () => allow({ getTracks: () => [{ stop: releaseMicrophone }] }));

  // Assert
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce();
  expect(started).not.toHaveBeenCalled();
  expect(releaseMicrophone).toHaveBeenCalledOnce();
  expect(dictation).toMatchObject({ status: "idle", error: null });

  // The next recording is a new one and works.
  await act(async () => button().onClick());
  expect(dictation.status).toBe("recording");
  started.mockRestore();
});

/** Catches: a button that still says "stop" after the microphone was refused. */
it("can be started again after the microphone was refused", async () => {
  vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new DOMException("Permission denied", "NotAllowedError"));
  await act(async () => dictation.start());
  expect(dictation).toMatchObject({ status: "idle", error: { kind: "permission" } });
});

/** Catches: a complaint about a microphone that somebody has already decided against. */
it("shows no error when the microphone is refused after a cancel, but notes it", async () => {
  let refuse!: (error: unknown) => void;
  vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
  await act(async () => void dictation.start());
  await act(async () => dictation.cancel());
  await act(async () => refuse(new DOMException("Permission denied", "NotAllowedError")));
  expect(dictation.error).toBeNull();
  expectNote(notes, "dictation", "opening the microphone failed", { error: "NotAllowedError: Permission denied" });
});

/**
 * By this time the microphone is on. Catches: a recorder that can't be made or
 * can't start, after which the microphone stays on and the person hears nothing
 * about it.
 */
it.each(["constructor", "start"])("turns the microphone off and says so when the recorder's %s fails", async (where) => {
  // Arrange
  const refuse = () => { throw new DOMException("The type is not supported", "NotSupportedError"); };
  vi.stubGlobal("MediaRecorder", class extends Recorder {
    constructor() {
      super();
      if (where === "constructor") refuse();
    }
    start() {
      refuse();
    }
  });

  // Act: `start` itself has to end well, because nobody waits for its error.
  await act(async () => dictation.start());

  // Assert
  expect(releaseMicrophone).toHaveBeenCalledOnce();
  expect(dictation).toMatchObject({ status: "idle", error: { kind: "other", message: i18n.t("chat.mobile.dictation.startFailed") } });
  expectNote(notes, "dictation", "starting the recording failed", { error: "NotSupportedError: The type is not supported" });
});

it("does not display an HTML proxy error", async () => {
  await record(
    new Response("<html>Bad gateway: private endpoint</html>", { status: 502 }),
  );
  expect(dictationErrorMessage(dictation.error!, true, i18n.t)).toContain(
    "temporarily unavailable",
  );
});

it("distinguishes malformed success from an empty transcript", async () => {
  await record(Response.json({ text: 123 }));
  expect(dictation.error?.kind).toBe("other");
  expect(dictationErrorMessage(dictation.error!, true, i18n.t)).toContain(
    "invalid response",
  );
  await record(Response.json({ text: " " }));
  expect(dictation.error?.kind).toBe("empty");
});

it("clears a previous failure when recording again and returns only the successful transcript", async () => {
  await record(Response.json({ code: "speech_unreachable" }, { status: 502 }));
  await record(Response.json({ text: " recovered transcript " }));
  expect(dictation.error).toBeNull();
  expect(result).toHaveBeenCalledExactlyOnceWith("recovered transcript");
});

/**
 * Somebody who dictates sees one short message for each of these, and it is
 * gone with the next attempt. The answer can contain what was said, so it must
 * not get into the log.
 */
it("notes a refused microphone, a failed request and an unreadable answer", async () => {
  // Arrange, Act and Assert: an answer that isn't JSON although the status is
  // good.
  await record(new Response("private words", { status: 200 }));
  expectNote(notes, "dictation", "the transcript could not be read", { status: 200, error: "SyntaxError" });

  // Arrange, Act and Assert: a recording that can't be sent. The good answer
  // without a text before it isn't a failure of the request and is not noted.
  await record(Response.json({}));
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
  await act(async () => dictation.start());
  await act(async () => dictation.stop());
  expectNote(notes, "dictation", "transcribing failed", { error: "TypeError: Failed to fetch" });

  // Arrange, Act and Assert: a microphone that the person or the system
  // refuses. The page shows it as well.
  vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValue(new DOMException("Permission denied", "NotAllowedError"));
  await act(async () => dictation.start());
  expectNote(notes, "dictation", "opening the microphone failed", { error: "NotAllowedError: Permission denied" });
  expect(dictation.error).not.toBeNull();
  expect(JSON.stringify(notes)).not.toContain("private words");
});
