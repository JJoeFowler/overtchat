import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import { withResponseStyle, withTurnResponseStyle, VOICE_RESPONSE_STYLE_V1, VOICE_RESPONSE_STYLE_V2 } from "./response-style";
const user = (id: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text: id }] });
describe("per-turn voice style", () => {
  /**
   * A switch from talking to typing must not change what was sent before, or
   * the provider charges the whole chat again. The spoken message goes through
   * JSON as it does in the database, since a field that gets lost there would
   * make the difference.
   */
  it("keeps the previous model prefix byte-for-byte stable across mode switches", () => {
    const first = user("text");
    const spoken = withTurnResponseStyle(user("voice"), "voice");
    const prefix = withResponseStyle([first, spoken], "voice");
    const next = withResponseStyle([first, JSON.parse(JSON.stringify(spoken)), user("text-again")], "text");
    expect(next.slice(0, 2)).toEqual(prefix);
    expect(next[2]).toEqual(user("text-again"));
    expect(JSON.stringify(prefix[1])).toContain(VOICE_RESPONSE_STYLE_V2);
    expect(spoken.parts).toEqual(user("voice").parts);
  });
  /**
   * The text of the hint has changed since. Messages from before must keep
   * theirs, or all older voice chats would be charged in full again.
   */
  it("replays older voice turns with the words they were sent with", () => {
    // Arrange and Act: a message with the old version, followed by a typed one.
    const [older] = withResponseStyle([{ ...user("old"), metadata: { responseStyle: "voice-v1" } }, user("later")], "text");
    // Assert: the old words, not the new ones.
    expect(JSON.stringify(older)).toContain(VOICE_RESPONSE_STYLE_V1);
  });
  /**
   * The message still carries its mark from the call. Without the exception for
   * the last message, the person would get a text made for listening.
   */
  it("answers a spoken question in writing when it is asked again on the screen", () => {
    // Arrange: a spoken message.
    const spoken = withTurnResponseStyle(user("voice"), "voice");
    expect(withResponseStyle([spoken], "text")).toEqual([spoken]);
  });
  it("ignores client-supplied historical style versions on text submissions", () => {
    expect(withTurnResponseStyle({ ...user("text"), metadata: { responseStyle: "voice-v1" } }, "text")).toEqual(user("text"));
  });
});
