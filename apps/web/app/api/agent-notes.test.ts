/**
 * Every route of the coding-agent features must leave a note in the server's
 * log when its connector refuses, and that note must not repeat what the
 * connector said.
 *
 * The database, the login and the connector are replaced, because only the
 * routes' own handling of a failure is tested here.
 */

import { HostConnectorRequestError } from "@overtchat/agent-bridge";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { collectNotes } from "@/lib/diagnostics/collect-notes";

/**
 * The administrator's own connection, workspace and session, so that every
 * route gets past its checks.
 */
const owned = vi.hoisted(() => ({
  host: { connectorId: "connector", transport: "local", name: "Host", userId: "owner" },
  connection: { id: "connection", provider: "codex", executable: "codex", shellMode: "login" },
  workspace: { id: "workspace", path: "/srv/project", worktreeParentPath: "/srv/parent" },
  session: { id: "session" },
}));
/** Stands in for everything that asks the connector. */
const fail = vi.hoisted(() => vi.fn());

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({
  auth: { api: { getSession: async () => ({ user: { id: "owner", role: "admin" }, session: { id: "login" } }) } },
}));
vi.mock("@/lib/db/agentConnections", () => {
  // Every lookup finds the same row, because these tests aren't about who owns
  // what.
  const found = async () => owned;
  const unused = vi.fn();
  return {
    getOwnedAgentConnection: found, getOwnedAgentSession: found, getOwnedAgentWorkspace: found,
    listOwnedAgentWorkspaceFolderRows: async () => [owned],
    deleteAgentConnection: async () => true, deleteAgentWorkspace: async () => true,
    createAgentConnection: unused, listAgentConnections: unused, touchAgentConnectionValidation: unused,
    createAgentWorkspace: unused, syncAgentWorkspaceSessions: unused, toSessionListItem: unused,
    renameAgentSession: unused, replaceAgentSessionProviderSession: unused, updateAgentSessionMetadata: unused,
    upsertAgentSession: unused, getOwnedAgentWorkspaceRow: unused, listOwnedAgentWorkspaceSessionRows: unused,
    findOwnedAgentWorkspaceForTargetProvider: unused,
  };
});
vi.mock("@/lib/db/hostConnectors", () => ({ getAvailableHostConnector: () => ({ id: "connector" }) }));
vi.mock("@/lib/agents/connector/broker", () => ({
  hostConnectorBroker: { request: fail, listSshHosts: fail, subscribeSession: fail, workspaceGitStatus: () => null, isOnline: () => true, supports: () => true },
}));
vi.mock("@/lib/agents/connector/providerSnapshots", () => ({
  provisionAgentWorkspace: fail, refreshAgentWorkspaces: fail,
  resolveAgentWorkspaceProvider: fail, createAgentWorkspaceProviderSession: fail,
}));
vi.mock("@/lib/agents/connector/directory", () => ({ withConnectorSessionDirectory: vi.fn(), withConnectorSessionState: vi.fn() }));
vi.mock("@/lib/agents/connector/descriptors", () => ({
  daemonSession: () => ({}), daemonTarget: () => ({}), daemonWorkspace: () => ({}), parseProviderSessionMetadata: vi.fn(),
}));
vi.mock("@/lib/agents/terminal/server", () => ({
  terminalRelay: { issue: () => { throw new HostConnectorRequestError("cannot open /home/alex/diary.txt"); } },
}));

/** A route's module, as its handlers by HTTP method. */
type Route = Record<string, unknown>;
const context = { params: Promise.resolve({ id: "item" }) };
const draft = { connectorId: "connector", provider: "codex", name: "Host", executable: "codex", transport: "local" };
const target = { transport: "local", connectorId: "connector" };
const branch = { kind: "local", name: "secret-branch" };

/**
 * Every route that notes a failure of its connector: the note's text, the
 * route, the method, the status and the note's details, then the body and the
 * query it needs. A route that is added later belongs in here too.
 */
const cases: [what: string, load: () => Promise<Route>, method: string, status: number, details: object, body?: unknown, query?: string][] = [
  ["adding a connection failed", () => import("./agent-connections/route"), "POST", 400, { provider: "codex" }, draft],
  ["testing a new connection failed", () => import("./agent-connections/probe/route"), "POST", 400, { provider: "codex" }, draft],
  ["listing a folder failed", () => import("./agent-connections/directories/route"), "POST", 400, {}, { target }],
  ["looking for agents on a machine failed", () => import("./agent-connections/discover/route"), "POST", 400, {}, target],
  ["listing the SSH hosts failed", () => import("./agent-connections/ssh-hosts/route"), "GET", 400, { connectorId: "connector" }, undefined, "?connectorId=connector"],
  ["testing a saved connection failed", () => import("./agent-connections/[id]/route"), "POST", 400, { connectionId: "item" }],
  ["stopping a connection failed", () => import("./agent-connections/[id]/route"), "DELETE", 204, { connectionId: "item" }],
  ["listing a folder failed", () => import("./agent-connections/[id]/directories/route"), "GET", 400, { connectionId: "item" }],
  ["adding a workspace failed", () => import("./agent-connections/[id]/workspaces/route"), "POST", 400, { connectionId: "item" }, { path: "/srv/project" }],
  ["opening a session failed", () => import("./agent-sessions/[id]/route"), "GET", 400, { sessionId: "item" }],
  ["a session command failed", () => import("./agent-sessions/[id]/route"), "POST", 400, { sessionId: "item", command: "abort" }, { type: "abort" }],
  ["following a session failed", () => import("./agent-sessions/[id]/events/route"), "GET", 400, { sessionId: "item" }],
  ["searching a session failed", () => import("./agent-sessions/[id]/search/route"), "GET", 400, { sessionId: "item" }, undefined, "?q=diary&before=x"],
  ["opening a terminal failed", () => import("./agent-sessions/[id]/terminal/route"), "POST", 503, { sessionId: "item" }, { cols: 80, rows: 24 }],
  ["adding a workspace failed", () => import("./agent-workspaces/route"), "POST", 400, {}, { target, path: "/srv/project" }],
  ["refreshing the workspaces failed", () => import("./agent-workspaces/sync/route"), "POST", 400, {}],
  ["listing the sessions failed", () => import("./agent-workspaces/[id]/route"), "POST", 400, { workspaceId: "item" }],
  ["stopping a workspace failed", () => import("./agent-workspaces/[id]/route"), "DELETE", 204, { workspaceId: "item" }],
  ["starting a session failed", () => import("./agent-workspaces/[id]/sessions/route"), "POST", 400, { workspaceId: "item", provider: "codex" }, {}],
  ["reading an agent's catalog failed", () => import("./agent-workspaces/[id]/catalog/route"), "GET", 400, { workspaceId: "item", provider: "codex" }],
  ["reading a workspace file failed", () => import("./agent-workspaces/[id]/file/route"), "GET", 400, { workspaceId: "item" }, undefined, "?path=diary.txt"],
  ["comparing a file failed", () => import("./agent-workspaces/[id]/file-diff/route"), "GET", 400, { workspaceId: "item" }, undefined, "?path=diary.txt"],
  ["listing the workspace files failed", () => import("./agent-workspaces/[id]/files/route"), "GET", 400, { workspaceId: "item" }],
  ["reading the Git status failed", () => import("./agent-workspaces/[id]/git-status/route"), "GET", 400, { workspaceId: "item" }],
  ["listing the branches failed", () => import("./agent-workspaces/[id]/git-branches/route"), "GET", 400, { workspaceId: "workspace" }],
  ["switching the branch failed", () => import("./agent-workspaces/[id]/git-branches/route"), "POST", 400, { workspaceId: "workspace" }, { branch }],
  ["inspecting a worktree failed", () => import("./agent-workspaces/[id]/worktree/route"), "GET", 400, { workspaceId: "workspace" }],
  ["removing a worktree failed", () => import("./agent-workspaces/[id]/worktree/route"), "DELETE", 400, { workspaceId: "workspace" }],
  ["creating a worktree failed", () => import("./agent-workspaces/[id]/worktrees/route"), "POST", 400, { workspaceId: "workspace" }, { base: branch, branch: "topic" }],
];

const notes = collectNotes();

/**
 * Sends the request of one case to its route.
 *
 * @param entry - The case; its expectations aren't used here.
 * @returns The route's answer.
 */
async function call([, load, method, , , body, query]: (typeof cases)[number]): Promise<Response> {
  const route = await load();
  const handler = route[method] as (request: Request, context: unknown) => Promise<Response>;
  return handler(new Request(`http://app.test/api${query ?? ""}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), context);
}

/**
 * The connector's message names a file, as a real one may. That is the text
 * that must reach the person and must not reach the log.
 */
describe("when a connector refuses", () => {
  beforeEach(() => {
    fail.mockImplementation(async () => { throw new HostConnectorRequestError("cannot open /home/alex/diary.txt"); });
  });

  /**
   * A route that forgets its note, or that notes the message itself, fails
   * here. Without a note, a failed connector would leave no trace on the server,
   * and only the person would see that something is wrong.
   */
  it.each(cases)("notes %s", async (...entry) => {
    // Arrange: the case brings a request that is valid, so that the refusal of
    // the connector is the only thing that can go wrong.
    const [what, , , status, details] = entry;
    // Act: call the real handler, because the note is written there and not in
    // a shared function that one test could cover.
    const response = await call(entry);
    // Assert: writing a note doesn't change the status that the route answers.
    // A 204 is a deletion, which goes on without the connector.
    expect(response.status).toBe(status);
    // The person still reads the reason; the log does not repeat it.
    if (status !== 204) expect((await response.json()).error).toContain("cannot open");
    // The note is found by its text and ids, and names only the kind of the
    // error. The last check looks through all notes, also their stacks and
    // details, for the file, the branch and the folder.
    expect(notes.at(-1)).toMatchObject({ area: "agents", what, details: { ...details, error: "HostConnectorRequestError" } });
    expect(JSON.stringify(notes)).not.toMatch(/diary|secret-branch|srv/);
  });
});

/**
 * The opposite case: leaving out every message would be safe too, but "offline"
 * is what an administrator needs to read, and it comes from this server. A
 * route that treats all errors as private fails here.
 */
it("keeps the server's own reason, such as a connector that is away", async () => {
  // Arrange: an ordinary error, which is what the broker throws itself when no
  // connector is connected.
  fail.mockImplementation(async () => { throw new Error("The OvertChat Host Connector is offline."); });
  // Act: any route would do, as all use the same function for their notes.
  await call(cases.find(([what]) => what === "reading the Git status failed")!);
  // Assert: there is one note, and it has the whole sentence.
  expect(notes).toMatchObject([{ details: { error: "Error: The OvertChat Host Connector is offline." } }]);
});
