/**
 * The bridge between a voice call and the chat: the voice engine asks here for
 * an answer, in the form of OpenAI's chat completions, and gets the words to
 * speak.
 */

import { readUIMessageStream } from "ai";
import { z } from "zod";
import { runChat, chatErrorResponse } from "@/lib/chat/run";
import { verifyVoiceTicket } from "@/lib/voice/ticket";
import { authorizeVoiceService } from "@/lib/voice/internal-auth";
import { getVoicePrincipal, whyVoiceSessionEnded } from "@/lib/db/voiceSessions";
import { publishVoiceEvent } from "@/lib/voice/events";
import { SpeechTextFilter } from "@/lib/voice/speech-text";
import { note } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";

export const maxDuration = 300;

/**
 * How often a sign of life is sent. The voice engine drops a reply after 20
 * seconds without data, and searching the web can take longer than that. Five
 * seconds leave room for two that get lost or come late.
 */
const KEEP_ALIVE_INTERVAL_MS = 5_000;

/**
 * After ten minutes without progress, the model or a tool probably hangs. The
 * engine's own limit then ends the reply and tells the user.
 */
const KEEP_ALIVE_LIMIT_MS = 600_000;

/**
 * The part of the engine's request that is used. `model` holds the call's
 * ticket.
 */
const input = z.object({
  model: z.string(),
  overtchat_turn_id: z.string().min(1).max(200),
  messages: z.array(z.object({ role: z.string(), content: z.unknown().optional() })).min(1),
});

/**
 * Answers one spoken message.
 *
 * Only the voice service may call it (401). Its warm-up question, with the
 * model "overtchat", gets a fixed answer. A body of another form is refused
 * first (400), then a bad ticket or a call that is over (401), which is noted
 * with the reason. The ticket in `model` says whose call it is.
 *
 * Of the engine's messages, only the last one is used, which must be the
 * person's and have 1 to 100,000 characters (400). The engine keeps a history
 * of its own, but the chat in the database is the true one, and `runChat` puts
 * it together as for a typed message.
 *
 * `turnId` names the call and the turn. It is the message's id and the
 * request's id in one, so a turn that the engine sends twice isn't answered
 * twice, and `endVoiceSession` can tell a spoken reply from a typed one.
 *
 * The request claims the same abilities as the web and phone apps have when
 * somebody types, although nobody can see a document during a call. Providers
 * charge the whole chat again when tools or instructions at the start differ,
 * so both kinds of messages must begin alike. `runChat` keeps the tools that
 * need a screen from being used.
 *
 * How much the model thinks is read from the open call first, because it can be
 * changed during it, and then from the ticket.
 *
 * A timer checks once a second whether the call is still open. When it isn't,
 * the reason is noted once and the model is stopped. A check that fails is
 * noted, and the next one asks again. The timer ends with the reply, or here
 * when there is none.
 *
 * @param request - The engine's request.
 * @returns The reply as a stream, or one of the errors above, or what `runChat`
 *   answered instead of a reply.
 */
export async function POST(request: Request) {
  if (!authorizeVoiceService(request)) return new Response("Unauthorized", { status: 401 });
  const body = await request.json().catch(() => null);
  // The pinned engine probes the bridge during pool warmup without a session.
  if (body?.model === "overtchat") return Response.json({
    id: "warmup", object: "chat.completion", created: 0, model: "overtchat",
    choices: [{ index: 0, message: { role: "assistant", content: "Ready." }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
  const parsed = input.safeParse(body);
  if (!parsed.success) return new Response("Invalid voice turn", { status: 400 });
  const ticket = verifyVoiceTicket(parsed.data.model);
  const principal = ticket && getVoicePrincipal(ticket.sessionId, ticket.chatId, ticket.userId);
  if (!ticket || !principal) {
    note("voice", "a spoken turn was refused", ticket
      ? { callId: ticket.callId, sessionId: ticket.sessionId, reason: whyVoiceSessionEnded(ticket.sessionId, ticket.chatId, ticket.expiresAt) }
      : { reason: "the ticket is invalid" });
    return new Response("Voice session expired or invalid", { status: 401 });
  }
  const ids = { callId: ticket.callId, sessionId: ticket.sessionId };
  // Never replay engine-owned history, instructions or tools. The normal chat
  // service reconstructs the complete canonical conversation from SQLite.
  const last = parsed.data.messages.at(-1);
  const text = typeof last?.content === "string" ? last.content : Array.isArray(last?.content)
    ? last.content.map((part) => typeof part?.text === "string" ? part.text : "").join("\n") : "";
  if (last?.role !== "user" || !text.trim() || text.length > 100_000) return new Response("Invalid voice input", { status: 400 });
  const turnId = `voice:${ticket.sessionId}:${parsed.data.overtchat_turn_id}`;
  const expired = new AbortController();
  const interval = setInterval(() => {
    try {
      const reason = whyVoiceSessionEnded(ticket.sessionId, ticket.chatId, ticket.expiresAt);
      if (!reason || expired.signal.aborted) return;
      note("voice", "an answer stops because its call is over", { ...ids, reason });
      expired.abort();
    } catch (error) {
      // An error in a timer would take the whole server down. The next second asks again.
      noteErrorKind("voice", "could not check whether the call goes on", error, ids);
    }
  }, 1000);
  const turnRequest = new Request(request.url, { signal: AbortSignal.any([request.signal, expired.signal]) });
  try {
    const response = await runChat(turnRequest, principal, {
      messages: [{ id: turnId, role: "user", parts: [{ type: "text", text }] }],
      modelConfigId: ticket.modelConfigId, chatId: ticket.chatId, projectId: ticket.projectId,
      clientRequestId: turnId, webSearchEnabled: ticket.webSearchEnabled, forceSearch: false,
      timeZone: ticket.timeZone, reasoningLevel: principal.reasoningLevel ?? ticket.reasoningLevel ?? "default",
      action: { type: "submit" }, temporary: false, responseStyle: "voice",
      // What the web and phone apps send with a typed message, so that both
      // kinds of turn start with the same tools and instructions.
      openuiSupported: true, openuiEnabled: ticket.openuiEnabled ?? false, documentsSupported: true, codeExecutionSupported: true,
      gmailComposeSupported: true, scheduledTasksSupported: true,
    }, {
      voiceSessionId: ticket.sessionId,
      onUserMessage(message) { publishVoiceEvent(ticket.sessionId, { type: "message", message }); },
      /**
       * Turns the chat's reply into the stream that the engine expects.
       *
       * `runChat` calls it with the reply as it is being written. Two things
       * are made from it: the words for the engine, and the whole message, with
       * searches and sources, for the person's screen.
       *
       * @param uiStream - The reply in the form that the app's own chat uses.
       * @returns The answer for the engine, whose body is written while it is
       *   read.
       */
      async respond(uiStream) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          /**
           * Reads the reply to its end and passes it on.
           *
           * The first chunk, with the role, goes out at once. A sign of life
           * follows every 5 seconds, since the model may search before it says
           * anything. It is a comment of the event stream, which the engine
           * skips, so nothing is spoken but its limit starts again.
           * `lastProgress` moves with every update of the reply, also with one
           * that has no words, such as the result of a search.
           *
           * For the screen, updates are sent at most every 40 milliseconds. A
           * timer sends the last one when the model pauses, or it would be
           * missing until the next word.
           *
           * For the voice, only the text that is new since the last update is
           * sent, through a filter that removes marks of sources. If earlier
           * text has changed, nothing is sent, because spoken words can't be
           * taken back.
           *
           * If the reply fails, that is noted with the call's ids, and the
           * screen and the engine are told. In every
           * case the timers end, the screen learns that the reply is over, and
           * the stream is closed.
           *
           * If the engine has gone, writing fails. That stops the model, and
           * nothing more is written.
           */
          async start(controller) {
            let disconnected = false;
            const enqueue = (value: string) => {
              if (disconnected) return;
              try { controller.enqueue(encoder.encode(value)); } catch { disconnected = true; expired.abort(); }
            };
            const chunk = (delta: Record<string, unknown>, finish: string | null = null) => enqueue(`data: ${JSON.stringify({
              id: turnId, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: "overtchat",
              choices: [{ index: 0, delta, finish_reason: finish }],
            })}\n\n`);
            let lastProgress = Date.now();
            const keepAlive = setInterval(() => {
              if (Date.now() - lastProgress < KEEP_ALIVE_LIMIT_MS) enqueue(": keep-alive\n\n");
            }, KEEP_ALIVE_INTERVAL_MS);

            let forwardedText = "";
            const speechText = new SpeechTextFilter();
            let lastPublished = 0;
            let latest: import("ai").UIMessage | undefined;
            let publishTimer: ReturnType<typeof setTimeout> | undefined;
            const flushMessage = () => {
              clearTimeout(publishTimer);
              publishTimer = undefined;
              if (latest) publishVoiceEvent(ticket.sessionId, { type: "message", message: latest });
              lastPublished = Date.now();
            };
            try {
              chunk({ role: "assistant" });
              for await (const message of readUIMessageStream({ stream: uiStream, terminateOnError: true })) {
                latest = message;
                lastProgress = Date.now();
                if (Date.now() - lastPublished >= 40) flushMessage();
                else publishTimer ??= setTimeout(flushMessage, 40 - (Date.now() - lastPublished));
                const text = message.parts.filter((part) => part.type === "text").map((part) => part.text).join("\n");
                if (text.startsWith(forwardedText) && text.length > forwardedText.length) {
                  const content = speechText.push(text.slice(forwardedText.length));
                  if (content) chunk({ content });
                }
                forwardedText = text;
              }
              flushMessage();
              const tail = speechText.finish();
              if (tail) chunk({ content: tail });
              chunk({}, "stop");
              enqueue("data: [DONE]\n\n");
            } catch (error) {
              // The chat notes why the model failed. This says which call went without an answer.
              noteErrorKind("voice", "an answer broke off", error, ids);
              publishVoiceEvent(ticket.sessionId, { type: "error", message: "The voice response failed. Please try again." });
              enqueue(`data: ${JSON.stringify({ error: { message: "Voice generation failed." } })}\n\n`);
            } finally {
              clearInterval(interval);
              clearInterval(keepAlive);
              clearTimeout(publishTimer);
              publishVoiceEvent(ticket.sessionId, { type: "settled" });
              // Already closed when the voice engine went away.
              try { controller.close(); } catch {}
            }
          },
          cancel() { expired.abort(); },
        });
        return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" } });
      },
    });
    if (!response.headers.get("content-type")?.includes("text/event-stream")) clearInterval(interval);
    return response;
  } catch (error) {
    clearInterval(interval);
    return chatErrorResponse(error);
  }
}
