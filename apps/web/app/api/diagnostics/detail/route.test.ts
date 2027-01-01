/**
 * The setting that lets an administrator keep the full messages of errors, from
 * the route down to the line in the log.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { keepNotes, setFullErrors } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";

const mocks = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: mocks.getSession } } }));

/** A folder for this file's setting and log. */
const root = fs.mkdtempSync(path.join(os.tmpdir(), "overtchat-error-detail-"));
vi.stubEnv("DATABASE_URL", path.join(root, "chat.db"));
vi.spyOn(console, "log").mockImplementation(() => {});
const { GET, PUT } = await import("./route");
const { writeServerNote } = await import("@/lib/diagnostics/log");
const { readErrorDetail } = await import("@/lib/diagnostics/detail");

/** Where the setting and the log should be. */
const folder = path.join(root, "diagnostics");
/**
 * Reads the setting as a client does. Who asks is decided by the pretended
 * session and not by the request.
 *
 * @returns The route's answer.
 */
const ask = () => GET(new Request("http://app.test/api/diagnostics/detail"));
/**
 * Changes the setting. A text is sent as it is, so that broken bodies can be
 * sent too.
 */
const choose = (body: unknown) => PUT(new Request("http://app.test/api/diagnostics/detail", {
  method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body),
}));

/**
 * Reads a file whose text is not JSON, and gives back what the log says about
 * it. The engine's own message repeats part of the text, which is the kind of
 * leak that the setting is about.
 *
 * @returns The last line of the server's log.
 */
function failForReal(): string {
  try {
    JSON.parse("my private words");
  } catch (error) {
    noteErrorKind("test", "reading failed", error);
  }
  return fs.readFileSync(path.join(folder, "server.jsonl"), "utf8").trim().split("\n").at(-1)!;
}

beforeEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
  mocks.getSession.mockResolvedValue({ user: { id: "person", role: "admin" } });
  setFullErrors(false);
  keepNotes(writeServerNote);
});
afterAll(() => {
  keepNotes(null);
  setFullErrors(false);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * Catches: a choice that is gone without a trace, and a note at every start of a
 * server on which nobody has chosen anything.
 */
it("notes a damaged setting, but not a missing one", async () => {
  expect(readErrorDetail()).toEqual({ fullErrors: false });
  expect(fs.existsSync(path.join(folder, "server.jsonl"))).toBe(false);
  await choose({ fullErrors: true });
  fs.writeFileSync(path.join(folder, "settings.json"), "private words");
  expect(readErrorDetail()).toEqual({ fullErrors: false });
  const written = fs.readFileSync(path.join(folder, "server.jsonl"), "utf8");
  expect(written).toContain("could not read how much an error may say");
});

/**
 * Somebody who looks for a problem can't restart the server first, and must be
 * able to rely on private words staying out as soon as the setting is off
 * again.
 */
it("changes at once what the log keeps, and back again", async () => {
  // Arrange: the setting starts out careful, and the same failure is the
  // measure each time.
  expect(await (await ask()).json()).toEqual({ fullErrors: false });
  expect(failForReal()).not.toContain("private");

  // Act and Assert: switched on, the next failure already has its words.
  expect((await choose({ fullErrors: true })).status).toBe(200);
  expect(await (await ask()).json()).toEqual({ fullErrors: true });
  expect(failForReal()).toContain("private");

  // And switched off, they are gone again.
  await choose({ fullErrors: false });
  expect(failForReal()).not.toContain("private");
});

/**
 * Full messages can repeat what other people wrote, so a user must not switch
 * them on. Reading must work for everybody, since every client keeps notes.
 */
it("lets only an administrator change it, and shows it to anyone signed in", async () => {
  // Arrange, Act and Assert: somebody without the role may read and not write.
  mocks.getSession.mockResolvedValue({ user: { id: "person", role: "user" } });
  expect((await ask()).status).toBe(200);
  expect((await choose({ fullErrors: true })).status).toBe(403);
  // Somebody who is signed out may do neither.
  mocks.getSession.mockResolvedValue(null);
  expect((await ask()).status).toBe(401);
  expect((await choose({ fullErrors: true })).status).toBe(401);
  // The file is read directly, to see that the refused changes weren't stored
  // all the same.
  expect(readErrorDetail()).toEqual({ fullErrors: false });
});

/**
 * A body that isn't JSON, one without the setting, and one where it is a text.
 * "yes" must not count as true.
 */
it.each(["{", {}, { fullErrors: "yes" }])("refuses %j", async (body) => {
  expect((await choose(body)).status).toBe(400);
});

/**
 * A server that lost power while writing can leave half a file. That must
 * neither stop the server nor switch full messages on.
 */
it("keeps to the careful choice when its file is damaged", () => {
  // Arrange: a file that can't be read as JSON.
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "settings.json"), "{ damaged");
  expect(readErrorDetail()).toEqual({ fullErrors: false });
});
