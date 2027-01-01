/**
 * The leases of voice calls. A chat can have one call at a time, and a lease
 * that isn't renewed runs out by itself, so a crash can't lock a chat for good.
 */

import "server-only";
import { and, eq, gt } from "drizzle-orm";
import type { ChatReasoningLevel } from "@overtchat/shared";
import { db } from "./client";
import { chatGenerations, chats, session, user, voiceSessions } from "./schema";
import * as cancellation from "@/lib/streams/cancel-registry";
import { hasVoiceEvents } from "@/lib/voice/events";

/** How long a lease lasts without being renewed. */
const LEASE_MS = 90_000;

/**
 * Takes a chat for a new call.
 *
 * It fails if the chat belongs to somebody else, is writing a reply, or has
 * another call whose lease hasn't run out. The chat need not exist yet, because
 * a new one is stored only with its first message. Everything happens in one
 * transaction, so of two calls that start at once only one gets the chat.
 *
 * A chat has one row, which a new call takes over. The level of thinking in it
 * is cleared, or it would carry over from the call before.
 *
 * @param chatId - The chat to talk in.
 * @param userId - The person who calls.
 * @param authSessionId - Their login. The call ends with it.
 * @returns The new session's id, or null when the chat isn't free.
 */
export function claimVoiceSession(chatId: string, userId: string, authSessionId: string): string | null {
  return db.transaction((tx) => {
    const chat = tx.select().from(chats).where(eq(chats.id, chatId)).get();
    if (chat && (chat.userId !== userId || chat.activeStreamId)) return null;
    const existing = tx.select().from(voiceSessions).where(eq(voiceSessions.chatId, chatId)).get();
    if (existing && existing.expiresAt.getTime() > Date.now()) return null;
    const id = crypto.randomUUID();
    tx.insert(voiceSessions).values({ chatId, id, userId, authSessionId, expiresAt: new Date(Date.now() + LEASE_MS) })
      .onConflictDoUpdate({ target: voiceSessions.chatId, set: { id, userId, authSessionId, expiresAt: new Date(Date.now() + LEASE_MS), reasoningLevel: null } }).run();
    return id;
  });
}

/**
 * Makes room for a call that lost its connection. Its old lease may still look
 * alive here, and an answer that never arrived may have left a second one that
 * nobody uses.
 *
 * That second case happens when a client asks for a new session, the server
 * claims it, and the connection breaks before the answer gets through. The
 * client doesn't know its id then. So whatever lease is left in this chat is
 * ended as well, but only if it has the same person and login, and no client is
 * connected to it: the same person may be in a call in another window.
 *
 * @param lostId - The session that the client had. It may be long gone.
 * @param chatId - The chat of the call.
 * @param userId - The person who calls. Sessions of others are never touched.
 * @param authSessionId - Their login.
 */
export function releaseLostVoiceSession(
  lostId: string, chatId: string, userId: string, authSessionId: string,
): void {
  endVoiceSession(lostId, userId);
  const left = db.select().from(voiceSessions).where(and(eq(voiceSessions.chatId, chatId),
    eq(voiceSessions.userId, userId), eq(voiceSessions.authSessionId, authSessionId))).get();
  if (left && !hasVoiceEvents(left.id)) endVoiceSession(left.id, userId);
}

/**
 * Finds the person behind a call, and whether the call may go on.
 *
 * Requests of the voice service have no login, so this is asked for each of
 * them, and once a second while a reply is written. The lease and the login
 * must not have run out, and the person must not be banned, so signing out or a
 * ban ends a call at the next check.
 *
 * @param id - The call's session id.
 * @param chatId - The chat it belongs to.
 * @param userId - The person it belongs to.
 * @returns The person's id and role, and the level of thinking that was chosen
 *   during the call, or null for that if none was; or null when the call is
 *   over.
 */
export function getVoicePrincipal(id: string, chatId: string, userId: string) {
  const row = db.select({ id: user.id, role: user.role, banned: user.banned, banExpires: user.banExpires,
    reasoningLevel: voiceSessions.reasoningLevel })
    .from(voiceSessions).innerJoin(session, eq(voiceSessions.authSessionId, session.id))
    .innerJoin(user, eq(voiceSessions.userId, user.id))
    .where(and(eq(voiceSessions.id, id), eq(voiceSessions.chatId, chatId), eq(voiceSessions.userId, userId),
      gt(voiceSessions.expiresAt, new Date()), gt(session.expiresAt, new Date()))).get();
  if (!row || (row.banned && (!row.banExpires || row.banExpires.getTime() > Date.now()))) return null;
  return { id: row.id, role: row.role, reasoningLevel: row.reasoningLevel };
}

/**
 * Says in words why a session no longer counts, for the log. `getVoicePrincipal`
 * only answers yes or no, but an ended call has to be explained.
 *
 * It asks in this order: the ticket's own end, whether the chat still has this
 * session, the lease, the sign-in, and the account. The first that fails is the
 * reason. The lease is only renewed while events are read, so it runs out when
 * the server was asleep or too busy.
 *
 * @param id - The session of the call.
 * @param chatId - Its chat. A chat has one session at most.
 * @param expiresAt - When the call's ticket ends, in seconds.
 * @returns A fixed text, or null while the session is good.
 */
export function whyVoiceSessionEnded(id: string, chatId: string, expiresAt: number): string | null {
  const now = Date.now();
  if (expiresAt * 1_000 < now) return "the call reached its longest time";

  const lease = db.select().from(voiceSessions).where(eq(voiceSessions.chatId, chatId)).get();
  if (!lease) return "the call was released";
  if (lease.id !== id) return "a newer call took the chat";
  if (lease.expiresAt.getTime() <= now) return "the call was not renewed in time";

  const login = db.select().from(session).where(eq(session.id, lease.authSessionId)).get();
  if (!login || login.expiresAt.getTime() <= now) return "the sign-in ended";
  return getVoicePrincipal(id, chatId, lease.userId) ? null : "the account may no longer call";
}

/**
 * Stores a new level of thinking for a call. From the next turn on, the call
 * thinks at this level.
 *
 * The caller has checked that the call is theirs. For a call that has ended, it
 * has no effect.
 *
 * @param id - The call's session id.
 * @param reasoningLevel - The new level.
 */
export function setVoiceReasoningLevel(id: string, reasoningLevel: ChatReasoningLevel): void {
  db.update(voiceSessions).set({ reasoningLevel }).where(eq(voiceSessions.id, id)).run();
}

export function renewVoiceSession(id: string): void {
  db.update(voiceSessions).set({ expiresAt: new Date(Date.now() + LEASE_MS) })
    .where(and(eq(voiceSessions.id, id), gt(voiceSessions.expiresAt, new Date()))).run();
}

export function endVoiceSession(id: string, userId: string): void {
  db.transaction((tx) => {
    const lease = tx.select().from(voiceSessions).where(and(eq(voiceSessions.id, id), eq(voiceSessions.userId, userId))).get();
    if (!lease) return;
    tx.delete(voiceSessions).where(eq(voiceSessions.id, id)).run();
    const chat = tx.select().from(chats).where(eq(chats.id, lease.chatId)).get();
    if (!chat?.activeStreamId) return;
    const generation = tx.select().from(chatGenerations)
      .where(and(eq(chatGenerations.id, chat.activeStreamId), eq(chatGenerations.chatId, lease.chatId),
        eq(chatGenerations.userId, userId))).get();
    // An expired lease allows a new text turn. Late cleanup may only stop a
    // generation submitted by this voice connection, never its replacement.
    if (generation?.status === "running" && generation.clientRequestId.startsWith(`voice:${id}:`)) {
      cancellation.cancel(generation.id);
    }
  });
}
