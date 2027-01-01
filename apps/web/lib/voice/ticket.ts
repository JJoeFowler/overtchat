import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

// The voice image checks this number itself (`voice/overtchat_runtime.py`) and
// is released separately: change both and ship them together.
const TICKET_VERSION = 2;
/**
 * How long a client has to connect to the voice service with a new ticket: two
 * minutes. Only the voice service checks it, when the connection is made.
 */
const TICKET_CONNECT_WINDOW_SECONDS = 120;
/**
 * How long a call may last at most: eight hours. After that,
 * `verifyVoiceTicket` refuses the ticket, and the call's event stream ends the
 * call with its next heartbeat. A reply that is being written then is stopped
 * within about a second.
 */
const TICKET_LIFETIME_SECONDS = 8 * 60 * 60;

export interface VoiceTicketPayload {
  version: typeof TICKET_VERSION;
  connectBy: number;
  expiresAt: number;
  userId: string;
  chatId: string;
  projectId: string | null;
  sessionId: string;
  /**
   * The first session of the call, which stays the same when a lost connection
   * comes back with a new one. Only for the logs: the voice server and this app
   * write it into their notes, so that those of one call can be put together.
   */
  callId?: string;
  reasoningLevel?: import("@overtchat/shared").ChatReasoningLevel;
  modelConfigId: string;
  webSearchEnabled: boolean;
  /** Whether the client always offers interactive answers when typing. */
  openuiEnabled?: boolean;
  timeZone: string;
}

function secret(): string {
  const value = process.env.VOICE_SHARED_SECRET?.trim();
  if (!value) throw new Error("VOICE_SHARED_SECRET is not configured");
  return value;
}

function signature(encodedPayload: string): Buffer {
  return createHmac("sha256", secret()).update(encodedPayload).digest();
}

/**
 * Makes the ticket for a call. It carries the call's settings through the voice
 * service and back to this server.
 *
 * The ticket is the payload as JSON in Base64url, a dot, and an HMAC-SHA256 of
 * that first part with `VOICE_SHARED_SECRET`. So everybody who holds it can
 * read it, but only this server and the voice service, which know the secret,
 * can make one.
 *
 * @param payload - The person, the chat, the session and the settings.
 * @param now - The current time in milliseconds. Tests pass their own.
 * @returns The ticket, and the two limits as Unix times in seconds.
 * @throws {Error} When `VOICE_SHARED_SECRET` isn't set.
 */
export function issueVoiceTicket(
  payload: Omit<VoiceTicketPayload, "version" | "connectBy" | "expiresAt">,
  now = Date.now(),
): { token: string; connectBy: number; expiresAt: number } {
  const issuedAt = Math.floor(now / 1000);
  const connectBy = issuedAt + TICKET_CONNECT_WINDOW_SECONDS;
  const expiresAt = issuedAt + TICKET_LIFETIME_SECONDS;
  const encodedPayload = Buffer.from(
    JSON.stringify({ version: TICKET_VERSION, connectBy, expiresAt, ...payload }),
  ).toString("base64url");
  const encodedSignature = signature(encodedPayload).toString("base64url");
  return { token: `${encodedPayload}.${encodedSignature}`, connectBy, expiresAt };
}

/**
 * Checks a ticket and reads its payload.
 *
 * It must have exactly two parts, the right signature, this version, and all
 * fields that a call needs with the right types, and its eight hours must not
 * be over. The time for connecting isn't checked, because a call uses the
 * ticket long after it. Whether the call is still open is another question,
 * which `getVoicePrincipal` answers.
 *
 * @param token - The ticket as it arrived.
 * @param now - The current time in milliseconds. Tests pass their own.
 * @returns The payload, or null for anything that isn't a valid ticket.
 * @throws {Error} When `VOICE_SHARED_SECRET` isn't set.
 */
export function verifyVoiceTicket(
  token: string,
  now = Date.now(),
): VoiceTicketPayload | null {
  const [encodedPayload, encodedSignature, extra] = token.split(".");
  if (!encodedPayload || !encodedSignature || extra !== undefined) return null;
  let provided: Buffer;
  try {
    provided = Buffer.from(encodedSignature, "base64url");
  } catch {
    return null;
  }
  const expected = signature(encodedPayload);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const payload = value as Partial<VoiceTicketPayload>;
  if (
    payload.version !== TICKET_VERSION ||
    typeof payload.connectBy !== "number" ||
    !Number.isInteger(payload.connectBy) ||
    typeof payload.expiresAt !== "number" ||
    !Number.isInteger(payload.expiresAt) ||
    payload.expiresAt < payload.connectBy ||
    payload.expiresAt < Math.floor(now / 1000) ||
    typeof payload.userId !== "string" ||
    !payload.userId ||
    typeof payload.chatId !== "string" ||
    !payload.chatId ||
    (payload.projectId !== null && typeof payload.projectId !== "string") ||
    typeof payload.sessionId !== "string" || !payload.sessionId ||
    typeof payload.modelConfigId !== "string" ||
    !payload.modelConfigId ||
    typeof payload.webSearchEnabled !== "boolean" ||
    typeof payload.timeZone !== "string"
  ) {
    return null;
  }
  return payload as VoiceTicketPayload;
}
