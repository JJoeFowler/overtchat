/** The SSH hosts that a Host Connector's machine knows. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { getAvailableHostConnector } from "@/lib/db/hostConnectors";

/**
 * Lists the SSH hosts that a connector can reach, so the setup form can offer
 * them instead of a free text field.
 *
 * Only signed-in administrators may ask (401, 403), and only about a connector
 * they have access to (404); `connectorId` is required in the query (400). A
 * failure is noted with the connector's id, and answered as 400 with the
 * error's own words: they are about the SSH configuration, and the messages of
 * `connectionErrorMessage` are about agents.
 *
 * @param req - The request; only its headers and query are read.
 * @returns 200 with `{ hosts }`, or one of the errors above.
 */
export async function GET(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  if (session.user.role !== "admin") {
    return new Response("Forbidden", { status: 403 });
  }
  const connectorId = new URL(req.url).searchParams.get("connectorId");
  if (!connectorId) {
    return Response.json({ error: "Choose a Host Connector." }, { status: 400 });
  }
  if (!getAvailableHostConnector(connectorId, session.user.id)) {
    return new Response("Not found", { status: 404 });
  }
  try {
    return Response.json({
      hosts: await hostConnectorBroker.listSshHosts(connectorId),
    });
  } catch (error) {
    noteConnectorError("listing the SSH hosts failed", error, { connectorId });
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }
}
