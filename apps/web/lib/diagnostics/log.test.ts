/** The log files, written to a real folder that each test gets for itself. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepNotes, noteError } from "@overtchat/shared/diagnostics";

vi.mock("server-only", () => ({}));

/** The folder that holds the pretended database. */
let root: string;
/**
 * The module under test. It reads its folder when it loads, so it is loaded
 * after the folder is set.
 */
let log: typeof import("./log");
/**
 * Where the log files should be. A function, because each test has its own
 * folder.
 */
const folder = () => path.join(root, "diagnostics");
/**
 * Reads one log file.
 *
 * @param name - The file's name.
 * @returns Its lines as objects, the oldest first.
 */
const read = (name: string) =>
  fs.readFileSync(path.join(folder(), name), "utf8").trim().split("\n").map((line) => JSON.parse(line));

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "overtchat-notes-"));
  vi.stubEnv("DATABASE_URL", path.join(root, "chat.db"));
  vi.resetModules();
  log = await import("./log");
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  keepNotes(null);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("writeNotes", () => {
  /**
   * The folder of the database is the one that survives an update of the
   * server. Two calls are needed to see that the second adds to the file and
   * doesn't replace it.
   */
  it("adds lines to a file next to the database", () => {
    // Arrange and Act: the first moment that can be written, and a second one
    // with details.
    log.writeNotes("person-web", [{ at: 0, area: "page", what: "one" }]);
    log.writeNotes("person-web", [{ at: 1_000, area: "page", what: "two", details: { status: 500 } }]);
    // Assert: the times were worked out by hand: 0 is the start of 1970 in UTC.
    expect(read("person-web.jsonl")).toEqual([
      { time: "1970-01-01T00:00:00.000Z", area: "page", what: "one" },
      { time: "1970-01-01T00:00:01.000Z", area: "page", what: "two", details: { status: 500 } },
    ]);
  });

  /**
   * Part of the name is a person's id. If a path in it were followed, a log
   * could overwrite any file the server can write.
   */
  it("cannot be led out of its folder by a name", () => {
    // Act: a name with everything that is dangerous in a path, and a space.
    log.writeNotes("../../etc/pass wd", [{ at: 0, area: "a", what: "b" }]);
    // Assert: one file with a harmless name, inside the folder, and nothing
    // beside the folder.
    expect(fs.readdirSync(folder())).toEqual(["______etc_pass_wd.jsonl"]);
    expect(fs.readdirSync(root)).toEqual(["diagnostics"]);
  });

  /**
   * An error that repeats for days must not fill the disk that the database is
   * on.
   */
  it("starts a new file when one is full, and keeps only the one before", () => {
    // Arrange: a file one byte over the limit, and an older one that has to
    // give way.
    fs.mkdirSync(folder());
    const file = path.join(folder(), "server.jsonl");
    const older = path.join(folder(), "server-older.jsonl");
    fs.writeFileSync(older, "oldest");
    fs.writeFileSync(file, "x".repeat(5 * 1024 * 1024 + 1));
    // Act: one more note.
    log.writeNotes("server", [{ at: 0, area: "a", what: "new" }]);
    // Assert: the new file has only this note, and the older one is now the
    // file that was full, which its size shows.
    expect(read("server.jsonl")).toHaveLength(1);
    expect(fs.statSync(older).size).toBe(5 * 1024 * 1024 + 1);
  });
});

describe("the server's log", () => {
  /**
   * Goes the whole way from a caught error to the file, because each part could
   * be right and the note still lose what is needed to find the cause.
   */
  it("holds a thrown error with its place, reason and details", () => {
    // Arrange: the server's own writer, as it is connected at the start.
    keepNotes(log.writeServerNote);
    // Act: an error that is really thrown, so that it has a stack, with a code
    // as the system's errors have.
    try {
      throw Object.assign(new Error("disk is full"), { code: "ENOSPC" });
    } catch (error) {
      noteError("uploads", "saving a file failed", error, { size: 12 });
    }
    // Assert: the whole line, so that nothing can be missing or added
    // unnoticed. The stack points to this file.
    expect(read("server.jsonl")).toEqual([{
      time: expect.any(String),
      area: "uploads",
      what: "saving a file failed",
      details: {
        size: 12, error: "Error: disk is full", code: "ENOSPC",
        stack: expect.stringContaining("log.test.ts"),
      },
    }]);
  });

  /**
   * A full disk makes the log fail too. If that error got out, a problem that
   * had been handled would become one that wasn't.
   */
  it("does not disturb the work when it cannot be written", () => {
    // Arrange: writing the file fails.
    keepNotes(log.writeServerNote);
    const append = vi.spyOn(fs, "appendFileSync").mockImplementation(() => { throw new Error("EACCES"); });
    // Act and Assert: noting is quiet about it. The last check shows that it
    // was really tried, or this test would pass without a log.
    expect(() => noteError("uploads", "saving a file failed", new Error("first"))).not.toThrow();
    expect(append).toHaveBeenCalledOnce();
  });
});
