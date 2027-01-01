import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  createUpload: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("node:fs/promises", () => ({ default: { writeFile: mocks.writeFile } }));
vi.mock("@/lib/auth/server", () => ({
  auth: { api: { getSession: mocks.getSession } },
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

it("logs a refused upload without the file's name", async () => {
  mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const form = new FormData();
  form.append("file", new File(["photo"], "private.heic", { type: "image/heic" }));
  const response = await POST(
    new Request("http://localhost/api/uploads", {
      method: "POST",
      body: form,
      headers: { "X-OvertChat-Client": "mobile/1.33.0" },
    }),
  );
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
