/**
 * One saved connection to a coding agent: POST tests it again, DELETE removes
 * it.
 */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  deleteAgentConnection,
  getOwnedAgentConnection,
  touchAgentConnectionValidation,
} from "@/lib/db/agentConnections";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { connectionErrorMessage } from "@/lib/agents/access";
import { storedConnectionAccessError } from "@/lib/agents/access";
import { isAgentProviderId } from "@overtchat/agent-bridge";

/**
 * Seconds this route may run. A probe starts the agent on another machine,
 * which can take minutes.
 */
export const maxDuration = 150;

/**
 * Tests a saved connection and stores what the test found.
 *
 * The access checks come first: signed in (401), administrator (403), and owner
 * of the connection (404). Then the saved host and connection are turned back
 * into the same draft that the setup form sends, because the connector knows
 * only one kind of "probe" request. An SSH host adds its alias.
 *
 * On success the detected version and shell mode are saved with the time of the
 * check, so later requests start the agent in the shell that worked. Nothing is
 * saved when the probe fails: the failure is noted in the log and answered as
 * 400 with a message that names the provider. A provider that this version
 * doesn't know fails the same way, and its message is passed on as it is.
 *
 * @param req - The request; its body is ignored.
 * @param params - The connection's id from the address.
 * @returns 200 with `{ probe }`, or one of the errors above.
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

  try {
    if (!isAgentProviderId(owned.connection.provider)) {
      throw new Error("This coding-agent provider is not supported.");
    }
    const draft =
      owned.host.transport === "local"
        ? {
            connectorId: owned.host.connectorId,
            provider: owned.connection.provider,
            name: owned.host.name,
            executable: owned.connection.executable,
            transport: "local" as const,
          }
        : {
            connectorId: owned.host.connectorId,
            provider: owned.connection.provider,
            name: owned.host.name,
            executable: owned.connection.executable,
            transport: "ssh" as const,
            sshAlias: owned.host.sshAlias ?? "",
          };
    const probe = await hostConnectorBroker.request<{
      version: string;
      shellMode: "interactive" | "login";
    }>(owned.host.connectorId, { type: "probe", draft });
    await touchAgentConnectionValidation(
      id,
      session.user.id,
      probe.version,
      probe.shellMode,
    );
    return Response.json({ probe });
  } catch (error) {
    noteConnectorError("testing a saved connection failed", error, { connectionId: id });
    return Response.json(
      {
        error: connectionErrorMessage(
          error,
          isAgentProviderId(owned.connection.provider)
            ? owned.connection.provider
            : "pi",
        ),
      },
      { status: 400 },
    );
  }
}

/**
 * Removes a saved connection, after asking its connector to stop the agents
 * that run for it.
 *
 * A failed stop doesn't keep the connection from being removed, since the
 * machine may be switched off for good. It is only noted in the log, where it
 * explains an agent that kept running.
 *
 * The checks are those of POST.
 *
 * @param req - The request; only its headers are read.
 * @param params - The connection's id from the address.
 * @returns 204 when the row is gone, 404 when it doesn't exist, belongs to
 *   somebody else, or disappeared in the meantime.
 */
export async function DELETE(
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
  await hostConnectorBroker
    .request(owned.host.connectorId, {
      type: "stop_connection",
      connectionId: id,
    })
    .catch((error) => noteConnectorError("stopping a connection failed", error, { connectionId: id }));
  const deleted = await deleteAgentConnection(id, session.user.id);
  return deleted
    ? new Response(null, { status: 204 })
    : new Response("Not found", { status: 404 });
}
