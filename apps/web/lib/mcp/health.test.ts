import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectMcpServer: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/mcp/runtime", () => ({
  connectMcpServer: mocks.connectMcpServer,
}));

import type { McpServerRow } from "@/lib/db/mcpServers";
import { checkMcpServerHealth } from "./health";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";

const notes = collectNotes();

const server: McpServerRow = {
  id: "reference",
  name: "Reference",
  availability: "disabled",
  config: {
    transport: "http",
    url: "https://mcp.example.test",
    headers: {},
  },
  disabledTools: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

describe("MCP server health", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("discovers tools and closes the diagnostic connection", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.connectMcpServer.mockResolvedValue({
      rawTools: { echo: { description: "Repeat the input" }, lookup: {} },
      close,
    });

    await expect(checkMcpServerHealth(server)).resolves.toMatchObject({
      ok: true,
      toolCount: 2,
      tools: [
        { name: "echo", description: "Repeat the input" },
        { name: "lookup", description: "" },
      ],
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it("returns connection failures as health results", async () => {
    mocks.connectMcpServer.mockRejectedValue(new Error("connection refused"));

    await expect(checkMcpServerHealth(server)).resolves.toMatchObject({
      ok: false,
      error: "connection refused",
    });
    // The person sees the reason once. The log keeps that the test failed.
    expectNote(notes, "mcp", "testing a server failed", { error: "Error" });
  });
});
