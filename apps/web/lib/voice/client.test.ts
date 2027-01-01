import { afterEach, expect, it, vi } from "vitest";
import { collectNotes } from "@/lib/diagnostics/collect-notes";
import { OvertChatVoiceClient } from "./client";
import { OvertChatVoiceClient as SharedVoiceClient } from "@overtchat/voice-client";

const notes = collectNotes();
afterEach(() => vi.unstubAllGlobals());

/**
 * A browser takes the microphone away without an error, and the call then only
 * hears silence. Catches: a silent call that nothing in the log explains.
 */
it("notes each way the browser silences the microphone", async () => {
  // Arrange: the sound can't be set up here, but by then the microphone is watched.
  const track: Record<string, unknown> = { stop() {} };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });
  const client = new OvertChatVoiceClient({} as never, { onStatus() {}, onError() {}, onInputLevel() {}, onOutputLevel() {} } as never);
  await client.connect().catch(() => {});

  // Act
  for (const event of ["onmute", "onunmute", "onended"]) (track[event] as () => void)();

  // Assert
  expect(notes.map(({ area, what }) => [area, what])).toEqual([
    ["voice", "the system silenced the microphone"],
    ["voice", "the microphone is back"],
    ["voice", "the browser took the microphone away"],
  ]);
});

it("uses the shared interruption and transport controller", () => {
  expect(OvertChatVoiceClient.prototype).toBeInstanceOf(SharedVoiceClient);
});
