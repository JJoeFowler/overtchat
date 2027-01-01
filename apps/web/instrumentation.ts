/** What Next.js runs when the server starts, and when a request fails. */

import type { Instrumentation } from "next";
import { note } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";

/**
 * Notes a request that failed in a way that no route caught. Next.js calls it.
 *
 * The route's pattern is kept, such as "/api/chats/[id]", and not the address,
 * which can hold ids and search words. For the same reason the error is kept
 * without its message, unless that is known to be harmless or the administrator
 * chose full error messages. The answer to the client is not affected.
 *
 * @param error - What was thrown.
 * @param request - The request; only its method is used.
 * @param context - Where it happened: the route's pattern and its type.
 */
export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  noteErrorKind("server", "answering a request failed", error, {
    method: request.method,
    route: context.routePath,
    type: context.routeType,
  });
};

/**
 * Prepares the server once, before it answers the first request. Next.js calls
 * it.
 *
 * It does nothing in the edge runtime, which has neither files nor a database.
 * Modules are imported inside, so that the edge build doesn't load them. The
 * order matters:
 *
 * 1. The log, so that everything after it can be noted.
 * 2. The database migrations. If they fail, that is noted, the error goes
 *    through and the server doesn't start, because everything needs the
 *    current database. If they succeed, the start is noted.
 * 3. The setup code for the first administrator, which is printed as long as
 *    there is none.
 * 4. The stored server capabilities.
 * 5. The relay for terminals and the scheduled tasks. The server is useful
 *    without either, so a failure is noted and printed, and the start goes on.
 * 6. The removal of uploads that no message uses. Nothing waits for it, since
 *    it may take long and only frees space.
 *
 * @throws {Error} When a step up to number 4 fails.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { startServerNotes } = await import("@/lib/diagnostics/server");
  startServerNotes();

  const { runMigrations } = await import("@/lib/db/migrate");
  try {
    runMigrations();
  } catch (error) {
    // The server stops here, so this may be the last thing in its log.
    noteErrorKind("server", "updating the database failed", error);
    throw error;
  }
  // Two of these without a "the server ends" between them: it was killed.
  note("server", "the server started");

  const { getSetupCode } = await import("@/lib/db/initialSetup");
  const code = getSetupCode();
  if (code) {
    console.log(`[setup] Create your administrator account with setup code ${code}.`);
  }

  const { ensureServerCapabilityConfigs } = await import(
    "@/lib/db/serverCapabilities"
  );
  ensureServerCapabilityConfigs();

  try {
    const { terminalRelay } = await import("@/lib/agents/terminal/server");
    await terminalRelay.start(Number(process.env.OVERTCHAT_TERMINAL_RELAY_PORT ?? 14717));
  } catch (error) {
    noteErrorKind("agents", "starting the terminal relay failed", error);
    console.error("[terminal-relay] Workspace terminals unavailable:", error);
  }

  try {
    const { startScheduledTasks } = await import(
      "@/lib/scheduled-tasks/scheduler"
    );
    startScheduledTasks();
  } catch (error) {
    noteErrorKind("scheduled", "starting the scheduler failed", error);
    console.error("[scheduled-tasks] Scheduled tasks will not run:", error);
  }

  const { sweepOrphanedUploads } = await import("@/lib/db/uploads");
  sweepOrphanedUploads().catch((err) => {
    noteErrorKind("uploads", "removing unused uploads failed", err);
    console.error("[sweep-orphan-uploads]", err);
  });
}
