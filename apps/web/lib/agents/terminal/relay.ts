import { note } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import {
  TERMINAL_MAX_BUFFER_BYTES, TERMINAL_STREAM_PROTOCOL, TERMINAL_SOCKET_PATH,
  isTerminalControl, isTerminalHostReply,
  type AgentDaemonWorkspaceDescriptor, type AgentTerminalSize, type TerminalHostMessage,
} from "@overtchat/agent-bridge";

type Grant = {
  connectorId: string;
  workspace: AgentDaemonWorkspaceDescriptor;
  size: AgentTerminalSize;
  origin: string;
  authorize: () => Promise<boolean>;
};
type Viewer = Grant & { socket: WebSocket; host: WebSocket };
type HostIdentity = { id: string; authorize: () => boolean };
// A server data frame header is at most 10 bytes; a close frame is at most 125
// (2-byte code and 123-byte reason) plus a 2-byte header.
const FRAME_HEADROOM_BYTES = 10 + 2 + 125;
/** How a terminal closes when somebody just leaves: done, page gone, no code given. */
const ORDINARY_CLOSES = new Set([1000, 1001, 1005]);

/** Process-local, ephemeral terminal delivery. Shells and their state remain on the connector. */
export class TerminalRelay {
  private readonly hosts = new Map<string, WebSocket>();
  private readonly views = new Map<string, Viewer>();
  private readonly grants = new Map<string, Grant & { expires: number }>();
  private readonly sockets = new WebSocketServer({
    noServer: true, maxPayload: TERMINAL_MAX_BUFFER_BYTES, perMessageDeflate: false,
    handleProtocols: (protocols) => protocols.has(TERMINAL_STREAM_PROTOCOL) ? TERMINAL_STREAM_PROTOCOL : false,
  });
  private server?: Server;
  private starting?: Promise<void>;
  /** Why the relay itself ended a connection, where the close code doesn't tell. */
  private readonly ended = new WeakMap<WebSocket, string>();

  constructor(private readonly authenticateHost: (request: IncomingMessage) => HostIdentity | null) {}

  isOnline(connectorId: string): boolean {
    return this.hosts.get(connectorId)?.readyState === WebSocket.OPEN;
  }

  issue(grant: Grant): string {
    for (const [key, value] of this.grants) if (value.expires <= Date.now()) this.grants.delete(key);
    if (!this.isOnline(grant.connectorId)) throw new Error("The Host Connector terminal channel is offline.");
    if (this.grants.size >= 2048) throw new Error("Too many pending terminal attachments.");
    const ticket = randomBytes(32).toString("base64url");
    this.grants.set(ticket, { ...grant, expires: Date.now() + 30_000 });
    return ticket;
  }

  /**
   * Starts the small HTTP server that takes the terminals' WebSocket
   * connections.
   *
   * It listens on this machine only, because the web server in front of it
   * passes the connections on. Ordinary requests get a 404. For a request to
   * become a WebSocket, `upgrade` decides whether it is allowed: a refusal is
   * noted with the side it came from, answered as 401, and the connection closed. An unexpected error while
   * deciding is noted in the log, without its message, unless that is known to
   * be harmless or the administrator chose full error messages, and the
   * connection is dropped, so that one broken request can't end the process.
   *
   * Calling it again returns the first attempt's promise, also when that
   * failed, so there is never a second server.
   *
   * @param port - The port to listen on; 0 lets the system choose one, which
   *   `port` then tells.
   * @returns When the server is listening.
   * @throws {Error} When the port can't be opened, for example because it is in
   *   use. Errors after the start are only noted and printed.
   */
  start(port: number): Promise<void> {
    return this.starting ??= new Promise((resolve, reject) => {
      this.server = createServer((_request, response) => { response.writeHead(404).end(); });
      this.server.on("upgrade", (request, socket, head) => {
        void this.upgrade(request, (connected) => {
          if (socket.destroyed) return;
          this.sockets.handleUpgrade(request, socket, head, connected);
        }).catch((error) => { noteErrorKind("agents", "opening a terminal connection failed", error); socket.destroy(); }).then((accepted) => {
          if (accepted === false) note("agents", "a terminal connection was refused", { role: request.url?.includes("role=connector") ? "connector" : "viewer" });
          if (!accepted && !socket.destroyed) socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        });
      });
      this.server.once("error", reject);
      this.server.listen(port, "127.0.0.1", () => {
        this.server!.removeListener("error", reject);
        this.server!.on("error", (error) => noteErrorKind("agents", "the terminal relay had an error", error));
        this.server!.on("error", (error) => console.error("[terminal-relay]", error.message));
        resolve();
      });
    });
  }

  get port(): number | undefined {
    const address = this.server?.address();
    return address && typeof address !== "string" ? address.port : undefined;
  }

  async close(): Promise<void> {
    this.grants.clear();
    for (const socket of this.sockets.clients) socket.terminate();
    await new Promise<void>((resolve) => this.sockets.close(() => resolve()));
    if (this.server) await new Promise<void>((resolve) => this.server!.close(() => resolve()));
  }

  private send(socket: WebSocket, value: unknown): boolean {
    if (socket.readyState !== WebSocket.OPEN) return false;
    const data = JSON.stringify(value);
    // bufferedAmount includes frame headers. Reserve this frame's header and
    // the close frame so a stalled viewer never holds more than the cap.
    if (socket.bufferedAmount + Buffer.byteLength(data) + FRAME_HEADROOM_BYTES > TERMINAL_MAX_BUFFER_BYTES) {
      socket.close(1013, "Terminal receiver is behind; reconnect to restore output.");
      return false;
    }
    socket.send(data, (error) => { if (error) this.terminate(socket, "sending failed"); });
    return true;
  }

  /**
   * Cuts a connection and keeps the reason for the note that `watch` writes when
   * the socket has closed. The first reason stays: the later ones follow from it.
   *
   * @param socket - The connection. It ends at once, without a closing message.
   * @param why - The reason, in fixed words for the log.
   */
  private terminate(socket: WebSocket, why: string): void {
    if (!this.ended.has(socket)) this.ended.set(socket, why);
    socket.terminate();
  }

  /**
   * Looks after one connection until it closes. Every 15 seconds it asks for a
   * sign of life and checks that access is still allowed, and ends the
   * connection otherwise. A close that isn't ordinary is noted once, with the
   * side it was, its code and, where the code doesn't tell, the reason. Code
   * 1006 without a reason means that the network broke.
   *
   * @param socket - The connection.
   * @param role - Which side it is.
   * @param authorize - Asks whether access is still allowed. If that fails, it
   *   counts as no, and the error is noted.
   */
  private watch(socket: WebSocket, role: "connector" | "viewer", authorize: () => boolean | Promise<boolean>): void {
    let alive = true;
    let checking = false;
    socket.on("pong", () => { alive = true; });
    socket.on("error", (error) => this.terminate(socket, `socket error ${Reflect.get(error, "code") ?? error.name}`));
    const timer = setInterval(() => {
      if (!alive) { this.terminate(socket, "no sign of life"); return; }
      alive = false;
      socket.ping();
      if (checking) return;
      checking = true;
      void Promise.resolve().then(authorize).then((allowed) => {
        if (allowed) return;
        this.ended.set(socket, "access expired");
        socket.close(1008, "Terminal access expired.");
      }, (error) => {
        noteErrorKind("agents", "checking the access to a terminal failed", error, { role });
        this.ended.set(socket, "access not checked");
        socket.close(1008, "Terminal access could not be verified.");
      }).finally(() => { checking = false; });
    }, 15_000);
    timer.unref();
    socket.once("close", (code) => {
      clearInterval(timer);
      const why = this.ended.get(socket);
      if (why || !ORDINARY_CLOSES.has(code)) note("agents", "a terminal connection broke", { role, code, ...(why ? { why } : {}) });
    });
  }

  private async upgrade(request: IncomingMessage, accept: (connected: (socket: WebSocket) => void) => void): Promise<boolean> {
    const url = new URL(request.url ?? "/", "http://localhost");
    const protocols = (request.headers["sec-websocket-protocol"] ?? "").split(",").map((part) => part.trim());
    if (url.pathname !== TERMINAL_SOCKET_PATH || !protocols.includes(TERMINAL_STREAM_PROTOCOL)) return false;
    if (url.searchParams.get("role") === "connector") {
      const identity = this.authenticateHost(request);
      if (!identity) return false;
      accept((socket) => this.attachHost(identity, socket));
      return true;
    }
    const ticket = protocols.find((protocol) => protocol.startsWith("ticket."))?.slice(7);
    const grant = ticket ? this.grants.get(ticket) : undefined;
    if (ticket) this.grants.delete(ticket);
    if (!grant || grant.expires <= Date.now() || request.headers.origin !== grant.origin || !(await grant.authorize())) return false;
    const host = this.hosts.get(grant.connectorId);
    if (!host || host.readyState !== WebSocket.OPEN) return false;
    if ([...this.views.values()].filter((view) => view.connectorId === grant.connectorId).length >= 128) return false;
    accept((socket) => {
      const streamId = randomUUID();
      this.views.set(streamId, { ...grant, socket, host });
      this.watch(socket, "viewer", grant.authorize);
      socket.on("message", (data, binary) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        if (this.hosts.get(grant.connectorId) !== host) {
          socket.close(1012, "Host Connector connection replaced.");
          return;
        }
        let control: unknown;
        try { control = JSON.parse(data.toString()); } catch { socket.close(1008, "Invalid terminal control."); return; }
        if (binary || !isTerminalControl(control)) { socket.close(1008, "Invalid terminal control."); return; }
        this.send(host, { type: "control", streamId, control } satisfies TerminalHostMessage);
      });
      socket.once("close", () => {
        this.views.delete(streamId);
        this.send(host, { type: "detach", streamId } satisfies TerminalHostMessage);
      });
      if (!this.send(host, { type: "attach", streamId, workspace: grant.workspace, size: grant.size } satisfies TerminalHostMessage)) socket.close(1013, "Host Connector disconnected.");
    });
    return true;
  }

  private attachHost(identity: HostIdentity, socket: WebSocket): void {
    this.hosts.get(identity.id)?.close(1012, "Connector connection replaced.");
    this.hosts.set(identity.id, socket);
    this.watch(socket, "connector", identity.authorize);
    socket.on("message", (data, binary) => {
      if (socket.readyState !== WebSocket.OPEN || this.hosts.get(identity.id) !== socket) return;
      let reply: unknown;
      try { reply = JSON.parse(data.toString()); } catch { socket.close(1008, "Invalid terminal reply."); return; }
      if (binary || !isTerminalHostReply(reply)) { socket.close(1008, "Invalid terminal reply."); return; }
      const view = this.views.get(reply.streamId);
      if (view?.host === socket) this.send(view.socket, reply.message);
    });
    socket.once("close", () => {
      if (this.hosts.get(identity.id) === socket) this.hosts.delete(identity.id);
      for (const view of this.views.values()) if (view.host === socket) view.socket.close(1012, "Host Connector disconnected.");
    });
  }
}
