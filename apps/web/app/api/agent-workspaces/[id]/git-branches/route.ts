/** The Git branches of a workspace: GET lists them, POST switches to one. */

import {
  isAgentWorkspaceGitBranches,
  isAgentWorkspaceGitSwitchResult,
  isAgentWorkspaceGitSwitchTarget,
} from "@overtchat/agent-bridge";
import { noteConnectorError } from "@/lib/agents/connector/note";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { daemonTarget } from "@/lib/agents/connector/descriptors";
import {
  authorizedGitWorkspace,
  gitErrorResponse,
  type WorkspaceRouteContext,
} from "@/lib/agents/connector/workspaceGitRoute";

// A checkout of a large repository may take up to the connector's two minutes.
export const maxDuration = 150;

function authorizedWorkspace(req: Request, context: WorkspaceRouteContext) {
  return authorizedGitWorkspace(
    req,
    context,
    "workspace-git-branch-v1",
    "Update the OvertChat Host Connector to switch branches.",
  );
}

/**
 * Lists the branches of the workspace's repository.
 *
 * `authorizedWorkspace` answers first when somebody isn't signed in (401),
 * isn't an administrator (403), doesn't own the workspace (404) or has a
 * connector that is too old (426). The connector's answer is checked for its
 * form before it is passed on.
 *
 * A failure is noted in the log with the workspace's id. Git's own words, which
 * can name branches, are kept there only if the administrator chose full error
 * messages, but the person always gets them, as a 400. The answer isn't cached,
 * since an agent can create a branch at any moment.
 *
 * @param req - The request; only its headers are read.
 * @param context - Holds the workspace's id from the address.
 * @returns 200 with `{ branches }`, or one of the errors above.
 */
export async function GET(req: Request, context: WorkspaceRouteContext): Promise<Response> {
  const { owned, response } = await authorizedWorkspace(req, context);
  if (!owned) return response;
  try {
    const branches = await hostConnectorBroker.request(owned.host.connectorId, {
      type: "list_git_branches",
      target: daemonTarget(owned.host, owned.connection.shellMode),
      path: owned.workspace.path,
    });
    if (!isAgentWorkspaceGitBranches(branches)) {
      throw new Error("The Host Connector returned invalid Git branches.");
    }
    return Response.json({ branches }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    noteConnectorError("listing the branches failed", error, { workspaceId: owned.workspace.id });
    return gitErrorResponse(error);
  }
}

/**
 * Switches the workspace's folder to another branch.
 *
 * The checks are those of GET. The body needs a valid `branch`; `stash: true`
 * asks for uncommitted changes to be put aside first. Anything but a boolean
 * there is refused (400) and not read as "no", because the difference decides
 * what happens to somebody's changes.
 *
 * Whether the switch is possible is Git's decision. Its refusal, for example
 * because changes would be lost, is answered as 400 in Git's own words, which
 * the person needs in order to act. The log gets a note with the workspace's
 * id, but without those words unless the administrator chose full error
 * messages.
 *
 * @param req - The request with `{ branch, stash? }` as JSON.
 * @param context - Holds the workspace's id from the address.
 * @returns 200 with `{ result }`, or one of the errors above.
 */
export async function POST(req: Request, context: WorkspaceRouteContext): Promise<Response> {
  const { owned, response } = await authorizedWorkspace(req, context);
  if (!owned) return response;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (
    !body ||
    !isAgentWorkspaceGitSwitchTarget(body.branch) ||
    (body.stash !== undefined && typeof body.stash !== "boolean")
  ) {
    return Response.json({ error: "Choose a valid branch." }, { status: 400 });
  }
  try {
    const result = await hostConnectorBroker.request(owned.host.connectorId, {
      type: "switch_git_branch",
      target: daemonTarget(owned.host, owned.connection.shellMode),
      path: owned.workspace.path,
      branch: body.branch,
      stash: body.stash === true,
    });
    if (!isAgentWorkspaceGitSwitchResult(result)) {
      throw new Error("The Host Connector returned an invalid branch switch result.");
    }
    return Response.json({ result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    noteConnectorError("switching the branch failed", error, { workspaceId: owned.workspace.id });
    return gitErrorResponse(error);
  }
}
