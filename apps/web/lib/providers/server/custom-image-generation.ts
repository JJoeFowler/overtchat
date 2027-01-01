import "server-only";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import {
  customImageOptions,
  customImageSize,
} from "@/lib/model-config/image-options";
import { assertFetchedImageContent } from "@/lib/image-content";
import { MAX_BYTES_IMAGE } from "@/lib/extract";
import type { ImageConnection } from "./image-generation";

/**
 * Makes or edits an image with a server that speaks OpenAI's Images format, in
 * one request that waits for the result.
 *
 * A new image is asked for with JSON. An edit goes to another address as a
 * form, because the reference images travel as files. Options that an
 * administrator added go along, but can't replace the app's own fields.
 *
 * One image has to come back, inside the answer, as Base64 or as a `data:`
 * address. A web address is refused and never opened, and redirects are
 * refused, too. An answer that can't be read, such as one that isn't JSON, is
 * noted in the log.
 *
 * @param connection - The address, the key and the image options from the
 *   models page.
 * @param input - What to draw, and the images to change. None for a new image.
 * @param fetcher - Sends the request.
 * @param signal - Stops the request.
 * @returns The image with its type and the tokens it used. The cost is never
 *   known from here.
 * @throws {Error} When the server can't edit, refuses, can't be reached, or
 *   sends anything but one image.
 */
export async function runCustomImageProvider(
  connection: ImageConnection,
  input: { prompt: string; references: Uint8Array[] },
  fetcher: typeof fetch,
  signal: AbortSignal,
) {
  const options = customImageOptions(connection.providerOptions);
  if (input.references.length && !options.supportsEditing)
    throw new Error("This image provider does not support editing.");
  const size = customImageSize(options, input.references.length > 0);
  const body = {
    ...options.extraBody,
    model: connection.model,
    prompt: input.prompt,
    n: 1,
    ...(size === "auto" ? {} : { size }),
    response_format: options.responseFormat,
  };
  const headers: Record<string, string> = {};
  if (connection.apiKey?.trim())
    headers.Authorization = `Bearer ${connection.apiKey}`;
  let requestBody: BodyInit;
  if (input.references.length) {
    const form = new FormData();
    for (const [key, value] of Object.entries(body)) {
      form.set(key, typeof value === "string" ? value : JSON.stringify(value));
    }
    for (const [index, data] of input.references.entries()) {
      const mediaType = imageMediaType(data);
      form.append(
        "image[]",
        new Blob([Buffer.from(data)], { type: mediaType }),
        `reference-${index}.${mediaType.split("/")[1]}`,
      );
    }
    requestBody = form;
  } else {
    headers["Content-Type"] = "application/json";
    requestBody = JSON.stringify(body);
  }
  const response = await fetcher(
    `${connection.baseUrl.replace(/\/+$/, "")}/images/${input.references.length ? "edits" : "generations"}`,
    { method: "POST", headers, body: requestBody, signal, redirect: "error" },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Image provider request failed (HTTP ${response.status}).`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    noteErrorKind("images", "reading the image provider's answer failed", error);
    if (error instanceof SyntaxError)
      throw new Error("The image provider returned invalid JSON.");
    throw error;
  }
  const item = readSingleImageItem(payload);
  let encoded: string;
  let declaredMediaType: string | undefined;
  if ("b64_json" in item && typeof item.b64_json === "string") {
    encoded = item.b64_json;
  } else if ("url" in item && typeof item.url === "string") {
    const match =
      /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]*={0,2})$/.exec(
        item.url,
      );
    if (!match)
      throw new Error(
        "The image provider must return base64 image data or an inline image data URL.",
      );
    [, declaredMediaType, encoded] = match;
  } else throw new Error("The image provider did not return image data.");
  return {
    ...decodeImageData(encoded, declaredMediaType),
    usage: readImageUsage(payload as object),
    reportedCost: undefined,
  };
}

/** The one `data` item of an Images-style response; never more than one. */
export function readSingleImageItem(payload: unknown): object {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("data" in payload) ||
    !Array.isArray(payload.data) ||
    payload.data.length !== 1
  )
    throw new Error("The image provider must return exactly one image.");
  const item: unknown = payload.data[0];
  if (!item || typeof item !== "object")
    throw new Error("The image provider did not return an image.");
  return item;
}

/** Decodes base64 image bytes, bounding size and checking the raster signature. */
export function decodeImageData(encoded: string, declaredMediaType?: string) {
  if (
    !encoded ||
    encoded.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)
  )
    throw new Error("The image provider returned invalid base64 data.");
  if (encoded.length > Math.ceil(MAX_BYTES_IMAGE / 3) * 4)
    throw new Error("The generated image exceeds the upload size limit.");
  const data = Buffer.from(encoded, "base64");
  if (data.byteLength > MAX_BYTES_IMAGE)
    throw new Error("The generated image exceeds the upload size limit.");
  const mediaType = imageMediaType(data);
  if (declaredMediaType && mediaType !== declaredMediaType)
    throw new Error("The image provider returned mismatched image content.");
  return { data, mediaType };
}

/**
 * Token usage from an OpenAI Images response. Gateways that proxy image
 * models through chat billing report the chat field names instead.
 */
export function readImageUsage(payload: object) {
  const usage =
    "usage" in payload &&
    payload.usage &&
    typeof payload.usage === "object" &&
    !Array.isArray(payload.usage)
      ? (payload.usage as Record<string, unknown>)
      : undefined;
  if (!usage) return undefined;
  const count = (...keys: string[]) => {
    for (const key of keys) {
      const value = usage[key];
      if (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 0
      )
        return value;
    }
    return undefined;
  };
  const inputTokens = count("input_tokens", "prompt_tokens");
  const outputTokens = count("output_tokens", "completion_tokens");
  const totalTokens =
    count("total_tokens") ??
    (inputTokens !== undefined && outputTokens !== undefined
      ? inputTokens + outputTokens
      : undefined);
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined
  )
    return undefined;
  return { inputTokens, outputTokens, totalTokens };
}

export function imageMediaType(data: Uint8Array): string {
  for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
    try {
      assertFetchedImageContent(data, type);
      return type;
    } catch {
      /* Try the next supported signature. */
    }
  }
  throw new Error("The image provider returned unsupported image content.");
}
