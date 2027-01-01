/** Adds a folder as a workspace of a saved connection. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionErrorMessage,
  storedConnectionAccessError,
} from "@/lib/agents/access";
import { addAgentWorkspaceSchema, isAgentProviderId } from "@overtchat/agent-bridge";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import {
  daemonTarget,
  parseProviderSessionMetadata,
} from "@/lib/agents/connector/descriptors";
import {
  createAgentWorkspace,
  getOwnedAgentConnection,
  syncAgentWorkspaceSessions,
  toSessionListItem,
} from "@/lib/db/agentConnections";

/** Seconds this route may run: a folder check and a listing of its sessions. */
export const maxDuration = 60;

/**
 * Attaches a folder to a saved connection, together with the agent sessions
 * that already exist in it.
 *
 * 1. Requires a signed-in administrator who owns the connection (401, 403, 404)
 *    and a body with a `path` and an optional `name` (400).
 * 2. Asks the machine to resolve the folder. The resolved path is what gets
 *    stored, so that two spellings of one folder can't become two workspaces.
 * 3. Lists the agent's sessions there. The workspace's id is made up
 *    beforehand, because the connector wants it in the question.
 * 4. Only then writes the workspace and its sessions. A machine that fails in
 *    step 2 or 3 therefore leaves nothing half made.
 *
 * A failure in steps 2 to 4 is noted in the log with the connection's id. The
 * database's "UNIQUE constraint failed" means that the folder is attached
 * already, which is answered as 409 with its own sentence; every other failure
 * is a 400. If the connection disappeared meanwhile, the answer is a 404
 * without a note.
 *
 * @param req - The request with the JSON body.
 * @param params - The connection's id from the address.
 * @returns 201 with the new workspace and its sessions, or one of the errors
 *   above.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const accessError = storedConnectionAccessError(session.user.role);
  if (accessError) {
    return Response.json({ error: accessError }, { status: 403 });
  }
  const { id } = await params;
  const owned = await getOwnedAgentConnection(id, session.user.id);
  if (!owned) return new Response("Not found", { status: 404 });
  const parsed = addAgentWorkspaceSchema.safeParse(
    await req.json().catch(() => null),
  );
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid workspace." },
      { status: 400 },
    );
  }

  try {
    if (!isAgentProviderId(owned.connection.provider)) {
      throw new Error("This coding-agent provider is not supported.");
    }
    const target = daemonTarget(owned.host, owned.connection.shellMode);
    const workspace = await hostConnectorBroker.request<{
      path: string;
      name: string;
    }>(owned.host.connectorId, {
      type: "probe_workspace",
      target,
      path: parsed.data.path,
    });
    const workspaceId = crypto.randomUUID();
    const providerSessions = await hostConnectorBroker.request<unknown[]>(
      owned.host.connectorId,
      {
        type: "list_sessions",
        workspace: {
          connectionId: owned.connection.id,
          workspaceId,
          provider: owned.connection.provider,
          target,
          executable: owned.connection.executable,
          cwd: workspace.path,
          detectedVersion: owned.connection.detectedVersion,
        },
      },
    );
    const metadata = providerSessions.map(parseProviderSessionMetadata);
    const row = await createAgentWorkspace(
      id,
      session.user.id,
      {
        path: workspace.path,
        name: parsed.data.name ?? workspace.name,
      },
      workspaceId,
    );
    if (!row) return new Response("Not found", { status: 404 });
    const sessions = syncAgentWorkspaceSessions(row.id, metadata);
    return Response.json(
      {
        workspace: {
          id: row.id,
          path: row.path,
          name: row.name,
          sessions: sessions.map(toSessionListItem),
        },
      },
      { status: 201 },
    );
  } catch (error) {
    noteConnectorError("adding a workspace failed", error, { connectionId: id });
    const message = connectionErrorMessage(
      error,
      isAgentProviderId(owned.connection.provider)
        ? owned.connection.provider
        : "pi",
    );
    return Response.json(
      {
        error: /UNIQUE constraint failed/u.test(message)
          ? "That workspace is already attached."
          : message,
      },
      { status: /UNIQUE constraint failed/u.test(message) ? 409 : 400 },
    );
  }
}
