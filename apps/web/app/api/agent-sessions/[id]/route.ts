/**
 * One coding-agent session: GET opens it or reads older messages, POST sends it
 * a command.
 */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionErrorMessage,
  storedConnectionAccessError,
} from "@/lib/agents/access";
import {
  agentSessionCommandSchema,
  isAgentProviderNotice,
  isAgentSessionHeldElsewhereMessage,
  isAgentSessionSync,
  isAgentHistoryPage,
  type AgentRuntimeSnapshot,
  type AgentSessionSync,
} from "@overtchat/agent-bridge";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { parseAgentRuntimeCursor } from "@/lib/agents/sessionReplica";
import {
  daemonSession,
  daemonWorkspace,
  parseProviderSessionMetadata,
} from "@/lib/agents/connector/descriptors";
import {
  getOwnedAgentSession,
  renameAgentSession,
  replaceAgentSessionProviderSession,
  type OwnedAgentSession,
  updateAgentSessionMetadata,
  upsertAgentSession,
} from "@/lib/db/agentConnections";
import { isAgentProviderId } from "@overtchat/agent-bridge";

/**
 * Seconds this route may run. Starting an agent and running a command can both
 * take minutes.
 */
export const maxDuration = 300;

async function authorize(
  req: Request,
  id: string,
): Promise<
  { error: Response } | { owned: OwnedAgentSession }
> {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return { error: new Response("Unauthorized", { status: 401 }) } as const;
  }
  const accessError = storedConnectionAccessError(session.user.role);
  if (accessError) {
    return {
      error: Response.json({ error: accessError }, { status: 403 }),
    } as const;
  }
  const owned = await getOwnedAgentSession(id, session.user.id);
  if (!owned) {
    return { error: new Response("Not found", { status: 404 }) } as const;
  }
  return { owned };
}

/**
 * Opens a session, or reads a page of its older messages when the query has
 * `before`.
 *
 * `authorize` comes first and answers 401, 403 or 404.
 *
 * With `before`, a cursor of 1 to 2,048 characters (else 400), the connector is
 * asked for the page that ends there. The page must belong to this session and
 * to this cursor, or it counts as a failure: a client that joined a wrong page
 * to its history would show a mixed conversation.
 *
 * Without it, the connector opens the session. `after` is the last position the
 * client knows; a connector that can will then send only what is newer, as
 * `sync`. An older connector sends a whole `snapshot` instead. `state=1` says
 * that the client understands state events. Whatever comes back is checked for
 * its form and for the session's id, and an answer with neither part is an
 * error.
 *
 * Failures are noted in the log with the session's id. They are answered as
 * 400, except when another process of the agent holds the session: that is a
 * 423, which clients don't retry.
 *
 * @param req - The request; only its headers and query are read.
 * @param params - The session's id from the address.
 * @returns 200 with a history page, `{ sync }` or `{ snapshot }`, or one of the
 *   errors above.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const authorized = await authorize(req, id);
  if ("error" in authorized) return authorized.error;
  try {
    const before = new URL(req.url).searchParams.get("before");
    if (before !== null) {
      if (!before || before.length > 2048)
        return Response.json(
          { error: "Invalid history cursor." },
          { status: 400 },
        );
      const page = await hostConnectorBroker.request(
        authorized.owned.host.connectorId,
        {
          type: "session_history",
          session: daemonSession(authorized.owned),
          before,
        },
      );
      if (
        !isAgentHistoryPage(page) ||
        page.sessionId !== id ||
        page.anchor !== before
      )
        throw new Error("The Host Connector returned an invalid history page.");
      return Response.json(page);
    }
    const after = parseAgentRuntimeCursor(
      new URL(req.url).searchParams.get("after"),
    );
    const result = await hostConnectorBroker.request<{
      snapshot?: AgentRuntimeSnapshot;
      sync?: unknown;
    }>(authorized.owned.host.connectorId, {
      type: "open_session",
      session: daemonSession(authorized.owned),
      ...(after ? { after } : {}),
      ...(new URL(req.url).searchParams.get("state") === "1"
        ? { stateEvents: true }
        : {}),
    });
    if (result.snapshot && result.snapshot.sessionId !== id) {
      throw new Error("The Host Connector opened a different session.");
    }
    let sync: AgentSessionSync | undefined;
    if (result.sync !== undefined) {
      if (!isAgentSessionSync(result.sync)) {
        throw new Error("The Host Connector returned an invalid session sync.");
      }
      if (
        (result.sync.reset && result.sync.snapshot.sessionId !== id) ||
        (!result.sync.reset &&
          result.sync.events.some(
            (event) =>
              event.type === "snapshot" && event.data.sessionId !== id,
          ))
      ) {
        throw new Error("The Host Connector synchronized a different session.");
      }
      sync = result.sync;
    }
    if (!sync && !result.snapshot)
      throw new Error("The Host Connector omitted its session sync.");
    return Response.json(sync ? { sync } : { snapshot: result.snapshot });
  } catch (error) {
    noteConnectorError("opening a session failed", error, { sessionId: id });
    const message = connectionErrorMessage(
      error,
      isAgentProviderId(authorized.owned.connection.provider)
        ? authorized.owned.connection.provider
        : "pi",
    );
    // Another provider process owns the session: retrying only starts more
    // stray copies, so answer Locked, which the open query does not retry.
    return Response.json(
      { error: message },
      { status: isAgentSessionHeldElsewhereMessage(message) ? 423 : 400 },
    );
  }
}

/**
 * Sends one command to a session and saves what it changed.
 *
 * After `authorize` (401, 403, 404) and the check of the body (400), it depends
 * on the command:
 *
 * - `new_session` starts another session in the same workspace with this one's
 *   launch settings, and saves it under an id that was made up here.
 * - `fork_message` returns the connector's result as it is.
 * - A command after which the agent goes on in another session of its own
 *   (`sessionChange`) either replaces the agent's session behind this one or
 *   adds a new row. When it replaces it, the broker learns of it before the
 *   database does, so that a connection that is following the session asks for
 *   the right one if it has to reconnect.
 * - `prompt`, `implement_plan` and `steer_queued_message` move the session's
 *   time of last use. The first prompt of a session is also saved as its first
 *   message, with the name of an image standing in when there is no text.
 * - `set_session_name` saves the name.
 *
 * `commandId` is the client's own message id when it sent one, so a command
 * that is sent twice can be recognized as one.
 *
 * A failure is noted in the log with the session's id and the command's type.
 * The command's content stays out, because it is what the person wrote. The
 * answer is a 400 with a plain message.
 *
 * @param req - The request with the command as JSON.
 * @param params - The session's id from the address.
 * @returns 200 with `accepted: true` and what the client needs next, such as
 *   the id of the session to show, a draft, the queued messages, a notice or
 *   the usage; or one of the errors above.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const authorized = await authorize(req, id);
  if ("error" in authorized) return authorized.error;
  const parsed = agentSessionCommandSchema.safeParse(
    await req.json().catch(() => null),
  );
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid command." },
      { status: 400 },
    );
  }

  try {
    const command = parsed.data;
    if (command.type === "new_session") {
      const launchConfig = daemonSession(authorized.owned).launchConfig;
      const sessionId = crypto.randomUUID();
      const created = await hostConnectorBroker.request<{
        session: unknown;
        launchConfig: unknown;
        snapshot: unknown;
      }>(authorized.owned.host.connectorId, {
        type: "create_session",
        sessionId,
        workspace: daemonWorkspace(authorized.owned),
        launchConfig,
      });
      const row = await upsertAgentSession(
        authorized.owned.workspace.id,
        parseProviderSessionMetadata(created.session),
        sessionId,
        launchConfig,
      );
      return Response.json({
        accepted: true,
        sessionId: row.id,
      });
    }
    const clientMessageId =
      "clientMessageId" in command ? command.clientMessageId : undefined;
    const result = await hostConnectorBroker.request<{
      commandResult?: unknown;
      snapshot?: { queuedMessages?: unknown[] };
      sessionChange?: {
        session: unknown;
        draft?: string;
        replacesCurrentSession?: boolean;
      };
    }>(authorized.owned.host.connectorId, {
      type: "session_command",
      commandId: clientMessageId ?? crypto.randomUUID(),
      ...(clientMessageId ? { clientMessageId } : {}),
      session: daemonSession(authorized.owned),
      command,
    });
    if (command.type === "fork_message") {
      return Response.json(result.commandResult);
    }
    if (result.sessionChange) {
      const providerSession = parseProviderSessionMetadata(
        result.sessionChange.session,
      );
      if (result.sessionChange.replacesCurrentSession) {
        hostConnectorBroker.replaceSessionProviderSession(
          authorized.owned.host.connectorId,
          id,
          providerSession,
        );
        await replaceAgentSessionProviderSession(id, providerSession);
        return Response.json({
          accepted: true,
          sessionId: id,
          ...(result.sessionChange.draft !== undefined
            ? { draft: result.sessionChange.draft }
            : {}),
        });
      }
      const row = await upsertAgentSession(
        authorized.owned.workspace.id,
        providerSession,
      );
      return Response.json({
        accepted: true,
        sessionId: row.id,
        ...(result.sessionChange.draft !== undefined
          ? { draft: result.sessionChange.draft }
          : {}),
      });
    }
    if (
      command.type === "prompt" ||
      command.type === "implement_plan" ||
      command.type === "steer_queued_message"
    ) {
      await updateAgentSessionMetadata(id, {
        ...(
          command.type === "prompt" &&
          !authorized.owned.agentSession.firstMessage
          ? {
              firstMessage:
                command.message ||
                command.images?.[0]?.filename ||
                "Image attachment",
            }
          : {}),
        providerModifiedAt: new Date(),
      });
    } else if (command.type === "set_session_name") {
      await renameAgentSession(id, command.name);
    }
    return Response.json({
      accepted: true,
      queuedMessages: result.snapshot?.queuedMessages,
      ...(isAgentProviderNotice(result.commandResult)
        ? { notice: result.commandResult }
        : {}),
      ...(command.type === "show_usage"
        ? { usage: result.commandResult }
        : {}),
    });
  } catch (error) {
    noteConnectorError("a session command failed", error, { sessionId: id, command: parsed.data.type });
    return Response.json(
      {
        error: connectionErrorMessage(
          error,
          isAgentProviderId(authorized.owned.connection.provider)
            ? authorized.owned.connection.provider
            : "pi",
        ),
      },
      { status: 400 },
    );
  }
}
