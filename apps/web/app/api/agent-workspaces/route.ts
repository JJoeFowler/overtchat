/**
 * Adds a folder as a workspace, with every coding agent that its machine has.
 */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import { connectionAccessError, connectionErrorMessage } from "@/lib/agents/access";
import { createAgentWorkspaceSchema } from "@overtchat/agent-bridge";
import { provisionAgentWorkspace } from "@/lib/agents/connector/providerSnapshots";
import { getAvailableHostConnector } from "@/lib/db/hostConnectors";

/**
 * Seconds this route may run; the machine is asked about each of its agents in
 * turn.
 */
export const maxDuration = 150;

/**
 * Adds a folder on a machine as a workspace for all agents found there.
 *
 * The caller must be an administrator (401, 403) with access to the machine's
 * Host Connector (404), and the body must name the machine and the folder
 * (400). `provisionAgentWorkspace` does the work and reports how many agents it
 * set up and which ones failed.
 *
 * Some agents failing is still a success, because the others can be used: the
 * failures are part of the answer. It is an error only when nothing was set up
 * and something failed; then the reasons are joined into one message. A machine
 * without any agent is an error too.
 *
 * An exception is noted in the log and answered as 400. Failures of single
 * agents were already noted where they happened.
 *
 * @param request - The request with the machine and the folder as JSON.
 * @returns 201 with `{ result }`, or one of the errors above.
 */
export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const accessError = connectionAccessError(session.user.role);
  if (accessError) {
    return Response.json({ error: accessError }, { status: 403 });
  }
  const parsed = createAgentWorkspaceSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid workspace." },
      { status: 400 },
    );
  }
  if (
    !getAvailableHostConnector(parsed.data.target.connectorId, session.user.id)
  ) {
    return new Response("Host Connector not found", { status: 404 });
  }

  try {
    const result = await provisionAgentWorkspace({
      userId: session.user.id,
      ...parsed.data,
    });
    if (
      result.created + result.refreshed === 0 &&
      result.failures.length > 0
    ) {
      return Response.json(
        { error: result.failures.map(({ message }) => message).join(" ") },
        { status: 400 },
      );
    }
    if (result.providers === 0) {
      return Response.json(
        { error: "No supported coding agents were detected on this machine." },
        { status: 400 },
      );
    }
    return Response.json({ result }, { status: 201 });
  } catch (error) {
    noteConnectorError("adding a workspace failed", error);
    return Response.json(
      { error: connectionErrorMessage(error) },
      { status: 400 },
    );
  }
}
