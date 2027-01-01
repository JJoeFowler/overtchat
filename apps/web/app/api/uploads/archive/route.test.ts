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
}));

vi.mock("server-only", () => ({}));
vi.mock("node:fs/promises", () => ({ default: { writeFile: mocks.writeFile } }));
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

async function upload(bytes: Uint8Array) {
  const form = new FormData();
  form.append("file", new File([Buffer.from(bytes)], "files.zip", { type: "application/zip" }));
  const response = await POST(
    new Request("http://localhost/api/uploads/archive", { method: "POST", body: form }),
  );
  return { status: response.status, body: await response.json() };
}

const zip = (files: Zippable) => zipSync(files);
const names = (body: { files: { filename: string }[] }) => body.files.map((file) => file.filename);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
});

it("turns an archive into its readable files and counts the others", async () => {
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
  expect(status).toBe(200);
  expect(names(body)).toEqual(["notes.md", "photo.JPG"]);
  expect(body.files[1]).toMatchObject({ category: "image", mediaType: "image/jpeg" });
  // The video and the empty file; nobody misses what macOS adds.
  expect(body.skipped).toBe(2);
  expect(mocks.createUpload).toHaveBeenCalledTimes(2);
  expectNote(notes, "uploads", "unpacking a file of an archive failed", { error: "Error", status: 415 });
});

it("tells files with the same name apart, and keeps names on one line", async () => {
  const { body } = await upload(
    zip({
      "a/index.ts": strToU8("a"),
      "b/index.ts": strToU8("b"),
      "c/two\nlines.txt": strToU8("c"),
    }),
  );
  expect(names(body)).toEqual(["a_index.ts", "b_index.ts", "twolines.txt"]);
});

it("stops at 20 files", async () => {
  const { body } = await upload(
    zip(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`${i}x.txt`, strToU8("text")]))),
  );
  expect(body.files).toHaveLength(20);
  expect(body.skipped).toBe(5);
});

it("skips a file over its own limit without unpacking it", async () => {
  const { body } = await upload(
    zip({ "huge.txt": new Uint8Array(6 * 1024 * 1024), "small.txt": strToU8("text") }),
  );
  expect(names(body)).toEqual(["small.txt"]);
  expect(body.skipped).toBe(1);
});

it("refuses archives that are locked, empty of use or not archives", async () => {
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

  expect((await upload(zip({ "clip.mp4": new Uint8Array(10) }))).body.error).toContain(
    "No file in this ZIP archive can be read",
  );
  expect((await upload(strToU8("not a zip"))).status).toBe(422);
  expect(mocks.createUpload).not.toHaveBeenCalled();
});

/** Changes every entry of an archive's list of files. */
function rewritten(bytes: Uint8Array, change: (entry: DataView) => void) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at < bytes.length - 4; at++) {
    if (view.getUint32(at, true) !== 0x02014b50) continue;
    change(new DataView(bytes.buffer, bytes.byteOffset + at));
  }
  return bytes;
}

it("does not unpack more of a file than the archive said it holds", async () => {
  const lying = rewritten(
    zip({ "a.txt": strToU8("x".repeat(100_000)), "b.txt": strToU8("fine") }),
    (entry) => {
      if (entry.getUint32(24, true) === 100_000) entry.setUint32(24, 1, true);
    },
  );
  const { body } = await upload(lying);
  expect(names(body)).toEqual(["b.txt"]);
  expect(body.skipped).toBe(1);
});

it("stops when many entries repeat the same large file", async () => {
  // Not text, so each one is unpacked and then refused.
  const large = new Uint8Array(4 * 1024 * 1024);
  const bytes = rewritten(
    zip({
      ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`${i}.bin`, large])),
      "last.txt": strToU8("text"),
    }),
    () => {},
  );
  expect((await upload(bytes)).body.error).toContain("No file in this ZIP archive can be read");
});

it("reads small files beside a large video, and names JavaScript objects have", async () => {
  const bytes = rewritten(
    zip({ "clip.mp4": new Uint8Array(10), "constructor": strToU8("text"), "./a.txt": strToU8("a") }),
    (entry) => {
      if (entry.getUint32(24, true) === 10) entry.setUint32(24, 210 * 1024 * 1024, true);
    },
  );
  const { status, body } = await upload(bytes);
  expect(status).toBe(200);
  expect(names(body)).toContain("a.txt");
});
