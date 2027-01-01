import "server-only";
import type { CodeExecutionCapability } from "@overtchat/shared";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";

/** What the sandbox reports about itself at /healthz. */
export interface SandboxInfo {
  tier: string;
  version: string;
  packages: Record<string, string>;
  tools: string[];
  skills: Array<{ name: string; description: string; path: string }>;
  limits: {
    timeout_seconds: number;
    max_timeout_seconds: number;
    max_input_bytes: number;
    max_output_files: number;
    max_output_bytes: number;
  };
}

export type SandboxStatus =
  | { state: "not-installed" }
  | { state: "unreachable"; error: string }
  | { state: "available"; info: SandboxInfo };

export interface SandboxFile {
  name: string;
  data: string;
}

export interface SandboxRunResult {
  exit_code: number | null;
  signal: string | null;
  timed_out: boolean;
  duration_ms: number;
  stdout: string;
  stdout_truncated: boolean;
  stderr: string;
  stderr_truncated: boolean;
  files: Array<{
    path: string;
    name: string;
    size: number;
    media_type: string;
    data: string;
  }>;
  skipped_files: Array<{ path: string; reason: string }>;
}

export class SandboxError extends Error {}

const HEALTH_TIMEOUT_MS = 3_000;
const AVAILABLE_TTL_MS = 60_000;
const UNAVAILABLE_TTL_MS = 10_000;

let cached: { status: SandboxStatus; expires: number } | undefined;
let pending: Promise<SandboxStatus> | undefined;

function sandboxUrl(): string | null {
  const url = process.env.SANDBOX_URL?.trim();
  return url ? url.replace(/\/+$/, "") : null;
}

function headers(): Record<string, string> {
  const token = process.env.SANDBOX_TOKEN?.trim();
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

/** Installed when the operator points the app at a sandbox (SANDBOX_URL). */
export function isSandboxInstalled(): boolean {
  return Boolean(sandboxUrl());
}

/**
 * Asks the sandbox whether it works and what it can do.
 *
 * What is missing in the answer or has another form gets a replacement, because
 * the sandbox is a separate program that can be older or newer than this
 * server.
 *
 * @returns `not-installed` without an address, `unreachable` with the reason
 *   when it doesn't answer in time or isn't well, otherwise `available` with
 *   its programs and limits. Never rejects. A request that failed is noted in
 *   the log, an answer that says it isn't well is not.
 */
async function probe(): Promise<SandboxStatus> {
  const url = sandboxUrl();
  if (!url) return { state: "not-installed" };
  try {
    const response = await fetch(`${url}/healthz`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      cache: "no-store",
    });
    const body = (await response.json().catch(() => ({}))) as Partial<
      SandboxInfo & { status: string; error: string }
    >;
    if (!response.ok || body.status !== "ok") {
      return {
        state: "unreachable",
        error: body.error ?? `The sandbox health check returned HTTP ${response.status}.`,
      };
    }
    return {
      state: "available",
      info: {
        tier: typeof body.tier === "string" ? body.tier : "slim",
        version: typeof body.version === "string" ? body.version : "unknown",
        packages: body.packages && typeof body.packages === "object" ? body.packages : {},
        tools: Array.isArray(body.tools) ? body.tools.filter((tool) => typeof tool === "string") : [],
        skills: Array.isArray(body.skills)
          ? body.skills.filter(
              (skill) =>
                typeof skill?.name === "string" &&
                typeof skill.description === "string" &&
                typeof skill.path === "string",
            )
          : [],
        limits: {
          timeout_seconds: 60,
          max_timeout_seconds: 300,
          max_input_bytes: 100 * 1024 * 1024,
          max_output_files: 20,
          max_output_bytes: 50 * 1024 * 1024,
          ...(body.limits ?? {}),
        },
      },
    };
  } catch (error) {
    noteErrorKind("sandbox", "asking whether the sandbox works failed", error);
    return {
      state: "unreachable",
      error: error instanceof Error ? error.message : "The sandbox is unreachable.",
    };
  }
}

/**
 * Sandbox health, cached briefly so chat requests do not each probe it.
 * `fresh` probes now and updates the cache.
 */
export async function getSandboxStatus({ fresh = false } = {}): Promise<SandboxStatus> {
  if (!fresh && cached && cached.expires > Date.now()) return cached.status;
  pending ??= probe().then((status) => {
    cached = {
      status,
      expires:
        Date.now() +
        (status.state === "available" ? AVAILABLE_TTL_MS : UNAVAILABLE_TTL_MS),
    };
    pending = undefined;
    return status;
  });
  return pending;
}

/** Forget the cached status, for example after a failed run. */
export function invalidateSandboxStatus(): void {
  cached = undefined;
}

/** Reported fresh, so starting or stopping the sandbox shows immediately. */
export async function getCodeExecutionCapability(): Promise<CodeExecutionCapability> {
  const status = await getSandboxStatus({ fresh: true });
  if (status.state === "available") {
    return {
      installed: true,
      available: true,
      tier: status.info.tier,
      unavailableReason: null,
    };
  }
  return {
    installed: status.state !== "not-installed",
    available: false,
    unavailableReason: status.state,
  };
}

/**
 * Runs Python code in the sandbox and waits for the result.
 *
 * If the sandbox can't be reached or has a fault of its own, its remembered
 * status is thrown away, so that it is asked again before the next use.
 *
 * @param request - The code, the files it may read, and a time limit in
 *   seconds, if any.
 * @param signal - Stops the request.
 * @returns What the code printed and the files it made. Code that fails is a
 *   result like any other, with its exit code and errors.
 * @throws {SandboxError} When there is no sandbox, it can't be reached, which
 *   is noted in the log, it refuses, or its answer can't be read.
 * @throws {unknown} The signal's reason, when it stopped the request before
 *   the whole answer was there. That isn't noted.
 */
export async function runInSandbox(
  request: { code: string; files: SandboxFile[]; timeoutSeconds?: number },
  signal?: AbortSignal,
): Promise<SandboxRunResult> {
  const url = sandboxUrl();
  if (!url) throw new SandboxError("Code execution is not configured.");
  let response: Response;
  try {
    response = await fetch(`${url}/run`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        code: request.code,
        language: "python",
        files: request.files,
        ...(request.timeoutSeconds ? { timeout_seconds: request.timeoutSeconds } : {}),
      }),
      signal,
      cache: "no-store",
    });
  } catch (error) {
    signal?.throwIfAborted();
    noteErrorKind("sandbox", "reaching the sandbox failed", error);
    invalidateSandboxStatus();
    throw new SandboxError(
      `The code sandbox is unreachable${error instanceof Error ? `: ${error.message}` : "."}`,
    );
  }
  const body = (await response.json().catch(() => null)) as
    | (SandboxRunResult & { error?: string })
    | null;
  // Stopped while the answer was read: that is no answer, and no failure.
  signal?.throwIfAborted();
  if (!response.ok || !body) {
    if (response.status >= 500) invalidateSandboxStatus();
    throw new SandboxError(
      body?.error ?? `The code sandbox returned HTTP ${response.status}.`,
    );
  }
  return body;
}

/** Test seam: reset the module cache between cases. */
export function resetSandboxStatusForTests(): void {
  cached = undefined;
  pending = undefined;
}
