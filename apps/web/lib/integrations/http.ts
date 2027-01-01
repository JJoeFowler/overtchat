import "server-only";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { IntegrationError } from "@/lib/integrations/errors";

/**
 * Answers with an integration failure's own message and status. The body has no
 * `code`: clients show an API error's text only when it is uncoded.
 *
 * The failure is noted in the log with its kind, code and status. Any other
 * error isn't expected here and is thrown again, so that it ends as a general
 * error.
 *
 * @param error - What a route caught.
 * @returns The answer for the client.
 * @throws {unknown} The error itself, when it isn't an `IntegrationError`.
 */
export function integrationErrorResponse(error: unknown): Response {
  if (error instanceof IntegrationError) {
    noteErrorKind("integrations", "a request failed", error);
    return Response.json({ error: error.message }, { status: error.status });
  }
  throw error;
}
