import { i18n } from "@overtchat/shared/i18n";
import { noteErrorKind } from "@/lib/noteFailures";
import { ApiError } from "@overtchat/shared";
import { note } from "@overtchat/shared/diagnostics";
import {
  applyEnvelopeToReplica,
  applyLegacyEnvelopeToReplica,
  applySyncToReplica,
  formatAgentRuntimeCursor,
  isAgentRuntimeEnvelope,
  isAgentSessionSync,
  replicaFromOpenResult,
  type AgentSessionReplica,
  type AgentRuntimeSnapshot,
} from "@overtchat/agent-bridge";

export class AgentHttpError extends ApiError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message, status);
  }
}

// SSE is a line protocol: network chunks may split UTF-8, CRLF, or JSON anywhere.
export function createEventParser(
  onEvent: (event: string, data: string) => void,
) {
  let buffer = "";
  // Chunks within one long line, joined once the line ends.
  let pending: string[] = [];
  let event = "message";
  let data: string[] = [];
  // Hermes copies strings on slice and concatenation, so walk the buffer with
  // a cursor and copy it once per line break; copying per line or per chunk
  // made large bursts and multi-megabyte events quadratic.
  const lineBreak = /\r\n|[\r\n]/gu;
  return (chunk: string) => {
    if (!buffer.endsWith("\r") && !/[\r\n]/u.test(chunk)) {
      pending.push(chunk);
      return;
    }
    const head = pending.length ? buffer + pending.join("") : buffer;
    pending = [];
    // Earlier text has no line break, except a trailing CR awaiting its LF.
    lineBreak.lastIndex = Math.max(0, head.length - 1);
    buffer = head + chunk;
    let start = 0;
    try {
      let match: RegExpExecArray | null;
      while ((match = lineBreak.exec(buffer))) {
        const end = match.index;
        if (match[0] === "\r" && end === buffer.length - 1) break;
        const line = buffer.slice(start, end);
        start = lineBreak.lastIndex;
        if (line === "") {
          if (data.length) onEvent(event, data.join("\n"));
          event = "message";
          data = [];
        } else if (!line.startsWith(":")) {
          const colon = line.indexOf(":");
          const field = colon < 0 ? line : line.slice(0, colon);
          const value =
            colon < 0 ? "" : line.slice(colon + 1).replace(/^ /u, "");
          if (field === "event") event = value;
          if (field === "data") data.push(value);
        }
      }
    } finally {
      if (start > 0) buffer = buffer.slice(start);
    }
  };
}

export type StreamStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "paused"
  | "error";
type Options = {
  id: string;
  request: (path: string, signal: AbortSignal) => Promise<Response>;
  initial?: AgentSessionReplica;
  onReplica: (replica: AgentSessionReplica) => void;
  onStatus: (status: StreamStatus, error?: string) => void;
  /** The server has no such session for this account. */
  onGone?: () => void;
};

/** One foreground subscription. All retries reconcile before subscribing again. */
export class AgentSessionStream {
  private replica?: AgentSessionReplica;
  private controller?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private attempt = 0;
  private active = false;

  constructor(private readonly options: Options) {
    this.replica = options.initial;
  }

  start() {
    this.active = true;
    this.reconnect();
  }

  stop() {
    this.active = false;
    this.generation++;
    this.controller?.abort();
    clearTimeout(this.timer);
    this.options.onStatus("paused");
  }

  updateReplica(replica: AgentSessionReplica) {
    if (replica.snapshot.sessionId === this.options.id) this.replica = replica;
  }

  reconnect() {
    if (!this.active) return;
    this.controller?.abort();
    clearTimeout(this.timer);
    const generation = ++this.generation;
    void this.connect(generation);
  }

  /**
   * Makes one attempt to follow a session, and stays with it until it ends.
   *
   * 1. A watchdog is set. The server sends a sign of life every 15 seconds, so
   *    a minute of silence means that the connection is dead although the phone
   *    still believes in it. That is noted, and the request is stopped.
   * 2. The session is opened with one request: from the last known place (the
   *    cursor) if there is one, or whole. An answer about another session, or
   *    in an unknown form, is an error. If the answer doesn't fit the replica,
   *    the cursor is dropped, because asking from the same place would give the
   *    same answer every time.
   * 3. The replica, the phone's copy of the session, is passed on, and the
   *    stream of events is opened from its new cursor.
   * 4. Each event that is new changes the replica and passes it on. Events of
   *    an unknown kind are passed over; any other sets the count of attempts
   *    back. An event that can't be applied ends the attempt, and the next one
   *    starts by opening the session again.
   *
   * After an error the status becomes "reconnecting", and the next attempt
   * follows after 1, 2, 4 seconds and so on, 30 at most. With 401, 403 or 404
   * there is no use in trying again, so the status is "error" and it ends; 404
   * also calls `onGone`. That the connection was lost is noted for the first
   * failure in a row only, as the later ones have the same reason. A silence
   * and an answer that doesn't fit have notes of their own each time.
   *
   * It never throws; everything goes to `onReplica` and `onStatus`. An attempt
   * that `stop` or `reconnect` has replaced says and notes nothing more.
   *
   * @param generation - The number of this attempt. When it no longer is the
   *   newest, the attempt is over.
   */
  private async connect(generation: number) {
    const controller = new AbortController();
    this.controller = controller;
    const current = () => this.active && generation === this.generation;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const touch = () => {
      clearTimeout(watchdog);
      // The server emits a heartbeat every 15s. Recover half-open connections.
      watchdog = setTimeout(() => {
        if (current()) note("agents", "a session went silent");
        controller.abort();
      }, 60_000);
    };
    const commit = (replica: AgentSessionReplica) => {
      if (!current()) return;
      this.replica = replica;
      this.options.onReplica(replica);
    };
    this.options.onStatus(this.replica ? "reconnecting" : "connecting");
    touch();
    try {
      const base = `/api/agent-sessions/${encodeURIComponent(this.options.id)}`;
      // `state=1` asks for session state events in place of full snapshots.
      const after = this.replica?.cursor
        ? `&after=${encodeURIComponent(formatAgentRuntimeCursor(this.replica.cursor))}`
        : "";
      const response = await this.options.request(
        `${base}?state=1${after}`,
        controller.signal,
      );
      const data = (await response.json()) as {
        snapshot?: AgentRuntimeSnapshot;
        sync?: unknown;
      };
      if (!current()) return;
      if (
        (data.snapshot !== undefined && data.snapshot.sessionId !== this.options.id) ||
        (data.sync !== undefined && !isAgentSessionSync(data.sync)) ||
        (isAgentSessionSync(data.sync) && data.sync.reset && data.sync.snapshot.sessionId !== this.options.id)
      ) {
        throw new Error(i18n.t("agents.mobile.errors.invalidSession"));
      }
      let opened: AgentSessionReplica;
      try {
        opened = replicaFromOpenResult(
          {
            ...(data.snapshot ? { snapshot: data.snapshot } : {}),
            ...(isAgentSessionSync(data.sync) ? { sync: data.sync } : {}),
          },
          this.replica,
        );
      } catch (error) {
        noteErrorKind("agents", "could not open a session from its cursor", error);
        // The same cursor would be answered with the same events again, so
        // the retry reads the session whole.
        if (this.replica?.cursor) this.replica = { ...this.replica, cursor: null };
        throw error;
      }
      commit(opened);
      const params = new URLSearchParams({ sync: "1", state: "1" });
      if (this.replica?.cursor)
        params.set("after", formatAgentRuntimeCursor(this.replica.cursor));
      const stream = await this.options.request(
        `${base}/events?${params}`,
        controller.signal,
      );
      if (!current()) return;
      if (
        !stream.body ||
        !stream.headers.get("content-type")?.includes("text/event-stream")
      ) {
        throw new Error(i18n.t("agents.mobile.errors.missingEventStream"));
      }
      this.options.onStatus("connected");
      const parse = createEventParser((event, text) => {
        if (!current()) return;
        if (!["sync", "runtime", "legacy-runtime"].includes(event)) return;
        const value: unknown = JSON.parse(text);
        if (event === "sync" && isAgentSessionSync(value)) {
          const next = applySyncToReplica(this.replica, value);
          if (!next)
            throw new Error(i18n.t("agents.mobile.errors.needsResync"));
          commit(next);
        } else if (
          event !== "sync" &&
          isAgentRuntimeEnvelope(value) &&
          this.replica
        ) {
          const update =
            event === "legacy-runtime"
              ? applyLegacyEnvelopeToReplica(this.replica, value)
              : applyEnvelopeToReplica(this.replica, value);
          if (update.type === "reconcile")
            throw new Error(i18n.t("agents.mobile.errors.needsResync"));
          if (update.type === "applied") commit(update.replica);
        } else {
          throw new Error(i18n.t("agents.mobile.errors.invalidEvent"));
        }
        this.attempt = 0;
      });
      const reader = stream.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (current()) {
          const { done, value } = await reader.read();
          if (done) break;
          touch();
          parse(decoder.decode(value, { stream: true }));
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      if (current())
        throw new Error(i18n.t("agents.mobile.errors.connectionClosed"));
    } catch (error) {
      if (!current()) return;
      // The attempts after the first fail for the same reason.
      if (this.attempt === 0)
        noteErrorKind("agents", "lost the connection to a session", error);
      const message =
        error instanceof Error
          ? error.message
          : i18n.t("agents.mobile.errors.connectionFailed");
      if (
        error instanceof AgentHttpError &&
        [401, 403, 404].includes(error.status)
      ) {
        if (error.status === 404) this.options.onGone?.();
        this.options.onStatus("error", message);
        return;
      }
      this.options.onStatus("reconnecting", message);
      this.timer = setTimeout(
        () => this.reconnect(),
        Math.min(1000 * 2 ** this.attempt++, 30_000),
      );
    } finally {
      clearTimeout(watchdog);
      controller.abort();
    }
  }
}
