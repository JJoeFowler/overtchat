/** Receives how long both sides have spoken in a call. */

import { z } from "zod";
import { auth } from "@/lib/auth/server";
import { getChat } from "@/lib/db/chats";
import { saveSpokenInCall } from "@/lib/db/voiceSpeaking";
import { verifyVoiceTicket } from "@/lib/voice/ticket";

/**
 * The longest time that is believed, one day. It is longer than any call: its
 * ticket ends after eight hours.
 */
const MAX_MS = 24 * 60 * 60 * 1_000;

/**
 * The totals of a call so far, and the times of each turn. `typed` marks a
 * message that was typed during the call, and `cut` a reply that wasn't heard
 * to its end; neither says anything about how fast somebody speaks.
 */
const input = z.object({
  userMs: z.number().int().min(0).max(MAX_MS),
  assistantMs: z.number().int().min(0).max(MAX_MS),
  turns: z.array(z.object({
    id: z.string().max(300),
    userMs: z.number().int().min(0).max(MAX_MS),
    assistantMs: z.number().int().min(0).max(MAX_MS),
    typed: z.literal(true).optional(),
    cut: z.literal(true).optional(),
  })).max(5_000),
});

/**
 * Saves the speaking times of a call.
 *
 * Only the client hears both sides, so it measures and sends its totals again
 * and again. Each time it sends all of them, so that a request may get lost and
 * an app may crash without losing more than the last moments.
 *
 * The call and the chat are taken from the ticket and never from the body, or
 * somebody could write times into another chat. The ticket must be this
 * person's (401), the times possible (400), and the chat still there (404).
 *
 * @param request - The request with the ticket in "x-overtchat-voice-ticket"
 *   and the times as JSON.
 * @returns 204, or one of the errors above.
 */
export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });

  // The last totals arrive when the call has already ended, so only the ticket
  // is checked, and not whether the call is still open.
  const ticket = verifyVoiceTicket(
    request.headers.get("x-overtchat-voice-ticket") ?? "",
  );
  if (!ticket || ticket.userId !== session.user.id) {
    return new Response("Voice session expired", { status: 401 });
  }

  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response("Invalid times", { status: 400 });

  // The person may have deleted the chat in the meantime.
  if (!(await getChat(ticket.chatId, ticket.userId))) {
    return new Response("Not found", { status: 404 });
  }
  await saveSpokenInCall({
    sessionId: ticket.sessionId,
    chatId: ticket.chatId,
    ...parsed.data,
  });
  return new Response(null, { status: 204 });
}
