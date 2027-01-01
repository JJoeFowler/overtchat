import "server-only";
import type { UIMessage } from "ai";

export type VoiceChatEvent =
  | { type: "message"; message: UIMessage }
  | { type: "settled" }
  | { type: "error"; message: string };

/**
 * How often the event stream shows that the connection still works, in
 * milliseconds. The client learns this number when a call starts and counts a
 * connection as lost when several of them are missing.
 */
export const VOICE_HEARTBEAT_MS = 5_000;

// Delivery only, like the cancellation registry. SQLite owns all history.
// A session has one subscriber; a slow reader is closed rather than buffered.
const listeners = new Map<string, (event: VoiceChatEvent) => void>();
export function publishVoiceEvent(id: string, event: VoiceChatEvent): void {
  listeners.get(id)?.(event);
}
/**
 * Whether a client is connected to the event stream of a call right now.
 *
 * It tells a call that somebody is using from a lease that was only left
 * behind. It knows about this process only, which is where all streams are.
 *
 * @param id - The call's session id.
 * @returns True while there is a subscriber.
 */
export function hasVoiceEvents(id: string): boolean {
  return listeners.has(id);
}
export function subscribeVoiceEvents(id: string, callback: (event: VoiceChatEvent) => void): () => void {
  if (listeners.has(id)) throw new Error("Voice events already connected");
  listeners.set(id, callback);
  return () => { if (listeners.get(id) === callback) listeners.delete(id); };
}
