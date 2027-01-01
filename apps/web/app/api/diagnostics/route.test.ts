/**
 * Everybody who is signed in can write to the log of the server, so what is
 * accepted has narrow limits. The files are real, in a folder of their own.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: mocks.getSession } } }));

/** A folder for this file, with the pretended database beside the log. */
const root = fs.mkdtempSync(path.join(os.tmpdir(), "overtchat-notes-route-"));
vi.stubEnv("DATABASE_URL", path.join(root, "chat.db"));
const { POST } = await import("./route");

/** Where the log files should be. */
const folder = path.join(root, "diagnostics");
/** A note as a client sends it. */
const note = { at: 1_000, area: "page", what: "loading failed", details: { status: 500 } };
/**
 * Sends a body to the route, as text, so that broken ones can be sent too.
 *
 * @param body - The text as it goes out.
 * @param headers - Such as a length that isn't true. None for an ordinary
 *   request.
 * @returns The route's answer.
 */
const post = (body: string, headers?: HeadersInit) =>
  POST(new Request("http://app.test/api/diagnostics", { method: "POST", body, headers }));

beforeEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
  mocks.getSession.mockResolvedValue({ user: { id: "person" } });
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * The file's name is how somebody's notes are found later, and the answer is
 * how a client learns about the setting for full messages.
 */
it("keeps a signed-in person's notes in their own file", async () => {
  // Act: one valid note.
  const response = await post(JSON.stringify({ source: "web", notes: [note] }));
  // Assert: the answer has the careful default, there is exactly one file, and
  // the note is in it with a readable time.
  expect(await response.json()).toEqual({ fullErrors: false });
  expect(fs.readdirSync(folder)).toEqual(["person-web.jsonl"]);
  expect(JSON.parse(fs.readFileSync(path.join(folder, "person-web.jsonl"), "utf8"))).toEqual({
    time: "1970-01-01T00:00:01.000Z", area: "page", what: "loading failed", details: { status: 500 },
  });
});

/** Otherwise anybody who can reach the server could fill its disk. */
it("refuses somebody who is signed out", async () => {
  // Arrange, Act and Assert: the note is valid, so only the missing login can
  // be the reason. Not even the folder was made.
  mocks.getSession.mockResolvedValue(null);
  expect((await post(JSON.stringify({ source: "web", notes: [note] }))).status).toBe(401);
  expect(fs.existsSync(folder)).toBe(false);
});

/**
 * Each body breaks one rule of the form: it can't be read at all, or its
 * source, the number of notes or the depth of the details is wrong. 201 is one
 * more than a request may have. A client drops such notes, so the status must
 * be exactly 400.
 */
it.each([
  ["text that is not JSON", "{"],
  ["an unknown source", JSON.stringify({ source: "fridge", notes: [note] })],
  ["no notes", JSON.stringify({ source: "web", notes: [] })],
  ["too many notes", JSON.stringify({ source: "web", notes: Array(201).fill(note) })],
  ["nested details", JSON.stringify({ source: "web", notes: [{ ...note, details: { a: {} } }] })],
])("refuses %s", async (_name, body) => {
  expect((await post(body)).status).toBe(400);
  expect(fs.existsSync(folder)).toBe(false);
});

/**
 * The size is announced by the client and need not be true. The first case has
 * a small body that claims to be large, and must be refused without being read.
 * The second has a large one that claims nothing.
 */
it.each([
  ["announced", "{}", { "content-length": "600000" }],
  ["real", "x".repeat(513 * 1024), undefined],
])("refuses a body whose %s size is too large", async (_name, body, headers) => {
  expect((await post(body, headers)).status).toBe(413);
  expect(fs.existsSync(folder)).toBe(false);
});
