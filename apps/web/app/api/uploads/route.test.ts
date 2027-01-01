import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  createUpload: vi.fn(),
  getPersonalization: vi.fn(),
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

/** Posts a text file whose multipart filename is exactly `sentName`. */
async function storedName(sentName: string, client?: string): Promise<string> {
  const form = new FormData();
  form.append("file", new File(["hello"], sentName, { type: "text/plain" }));
  const response = await POST(
    new Request("http://localhost/api/uploads", {
      method: "POST",
      body: form,
      headers: client ? { "X-OvertChat-Client": client } : undefined,
    }),
  );
  expect(response.status).toBe(200);
  const { filename } = (await response.json()) as { filename: string };
  expect(mocks.createUpload).toHaveBeenCalledWith(
    expect.objectContaining({ filename }),
  );
  return filename;
}

/**
 * A person who only sees "failed" can't say why. The type, the size and the
 * app's version tell it, and must be in the log. The name must not be, because
 * it can be private.
 */
it("logs a refused upload without the file's name", async () => {
  // Arrange: a photo in a format that the server can't read, sent by the phone
  // app.
  mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const form = new FormData();
  form.append("file", new File(["photo"], "private.heic", { type: "image/heic" }));
  // Act: upload it.
  const response = await POST(
    new Request("http://localhost/api/uploads", {
      method: "POST",
      body: form,
      headers: { "X-OvertChat-Client": "mobile/1.33.0" },
    }),
  );
  // Assert: the exact object, so that a name added to it would be noticed.
  expect(response.status).toBe(415);
  expect(warn).toHaveBeenCalledWith("[uploads] refused", {
    status: 415,
    mediaType: "image/heic",
    size: 5,
    client: "mobile/1.33.0",
  });
  warn.mockRestore();
  expectNote(notes, "uploads", "a file was refused", {
    status: 415, mediaType: "image/heic", client: "mobile/1.33.0",
  });
});

describe("upload filename", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
  });

  it.each([
    ["Annual%20Report%20(1).txt", "Annual Report (1).txt"],
    ["r%C3%A9sum%C3%A9.txt", "résumé.txt"],
    ["%E6%8A%A5%E5%91%8A.txt", "报告.txt"],
    ["100%25.txt", "100%.txt"],
    ["b5d6d668-643a-4526-b9a1-17504b043a2a.txt", "b5d6d668-643a-4526-b9a1-17504b043a2a.txt"],
  ])("reads the mobile app's %s as %s", async (sent, stored) => {
    expect(await storedName(sent, "mobile/1.33.0")).toBe(stored);
  });

  it("keeps a mobile name that is not valid percent-encoding", async () => {
    expect(await storedName("100%.txt", "mobile/1.33.0")).toBe("100%.txt");
  });

  it.each([undefined, "web"])(
    "leaves a browser's filename as sent (client %s)",
    async (client) => {
      expect(await storedName("Q3%20notes.txt", client)).toBe("Q3%20notes.txt");
      expect(await storedName("Annual Report (1).txt", client)).toBe(
        "Annual Report (1).txt",
      );
    },
  );
});

/**
 * The limit for photos is stored with each photo when it is uploaded. If it
 * were read from the settings each time, a change would alter older chats, and
 * the provider would charge them in full again.
 */
describe("photo size", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
    mocks.getPersonalization.mockResolvedValue({
      imageMaxSide: 1_024,
      sendFullImages: false,
    });
  });

  /**
   * Uploads a small file and gives the limit that was stored with it.
   *
   * @param name - The file's name.
   * @param type - Its media type.
   * @returns The limit in pixels, or null.
   */
  async function storedLimit(name: string, type: string): Promise<unknown> {
    const form = new FormData();
    form.append("file", new File(["hello"], name, { type }));
    const response = await POST(
      new Request("http://localhost/api/uploads", { method: "POST", body: form }),
    );
    expect(response.status).toBe(200);
    return mocks.createUpload.mock.calls[0][0].imageMaxSide;
  }

  /**
   * The original stays as it is, so that the person can still open it in full.
   */
  it("keeps the user's limit with a photo, and the photo itself whole", async () => {
    // Act and Assert: the limit is stored, and the bytes on the disk are the
    // ones that were sent.
    expect(await storedLimit("photo.jpg", "image/jpeg")).toBe(1_024);
    expect(mocks.writeFile).toHaveBeenCalledWith(
      expect.any(String),
      Buffer.from("hello"),
    );
  });

  /**
   * The number stays in the settings while the switch is on, so it is easily
   * used by mistake.
   */
  it("keeps no limit when photos are sent in full size", async () => {
    // Arrange: a limit and the switch, both set.
    mocks.getPersonalization.mockResolvedValue({
      imageMaxSide: 1_024,
      sendFullImages: true,
    });
    expect(await storedLimit("photo.jpg", "image/jpeg")).toBeNull();
  });

  /** A limit in pixels means nothing for a text. */
  it("keeps no limit with other files", async () => {
    expect(await storedLimit("notes.txt", "text/plain")).toBeNull();
  });
});
