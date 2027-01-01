/**
 * The live events of one coding-agent session, as a server-sent event stream.
 */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionErrorMessage,
  storedConnectionAccessError,
} from "@/lib/agents/access";
import { daemonSession } from "@/lib/agents/connector/descriptors";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import {
  type AgentRuntimeEnvelope,
  type AgentSessionSync,
} from "@overtchat/agent-bridge";
import {
  formatAgentRuntimeCursor,
  parseAgentRuntimeCursor,
} from "@/lib/agents/sessionReplica";
import { getOwnedAgentSession } from "@/lib/db/agentConnections";
import { isAgentProviderId } from "@overtchat/agent-bridge";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function encodeEvent(
  envelope: AgentRuntimeEnvelope,
  event: "runtime" | "legacy-runtime" = "runtime",
): Uint8Array {
  return new TextEncoder().encode(
    `id: ${envelope.epoch}:${envelope.sequence}\nevent: ${event}\ndata: ${JSON.stringify(envelope)}\n\n`,
  );
}

function encodeSync(sync: AgentSessionSync): Uint8Array {
  return new TextEncoder().encode(
    `id: ${formatAgentRuntimeCursor(sync.cursor)}\nevent: sync\ndata: ${JSON.stringify(sync)}\n\n`,
  );
}

function runtimeEventsFromSync(sync: AgentSessionSync): AgentRuntimeEnvelope[] {
  if (!sync.reset) return sync.events;
  return [
    {
      epoch: sync.cursor.epoch,
      sequence: sync.cursor.sequence,
      type: "snapshot",
      data: sync.snapshot,
    },
  ];
}

/**
 * Follows a session: everything that the agent does is sent to the client until
 * one side ends the connection.
 *
 * 1. Requires a signed-in administrator who owns the session (401, 403, 404).
 * 2. Starts to listen for the client's leaving before anything slow begins. A
 *    client that leaves while the subscription is being made gets it cancelled
 *    again, and 204.
 * 3. Reads where the client left off: the `Last-Event-ID` header, which a
 *    browser sends when it reconnects by itself, goes before `after` in the
 *    query.
 * 4. Subscribes at the broker. Events that arrive before the stream exists wait
 *    in `pending`, so none is lost and none overtakes the first
 *    synchronization.
 * 5. Opens the stream: first the synchronization, then what waited, then live
 *    events. A comment line every 15 seconds keeps proxies from closing a quiet
 *    connection.
 *
 * `sync=1` in the query says that the client understands `sync` events. For
 * others, a synchronization is translated into ordinary runtime events. If the
 * connector is too old for synchronizations (`session-sync-v1`), a client with
 * `sync=1` gets its events under the name `legacy-runtime` instead of
 * `runtime`. `state=1` asks for state events instead of whole snapshots.
 *
 * `closeStream` is the only way out, whether the client leaves, a write fails
 * or the connector goes away. It runs once: it stops the timer, drops the
 * listener and the subscription, and closes the stream.
 *
 * Only a failure before the stream begins can still be answered with a status.
 * It is noted in the log with the session's id and becomes a 400. Later ones
 * just end the stream, and the client connects again.
 *
 * @param req - The request; its headers, query and abort signal are used.
 * @param params - The session's id from the address.
 * @returns The event stream, or one of the answers above.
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
  const owned = await getOwnedAgentSession(id, session.user.id);
  if (!owned) return new Response("Not found", { status: 404 });

  const pending: Array<
    | { type: "runtime"; envelope: AgentRuntimeEnvelope }
    | { type: "sync"; sync: AgentSessionSync }
  > = [];
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  let closeStream = () => {};
  let authoritative = false;
  let aborted = req.signal.aborted;
  const handleAbort = () => {
    aborted = true;
    if (controller) closeStream();
    else closed = true;
  };
  req.signal.addEventListener("abort", handleAbort, { once: true });
  try {
    const supportsSessionSync =
      new URL(req.url).searchParams.get("sync") === "1";
    // A client that does not ask for state events is sent snapshots instead.
    const stateEvents = new URL(req.url).searchParams.get("state") === "1";
    const after =
      parseAgentRuntimeCursor(req.headers.get("last-event-id")) ??
      parseAgentRuntimeCursor(new URL(req.url).searchParams.get("after"));

    const encode = (
      item:
        | { type: "runtime"; envelope: AgentRuntimeEnvelope }
        | { type: "sync"; sync: AgentSessionSync },
    ): Uint8Array[] => {
      if (!supportsSessionSync) {
        return item.type === "runtime"
          ? [encodeEvent(item.envelope)]
          : runtimeEventsFromSync(item.sync).map((envelope) =>
              encodeEvent(envelope),
            );
      }
      if (item.type === "sync") return [encodeSync(item.sync)];
      return [
        encodeEvent(
          item.envelope,
          authoritative ? "runtime" : "legacy-runtime",
        ),
      ];
    };

    const enqueue = (
      item:
        | { type: "runtime"; envelope: AgentRuntimeEnvelope }
        | { type: "sync"; sync: AgentSessionSync },
    ) => {
      if (!controller) {
        pending.push(item);
        return;
      }
      try {
        for (const chunk of encode(item)) controller.enqueue(chunk);
      } catch {
        closeStream();
      }
    };

    const subscription = await hostConnectorBroker.subscribeSession(
      owned.host.connectorId,
      daemonSession(owned),
      after,
      (envelope) => {
        if (closed) return;
        enqueue({ type: "runtime", envelope });
      },
      (sync) => {
        if (closed) return;
        enqueue({ type: "sync", sync });
      },
      () => closeStream(),
      stateEvents,
    );
    if (aborted) {
      subscription.unsubscribe();
      req.signal.removeEventListener("abort", handleAbort);
      return new Response(null, { status: 204 });
    }
    authoritative = subscription.authoritative;

    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        controller = streamController;
        if (subscription.sync) {
          for (const chunk of encode({ type: "sync", sync: subscription.sync })) {
            streamController.enqueue(chunk);
          }
        }
        for (const item of pending.splice(0)) {
          for (const chunk of encode(item)) streamController.enqueue(chunk);
        }
        const keepAlive = setInterval(() => {
          if (closed) return;
          try {
            streamController.enqueue(
              new TextEncoder().encode(": keepalive\n\n"),
            );
          } catch {
            closeStream();
          }
        }, 15_000);
        closeStream = () => {
          if (closed) return;
          closed = true;
          clearInterval(keepAlive);
          req.signal.removeEventListener("abort", handleAbort);
          subscription.unsubscribe();
          try {
            streamController.close();
          } catch {
            // The browser may already have closed the stream.
          }
        };
      },
      cancel() {
        closeStream();
      },
    });
    return new Response(body, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    noteConnectorError("following a session failed", error, { sessionId: id });
    closed = true;
    req.signal.removeEventListener("abort", handleAbort);
    return Response.json(
      {
        error: connectionErrorMessage(
          error,
          isAgentProviderId(owned.connection.provider)
            ? owned.connection.provider
            : "pi",
        ),
      },
      { status: 400 },
    );
  }
}
