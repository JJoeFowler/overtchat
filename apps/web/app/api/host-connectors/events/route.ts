/**
 * Takes in what Host Connectors report: answers to requests, and events of
 * their agents.
 */

import {
  HOST_CONNECTOR_EVENT_BATCH_LIMIT,
  HOST_CONNECTOR_EVENT_BATCH_BYTES,
  HOST_CONNECTOR_PROTOCOL_VERSION,
  isHostConnectorEvent,
  isHostConnectorProtocolVersion,
  isHostConnectorEventFragment,
  type HostConnectorEventBatch,
} from "@overtchat/agent-bridge";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { noteConnectorError } from "@/lib/agents/connector/note";
import { authenticateHostConnector } from "@/lib/agents/connector/auth";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { touchHostConnector } from "@/lib/db/hostConnectors";
import { connectorEventFragments } from "@/lib/agents/connector/eventFragments";

/**
 * Accepts one batch of events from a connector and confirms it.
 *
 * 1. The connector shows its own credential (401). A different protocol version
 *    is refused as 409 with the instruction to update.
 * 2. An announced size over the limit is refused (413) before the body is read.
 * 3. The body must have the right form (400): either events, or one piece of an
 *    event that was too large for a single request. A body that isn't JSON or
 *    breaks off is also noted.
 * 4. The broker takes the events in, a piece only once it is complete. Then the
 *    connector's last contact and its version are saved.
 *
 * The answer says up to which event all has been taken in, so that the
 * connector can forget those and send the rest again.
 *
 * A failure while taking them in is noted in the log with the connector's id
 * and the number of events, but not with their content, and answered as 400.
 * The last contact isn't saved then.
 *
 * @param request - The connector's request.
 * @returns 200 with the confirmation, or one of the errors above.
 */
export async function POST(request: Request) {
  const connector = authenticateHostConnector(request);
  if (!connector) return new Response("Unauthorized", { status: 401 });
  const protocol = Number(
    request.headers.get("x-overtchat-connector-protocol"),
  );
  if (!isHostConnectorProtocolVersion(protocol)) {
    return Response.json(
      {
        error:
          "The OvertChat app and Host Connector use incompatible protocols. Run `overtchat update` on the OvertChat host.",
        code: "unsupported_connector_protocol",
        supportedProtocolVersions: [HOST_CONNECTOR_PROTOCOL_VERSION],
      },
      { status: 409 },
    );
  }
  const length = request.headers.get("content-length");
  if (length !== null && Number(length) > HOST_CONNECTOR_EVENT_BATCH_BYTES)
    return Response.json(
      { error: "Connector request exceeds the byte budget." },
      { status: 413 },
    );
  const batch = (await request
    .json()
    .catch((error) => {
      // The error of a broken text repeats a part of it.
      noteErrorKind("agents", "could not read what a connector sent", error, { connectorId: connector.id });
      return null;
    })) as HostConnectorEventBatch | null;
  if (
    !batch ||
    !isHostConnectorProtocolVersion(batch.protocolVersion) ||
    typeof batch.connectorEpoch !== "string" ||
    batch.connectorEpoch.length === 0 ||
    !Array.isArray(batch.events) ||
    (batch.fragment !== undefined
      ? batch.events.length !== 0 ||
        !isHostConnectorEventFragment(batch.fragment)
      : batch.events.length === 0) ||
    batch.events.length > HOST_CONNECTOR_EVENT_BATCH_LIMIT ||
    !batch.events.every(isHostConnectorEvent)
  ) {
    return Response.json({ error: "Invalid connector event batch." }, { status: 400 });
  }
  try {
    const ack = batch.fragment
      ? await connectorEventFragments.accept(
          connector.id,
          batch.connectorEpoch,
          batch.fragment,
          (event) =>
            hostConnectorBroker.acceptBatch(
              connector.id,
              batch.connectorEpoch,
              [event],
            ),
        )
      : await hostConnectorBroker.acceptBatch(
          connector.id,
          batch.connectorEpoch,
          batch.events,
        );
    const connectorBuildVersion = request.headers
      .get("x-overtchat-connector-build-version")
      ?.trim();
    touchHostConnector(
      connector.id,
      connectorBuildVersion || undefined,
    );
    return Response.json(ack);
  } catch (error) {
    noteConnectorError("taking in a connector's events failed", error, {
      connectorId: connector.id, events: batch.events.length,
    });
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Invalid connector event batch.",
      },
      { status: 400 },
    );
  }
}
