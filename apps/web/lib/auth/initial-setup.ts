import "server-only";
import { APIError, createAuthEndpoint, formCsrfMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { createInitialAdmin, setupCodeMatches } from "@/lib/db/initialSetup";

/**
 * The plugin for Better Auth that lets the owner of a fresh installation create
 * the first administrator, at `/setup-admin`.
 *
 * 1. The form must be sent by this site and be complete: the code, a name, an
 *    email address and a password of 8 to 128 characters. The address is saved
 *    in small letters.
 * 2. The setup code is checked before the password is hashed, because hashing
 *    is slow on purpose and must not be free for everybody.
 * 3. `createInitialAdmin` checks the code once more in the same transaction
 *    that creates the account, so that two requests at the same moment can't
 *    both become the first administrator. A wrong code and a setup that is
 *    already done get the same answer.
 * 4. The new administrator is signed in. If that fails, the account exists all
 *    the same, so the answer is still a success, but without a token, and the
 *    person signs in by hand. An error there is noted in the log.
 *
 * @returns The plugin for Better Auth's list.
 */
export function initialSetup() {
  return {
    id: "overtchat-initial-setup",
    endpoints: {
      setupAdmin: createAuthEndpoint("/setup-admin", {
        method: "POST",
        use: [formCsrfMiddleware],
        body: z.object({
          code: z.string().min(1).max(64),
          name: z.string().trim().min(1).max(200),
          email: z.email().transform((value) => value.toLowerCase()),
          password: z.string().min(8).max(128),
        }),
      }, async (ctx) => {
        const invalid = () => new APIError("BAD_REQUEST", {
          message: "Setup code is incorrect or setup is already complete.",
        });
        if (!setupCodeMatches(ctx.body.code)) throw invalid();
        const passwordHash = await ctx.context.password.hash(ctx.body.password);
        // Recheck authorization inside the transaction after asynchronous hashing.
        const user = createInitialAdmin({ ...ctx.body, passwordHash });
        if (!user) throw invalid();
        // Account creation is committed. If session creation fails, the owner
        // can sign in with the credential just saved rather than retry setup.
        try {
          const session = await ctx.context.internalAdapter.createSession(user.id);
          if (session) {
            await setSessionCookie(ctx, { session, user });
            return ctx.json({ token: session.token, user });
          }
        } catch (error) {
          noteErrorKind("auth", "signing in the first administrator failed", error);
          ctx.context.logger.error("Initial account created, but automatic sign-in failed.");
        }
        return ctx.json({ token: null, user });
      }),
    },
  };
}
