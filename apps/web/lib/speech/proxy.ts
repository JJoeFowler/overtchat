import "server-only";
import {
  speechErrorMessage,
  type SpeechErrorCode,
  type SpeechService,
} from "@overtchat/shared";
import { i18n } from "@overtchat/shared/i18n";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { note } from "@overtchat/shared/diagnostics";
import { getServerCapability } from "@/lib/db/serverCapabilities";

type SpeechConfig = Pick<
  ReturnType<typeof getServerCapability>,
  "provider" | "baseUrl" | "apiKey" | "model" | "voice"
>;

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_SPEECH_CHARS = 5_000;
const SPEECH_FORMATS = new Set(["aac", "flac", "mp3", "opus", "pcm", "wav"]);

function apiEndpoint(baseUrl: string, path: string): string {
  const normalized = baseUrl.replace(/\/$/u, "");
  return `${normalized}${normalized.endsWith("/v1") ? "" : "/v1"}${path}`;
}

function providerHeaders(apiKey: string | null): HeadersInit {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

function speechFailure(
  service: SpeechService,
  code: SpeechErrorCode,
  status: number,
): Response {
  const response = Response.json(
    { error: speechErrorMessage(service, i18n.t, code), code },
    {
      status,
      headers: { "Cache-Control": "no-store" },
    },
  );
  return response;
}

/**
 * Turns a speech provider's refusal into an answer that the apps can explain.
 *
 * The provider's own text is thrown away unread, because it can hold the key or
 * what was said. The log gets the service and the status. The answer tells
 * apart what the person can do something about: a wrong key, too many requests,
 * a timeout, and everything else as a fault of the provider.
 *
 * @param service - `stt` for dictation, `tts` for reading aloud.
 * @param response - The refusal. Its body is cancelled, so that the connection
 *   is free again.
 * @returns The answer for the app, with a code and a translated message.
 */
async function upstreamFailure(
  service: SpeechService,
  response: Response,
): Promise<Response> {
  await response.body?.cancel().catch(() => {});
  // Log status, never provider bodies, credentials, URLs, or submitted content.
  note("speech", "the speech provider refused a request", {
    service,
    status: response.status,
  });
  if (response.status === 401 || response.status === 403)
    return speechFailure(service, "speech_provider_auth", 502);
  if (response.status === 429)
    return speechFailure(service, "speech_rate_limited", 429);
  if (response.status === 408 || response.status === 504)
    return speechFailure(service, "speech_timeout", 504);
  return speechFailure(service, "speech_provider_error", 502);
}

/**
 * Sends a request to the speech provider. A refusal and a provider that can't
 * be reached both become an answer for the app. The second is noted in the log
 * here, the first in `upstreamFailure`.
 *
 * @param service - `stt` or `tts`.
 * @param request - The app's request. When it is cancelled, so is this one.
 * @param url - The provider's address.
 * @param init - The method, headers and body.
 * @returns The provider's answer if it is a good one, otherwise the app's
 *   error.
 * @throws {unknown} When the app cancelled. That isn't noted, since nothing
 *   failed.
 */
async function fetchSpeech(
  service: SpeechService,
  request: Request,
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    const response = await fetch(url, {
      ...init,
      signal: request.signal,
    });
    return response.ok ? response : upstreamFailure(service, response);
  } catch (error) {
    // A cancelled caller must not be reported as a service outage.
    if (request.signal.aborted) throw error;
    noteErrorKind("speech", "reaching the speech provider failed", error, { service });
    const code = "speech_unreachable";
    return speechFailure(service, code, 502);
  }
}

/**
 * Turns a recording into text with the speech service that an administrator
 * chose. The apps talk to this server and not to the service, so the key and
 * the address stay here.
 *
 * The size is checked twice. The header allows a refusal before anything is
 * loaded, but it can be missing or wrong, so the file itself counts in the end.
 * A recording that breaks off on its way is answered like a missing file, and
 * noted, unless the app cancelled.
 *
 * The service's answer is checked before it is passed on: unless plain text was
 * asked for, it must be JSON with a `text`. A service that answers with
 * something else, such as an error page with status 200, would otherwise look
 * like an empty dictation. An answer that isn't JSON is noted with its size.
 * JSON without a text is refused in the same way, but not noted. A connection
 * that breaks while the answer arrives is noted, too.
 *
 * @param request - The app's form with `file`, and optionally `language` and
 *   `response_format`.
 * @param capability - The service and its settings. Tests pass their own.
 * @returns The service's answer. 400 without a file, 413 above 25 MB, otherwise
 *   an error with a code that says what is wrong with the service.
 * @throws {unknown} When the app cancelled.
 */
export async function proxyTranscription(
  request: Request,
  capability: SpeechConfig = getServerCapability("stt"),
): Promise<Response> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_AUDIO_BYTES) {
    return new Response("Audio too large", { status: 413 });
  }
  const baseUrl =
    capability.provider === "bundled"
      ? process.env.OVERTCHAT_BUNDLED_STT_URL || "http://stt:5092"
      : capability.baseUrl || process.env.STT_URL;
  if (capability.provider === "disabled")
    return speechFailure("stt", "speech_disabled", 503);
  if (!baseUrl) return speechFailure("stt", "speech_not_configured", 503);
  const incoming = await request.formData().catch((error) => {
    // The answer below calls this a missing file, although it was cut off.
    if (!request.signal.aborted) noteErrorKind("speech", "a recording did not arrive whole", error);
    return null;
  });
  const file = incoming?.get("file");
  if (!(file instanceof File)) {
    return new Response("Missing audio file", { status: 400 });
  }
  if (file.size > MAX_AUDIO_BYTES) {
    return new Response("Audio too large", { status: 413 });
  }
  const outgoing = new FormData();
  outgoing.append("file", file, file.name);
  outgoing.append("model", capability.model ?? "parakeet-tdt-0.6b-v3");
  const responseFormat = incoming?.get("response_format");
  if (responseFormat === "json" || responseFormat === "text") {
    outgoing.append("response_format", responseFormat);
  }
  const language = incoming?.get("language");
  if (typeof language === "string" && language.trim()) {
    outgoing.append("language", language.trim());
  }
  const upstream = await fetchSpeech(
    "stt",
    request,
    apiEndpoint(baseUrl, "/audio/transcriptions"),
    {
      method: "POST",
      body: outgoing,
      headers: providerHeaders(
        capability.provider === "bundled"
          ? process.env.OVERTCHAT_BUNDLED_SPEECH_TOKEN || null
          : capability.apiKey,
      ),
    },
  );
  if (!upstream.ok) return upstream;
  try {
    const bytes = await upstream.arrayBuffer();
    const contentType =
      upstream.headers.get("content-type") ?? "application/json";
    if (responseFormat !== "text") {
      let result: unknown;
      try {
        result = JSON.parse(new TextDecoder().decode(bytes));
      } catch (error) {
        noteErrorKind("speech", "the speech provider's answer could not be read", error, {
          service: "stt", size: bytes.byteLength,
        });
        /* Invalid provider response. */
      }
      if (
        !result ||
        typeof result !== "object" ||
        !("text" in result) ||
        typeof result.text !== "string"
      ) {
        return speechFailure("stt", "speech_invalid_response", 502);
      }
    }
    return new Response(bytes, {
      headers: { "Content-Type": contentType, "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (request.signal.aborted) throw error;
    noteErrorKind("speech", "reading the speech provider's answer failed", error, { service: "stt" });
    return speechFailure("stt", "speech_unreachable", 502);
  }
}

export async function proxySpeech(
  request: Request,
  defaultFormat: "mp3" | "pcm",
  capability: SpeechConfig = getServerCapability("tts"),
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    input?: string;
    text?: string;
    voice?: string;
    response_format?: string;
  } | null;
  const rawInput = body?.input ?? body?.text;
  const input = typeof rawInput === "string" ? rawInput.trim() : "";
  if (!input) return new Response("Missing text", { status: 400 });
  if (input.length > MAX_SPEECH_CHARS) {
    return new Response(`Text exceeds ${MAX_SPEECH_CHARS} chars`, {
      status: 413,
    });
  }
  const baseUrl =
    capability.provider === "bundled"
      ? process.env.OVERTCHAT_BUNDLED_TTS_URL || "http://kokoro:8880"
      : capability.baseUrl || process.env.KOKORO_URL;
  if (capability.provider === "disabled")
    return speechFailure("tts", "speech_disabled", 503);
  if (!baseUrl) return speechFailure("tts", "speech_not_configured", 503);
  const requestedFormat = body?.response_format;
  const responseFormat =
    requestedFormat && SPEECH_FORMATS.has(requestedFormat)
      ? requestedFormat
      : defaultFormat;
  const upstream = await fetchSpeech(
    "tts",
    request,
    apiEndpoint(baseUrl, "/audio/speech"),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...providerHeaders(
          capability.provider === "bundled"
            ? process.env.OVERTCHAT_BUNDLED_SPEECH_TOKEN || null
            : capability.apiKey,
        ),
      },
      body: JSON.stringify({
        model: capability.model ?? "kokoro",
        voice: body?.voice ?? capability.voice ?? "af_heart",
        input,
        response_format: responseFormat,
        stream: true,
      }),
    },
  );
  if (!upstream.ok) return upstream;
  const contentType =
    upstream.headers.get("content-type") ?? "application/octet-stream";
  if (
    !upstream.body ||
    (!contentType.startsWith("audio/") &&
      !contentType.startsWith("application/octet-stream"))
  ) {
    await upstream.body?.cancel().catch(() => {});
    return speechFailure("tts", "speech_invalid_response", 502);
  }
  return new Response(upstream.body, {
    headers: {
      "Content-Type":
        upstream.headers.get("content-type") ?? "application/octet-stream",
      "Cache-Control": "no-store",
    },
  });
}
