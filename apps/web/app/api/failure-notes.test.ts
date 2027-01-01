/**
 * Checks that failures of the API routes reach the server's log, and that
 * nothing private does.
 *
 * It goes through the real log and reads the real file, because the two
 * promises are about what stands there in the end. Everything around it is
 * replaced: the person, the database's functions and the disk.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { createTestDatabase } from "@/lib/scheduled-tasks/test-database";

const mocks = vi.hoisted(() => ({ fail: vi.fn(), db: { db: null as unknown }, missing: "" }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => mocks.db);
vi.mock("@/lib/auth/server", () => ({
  auth: { api: { getSession: async () => ({ user: { id: "person", role: "admin" } }) } },
}));
vi.mock("@/lib/agents/connector/auth", () => ({ authenticateHostConnector: () => ({ userId: "person" }) }));
vi.mock("@/lib/share-rate-limit", () => ({ limitShareRead: () => null }));
vi.mock("@/lib/db/chatShares", () => ({ readSharedUpload: () => upload }));
vi.mock("@/lib/db/uploads", () => ({
  getUpload: async () => upload, createUpload: mocks.fail, uploadPath: () => mocks.missing,
}));
vi.mock("@/lib/db/personalization", () => ({ getPersonalization: mocks.fail }));
vi.mock("@/lib/db/search", () => ({ searchChats: mocks.fail }));
vi.mock("@/lib/import", async (original) => ({ ...(await original<object>()), importChats: mocks.fail }));
vi.mock("@/lib/uploads/save", async (original) => ({ ...(await original<object>()), saveUpload: mocks.fail }));
vi.mock("@/lib/uploads/archive", async (original) => ({ ...(await original<object>()), saveArchive: mocks.fail }));
vi.mock("@/lib/providers/server/registry", () => ({ discoverProviderModels: mocks.fail }));
vi.mock("@/lib/providers/server/model-catalog", () => ({}));

// A stored file whose name is private.
const upload = { id: "file", category: "image", mediaType: "image/png", filename: "diary.png" };
// A folder of its own for the log, which is written beside the database.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "overtchat-failures-"));
vi.stubEnv("DATABASE_URL", path.join(root, "chat.db"));
mocks.db.db = createTestDatabase().db;

const { keepNotes } = await import("@overtchat/shared/diagnostics");
const { writeServerNote } = await import("@/lib/diagnostics/log");
const { tryRecordGenerationUsage } = await import("@/lib/db/generationUsage");

// The file that an administrator would read.
const log = path.join(root, "diagnostics", "server.jsonl");
/**
 * The notes in the log's file, in the order they were written. It reads the
 * file and not the memory, because the file is what an administrator gets.
 */
const written = () => fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));

beforeEach(() => {
  fs.rmSync(log, { force: true });
  mocks.missing = path.join(root, "missing");
  mocks.fail.mockImplementation(() => { throw new Error("secret words of the diary"); });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  keepNotes(writeServerNote);
});
afterAll(() => {
  keepNotes(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * A request that uploads a file with a private name. Its content is 15 bytes
 * long, which the notes give as the size.
 *
 * @param name - The file's name, which must not get into a note.
 * @param type - Its type, which decides how the server tries to read it.
 * @returns The method and the body of the request.
 */
const form = (name: string, type: string) => {
  const body = new FormData();
  body.append("file", new File(["not a real file"], name, { type }));
  return { method: "POST", body };
};
// Fits every route with an id in its address; the others ignore it.
const params = { params: Promise.resolve({ id: "file", fileId: "file" }) };
type Handler = (request: Request, context: typeof params) => Promise<Response>;

/**
 * One row for each route whose failures are noted: what the note must say, what
 * the person must get, and how to cause it. `load` is a function, so that a
 * route is loaded only after everything it uses has been replaced.
 */
const cases: [area: string, what: string, status: number, details: object, load: () => Promise<unknown>, init?: RequestInit][] = [
  ["uploads", "reading a stored file failed", 404, { code: "ENOENT", id: "file" },
    async () => (await import("./uploads/[id]/route")).GET],
  ["uploads", "reading a stored file failed", 404, { code: "ENOENT", id: "file" },
    async () => (await import("./host-connectors/uploads/[id]/route")).GET],
  ["uploads", "reading a shared file failed", 404, { code: "ENOENT" },
    async () => (await import("./share/[id]/files/[fileId]/route")).GET],
  ["uploads", "saving a file failed", 422, { size: 15, mediaType: "text/plain", error: "Error" },
    async () => (await import("./uploads/route")).POST, form("diary.txt", "text/plain")],
  ["uploads", "unpacking an archive failed", 422, { size: 15, error: "Error" },
    async () => (await import("./uploads/archive/route")).POST, form("diary.zip", "application/zip")],
  ["import", "importing chats failed", 500, { size: 15, error: "Error" },
    async () => (await import("./import/route")).POST, form("diary.zip", "application/zip")],
  ["search", "searching the chats failed", 500, { queryLength: 5, error: "Error" },
    async () => (await import("./search/route")).GET],
  ["models", "listing a provider's models failed", 502, { providerId: "openrouter", error: "Error" },
    async () => (await import("./models/route")).POST,
    { method: "POST", body: JSON.stringify({
      providerId: "openrouter", apiFormat: "auto", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-private",
    }) }],
];

/**
 * Each route must leave exactly one note that says where it failed, and keep
 * its answer to the person. The names, the search, the key and the error's
 * message all hold private words on purpose, and none of them may be in the
 * file. A route that logged the error as it is would be caught here.
 */
it.each(cases)("%s: %s, written to the server's log", async (area, what, status, details, load, init) => {
  // Act: call the route while what it needs fails.
  const handler = (await load()) as Handler;
  const response = await handler(new Request("http://app.test/api?q=diary", init), params);
  // Assert: the answer, the one note, and nothing private anywhere in the file.
  expect(response.status).toBe(status);
  expect(written()).toEqual([
    { time: expect.any(String), area, what, details: expect.objectContaining(details) },
  ]);
  expect(fs.readFileSync(log, "utf8")).not.toMatch(/diary|secret words|sk-private/);
});

/**
 * A full disk may be the reason for both failures. Then the note is lost, but
 * the person must still get the usual answer and not an error of the log.
 */
it("answers the same when the log itself cannot be written", async () => {
  // Arrange: the log can't be written, once.
  vi.spyOn(fs, "appendFileSync").mockImplementationOnce(() => { throw new Error("EACCES"); });
  const { GET } = await import("./search/route");
  // Act and Assert: the same status as with a working log, and no file.
  expect((await GET(new Request("http://app.test/api?q=diary"))).status).toBe(500);
  expect(fs.existsSync(log)).toBe(false);
});

/**
 * Costs that weren't recorded are missing from the statistics without anybody
 * seeing it, and the reply goes on. The note is the only sign.
 */
it("usage: a database that refuses a row", () => {
  // Act and Assert: a row without an id is refused by the real database; the
  // function says so and doesn't throw.
  expect(tryRecordGenerationUsage({ id: null } as never)).toBe(false);
  // Assert: the reason is in the log.
  expect(written()).toMatchObject([
    { area: "usage", what: "recording a reply's usage failed", details: { error: expect.stringContaining("Error") } },
  ]);
});
