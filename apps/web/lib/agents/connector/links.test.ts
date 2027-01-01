import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  supports: vi.fn(),
  request: vi.fn(),
  listLinkedSshAliases: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/agents/connector/broker", () => ({
  hostConnectorBroker: { supports: mocks.supports, request: mocks.request },
}));
vi.mock("@/lib/db/hostConnectors", () => ({
  listLinkedSshAliases: mocks.listLinkedSshAliases,
}));

import { syncMachineLinks } from "./links";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";

const notes = collectNotes();

describe("syncMachineLinks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.supports.mockReturnValue(true);
    mocks.request.mockResolvedValue({});
    mocks.listLinkedSshAliases.mockReturnValue(["laptop", "desktop"]);
  });

  it("tells a connector every machine that reaches the server through it", async () => {
    await syncMachineLinks("hub");

    expect(mocks.listLinkedSshAliases).toHaveBeenCalledWith("hub");
    expect(mocks.request).toHaveBeenCalledWith("hub", {
      type: "set_machine_links",
      sshAliases: ["laptop", "desktop"],
    });
  });

  it("sends an empty list, so links to removed machines are dropped", async () => {
    mocks.listLinkedSshAliases.mockReturnValue([]);

    await syncMachineLinks("hub");

    expect(mocks.request).toHaveBeenCalledWith("hub", {
      type: "set_machine_links",
      sshAliases: [],
    });
  });

  it("asks nothing of a connector that keeps no links", async () => {
    mocks.supports.mockReturnValue(false);

    await syncMachineLinks("old");

    expect(mocks.supports).toHaveBeenCalledWith("old", "machine-links-v1");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  /**
   * Callers don't wait for this function or handle its failure, so a rejection
   * would end up as one that nobody handled. The note is what tells later why a
   * machine wasn't linked.
   */
  it("leaves a connector that is away for its return", async () => {
    // Arrange: the connector supports links, so it is asked, but it can't be
    // reached.
    mocks.request.mockRejectedValue(new Error("offline"));

    // Act and Assert: the function ends normally although the request failed.
    await expect(syncMachineLinks("hub")).resolves.toBeUndefined();
    // Assert: the reason is this server's own, so the log has its full words.
    expectNote(notes, "agents", "telling a connector its machines failed", {
      connectorId: "hub", error: "Error: offline",
    });
  });

  /** Nobody waits for this, so an error that gets out is an unhandled one. */
  it("notes a list that could not be read from the database", async () => {
    mocks.listLinkedSshAliases.mockImplementationOnce(() => { throw new Error("database is locked"); });
    await expect(syncMachineLinks("hub")).resolves.toBeUndefined();
    expectNote(notes, "agents", "telling a connector its machines failed", { connectorId: "hub" });
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
