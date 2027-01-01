/**
 * The event stream that a client keeps open for as long as a voice call lasts.
 * The call lives as long as this stream does.
 */

import { note } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { auth } from "@/lib/auth/server";
import { verifyVoiceTicket } from "@/lib/voice/ticket";
import { endVoiceSession, getVoicePrincipal, renewVoiceSession, whyVoiceSessionEnded } from "@/lib/db/voiceSessions";
import { subscribeVoiceEvents, VOICE_HEARTBEAT_MS } from "@/lib/voice/events";

export const maxDuration = 3600;

/**
 * Opens the event stream of a call.
 *
 * It needs a login and the call's ticket in "x-overtchat-voice-ticket". The
 * ticket must be this person's, and its call must still be open; otherwise the
 * client gets a 401 and should start a new call. A refused ticket is noted with
 * the reason.
 *
 * Over the stream come the messages of the chat as they are written. In
 * between, a comment is sent every `VOICE_HEARTBEAT_MS`. It has two readers:
 * the client, which knows after a few missing ones that the connection is dead,
 * and the server, which each time checks that the call may go on and renews its
 * lease. A check that fails with an error is noted, and the call goes on, since
 * the lease outlives many heartbeats.
 *
 * A call has one stream at a time. A second one ends at once with an error and
 * leaves the call and the first stream alone. When the first one ends, for
 * whatever reason, the call ends with it. All these ends pass through `stop`,
 * which notes the reason once, together with how long the stream was open. The
 * reasons differ from each other, and the ids match the notes of the phone and
 * of the voice server. A call that drops while the network changes can only be
 * explained by such notes.
 *
 * @param request - The request; its headers and its abort signal are used.
 * @returns The event stream, or 401.
 */
export async function GET(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const ticket = verifyVoiceTicket(request.headers.get("x-overtchat-voice-ticket") ?? "");
  if (!ticket || ticket.userId !== session.user.id || !getVoicePrincipal(ticket.sessionId, ticket.chatId, ticket.userId)) {
    note("voice", "event stream refused", ticket
      ? { callId: ticket.callId, sessionId: ticket.sessionId, reason: whyVoiceSessionEnded(ticket.sessionId, ticket.chatId, ticket.expiresAt) }
      : { reason: "the ticket is invalid" });
    return new Response("Voice session expired", { status: 401 });
  }
  // Set once the stream has started, and kept outside it because `cancel` needs
  // it too. Until then it does nothing.
  let stop: (reason: string) => void = () => {};
  const stream = new ReadableStream<Uint8Array>({
    /**
     * Subscribes to the call's events and starts the heartbeat.
     *
     * `stop` is set first, so that everything after it has a way to end the
     * stream. Only one subscriber is allowed for a call: a second one gets an
     * error and must not end the call of the first, so it returns before the
     * listeners are in place.
     */
    start(controller) {
      const encoder = new TextEncoder();
      let stopped = false;
      let unsubscribe = () => {};
      let interval: ReturnType<typeof setInterval> | undefined = undefined;
      const openedAt = Date.now();
      /**
       * A function of its own, because the same one is needed to take the
       * listener away again, and because the listener would otherwise pass its
       * event as the reason.
       */
      const hangUp = () => stop("the client disconnected");
      /**
       * Ends the stream and the call, once. Later calls do nothing, since
       * several things can notice the same end.
       *
       * It notes the reason, stops the heartbeat and the events, frees the chat
       * for other messages or a new call, and closes the stream. Closing can
       * fail when the client is already gone.
       *
       * @param reason - Why it ended, in fixed words for the log.
       */
      stop = (reason) => {
        if (stopped) return;
        stopped = true;
        note("voice", "event stream closed", {
          callId: ticket.callId, sessionId: ticket.sessionId, reason, seconds: Math.round((Date.now() - openedAt) / 1_000),
        });
        clearInterval(interval);
        unsubscribe();
        request.signal.removeEventListener("abort", hangUp);
        endVoiceSession(ticket.sessionId, ticket.userId);
        // Already closed when it was the client that went away.
        try { controller.close(); } catch {}
      };
      try {
        unsubscribe = subscribeVoiceEvents(ticket.sessionId, (event) => {
          // More than about 32 chunks are waiting, heartbeats included. A client
          // that falls behind so far has probably gone, and what waits would
          // fill the memory.
          if ((controller.desiredSize ?? 0) < -32) return stop("the client reads too slowly");
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        });
      } catch (error) {
        noteErrorKind("voice", "a second event stream was refused", error, { callId: ticket.callId, sessionId: ticket.sessionId });
        controller.error(new Error("Voice events already connected"));
        return;
      }
      controller.enqueue(encoder.encode(": connected\n\n"));
      interval = setInterval(() => {
        try {
          const reason = whyVoiceSessionEnded(ticket.sessionId, ticket.chatId, ticket.expiresAt);
          if (reason) return stop(reason);
          renewVoiceSession(ticket.sessionId);
          controller.enqueue(encoder.encode(": heartbeat\n\n"));
        } catch (error) {
          // Nobody waits for a timer, so this would take the whole server down. A
          // database that is busy for a moment must not end the call either: the
          // lease outlives many heartbeats.
          noteErrorKind("voice", "a heartbeat of a call failed", error, { callId: ticket.callId, sessionId: ticket.sessionId });
        }
      }, VOICE_HEARTBEAT_MS);
      request.signal.addEventListener("abort", hangUp, { once: true });
    },
    /**
     * Called when the response's reader gives up, which is another way in which
     * a lost client shows itself. `stop` runs only once, whichever comes first.
     */
    cancel() { stop("the client disconnected"); },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}
