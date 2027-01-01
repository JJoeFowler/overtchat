/** The person's coding-agent connections: GET lists them, POST adds one. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionAccessError,
  connectionErrorMessage,
} from "@/lib/agents/access";
import {
  agentConnectionDraftSchema,
  type AgentConnectionListItem,
} from "@overtchat/agent-bridge";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { withConnectorSessionDirectory } from "@/lib/agents/connector/directory";
import { getAvailableHostConnector } from "@/lib/db/hostConnectors";
import {
  createAgentConnection,
  listAgentConnections,
} from "@/lib/db/agentConnections";

/**
 * Seconds this route may run. Adding a connection tests it first, which can
 * take minutes.
 */
export const maxDuration = 150;

export async function GET(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const accessError = connectionAccessError(session.user.role);
  if (accessError) {
    return Response.json({ error: accessError }, { status: 403 });
  }
  return Response.json({
    connections: withConnectorSessionDirectory(
      await listAgentConnections(session.user.id),
    ),
  });
}

/**
 * Tests a new connection and saves it if the test succeeds.
 *
 * 1. Requires a signed-in administrator (401, 403), a complete draft (400) and
 *    access to the draft's Host Connector (404).
 * 2. Has the connector probe the draft. Only a connection that worked is saved,
 *    with the version and the shell mode that the probe found.
 * 3. Reads the saved connection back through the same list that GET returns,
 *    with the live state of its sessions, so that the client can add it to its
 *    list as it is.
 *
 * A failure in step 2 or 3 is noted in the log with the provider, and answered
 * as 400 with a plain message. If only the reading back in step 3 fails, the
 * connection has been saved all the same.
 *
 * @param req - The request with the draft as JSON.
 * @returns 201 with `{ connection }`, or one of the errors above.
 */
export async function POST(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const accessError = connectionAccessError(session.user.role);
  if (accessError) {
    return Response.json({ error: accessError }, { status: 403 });
  }

  const parsed = agentConnectionDraftSchema.safeParse(
    await req.json().catch(() => null),
  );
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid connection." },
      { status: 400 },
    );
  }
  const draft = parsed.data;
  if (!getAvailableHostConnector(draft.connectorId, session.user.id)) {
    return new Response("Host Connector not found", { status: 404 });
  }

  try {
    const probe = await hostConnectorBroker.request<{
      status: "ready";
      version: string;
      models: unknown[];
      shellMode: "interactive" | "login";
    }>(draft.connectorId, { type: "probe", draft });
    const owned = createAgentConnection({
      userId: session.user.id,
      host:
        draft.transport === "local"
          ? {
              name: draft.name,
              transport: "local",
              connectorId: draft.connectorId,
            }
          : {
              name: draft.name,
              transport: "ssh",
              connectorId: draft.connectorId,
              sshAlias: draft.sshAlias,
            },
      connection: {
        provider: draft.provider,
        executable: draft.executable,
        shellMode: probe.shellMode,
        detectedVersion: probe.version,
      },
    });
    const connections = withConnectorSessionDirectory(
      await listAgentConnections(session.user.id),
    );
    const connection = connections.find(
      (candidate) => candidate.id === owned.connection.id,
    ) as AgentConnectionListItem | undefined;
    if (!connection) throw new Error("The saved connection could not be read.");
    return Response.json({ connection }, { status: 201 });
  } catch (error) {
    noteConnectorError("adding a connection failed", error, { provider: draft.provider });
    return Response.json(
      { error: connectionErrorMessage(error, draft.provider) },
      { status: 400 },
    );
  }
}
