import { createServer } from "node:net";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runMigrations: vi.fn(),
  ensureServerCapabilityConfigs: vi.fn(),
  sweepOrphanedUploads: vi.fn(async () => {}),
}));
vi.mock("@/lib/diagnostics/server", () => ({ startServerNotes: vi.fn() }));
vi.mock("@/lib/db/migrate", () => ({ runMigrations: mocks.runMigrations }));
vi.mock("@/lib/db/initialSetup", () => ({ getSetupCode: () => null }));
vi.mock("@/lib/db/serverCapabilities", () => ({ ensureServerCapabilityConfigs: mocks.ensureServerCapabilityConfigs }));
vi.mock("@/lib/db/uploads", () => ({ sweepOrphanedUploads: mocks.sweepOrphanedUploads }));
vi.mock("@/lib/agents/terminal/server", async () => {
  const { TerminalRelay } = await import("./relay");
  return { terminalRelay: new TerminalRelay(() => null) };
});
import { register } from "../../../instrumentation";
import { terminalRelay } from "@/lib/agents/terminal/server";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";

const notes = collectNotes();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

/**
 * Terminals, scheduled tasks and the clean-up are extras. If one of them could
 * stop the start, a port in use would take all chats away with it. The notes
 * must say what failed, without the words of errors that can come from
 * anywhere.
 */
it("continues web startup and maintenance when the optional terminal port is occupied", async () => {
  // Arrange: a real server holds the port, so the error is the one that the
  // system gives. The clean-up of uploads fails as well, because it runs last
  // and nothing waits for it.
  const occupied = createServer();
  occupied.listen(0, "127.0.0.1");
  await once(occupied, "listening");
  const address = occupied.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("OVERTCHAT_TERMINAL_RELAY_PORT", String(address.port));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.sweepOrphanedUploads.mockRejectedValueOnce(new Error("private words"));
  try {
    // Act and Assert: the start succeeds, and each required step has run once.
    await expect(register()).resolves.toBeUndefined();
    expect(mocks.runMigrations).toHaveBeenCalledOnce();
    expect(notes.map(({ what }) => what)).toContain("the server started");
    expect(mocks.ensureServerCapabilityConfigs).toHaveBeenCalledOnce();
    expect(mocks.sweepOrphanedUploads).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(
      "[terminal-relay] Workspace terminals unavailable:",
      expect.objectContaining({ code: "EADDRINUSE" }),
    );
    expect(terminalRelay.isOnline("connector")).toBe(false);
  } finally {
    await terminalRelay.close();
    await new Promise<void>((resolve) => occupied.close(() => resolve()));
  }
  // Assert: all three failures are in the log. The scheduler can't start in
  // this test's surroundings either. The port's error keeps its code, which is
  // enough to understand it, and the made-up private words are nowhere.
  expectNote(notes, "scheduled", "starting the scheduler failed", { error: "Error" });
  expectNote(notes, "agents", "starting the terminal relay failed", { error: "Error", code: "EADDRINUSE" });
  expectNote(notes, "uploads", "removing unused uploads failed", { error: "Error" });
  expect(JSON.stringify(notes)).not.toContain("private words");
});

it("still rejects startup when a required database migration fails", async () => {
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  mocks.runMigrations.mockImplementationOnce(() => { throw new TypeError("migration failed"); });
  await expect(register()).rejects.toThrow("migration failed");
  // Catches: a server that never comes up and doesn't say why in its notes.
  expectNote(notes, "server", "updating the database failed", { error: "TypeError: migration failed" });
  expect(notes.map(({ what }) => what)).not.toContain("the server started");
  expect(mocks.sweepOrphanedUploads).not.toHaveBeenCalled();
});
