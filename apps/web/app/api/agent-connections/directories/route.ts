/**
 * Folders on a machine that has no saved connection yet, for the setup form.
 */

import { z } from "zod";
import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionAccessError,
  connectionErrorMessage,
} from "@/lib/agents/access";
import { agentDiscoveryTargetSchema, isAbsoluteAgentPath } from "@overtchat/agent-bridge";
import type { ConnectorShellMode } from "@overtchat/agent-bridge";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { getAvailableHostConnector } from "@/lib/db/hostConnectors";

/** Seconds this route may run; two shell modes may be tried in that time. */
export const maxDuration = 30;

/**
 * The machine to look at, and an absolute path or nothing for the connector's
 * own starting folder.
 */
const requestSchema = z.object({
  target: agentDiscoveryTargetSchema,
  path: z
    .string()
    .trim()
    .max(4_096)
    .refine((value) => !value || isAbsoluteAgentPath(value), {
      message: "Enter an absolute directory path.",
    })
    .optional(),
});

/**
 * Lists the folders on a machine that is being set up.
 *
 * It is a POST because the machine comes in the body: there is no saved
 * connection whose id could stand for it. The caller must be signed in (401),
 * be an administrator (403) and have access to the Host Connector (404).
 *
 * No shell mode is known yet, so the interactive shell is tried first and the
 * login shell after it. The first answer wins. When both fail, the error of the
 * interactive shell is the one that is reported, and one note is written, not
 * one for each attempt. The note has no path and no host of its own.
 *
 * @param request - The request with `{ target, path? }` as JSON.
 * @returns 200 with `{ directory }`; 400 for an invalid body or when neither
 *   shell could list the folder; or one of the refusals above.
 */
export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const accessError = connectionAccessError(session.user.role);
  if (accessError) {
    return Response.json({ error: accessError }, { status: 403 });
  }

  const parsed = requestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid host." },
      { status: 400 },
    );
  }
  const { target, path } = parsed.data;
  if (!getAvailableHostConnector(target.connectorId, session.user.id)) {
    return new Response("Host Connector not found", { status: 404 });
  }

  try {
    let firstError: unknown;
    for (const shellMode of [
      "interactive",
      "login",
    ] satisfies ConnectorShellMode[]) {
      try {
        const directory = await hostConnectorBroker.request(
          target.connectorId,
          {
            type: "list_directories",
            target:
              target.transport === "local"
                ? { transport: "local", shellMode }
                : { transport: "ssh", alias: target.sshAlias, shellMode },
            ...(path ? { path } : {}),
          },
        );
        return Response.json({ directory });
      } catch (error) {
        firstError ??= error;
      }
    }
    throw firstError ?? new Error("The directory could not be opened.");
  } catch (error) {
    noteConnectorError("listing a folder failed", error);
    return Response.json(
      { error: connectionErrorMessage(error) },
      { status: 400 },
    );
  }
}
