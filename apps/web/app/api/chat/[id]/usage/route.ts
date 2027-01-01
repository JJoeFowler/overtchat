/**
 * What a chat has cost, and the other numbers that its header and its details
 * show.
 */

import { auth } from "@/lib/auth/server";
import { getChat } from "@/lib/db/chats";
import { getChatCacheTimes, getChatTurnCosts, getChatUsageTotals } from "@/lib/db/usage";
import { getSpeakingTimes } from "@/lib/db/voiceSpeaking";
import { cacheLifetimeOfChat } from "@/lib/chat/cache-lifetime";
import type { ChatUsageResponse } from "@/lib/usage/types";

/**
 * Gathers the numbers of one chat.
 *
 * The chat must exist and belong to the signed-in person (401, 404). Then come:
 *
 * - `usage` and `images`: tokens and costs, apart from each other, because one
 *   image can cost more than many replies;
 * - `turns`: how many turns there are, what one costs on average, and how that
 *   changes;
 * - `speaking`: how long each side has spoken in calls; missing for a chat
 *   without a measured call;
 * - `cache`: how long the provider still has the chat in its cache, and the
 *   breaks that were longer than it lasts; missing when nothing is known about
 *   the model's cache.
 *
 * The cache's lifetime has to be known before its times can be read. Everything
 * else is read at the same time. Missing parts are left out of the JSON, and
 * clients hide them.
 *
 * @param req - The request; only its headers are read.
 * @param params - The chat's id from the address.
 * @returns 200 with a `ChatUsageResponse`, or one of the errors above.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session)
    return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  const chat = await getChat(id, session.user.id);
  if (!chat) return new Response("Not found", { status: 404 });

  const lifetime = await cacheLifetimeOfChat(chat, session.user.id);
  const [usage, images, turns, speaking, cache] = await Promise.all([
    getChatUsageTotals(id, session.user.id),
    getChatUsageTotals(id, session.user.id, "image"),
    getChatTurnCosts(id, session.user.id),
    getSpeakingTimes(id),
    lifetime && getChatCacheTimes(id, session.user.id, lifetime),
  ]);
  const body: ChatUsageResponse = { usage, images, turns, speaking, cache };
  return Response.json(body);
}
