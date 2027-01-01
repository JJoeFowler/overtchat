/** Keeps a connector's list of linked SSH machines up to date. */

import "server-only";
import { noteConnectorError } from "@/lib/agents/connector/note";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { listLinkedSshAliases } from "@/lib/db/hostConnectors";

/**
 * Tells a connector which SSH machines to keep a link open to: the ones whose
 * own connectors reach this server through it. Sent whenever it connects and
 * whenever the set changes; a connector that is away gets it on its return.
 *
 * The whole list is sent each time, also when it is empty, so the connector can
 * drop links to machines that aren't in it. A connector that doesn't know links
 * is not asked.
 *
 * A failure is noted in the log with the connector's id and goes no further.
 * The callers have already done their own work, and the list will be sent
 * again.
 *
 * @param connectorId - The connector that keeps the links.
 * @returns When the connector has answered or failed. It never rejects, also
 *   when the database fails.
 */
export async function syncMachineLinks(connectorId: string): Promise<void> {
  if (!hostConnectorBroker.supports(connectorId, "machine-links-v1")) return;
  // Callers don't wait, so nothing may get out of here, the database's errors
  // included.
  try {
    await hostConnectorBroker.request(connectorId, {
      type: "set_machine_links",
      sshAliases: listLinkedSshAliases(connectorId),
    });
  } catch (error) {
    noteConnectorError("telling a connector its machines failed", error, { connectorId });
  }
}
