/**
 * A workspace that is a Git worktree made by OvertChat: GET says what removing
 * it would lose, DELETE removes it.
 */

import { isAgentWorkspaceGitWorktreeInspection } from "@overtchat/agent-bridge";
import { noteConnectorError } from "@/lib/agents/connector/note";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { daemonTarget } from "@/lib/agents/connector/descriptors";
import {
  authorizedGitWorkspace,
  gitErrorResponse,
  type WorkspaceRouteContext,
} from "@/lib/agents/connector/workspaceGitRoute";
import {
  deleteAgentWorkspace,
  listOwnedAgentWorkspaceFolderRows,
} from "@/lib/db/agentConnections";

// Deleting a large worktree may take up to the connector's two minutes.
export const maxDuration = 150;

async function authorizedWorktree(req: Request, context: WorkspaceRouteContext) {
  const authorized = await authorizedGitWorkspace(
    req,
    context,
    "workspace-git-worktree-v1",
    "Update the OvertChat Host Connector to remove worktrees.",
  );
  if (authorized.owned && authorized.owned.workspace.worktreeParentPath === null) {
    return {
      response: Response.json(
        { error: "This workspace is not a worktree created by OvertChat." },
        { status: 400 },
      ),
    };
  }
  return authorized;
}

/**
 * Reports what removing the worktree would discard, so that the person can be
 * asked before it happens.
 *
 * `authorizedWorktree` answers first when somebody isn't signed in (401), isn't
 * an administrator (403), doesn't own the workspace (404), has a connector that
 * is too old (426), or when the workspace isn't a worktree that OvertChat made
 * (400).
 *
 * A failure, also an answer of the wrong form, is noted in the log with the
 * workspace's id and answered as 400 in Git's own words. A report that is
 * guessed or empty would be dangerous here.
 *
 * @param req - The request; only its headers are read.
 * @param context - Holds the workspace's id from the address.
 * @returns 200 with `{ inspection }`, or one of the errors above.
 */
export async function GET(req: Request, context: WorkspaceRouteContext): Promise<Response> {
  const { owned, response } = await authorizedWorktree(req, context);
  if (!owned) return response;
  try {
    const inspection = await hostConnectorBroker.request(owned.host.connectorId, {
      type: "inspect_git_worktree",
      target: daemonTarget(owned.host, owned.connection.shellMode),
      path: owned.workspace.path,
    });
    if (!isAgentWorkspaceGitWorktreeInspection(inspection)) {
      throw new Error("The Host Connector returned an invalid worktree inspection.");
    }
    return Response.json({ inspection }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    noteConnectorError("inspecting a worktree failed", error, { workspaceId: owned.workspace.id });
    return gitErrorResponse(error);
  }
}

/**
 * Stops the folder's agents, deletes the worktree from the host, and removes
 * the folder's workspaces. The worktree's branch is kept.
 *
 * The order matters. Agents are stopped first, so that they don't write into a
 * folder that is being deleted. A stop that fails is only noted, because the
 * agent may not be running at all. Then the folder is deleted, and only if that
 * worked do the workspaces go: if they went first, a failure would leave a
 * folder on the machine that OvertChat no longer shows. One folder can have a
 * workspace for each agent, so all of them are stopped and removed.
 *
 * A failed deletion is noted in the log with the workspace's id and answered as
 * 400 in Git's own words. Its agents have been stopped by then.
 *
 * The checks are those of GET.
 *
 * @param req - The request; only its headers are read.
 * @param context - Holds the workspace's id from the address.
 * @returns 204 when everything is gone, or one of the errors above.
 */
export async function DELETE(req: Request, context: WorkspaceRouteContext): Promise<Response> {
  const { userId, owned, response } = await authorizedWorktree(req, context);
  if (!owned) return response;
  const rows = await listOwnedAgentWorkspaceFolderRows(owned, userId);
  for (const { workspace } of rows) {
    await hostConnectorBroker
      .request(owned.host.connectorId, { type: "stop_workspace", workspaceId: workspace.id })
      .catch((error) =>
        noteConnectorError("stopping a workspace failed", error, { workspaceId: workspace.id }));
  }
  try {
    await hostConnectorBroker.request(owned.host.connectorId, {
      type: "remove_git_worktree",
      target: daemonTarget(owned.host, owned.connection.shellMode),
      path: owned.workspace.path,
    });
  } catch (error) {
    noteConnectorError("removing a worktree failed", error, { workspaceId: owned.workspace.id });
    return gitErrorResponse(error);
  }
  for (const { workspace } of rows) {
    await deleteAgentWorkspace(workspace.id, userId);
  }
  return new Response(null, { status: 204 });
}
