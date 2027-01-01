import { apiError } from "@overtchat/shared";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { auth } from "@/lib/auth/server";
import { serverCapabilityInputSchema } from "@/lib/capabilities/schema";
import { getServerCapability } from "@/lib/db/serverCapabilities";
import { proxySpeech, proxyTranscription } from "@/lib/speech/proxy";

// One second of silent, mono PCM audio at 16 kHz. No microphone is needed.
function silentWav(): Uint8Array<ArrayBuffer> {
  const audio = Buffer.alloc(44 + 32_000);
  audio.write("RIFF", 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write("WAVEfmt ", 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(16_000, 24);
  audio.writeUInt32LE(32_000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write("data", 36);
  audio.writeUInt32LE(32_000, 40);
  return new Uint8Array(audio);
}

/**
 * Tries out the settings of a speech service before they are saved.
 *
 * `id` is "tts" for reading aloud or "stt" for writing down speech (404
 * otherwise), and only administrators may test (401, 403). The settings in the
 * body are checked first, so that a missing address, model or voice gets its
 * own sentence (400), and so does a bundled service that isn't installed (409).
 * A key that was left empty means the stored one, which the form never gets to
 * see.
 *
 * The test is a real request through the same functions that the app uses
 * later: a short sentence to speak, or a second of silence to write down. It
 * may take a minute, and ends early when the person leaves.
 *
 * An answer with a good status isn't enough, because many wrong addresses
 * answer with a web page. Audio must be named as such and have at least one
 * byte, after which the rest is given up. A transcript must have a text, which
 * may be empty, as silence has no words.
 *
 * A failure is noted in the log with the service and whether time ran out, and
 * answered as 502. An error status of the provider is passed on with an
 * explanation instead.
 *
 * @param request - The request with the settings as JSON.
 * @param params - The service's id from the address.
 * @returns 200 with a sentence for the form, or one of the errors above.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  if (session.user.role !== "admin") {
    return new Response("Forbidden", { status: 403 });
  }
  const { id } = await params;
  if (id !== "tts" && id !== "stt") {
    return new Response("Not found", { status: 404 });
  }
  const parsed = serverCapabilityInputSchema.safeParse({
    ...(await request.json().catch(() => null)),
    id,
  });
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid capability." },
      { status: 400 },
    );
  }
  const draft = parsed.data;
  if (draft.provider === "disabled") {
    return Response.json(
      { error: "Choose a speech provider to test." },
      { status: 400 },
    );
  }
  if (draft.provider === "openai-compatible") {
    const error =
      !draft.baseUrl || !/^https?:\/\//iu.test(draft.baseUrl)
        ? "Enter an HTTP or HTTPS API base URL."
        : !draft.model?.trim()
          ? "Enter the provider model name."
          : id === "tts" && !draft.voice?.trim()
            ? "Enter the default voice."
            : null;
    if (error) return Response.json({ error }, { status: 400 });
  }
  const current = getServerCapability(id);
  if (draft.provider === "bundled" && !current.bundledInstalled) {
    return Response.json(
      { error: `${id} is not installed on this server. Run: overtchat setup` },
      { status: 409 },
    );
  }
  const capability = { ...draft, apiKey: draft.apiKey || current.apiKey };
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]);
  try {
    let response: Response;
    if (id === "tts") {
      response = await proxySpeech(
        new Request(request.url, {
          method: "POST",
          body: JSON.stringify({ input: "OvertChat connection test." }),
          signal,
        }),
        "mp3",
        capability,
      );
    } else {
      const body = new FormData();
      body.set(
        "file",
        new Blob([silentWav()], { type: "audio/wav" }),
        "test.wav",
      );
      body.set("response_format", "json");
      response = await proxyTranscription(
        new Request(request.url, {
          method: "POST",
          body,
          signal,
        }),
        capability,
      );
    }
    if (!response.ok) {
      const failure = apiError(response.status, await response.text().catch(() => ""), "Could not connect to the provider.", id);
      return Response.json({ error: failure.message, code: failure.code }, { status: failure.status });
    }
    if (id === "tts") {
      const contentType = response.headers.get("content-type") ?? "";
      if (
        !contentType.startsWith("audio/") &&
        !contentType.startsWith("application/octet-stream")
      ) {
        await response.body?.cancel();
        throw new Error(
          "The provider did not return audio. Check the API base URL.",
        );
      }
      const reader = response.body?.getReader();
      try {
        const chunk = await reader?.read();
        if (!chunk?.value?.byteLength)
          throw new Error("The provider returned empty audio.");
      } finally {
        await reader?.cancel();
      }
    } else {
      const body = await response.json().catch(() => null);
      if (typeof body?.text !== "string") {
        throw new Error(
          "The provider did not return a transcription response. Check the API base URL.",
        );
      }
    }
    return Response.json({
      message:
        id === "tts"
          ? "Connection successful. The provider returned audio."
          : "Connection successful. The provider accepted the test audio.",
    });
  } catch (error) {
    noteErrorKind("speech", "testing a speech service failed", error, {
      service: id, timedOut: signal.aborted,
    });
    return Response.json(
      {
        error: signal.aborted
          ? "The connection test timed out or was cancelled."
          : error instanceof Error
            ? error.message
            : "Could not connect to the provider.",
      },
      { status: 502 },
    );
  }
}
