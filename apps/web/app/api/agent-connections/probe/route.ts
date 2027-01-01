/** Tests a connection that is still being filled in. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionAccessError,
  connectionErrorMessage,
} from "@/lib/agents/access";
import { agentConnectionDraftSchema } from "@overtchat/agent-bridge";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { getAvailableHostConnector } from "@/lib/db/hostConnectors";

/**
 * Seconds this route may run. A probe starts the agent on another machine,
 * which can take minutes.
 */
export const maxDuration = 150;

/**
 * Tries out the connection in the setup form without saving it.
 *
 * It requires a signed-in administrator (401, 403), a complete draft (400) and
 * access to the draft's Host Connector (404). Then it passes the draft on as a
 * "probe" request and returns the connector's answer unchanged.
 *
 * A failed test is the normal way to learn that a path or an SSH alias is
 * wrong, so the person gets the reason in plain words with a 400. The log gets
 * a note with the provider only, because the draft's name, path and alias are
 * the person's own.
 *
 * @param req - The request with the draft as JSON.
 * @returns 200 with `{ probe }`, or one of the errors above.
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
  if (!getAvailableHostConnector(parsed.data.connectorId, session.user.id)) {
    return new Response("Host Connector not found", { status: 404 });
  }

  try {
    const probe = await hostConnectorBroker.request(
      parsed.data.connectorId,
      { type: "probe", draft: parsed.data },
    );
    return Response.json({ probe });
  } catch (error) {
    noteConnectorError("testing a new connection failed", error, { provider: parsed.data.provider });
    return Response.json(
      { error: connectionErrorMessage(error, parsed.data.provider) },
      { status: 400 },
    );
  }
}
