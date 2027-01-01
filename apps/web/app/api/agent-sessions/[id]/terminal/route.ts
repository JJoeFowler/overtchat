/** Hands out the ticket that opens a terminal in a session's workspace. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import { storedConnectionAccessError } from "@/lib/agents/access";
import { daemonWorkspace } from "@/lib/agents/connector/descriptors";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { getOwnedAgentSession } from "@/lib/db/agentConnections";
import { terminalRelay } from "@/lib/agents/terminal/server";
import { isAgentTerminalSize, TERMINAL_SOCKET_PATH } from "@overtchat/agent-bridge";

/**
 * Checks that somebody may open a terminal and gives them a ticket for it.
 *
 * The terminal itself is a WebSocket, which `terminalRelay` serves. This route
 * does the checks that need a signed-in request, and the ticket carries their
 * result to the socket.
 *
 * 1. Requires a signed-in administrator who owns the session (401, 403, 404)
 *    and a valid size in columns and rows (400).
 * 2. Answers 409 when the connector is connected but too old for terminals. One
 *    that is offline goes on to the relay, which gives the exact reason.
 * 3. Issues the ticket for the page's own origin. Its `authorize` is asked
 *    again later: the login must still be the same one, the person still an
 *    administrator, and the session must still lead to the same connector,
 *    connection, host and folder. Otherwise a terminal could open somewhere
 *    that nobody agreed to.
 *
 * A ticket is a key to a shell, so the answer must not be cached. If none can
 * be issued, the reason is noted in the log with the session's id and answered
 * as 503.
 *
 * @param request - The request with `{ cols, rows }` as JSON.
 * @param params - The session's id from the address.
 * @returns 200 with `{ ticket, path }`, where `path` is the socket's address,
 *   or one of the errors above.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  if (storedConnectionAccessError(session.user.role)) return new Response("Forbidden", { status: 403 });
  const { id } = await params;
  const owned = await getOwnedAgentSession(id, session.user.id);
  if (!owned) return new Response("Not found", { status: 404 });
  const size: unknown = await request.json().catch(() => null);
  if (!isAgentTerminalSize(size)) return new Response("Invalid terminal size", { status: 400 });
  if (hostConnectorBroker.isOnline(owned.host.connectorId) && !hostConnectorBroker.supports(owned.host.connectorId, "workspace-terminal-v1")) {
    return Response.json({ error: "Update the Host Connector and enable workspace terminal support." }, { status: 409 });
  }
  try {
    const ticket = terminalRelay.issue({
      connectorId: owned.host.connectorId,
      workspace: daemonWorkspace(owned),
      size,
      origin: request.headers.get("origin") ?? new URL(request.url).origin,
      authorize: async () => {
        const current = await auth.api.getSession({ headers: request.headers });
        if (!current || current.session.id !== session.session.id || storedConnectionAccessError(current.user.role)) return false;
        const latest = await getOwnedAgentSession(id, current.user.id);
        return !!latest && latest.host.connectorId === owned.host.connectorId &&
          latest.connection.id === owned.connection.id &&
          latest.host.transport === owned.host.transport && latest.host.sshAlias === owned.host.sshAlias &&
          latest.workspace.id === owned.workspace.id && latest.workspace.path === owned.workspace.path;
      },
    });
    return Response.json({ ticket, path: TERMINAL_SOCKET_PATH }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    noteConnectorError("opening a terminal failed", error, { sessionId: id });
    return Response.json({ error: error instanceof Error ? error.message : "Terminal unavailable." }, { status: 503 });
  }
}
