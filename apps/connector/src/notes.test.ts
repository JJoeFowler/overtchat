import { afterEach, expect, it, vi } from "vitest";
import { keepNotes, note } from "@overtchat/shared/diagnostics";
import { startConnectorNotes } from "./notes.js";

afterEach(() => {
  keepNotes(null);
  vi.restoreAllMocks();
});

/**
 * The coding agents run in the connector, not in the server. Catches: notes
 * about them that nobody keeps, and a console that was taken before the service
 * replaced it.
 */
it("writes notes into the connector's log, on the console of that moment", () => {
  startConnectorNotes();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  note("agents", "the coding agent ended by itself", { provider: "codex" });
  note("agents", "without details");
  expect(log.mock.calls).toEqual([
    ["[agents] the coding agent ended by itself", '{"provider":"codex"}'],
    ["[agents] without details", ""],
  ]);
});
