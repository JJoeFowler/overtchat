import type { TFunction } from "i18next";
import { noteAnswer } from "@/lib/noteFailures";
import { i18n } from "@overtchat/shared/i18n";
import { note } from "@overtchat/shared/diagnostics";
import type { BetterAuthClientPlugin } from "better-auth/client";

export const UNEXPECTED_SESSION_RESPONSE = "UNEXPECTED_SESSION_RESPONSE";

// The message for a session check this guard rejected, read from the session
// error that Better Auth keeps.
export function unexpectedSessionMessage(
  error: unknown,
  t: TFunction,
): string | null {
  return typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === UNEXPECTED_SESSION_RESPONSE
    ? t("auth.mobile.unexpectedSessionResponse")
    : null;
}

function hasId(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { id?: unknown }).id === "string"
  );
}

// The server answers a session check with null when signed out, or with the
// session and its user.
export function isSessionPayload(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== "object") return false;
  const { session, user } = value as { session?: unknown; user?: unknown };
  if (session === null && user === null) return true;
  return hasId(session) && hasId(user);
}

function isSessionCheck(url: unknown): boolean {
  try {
    return new URL(String(url)).pathname.endsWith("/get-session");
  } catch {
    return false;
  }
}

/**
 * A plugin for Better Auth that refuses a session check answered by something
 * else than the server.
 *
 * A proxy login page, captive portal, or wrong server can answer the session
 * check with 200 and a page of HTML. Better Auth would store that page as the
 * session. The guard turns it into a failed check instead, so the last good
 * session stays in place exactly as it does when the server can't be reached.
 *
 * @returns The plugin, to be listed when the client is made.
 */
export function sessionResponseGuard() {
  return {
    id: "session-response-guard",
    fetchPlugins: [
      {
        id: "session-response-guard",
        name: "Session response guard",
        hooks: {
          /**
           * Sees every answer to Better Auth's own requests. They don't go
           * through `authFetch`, so a refused one is noted here.
           *
           * Only a successful answer to the session check is read, from a copy,
           * because a body can be read once and Better Auth still needs it. If
           * it is `null` or a session with its user, it is left alone.
           * Otherwise the type of what came is noted, but none of its content,
           * and the answer is replaced.
           *
           * @returns Nothing if the answer may stay, or a made-up answer with
           *   status 502 and `UNEXPECTED_SESSION_RESPONSE`, which the sign-in
           *   screen turns into a message.
           */
          async onResponse({ response, request }) {
            noteAnswer(String(request.url), request.method, response.status);
            if (!response.ok || !isSessionCheck(request.url)) return;
            let body: unknown;
            try {
              body = JSON.parse(await response.clone().text());
            } catch {
              body = undefined;
            }
            if (isSessionPayload(body)) return;
            note("sign-in", "the session check got something else as an answer", {
              type: response.headers.get("content-type"),
            });
            return new Response(
              JSON.stringify({
                code: UNEXPECTED_SESSION_RESPONSE,
                message: i18n.t("auth.mobile.unexpectedSessionResponse"),
              }),
              {
                status: 502,
                statusText: "Bad Gateway",
                headers: { "content-type": "application/json" },
              },
            );
          },
        },
      },
    ],
  } satisfies BetterAuthClientPlugin;
}
