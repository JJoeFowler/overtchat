import { afterEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { WebSocket } from "ws";
import { TERMINAL_MAX_BUFFER_BYTES, TERMINAL_SOCKET_PATH, TERMINAL_STREAM_PROTOCOL, type AgentDaemonWorkspaceDescriptor } from "@overtchat/agent-bridge";
import { TerminalRelay } from "./relay";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";

const notes = collectNotes();

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const workspace: AgentDaemonWorkspaceDescriptor = {
  workspaceId: "workspace", connectionId: "connection", cwd: "/tmp",
  provider: "codex", executable: "codex", target: { transport: "local" },
};
async function harness() {
  const relay = new TerminalRelay((request) => {
    const id = request.headers.authorization;
    return id === "host-a" || id === "host-b" ? { id, authorize: () => true } : null;
  });
  await relay.start(0);
  cleanups.push(() => relay.close());
  const url = `ws://127.0.0.1:${relay.port}${TERMINAL_SOCKET_PATH}`;
  const host = async (id: string) => {
    const socket = new WebSocket(`${url}?role=connector`, TERMINAL_STREAM_PROTOCOL, { headers: { Authorization: id } });
    cleanups.push(() => socket.terminate());
    await once(socket, "open");
    return socket;
  };
  const grant = () => relay.issue({ connectorId: "host-a", workspace, size: { cols: 80, rows: 24 }, origin: "https://app.test", authorize: async () => true });
  const viewer = (ticket = grant()) => {
    const socket = new WebSocket(url, [TERMINAL_STREAM_PROTOCOL, `ticket.${ticket}`], { origin: "https://app.test" });
    cleanups.push(() => socket.terminate());
    return socket;
  };
  return { host, viewer, grant, relay, url };
}

/** The server's own end of the only viewer: its socket, and what checks its access. */
const serverView = (relay: TerminalRelay) =>
  [...(Reflect.get(relay, "views") as Map<string, { socket: WebSocket }>).values()][0].socket;

/**
 * A terminal that goes away shows only "disconnected". Each way has to leave a
 * note of its own, or nobody can tell a lost network from an ended sign-in.
 */
describe("what the terminal relay notes", () => {
  /** Catches: a wrong or old sign-in of a connector that tries for ever without a word. */
  it("notes who was refused, without the ticket", async () => {
    const { host, viewer, url } = await harness();
    const invalid = new WebSocket(`${url}?role=connector`, TERMINAL_STREAM_PROTOCOL);
    await expect(once(invalid, "open")).rejects.toThrow("401");
    expectNote(notes, "agents", "a terminal connection was refused", { role: "connector" });
    await host("host-a");
    await expect(once(viewer("private-ticket"), "open")).rejects.toThrow("401");
    expectNote(notes, "agents", "a terminal connection was refused", { role: "viewer" });
    expect(JSON.stringify(notes)).not.toContain("private-ticket");
  });

  /** Catches: notes for every closed tab, which would hide the real ones. */
  it("notes a broken connection, and not one that was closed", async () => {
    const { host, viewer, relay } = await harness();
    await host("host-a");
    const left = viewer();
    await once(left, "open");
    let gone = once(serverView(relay), "close");
    left.close(1000);
    await gone;
    expect(notes).toEqual([]);

    const lost = viewer();
    await once(lost, "open");
    gone = once(serverView(relay), "close");
    lost.terminate();
    await gone;
    expectNote(notes, "agents", "a terminal connection broke", { role: "viewer", code: 1006 });
    expect(notes).toHaveLength(1);
  });

  /** The relay then ends the connection. Catches: a note without the cause, or with the error's words. */
  it("notes an error of the socket by its code", async () => {
    const { host, viewer, relay } = await harness();
    await host("host-a");
    await once(viewer(), "open");
    const socket = serverView(relay);
    const gone = once(socket, "close").catch(() => {});
    socket.emit("error", Object.assign(new Error("private words"), { code: "ECONNRESET" }));
    await gone;
    await vi.waitFor(() => expectNote(notes, "agents", "a terminal connection broke", { role: "viewer", code: 1006, why: "socket error ECONNRESET" }));
    expect(JSON.stringify(notes)).not.toContain("private words");
  });

  /**
   * Both close with the same code, so only the reason tells them apart.
   *
   * The checks run on a timer of 15 seconds. The timer is caught when it is
   * made, and run by hand, because real sockets don't work with a false clock.
   */
  it.each([
    ["an access that ended", async () => false, "access expired"],
    ["an access it could not check", async () => { throw new Error("private words"); }, "access not checked"],
  ])("notes %s", async (_name, later, why) => {
    const { host, relay, url } = await harness();
    await host("host-a");
    const timers = vi.spyOn(globalThis, "setInterval");
    const authorize = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockImplementation(later);
    const ticket = relay.issue({ connectorId: "host-a", workspace, size: { cols: 80, rows: 24 }, origin: "https://app.test", authorize });
    const view = new WebSocket(url, [TERMINAL_STREAM_PROTOCOL, `ticket.${ticket}`], { origin: "https://app.test" });
    cleanups.push(() => view.terminate());
    await once(view, "open");
    const closed = once(view, "close");
    const check = timers.mock.calls.find(([, delay]) => delay === 15_000)![0] as () => void;
    check();
    expect((await closed)[0]).toBe(1008);
    await vi.waitFor(() => expectNote(notes, "agents", "a terminal connection broke", { role: "viewer", code: 1008, why }));
    if (why === "access not checked") expectNote(notes, "agents", "checking the access to a terminal failed", { role: "viewer", error: "Error" });
    expect(JSON.stringify(notes)).not.toContain("private words");
  });

  /** Catches: an error after the start that only the console shows. */
  it("notes an error of the relay's own server", async () => {
    const { relay } = await harness();
    vi.spyOn(console, "error").mockImplementation(() => {});
    (Reflect.get(relay, "server") as import("node:http").Server).emit("error", Object.assign(new Error("private words"), { code: "EMFILE" }));
    expectNote(notes, "agents", "the terminal relay had an error", { error: "Error", code: "EMFILE" });
    expect(JSON.stringify(notes)).not.toContain("private words");
  });
});

describe("terminal relay isolation", () => {
  it("rejects missing host credentials and expired tickets", async () => {
    const { host, viewer, grant, url } = await harness();
    const invalid = new WebSocket(`${url}?role=connector`, TERMINAL_STREAM_PROTOCOL);
    await expect(once(invalid, "open")).rejects.toThrow("401");
    await host("host-a");
    const ticket = grant();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 31_000);
    await expect(once(viewer(ticket), "open")).rejects.toThrow("401");
  });
  it("routes output only from the host that owns the viewer and closes malformed controls", async () => {
    const { host, viewer } = await harness();
    const owner = await host("host-a");
    const other = await host("host-b");
    const attached = once(owner, "message");
    const view = viewer();
    const received: unknown[] = [];
    view.on("message", (data) => received.push(JSON.parse(data.toString())));
    await once(view, "open");
    const attach = JSON.parse((await attached)[0].toString());
    other.send(JSON.stringify({ streamId: attach.streamId, message: { type: "output", revision: 1, data: "cross-host" } }));
    const rejected = once(other, "close");
    other.send("invalid reply");
    expect((await rejected)[0]).toBe(1008);
    const correct = once(view, "message");
    owner.send(JSON.stringify({ streamId: attach.streamId, message: { type: "output", revision: 1, data: "owned" } }));
    await correct;
    expect(received).toEqual([{ type: "output", revision: 1, data: "owned" }]);
    const closed = once(view, "close");
    view.send(JSON.stringify({ type: "resize", size: { cols: -1, rows: 24 } }));
    expect((await closed)[0]).toBe(1008);
  });
  it("disconnects old viewers when the connector connection is replaced", async () => {
    const { host, viewer } = await harness();
    await host("host-a");
    const view = viewer();
    await once(view, "open");
    const closed = once(view, "close");
    await host("host-a");
    expect((await closed)[0]).toBe(1012);
  });
  it("ignores queued input as soon as access is closed, before the close handshake finishes", async () => {
    const { host, viewer, relay } = await harness();
    const owner = await host("host-a");
    const attached = once(owner, "message");
    const view = viewer();
    await once(view, "open");
    const { streamId } = JSON.parse((await attached)[0].toString());
    const serverView = (Reflect.get(relay, "views") as Map<string, { socket: WebSocket; host: WebSocket }>).get(streamId)!;
    const send = vi.spyOn(serverView.host, "send");
    const closed = once(view, "close");
    serverView.socket.close(1008, "Terminal access expired.");
    serverView.socket.emit("message", Buffer.from(JSON.stringify({ type: "input", data: "queued command\r" })), false);
    expect(send).not.toHaveBeenCalled();
    expect((await closed)[0]).toBe(1008);
  });
  it("disconnects a viewer before output and frame headers would exceed the buffer cap", async () => {
    const { host, viewer, relay } = await harness();
    const owner = await host("host-a");
    const attached = once(owner, "message");
    const view = viewer();
    await once(view, "open");
    const { streamId } = JSON.parse((await attached)[0].toString());
    const serverView = (Reflect.get(relay, "views") as Map<string, { socket: WebSocket }>).get(streamId)!;
    const output = { type: "output", revision: 1, data: "x" };
    // The payload alone fits exactly; its frame header would not.
    Object.defineProperty(serverView.socket, "bufferedAmount", {
      configurable: true,
      get: () => TERMINAL_MAX_BUFFER_BYTES - Buffer.byteLength(JSON.stringify(output)),
    });
    const outcome = Promise.race([
      once(view, "message").then(() => "delivered"),
      once(view, "close").then(([code]) => code),
    ]);
    owner.send(JSON.stringify({ streamId, message: output }));
    expect(await outcome).toBe(1013);
  });
});
