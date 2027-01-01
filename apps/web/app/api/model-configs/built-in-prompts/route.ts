/** The instructions that the app gives to every model. */

import { auth } from "@/lib/auth/server";
import { DEFAULT_BUILT_IN_PROMPTS } from "@/lib/chat/built-in-prompts";

/**
 * The app's own instructions, for the model editor to show.
 *
 * An administrator can replace them for a model, and needs to see what is being
 * replaced. They are the same for every model and hold nothing of any person.
 * Only administrators edit models, so others are refused (401, 403).
 *
 * @param request - The request; only its headers are read.
 * @returns 200 with `{ builtInPrompts }`, or one of the errors above.
 */
export async function GET(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  if (session.user.role !== "admin") return new Response("Forbidden", { status: 403 });
  return Response.json({ builtInPrompts: DEFAULT_BUILT_IN_PROMPTS });
}
