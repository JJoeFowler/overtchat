/** Starts a new coding-agent session in a workspace. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionErrorMessage,
  storedConnectionAccessError,
} from "@/lib/agents/access";
import { createAgentWorkspaceProviderSession } from "@/lib/agents/connector/providerSnapshots";
import { getOwnedAgentWorkspace } from "@/lib/db/agentConnections";
import {
  agentSessionLaunchConfigSchema,
  isAgentProviderId,
} from "@overtchat/agent-bridge";

/** Seconds this route may run; the agent is started in that time. */
export const maxDuration = 150;

/**
 * Starts a session in the workspace's folder, with the agent and the settings
 * that the body names.
 *
 * It requires a signed-in administrator who owns the workspace (401, 403, 404).
 * `provider` picks the agent; a missing or unknown one falls back to the agent
 * the workspace was added with. The settings are read from `launchConfig`, or
 * from the body itself when that is missing. A body that isn't JSON counts as an
 * empty one, so a session can be started with no settings at all.
 *
 * `errorProvider` holds the agent that messages should name. It starts with the
 * workspace's agent and becomes the chosen one as soon as that is known, so
 * that a failure in between still names a sensible one.
 *
 * A failure is noted in the log with the workspace's id and that agent, and
 * answered as 400.
 *
 * @param req - The request with `{ provider?, launchConfig? }` as JSON.
 * @param params - The workspace's id from the address.
 * @returns 201 with `{ session }`: its id, its settings and its first snapshot;
 *   or one of the errors above.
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
  const owned = await getOwnedAgentWorkspace(id, session.user.id);
  if (!owned) return new Response("Not found", { status: 404 });
  let errorProvider = isAgentProviderId(owned.connection.provider)
    ? owned.connection.provider
    : "pi";

  try {
    const body = (await req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const requestedProvider = body.provider;
    const provider =
      typeof requestedProvider === "string" && isAgentProviderId(requestedProvider)
      ? requestedProvider
      : isAgentProviderId(owned.connection.provider)
        ? owned.connection.provider
        : null;
    if (!provider) throw new Error("This coding-agent provider is not supported.");
    errorProvider = provider;
    const launchConfig = agentSessionLaunchConfigSchema.parse(
      body.launchConfig ?? body,
    );
    const created = await createAgentWorkspaceProviderSession({
      userId: session.user.id,
      anchorWorkspaceId: id,
      provider,
      launchConfig,
    });
    return Response.json(
      {
        session: {
          id: created.session.id,
          launchConfig: created.launchConfig,
          snapshot: created.snapshot,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    noteConnectorError("starting a session failed", error, { workspaceId: id, provider: errorProvider });
    return Response.json(
      {
        error: connectionErrorMessage(error, errorProvider),
      },
      { status: 400 },
    );
  }
}
