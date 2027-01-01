/** Finds the coding agents that are installed on a machine. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionAccessError,
  connectionErrorMessage,
} from "@/lib/agents/access";
import {
  agentDiscoveryTargetSchema,
  agentProviderSnapshotSchema,
} from "@overtchat/agent-bridge";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { getAvailableHostConnector } from "@/lib/db/hostConnectors";

/** Seconds this route may run. */
export const maxDuration = 30;

/**
 * Asks a machine which coding agents it has, before anything is saved.
 *
 * The caller must be a signed-in administrator (401, 403) with access to the
 * Host Connector (404), and the body must name the machine (400). The connector
 * is asked to look again unless the address says `refresh=0`, which accepts
 * what it found earlier.
 *
 * The answer is checked against the schema, because a connector of another
 * version may send something else; a mismatch counts as a failure. It is
 * returned twice: `snapshot` has every provider with its status, and
 * `installations` only the ones that are ready.
 *
 * A failure is noted in the log and answered as 400 with a plain message.
 *
 * @param request - The request with the machine as JSON.
 * @returns 200 with `{ snapshot, installations }`, or one of the errors above.
 */
export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const accessError = connectionAccessError(session.user.role);
  if (accessError) {
    return Response.json({ error: accessError }, { status: 403 });
  }

  const parsed = agentDiscoveryTargetSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid host." },
      { status: 400 },
    );
  }
  if (!getAvailableHostConnector(parsed.data.connectorId, session.user.id)) {
    return new Response("Host Connector not found", { status: 404 });
  }

  try {
    const refresh = new URL(request.url).searchParams.get("refresh") !== "0";
    const snapshot = agentProviderSnapshotSchema.parse(
      await hostConnectorBroker.request(parsed.data.connectorId, {
        type: "provider_snapshot",
        target: parsed.data,
        refresh,
      }),
    );
    return Response.json({
      snapshot,
      installations: snapshot.providers.flatMap((entry) =>
        entry.status === "ready"
          ? [
              {
                provider: entry.provider,
                executable: entry.executable,
                version: entry.version,
                shellMode: entry.shellMode,
              },
            ]
          : [],
      ),
    });
  } catch (error) {
    noteConnectorError("looking for agents on a machine failed", error);
    return Response.json(
      { error: connectionErrorMessage(error) },
      { status: 400 },
    );
  }
}
