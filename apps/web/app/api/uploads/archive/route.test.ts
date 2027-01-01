/**
 * Checks how ZIP archives are taken in, with real archives, some of them made
 * to do harm. Only the person, the database and the disk are replaced.
 */

import { strToU8, zipSync, type Zippable } from "fflate";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  createUpload: vi.fn(),
  getPersonalization: vi.fn(async () => ({
    imageMaxSide: 1_024,
    sendFullImages: false,
  })),
  writeFile: vi.fn(),
  rm: vi.fn(async () => {}),
}));

vi.mock("server-only", () => ({}));
vi.mock("node:fs/promises", () => ({ default: { writeFile: mocks.writeFile, rm: mocks.rm } }));
vi.mock("@/lib/auth/server", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@/lib/db/personalization", () => ({
  getPersonalization: mocks.getPersonalization,
}));
vi.mock("@/lib/db/uploads", () => ({
  createUpload: mocks.createUpload,
  uploadPath: (id: string) => `/uploads/${id}`,
}));

import { POST } from "./route";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";

const notes = collectNotes();

/**
 * Uploads an archive the way an app does.
 *
 * @param bytes - The archive.
 * @returns The status and the parsed answer.
 */
async function upload(bytes: Uint8Array) {
  const form = new FormData();
  form.append("file", new File([Buffer.from(bytes)], "files.zip", { type: "application/zip" }));
  const response = await POST(
    new Request("http://localhost/api/uploads/archive", { method: "POST", body: form }),
  );
  return { status: response.status, body: await response.json() };
}

/**
 * Makes an archive.
 *
 * @param files - The content for each path, with folders separated by slashes.
 * @returns The bytes of the archive.
 */
const zip = (files: Zippable) => zipSync(files);
/**
 * The names that the files have in the chat.
 *
 * @param body - The parsed answer of the route.
 * @returns The names in the order of the answer.
 */
const names = (body: { files: { filename: string }[] }) => body.files.map((file) => file.filename);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
});

/**
 * The usual case. The person must get the files that can be read, and learn how
 * many can't. What macOS adds must not be counted, or they would look for files
 * they have never seen.
 */
it("turns an archive into its readable files and counts the others", async () => {
  // Arrange and Act: an archive as macOS makes it, with a photo whose extension
  // is in capitals, a video, and a file without content.
  const { status, body } = await upload(
    zip({
      "trip/notes.md": strToU8("Day one"),
      "trip/photo.JPG": new Uint8Array([0xff, 0xd8, 0xff]),
      "trip/clip.mp4": new Uint8Array(10),
      "trip/empty.txt": new Uint8Array(0),
      "trip/.DS_Store": strToU8("x"),
      "__MACOSX/trip/._notes.md": strToU8("x"),
    }),
  );
  // Assert: two files with their right types.
  expect(status).toBe(200);
  expect(names(body)).toEqual(["notes.md", "photo.JPG"]);
  expect(body.files[1]).toMatchObject({ category: "image", mediaType: "image/jpeg" });
  // The video and the empty file; nobody misses what macOS adds.
  expect(body.skipped).toBe(2);
  // A refused file leaves no record in the database, but the log says why it is
  // missing.
  expect(mocks.createUpload).toHaveBeenCalledTimes(2);
  expectNote(notes, "uploads", "unpacking a file of an archive failed", { error: "Error", status: 415 });
});

/**
 * The model and the person see only a name, so two files called "index.ts"
 * would be one to them. A line break in a name would reach the model's text,
 * where the rest of the name could pass for something the person wrote.
 */
it("tells files with the same name apart, and keeps names on one line", async () => {
  // Arrange and Act: two files with one name, and one with a line break in its
  // name.
  const { body } = await upload(
    zip({
      "a/index.ts": strToU8("a"),
      "b/index.ts": strToU8("b"),
      "c/two\nlines.txt": strToU8("c"),
    }),
  );
  // Assert: only the names that clash get their folder.
  expect(names(body)).toEqual(["a_index.ts", "b_index.ts", "twolines.txt"]);
});

/**
 * A full disk keeps the part of the file that still fitted. No row in the
 * database names it, so nothing would ever remove it. Catches: writing the file
 * outside the block that cleans up.
 */
it("removes a file that could not be written completely", async () => {
  mocks.writeFile.mockRejectedValueOnce(Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }));
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { status } = await upload(zip({ "notes.md": strToU8("Day one") }));
  expect(status).toBe(422);
  const [file] = mocks.writeFile.mock.calls[0]!;
  expect(mocks.rm).toHaveBeenCalledExactlyOnceWith(file, { force: true });
  expect(mocks.createUpload).not.toHaveBeenCalled();
});

/**
 * Without a limit, one archive could fill the chat and cost a fortune. The rest
 * has to be counted, so that the person knows that files are missing.
 */
it("stops at 20 files", async () => {
  // Arrange and Act: five more files than are allowed.
  const { body } = await upload(
    zip(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`${i}x.txt`, strToU8("text")]))),
  );
  // Assert: all files are accounted for.
  expect(body.files).toHaveLength(20);
  expect(body.skipped).toBe(5);
});

/**
 * A file in an archive has the same limit as one that is uploaded alone, and
 * one that is too large must not take the others with it.
 */
it("skips a file over its own limit without unpacking it", async () => {
  // Arrange and Act: 6 MB of text, one more than text may have. In the archive
  // it takes only a few kilobytes, so only the declared size shows it.
  const { body } = await upload(
    zip({ "huge.txt": new Uint8Array(6 * 1024 * 1024), "small.txt": strToU8("text") }),
  );
  // Assert: the small one is there, the large one is counted.
  expect(names(body)).toEqual(["small.txt"]);
  expect(body.skipped).toBe(1);
  // An unpacked file would be refused as too large as well, but with a note. So
  // only the empty log shows that it wasn't unpacked.
  expect(notes).toEqual([]);
});

/**
 * Each of these needs something else from the person, so each has to be told
 * apart, with a sentence and not with a general error.
 */
it("refuses archives that are locked, empty of use or not archives", async () => {
  // Arrange: a normal archive that is marked as encrypted. The mark is the
  // lowest bit of the flags, eight bytes into the entry in its list of files.
  const locked = zip({ "secret.txt": strToU8("secret") });
  const view = new DataView(locked.buffer, locked.byteOffset);
  const directory = locked.findIndex(
    (_, at) => at < locked.length - 4 && view.getUint32(at, true) === 0x02014b50,
  );
  locked[directory + 8]! |= 1;
  expect(await upload(locked)).toEqual({
    status: 422,
    body: { error: "This ZIP is password-protected." },
  });

  // Act and Assert: an archive without a readable file, and something that
  // isn't an archive. In no case is anything stored.
  expect((await upload(zip({ "clip.mp4": new Uint8Array(10) }))).body.error).toContain(
    "No file in this ZIP archive can be read",
  );
  expect((await upload(strToU8("not a zip"))).status).toBe(422);
  expect(mocks.createUpload).not.toHaveBeenCalled();
});

/**
 * Changes every entry of an archive's list of files, to make archives that no
 * ordinary tool makes. The entries are found by their signature, "PK\1\2".
 *
 * @param bytes - The archive, which is changed in place.
 * @param change - Gets a view that starts at the entry. The declared size of
 *   the unpacked file is 24 bytes into it.
 * @returns The same archive.
 */
function rewritten(bytes: Uint8Array, change: (entry: DataView) => void) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at < bytes.length - 4; at++) {
    if (view.getUint32(at, true) !== 0x02014b50) continue;
    change(new DataView(bytes.buffer, bytes.byteOffset + at));
  }
  return bytes;
}

/**
 * The limits are checked against the declared sizes. If an archive could
 * declare one byte and unpack to gigabytes, it would get around all of them and
 * fill the server's memory.
 */
it("does not unpack more of a file than the archive said it holds", async () => {
  // Arrange: 100,000 bytes that claim to be one, beside an honest file.
  const lying = rewritten(
    zip({ "a.txt": strToU8("x".repeat(100_000)), "b.txt": strToU8("fine") }),
    (entry) => {
      if (entry.getUint32(24, true) === 100_000) entry.setUint32(24, 1, true);
    },
  );
  // Act: unpack it.
  const { body } = await upload(lying);
  // Assert: the liar is left out, the honest file isn't.
  expect(names(body)).toEqual(["b.txt"]);
  expect(body.skipped).toBe(1);
});

/**
 * Refused files must count for the limit of 200 MB too. Each of them costs the
 * work of unpacking, so an archive full of them could keep the server busy
 * without ever reaching the limit of 20 files.
 */
it("stops when many entries repeat the same large file", async () => {
  // Arrange: 60 files of 4 MB, 240 MB together. They aren't text, so each one
  // is unpacked and then refused. A readable file comes last. Compressed, all
  // this is small.
  const large = new Uint8Array(4 * 1024 * 1024);
  const bytes = rewritten(
    zip({
      ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`${i}.bin`, large])),
      "last.txt": strToU8("text"),
    }),
    () => {},
  );
  // Act and Assert: the end is reached before the readable file, so there is
  // none.
  expect((await upload(bytes)).body.error).toContain("No file in this ZIP archive can be read");
});

/**
 * Three archives in one that went wrong or could: a video beyond the limit for
 * the whole archive isn't unpacked and so must not count; a file called
 * "constructor" must not hit a property that every JavaScript object has; and
 * "./a.txt" isn't a hidden file.
 */
it("reads small files beside a large video, and names JavaScript objects have", async () => {
  // Arrange: a small file that claims to be a video of 210 MB, before the
  // others.
  const bytes = rewritten(
    zip({ "clip.mp4": new Uint8Array(10), "constructor": strToU8("text"), "./a.txt": strToU8("a") }),
    (entry) => {
      if (entry.getUint32(24, true) === 10) entry.setUint32(24, 210 * 1024 * 1024, true);
    },
  );
  // Act: unpack it.
  const { status, body } = await upload(bytes);
  // Assert: the files after the video were reached.
  expect(status).toBe(200);
  expect(names(body)).toContain("a.txt");
});
