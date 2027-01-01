/** What a coding agent offers in a workspace, such as its models. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionErrorMessage,
  storedConnectionAccessError,
} from "@/lib/agents/access";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { resolveAgentWorkspaceProvider } from "@/lib/agents/connector/providerSnapshots";
import { getOwnedAgentWorkspace } from "@/lib/db/agentConnections";
import {
  agentProviderCatalogSchema,
  isAgentProviderId,
} from "@overtchat/agent-bridge";

/** Seconds this route may run. The agent may have to be started to answer. */
export const maxDuration = 150;

/**
 * Reads the catalog of an agent for a workspace.
 *
 * It requires a signed-in administrator who owns the workspace (401, 403, 404).
 * `provider` in the query picks the agent, since a machine can have several. A
 * missing or unknown one falls back to the agent the workspace was added with,
 * and if this version doesn't know that one either, the answer is 400.
 *
 * The connector's answer must fit the schema and must be about the agent that
 * was asked for. Otherwise one agent's models would be offered for another.
 *
 * A failure is noted in the log with the workspace's id and the agent, and
 * answered as 400 with a message that names the agent.
 *
 * @param req - The request; only its headers and query are read.
 * @param params - The workspace's id from the address.
 * @returns 200 with the catalog, or one of the errors above.
 */
export async function GET(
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
  const owned = await getOwnedAgentWorkspace(id, session.user.id);
  if (!owned) return new Response("Not found", { status: 404 });
  const requestedProvider = new URL(req.url).searchParams.get("provider");
  const provider =
    typeof requestedProvider === "string" && isAgentProviderId(requestedProvider)
    ? requestedProvider
    : isAgentProviderId(owned.connection.provider)
      ? owned.connection.provider
      : null;
  if (!provider) {
    return Response.json(
      { error: "This coding-agent provider is not supported." },
      { status: 400 },
    );
  }

  try {
    const resolved = await resolveAgentWorkspaceProvider({
      userId: session.user.id,
      anchorWorkspaceId: id,
      provider,
    });
    const response = await hostConnectorBroker.request<unknown>(
      owned.host.connectorId,
      { type: "get_catalog", workspace: resolved.descriptor },
    );
    const catalog = agentProviderCatalogSchema.parse(response);
    if (catalog.provider !== provider) {
      throw new Error("The connector returned a catalog for another provider.");
    }
    return Response.json(catalog);
  } catch (error) {
    noteConnectorError("reading an agent's catalog failed", error, { workspaceId: id, provider });
    return Response.json(
      {
        error: connectionErrorMessage(error, provider),
      },
      { status: 400 },
    );
  }
}
