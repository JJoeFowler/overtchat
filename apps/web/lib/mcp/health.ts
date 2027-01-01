import "server-only";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import type { McpServerRow } from "@/lib/db/mcpServers";
import type { McpServerHealth } from "@/lib/mcp/schema";
import { connectMcpServer } from "@/lib/mcp/runtime";

/**
 * Tests a tool server for the settings: connects to it, lists its tools and
 * closes the connection again. The connection is a new one, so the test doesn't
 * touch one that a chat holds.
 *
 * A failure is an answer here and not an error, because showing it is the
 * purpose of the test. It is also noted in the log with how long it took, which
 * helps to tell a refusal from a timeout.
 *
 * @param server - The server's saved settings.
 * @returns The tools with their descriptions, or what went wrong as text, each
 *   with the milliseconds it took. Never rejects.
 */
export async function checkMcpServerHealth(
  server: McpServerRow,
): Promise<McpServerHealth> {
  const startedAt = Date.now();
  try {
    const connection = await connectMcpServer(server);
    const tools = Object.entries(connection.rawTools).map(([name, tool]) => ({
      name,
      description: typeof tool.description === "string" ? tool.description : "",
    }));
    await connection.close();
    return {
      ok: true,
      elapsedMs: Date.now() - startedAt,
      toolCount: tools.length,
      tools,
    };
  } catch (error) {
    noteErrorKind("mcp", "testing a server failed", error, { elapsedMs: Date.now() - startedAt });
    return {
      ok: false,
      elapsedMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
