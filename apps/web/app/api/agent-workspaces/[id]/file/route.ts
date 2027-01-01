/** The content of one file of a workspace, for the preview. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import { storedConnectionAccessError } from "@/lib/agents/access";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { daemonTarget } from "@/lib/agents/connector/descriptors";
import { getOwnedAgentWorkspace } from "@/lib/db/agentConnections";

/** Seconds this route may run. */
export const maxDuration = 30;

/**
 * Reads one file of a workspace.
 *
 * It requires a signed-in administrator who owns the workspace (401, 403, 404)
 * and a `path` in the query (400). A connected connector that can't read files
 * gets 426 with the request to update it. `images=1` needs a newer connector
 * still and is checked separately, so that an older one goes on showing text
 * files. A connector that is offline passes both checks and fails with that
 * reason.
 *
 * The workspace's folder is sent as `root`, and the connector reads the file
 * relative to it.
 *
 * A failure is noted in the log with the workspace's id, and not with the
 * file's name, unless the administrator chose full error messages, which can
 * contain it. It is answered as 400 with the error's own words. The answer
 * isn't cached, since the file can change at any moment.
 *
 * @param req - The request; only its headers and query are read.
 * @param params - The workspace's id from the address.
 * @returns 200 with `{ file }`, or one of the errors above.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const accessError = storedConnectionAccessError(session.user.role);
  if (accessError) {
    return Response.json({ error: accessError }, { status: 403 });
  }

  const { id } = await params;
  const owned = await getOwnedAgentWorkspace(id, session.user.id);
  if (!owned) return new Response("Not found", { status: 404 });
  if (
    hostConnectorBroker.isOnline(owned.host.connectorId) &&
    !hostConnectorBroker.supports(
      owned.host.connectorId,
      "workspace-files-v1",
    )
  ) {
    return Response.json(
      { error: "Update the OvertChat Host Connector to preview workspace files." },
      { status: 426 },
    );
  }

  const query = new URL(req.url).searchParams;
  const filePath = query.get("path");
  if (!filePath) {
    return Response.json({ error: "File path is required." }, { status: 400 });
  }
  // Only clients that can show an image ask for one; the rest keep getting text.
  const images = query.get("images") === "1";
  if (
    images &&
    hostConnectorBroker.isOnline(owned.host.connectorId) &&
    !hostConnectorBroker.supports(owned.host.connectorId, "workspace-files-v2")
  ) {
    return Response.json(
      { error: "Update the OvertChat Host Connector to preview images." },
      { status: 426 },
    );
  }
  try {
    const file = await hostConnectorBroker.request(
      owned.host.connectorId,
      {
        type: "read_workspace_file",
        target: daemonTarget(owned.host, owned.connection.shellMode),
        root: owned.workspace.path,
        path: filePath,
        ...(images ? { images: true } : {}),
      },
    );
    return Response.json(
      { file },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    noteConnectorError("reading a workspace file failed", error, { workspaceId: id });
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }
}
