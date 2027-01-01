import "server-only";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import {
  discardIntegrationAccessToken,
  getIntegrationAccessToken,
} from "@/lib/integrations/connections";
import {
  IntegrationError,
  IntegrationReconnectError,
} from "@/lib/integrations/errors";
import { googleUrl } from "@/lib/integrations/google/oauth";
import type { IntegrationId } from "@/lib/integrations/schema";

const REQUEST_TIMEOUT_MS = 20_000;

/** One of Google's APIs, and how its failures are worded. */
export interface GoogleService {
  integrationId: IntegrationId;
  /** The product's name, as its errors call it. */
  name: string;
  /** Read by the person in a failed step and by the model, which passes it on. */
  reconnectMessage: string;
  notFoundMessage: string;
}

async function accessToken(
  userId: string,
  service: GoogleService,
): Promise<string> {
  try {
    return await getIntegrationAccessToken(userId, service.integrationId);
  } catch (error) {
    if (error instanceof IntegrationReconnectError) {
      throw new IntegrationReconnectError(service.reconnectMessage);
    }
    throw error;
  }
}

/**
 * Calls one of Google's APIs as the user. A response without a body is
 * `undefined`.
 *
 * A token can become invalid before its time, for example when the person
 * changes the password. So after the first refusal the token is thrown away and
 * the request sent once more with a new one. A second refusal is an error.
 *
 * A stop by the person is passed on as it is. If Google can't be reached, that
 * is noted in the log with the service's name, but not with the address, which
 * can hold what was searched for.
 *
 * @param userId - The person whose account is used.
 * @param service - Which API, and how its errors are worded.
 * @param url - The full address with its query.
 * @param options - The method, the body, which is sent as JSON, and a signal to
 *   stop. It also ends by itself after 20 seconds.
 * @returns Google's answer. Its form isn't checked.
 * @throws {IntegrationReconnectError} When the person has to sign in again.
 * @throws {IntegrationError} When Google can't be reached or refuses, or
 *   nothing is connected, in words that the person and the model can use.
 * @throws {unknown} The stop's own reason, or a `SyntaxError` for an answer that
 *   isn't valid JSON.
 */
export async function googleRequest<T>(
  userId: string,
  service: GoogleService,
  url: string,
  options: {
    /** Defaults to POST with a body and GET without one. */
    method?: "PATCH" | "DELETE";
    body?: unknown;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  // A token Google refuses is refreshed once: the grant may still be good.
  for (let attempt = 0; ; attempt += 1) {
    const token = await accessToken(userId, service);
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(googleUrl(url), {
        method: options.method ?? (options.body === undefined ? "GET" : "POST"),
        headers: {
          Authorization: `Bearer ${token}`,
          ...(options.body === undefined
            ? {}
            : { "Content-Type": "application/json" }),
        },
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal
          ? AbortSignal.any([timeout, options.signal])
          : timeout,
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      noteErrorKind("integrations", "reaching a Google service failed", error, {
        service: service.integrationId,
      });
      throw new IntegrationError(
        `Could not reach ${service.name}. Try again.`,
        502,
      );
    }
    if (response.status === 401 && attempt === 0) {
      discardIntegrationAccessToken(userId, service.integrationId, token);
      continue;
    }
    if (!response.ok) throw await requestError(service, response);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
}

async function requestError(
  service: GoogleService,
  response: Response,
): Promise<IntegrationError> {
  const body = (await response.json().catch(() => null)) as {
    error?: { message?: unknown };
  } | null;
  const detail =
    typeof body?.error?.message === "string" ? body.error.message : "";
  // Google answers 410 for something that was there and has been deleted.
  if (response.status === 404 || response.status === 410) {
    return new IntegrationError(service.notFoundMessage, 404);
  }
  if (response.status === 429) {
    // Google names the limit that was reached, which tells one from another.
    return new IntegrationError(
      `${service.name} is limiting requests for this account. Try again in a minute.${detail ? ` Google said: ${detail}` : ""}`,
      429,
    );
  }
  if (response.status === 403) {
    return new IntegrationError(
      `${service.name} refused the request${detail ? `: ${detail}` : "."}`,
      403,
    );
  }
  return new IntegrationError(
    `${service.name} returned an error${detail ? `: ${detail}` : "."}`,
    502,
  );
}
