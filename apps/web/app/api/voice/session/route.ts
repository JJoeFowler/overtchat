/**
 * Voice calls: POST starts one, PATCH changes how hard the model thinks during
 * it, DELETE ends it.
 */

import { z } from "zod";
import { auth } from "@/lib/auth/server";
import { getChat } from "@/lib/db/chats";
import { getModelConfig, modelConfigForUser } from "@/lib/db/modelConfigs";
import { getProject } from "@/lib/db/projects";
import { getServerCapability } from "@/lib/db/serverCapabilities";
import { normalizeTimeZone } from "@/lib/chat/current-date";
import { getVoiceCapability } from "@/lib/voice/capability";
import { issueVoiceTicket, verifyVoiceTicket } from "@/lib/voice/ticket";
import {
  claimVoiceSession, endVoiceSession, getVoicePrincipal, releaseLostVoiceSession, setVoiceReasoningLevel,
} from "@/lib/db/voiceSessions";
import { VOICE_HEARTBEAT_MS } from "@/lib/voice/events";
import { REASONING_EFFORTS } from "@overtchat/shared";
import { note } from "@overtchat/shared/diagnostics";
import {
  VOICE_REALTIME_PATH,
  type VoiceSessionGrant,
} from "@overtchat/shared";

/**
 * The levels of thinking that a client may ask for, the same at the start of a
 * call and during it.
 */
const reasoningLevel = z.enum(["default", "off", "on", ...REASONING_EFFORTS]);

/**
 * What a client says about the call it wants to start. Settings that older
 * clients don't send have a default.
 */
const inputSchema = z.object({
  chatId: z.string().min(1).max(300),
  projectId: z.string().min(1).max(300).nullable().default(null),
  modelConfigId: z.string().min(1),
  webSearchEnabled: z.boolean().default(false),
  openuiEnabled: z.boolean().default(false),
  reasoningLevel: reasoningLevel.default("default"),
  timeZone: z.string().max(100).default("UTC"),
  /** The session of the same call that lost its connection. */
  replacesSessionId: z.string().min(1).max(100).optional(),
  /** The first session of the same call, when this one follows a lost connection. */
  callId: z.string().min(1).max(100).optional(),
  /** What the client's clock says, in milliseconds. */
  clientTime: z.number().optional(),
});

/**
 * What a client says when it ends a call, for the log. The reasons are fixed
 * texts of the app, but anyone could send others, so they are kept short.
 */
const endReason = z.string().max(100).optional().catch(undefined);

/**
 * Starts a voice call in a chat, or continues one that lost its connection.
 *
 * 1. Requires a login (401) and a voice service that is set up (503, with the
 *    reason).
 * 2. Checks the body (400), the model, which must be switched on and write text
 *    (404), and the project of a chat that doesn't exist yet (404). An existing
 *    chat keeps its own project, whatever the client says.
 * 3. Searching the web is allowed only if the person wants it, the model can
 *    use tools and the server has a search service.
 * 4. A call that connects again names the session it lost. That one is let go
 *    first, because its lease can still look alive for a minute and a half and
 *    would refuse the person their own call.
 * 5. Claims the chat. Only one call or reply can be active in it, or two
 *    answers would be written into each other (409).
 * 6. Issues the ticket. It carries the settings and is signed, so that nobody
 *    can change them on the way through the voice service. It has to be used to
 *    connect within two minutes, and ends the call after eight hours.
 *
 * The start of a call and a chat that is in use are both noted in the log, with
 * ids and, if the client sent its time, how far its clock is behind. `callId`
 * stays the same when a call connects again, so that all its sessions can be
 * found together. Without one, the new session's id is taken.
 *
 * @param request - The request with the settings as JSON.
 * @returns 200 with a `VoiceSessionGrant`: the ticket, where to connect, the
 *   voice, and how often the event stream gives a sign of life; or one of the
 *   errors above.
 */
export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });

  const capability = getVoiceCapability();
  if (!capability.available) {
    return Response.json(
      {
        error: "Realtime voice is unavailable.",
        reason: capability.unavailableReason,
      },
      { status: 503 },
    );
  }

  const parsed = inputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Invalid voice session request." }, { status: 400 });
  }
  const storedModelConfig = await getModelConfig(parsed.data.modelConfigId);
  const modelConfig =
    storedModelConfig && modelConfigForUser(storedModelConfig, session.user.id);
  if (!modelConfig?.enabled || modelConfig.modelType === "image") {
    return Response.json({ error: "Model config not found." }, { status: 404 });
  }

  const existingChat = await getChat(parsed.data.chatId, session.user.id);
  const projectId = existingChat?.projectId ?? parsed.data.projectId;
  if (!existingChat && projectId) {
    const project = await getProject(projectId, session.user.id);
    if (!project) {
      return Response.json({ error: "Project not found." }, { status: 404 });
    }
  }
  const webSearchEnabled = Boolean(
    parsed.data.webSearchEnabled &&
      modelConfig.toolCallingEnabled !== false &&
      getServerCapability("search").provider !== "disabled",
  );
  if (parsed.data.replacesSessionId) {
    releaseLostVoiceSession(
      parsed.data.replacesSessionId, parsed.data.chatId, session.user.id, session.session.id,
    );
  }
  const sessionId = claimVoiceSession(parsed.data.chatId, session.user.id, session.session.id);
  const callId = parsed.data.callId ?? sessionId ?? undefined;
  const { clientTime } = parsed.data;
  note("voice", sessionId ? "call starts" : "call refused, the chat is busy", {
    chatId: parsed.data.chatId, callId, sessionId, replaces: parsed.data.replacesSessionId,
    // Add it to a time in the client's notes to find the same moment in these.
    ...(clientTime === undefined ? {} : { clientClockBehindMs: Date.now() - clientTime }),
  });
  if (!sessionId) return Response.json({ error: "This chat already has an active voice session or response." }, { status: 409 });
  const { token } = issueVoiceTicket({
    userId: session.user.id,
    chatId: parsed.data.chatId,
    projectId,
    sessionId,
    callId,
    reasoningLevel: parsed.data.reasoningLevel,
    modelConfigId: modelConfig.id,
    webSearchEnabled,
    openuiEnabled: parsed.data.openuiEnabled,
    timeZone: normalizeTimeZone(parsed.data.timeZone),
  });
  const grant: VoiceSessionGrant = {
    token,
    sessionId,
    chatId: parsed.data.chatId,
    endpoint: VOICE_REALTIME_PATH,
    voice: getServerCapability("tts").voice ?? "af_heart",
    heartbeatMs: VOICE_HEARTBEAT_MS,
  };
  return Response.json(grant, {
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * Changes how hard the model thinks, without ending the call.
 *
 * The ticket can't be changed once it is signed, so the new level is stored
 * with the call and goes before the one in the ticket. It counts from the next
 * answer on; one that is being written isn't touched.
 *
 * The login and the ticket must belong together and the call must still be open
 * (401). An unknown level is refused (400).
 *
 * @param request - The request with the ticket in "x-overtchat-voice-ticket"
 *   and `{ reasoningLevel }` as JSON.
 * @returns 204, or one of the errors above.
 */
export async function PATCH(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const ticket = verifyVoiceTicket(request.headers.get("x-overtchat-voice-ticket") ?? "");
  if (!ticket || ticket.userId !== session.user.id || !getVoicePrincipal(ticket.sessionId, ticket.chatId, ticket.userId)) {
    return new Response("Voice session expired", { status: 401 });
  }
  const parsed = z.object({ reasoningLevel }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response("Invalid level", { status: 400 });
  setVoiceReasoningLevel(ticket.sessionId, parsed.data.reasoningLevel);
  note("voice", "thinking level changed", { sessionId: ticket.sessionId, level: parsed.data.reasoningLevel });
  return new Response(null, { status: 204 });
}

/**
 * Ends a call at the client's request: when the person ends it, and also when
 * the client gives a session up after an error or a lost connection, or while
 * closing.
 *
 * It names the session and not the ticket, and `endVoiceSession` ends it only
 * if it is this person's. A session that has already ended is fine too, since
 * the event stream may have noticed the end first. The note "the client ended
 * the call" is written before that check and only shows that a client asked. It
 * has the client's reason; one that is missing, no text or longer than 100
 * characters is left out, and the call ends all the same.
 *
 * @param request - The request with `{ sessionId, reason }` as JSON.
 * @returns 204, 401 without a login, or 400 without a session.
 */
export async function DELETE(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const body = await request.json().catch(() => null);
  if (typeof body?.sessionId !== "string") return new Response("Invalid session", { status: 400 });
  // Not always the person: a client also lets go of a call that failed or was replaced.
  note("voice", "the client ended the call", { sessionId: body.sessionId, reason: endReason.parse(body.reason) });
  endVoiceSession(body.sessionId, session.user.id);
  return new Response(null, { status: 204 });
}
