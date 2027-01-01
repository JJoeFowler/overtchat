/**
 * Makes a Git worktree, a second folder of the same repository on a branch of
 * its own.
 */

import {
  isAgentProviderId,
  isAgentWorkspaceGitBaseRef,
  isAgentWorkspaceGitRefName,
  isAgentWorkspaceGitWorktree,
  type AgentDiscoveryTarget,
} from "@overtchat/agent-bridge";
import { noteConnectorError } from "@/lib/agents/connector/note";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { daemonTarget } from "@/lib/agents/connector/descriptors";
import { provisionAgentWorkspace } from "@/lib/agents/connector/providerSnapshots";
import {
  authorizedGitWorkspace,
  gitErrorResponse,
  type WorkspaceRouteContext,
} from "@/lib/agents/connector/workspaceGitRoute";
import { findOwnedAgentWorkspaceForTargetProvider } from "@/lib/db/agentConnections";

// Checking out a large repository may take up to the connector's two minutes.
export const maxDuration = 150;

/**
 * Creates a Git worktree from this workspace and adds it as a workspace of its
 * own.
 *
 * 1. `authorizedGitWorkspace` answers when somebody isn't signed in (401),
 *    isn't an administrator (403), doesn't own the workspace (404) or has a
 *    connector that is too old (426). The body needs a valid `base` to start
 *    from and a valid name for the new `branch`; both are checked here, before
 *    anything reaches the machine (400). An agent that this server doesn't know
 *    is refused the same way.
 * 2. The connector creates the worktree. A failure is noted and answered as 400
 *    in Git's own words.
 * 3. The new folder becomes a workspace for the same agent. The installation
 *    that the current workspace uses is passed along, so it also works when the
 *    machine doesn't report the agent as ready. A worktree made from a worktree
 *    gets the original workspace as its parent, so that all of them stay
 *    together.
 * 4. If step 3 fails, the worktree is removed again, because nobody could see
 *    it or delete it in OvertChat. If that fails as well, a second note says
 *    that a folder was left behind. The person gets the first reason, which is
 *    the one that matters. If the connector's answer in step 2 has the wrong
 *    form, nothing is removed, and the folder stays.
 *
 * Notes hold the current workspace's id, and no branch or folder names of their
 * own. An error's message, which can contain such names, is added only if it is
 * known to be harmless or the administrator chose full error messages.
 *
 * @param req - The request with `{ base, branch }` as JSON.
 * @param context - Holds the workspace's id from the address.
 * @returns 201 with `{ worktree, workspaceId }`, or one of the errors above.
 */
export async function POST(req: Request, context: WorkspaceRouteContext): Promise<Response> {
  const { userId, owned, response } = await authorizedGitWorkspace(
    req,
    context,
    "workspace-git-worktree-v1",
    "Update the OvertChat Host Connector to create worktrees.",
  );
  if (!owned) return response;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || !isAgentWorkspaceGitBaseRef(body.base) || !isAgentWorkspaceGitRefName(body.branch)) {
    return Response.json({ error: "Choose a base branch and a new branch name." }, { status: 400 });
  }
  const provider = owned.connection.provider;
  if (!isAgentProviderId(provider)) {
    return Response.json({ error: "Unsupported coding agent." }, { status: 400 });
  }
  const daemon = daemonTarget(owned.host, owned.connection.shellMode);
  let worktree;
  try {
    worktree = await hostConnectorBroker.request(owned.host.connectorId, {
      type: "create_git_worktree",
      target: daemon,
      path: owned.workspace.path,
      base: body.base,
      branch: body.branch,
    });
    if (!isAgentWorkspaceGitWorktree(worktree)) {
      throw new Error("The Host Connector returned an invalid worktree.");
    }
  } catch (error) {
    noteConnectorError("creating a worktree failed", error, { workspaceId: owned.workspace.id });
    return gitErrorResponse(error);
  }

  const target: AgentDiscoveryTarget =
    owned.host.transport === "local"
      ? { connectorId: owned.host.connectorId, transport: "local" }
      : {
          connectorId: owned.host.connectorId,
          transport: "ssh",
          sshAlias: owned.host.sshAlias!,
        };
  try {
    const result = await provisionAgentWorkspace({
      userId,
      target,
      path: worktree.path,
      name: worktree.name,
      // Worktrees of a worktree belong to the same repository workspace.
      worktreeParentPath: owned.workspace.worktreeParentPath ?? owned.workspace.path,
      installations: [
        {
          provider,
          executable: owned.connection.executable,
          version: owned.connection.detectedVersion ?? "configured",
          shellMode: owned.connection.shellMode,
        },
      ],
    });
    const created = await findOwnedAgentWorkspaceForTargetProvider({
      userId,
      target,
      provider,
      path: worktree.path,
    });
    if (!created) {
      throw new Error(result.failures[0]?.message ?? "The worktree could not be added.");
    }
    return Response.json(
      { worktree, workspaceId: created.workspace.id },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    noteConnectorError("adding the workspace of a new worktree failed", error, {
      workspaceId: owned.workspace.id,
    });
    await hostConnectorBroker
      .request(owned.host.connectorId, {
        type: "remove_git_worktree",
        target: daemon,
        path: worktree.path,
      })
      // Not the failure that the person hears about, but the only trace of a
      // folder that nobody will find in OvertChat.
      .catch((error) =>
        noteConnectorError("removing an unused worktree failed", error, { workspaceId: owned.workspace.id }));
    return gitErrorResponse(error);
  }
}
