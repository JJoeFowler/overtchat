/**
 * Makes the smaller copies of photos that models get. Models charge for an
 * image by its width and height, and a phone's photo has many times the pixels
 * that are needed to see what is on it.
 */

import "server-only";
import sharp from "sharp";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";

/**
 * High enough that small print stays readable. The quality does not change the
 * price: models charge for an image's width and height.
 */
const QUALITY = 90;

/**
 * Makes an image at most `maxSide` pixels long on its longest side, keeping its
 * shape and format. A smaller image comes back untouched, and so does one that
 * cannot be read here, which is left for the provider to judge. That failure is
 * noted in the log with the type and size.
 *
 * The same image and limit always give the same bytes. Providers only reuse
 * their cached copy of a chat while everything in it stays exactly the same.
 *
 * The limit is compared with the image as it is stored. Whether it still has to
 * be turned makes no difference, since only the longest side counts.
 *
 * @param bytes - The image as it was uploaded.
 * @param mediaType - Its type. Anything but JPEG, PNG and WebP is returned as
 *   it is.
 * @param maxSide - The longest side in pixels, at least 1.
 * @returns The smaller copy, or `bytes` itself when nothing was changed. It
 *   doesn't reject.
 */
export async function shrinkImage(
  bytes: Buffer,
  mediaType: string,
  maxSide: number,
): Promise<Buffer> {
  // Left out: GIF, which would lose its animation.
  if (!["image/jpeg", "image/png", "image/webp"].includes(mediaType)) {
    return bytes;
  }

  try {
    const { width, height } = await sharp(bytes).metadata();
    if (Math.max(width, height) <= maxSide) return bytes;

    // Phones save a photo sideways with a note on how to turn it. That note is
    // lost here, so the photo itself is turned first.
    const smaller = sharp(bytes)
      .autoOrient()
      .resize({ width: maxSide, height: maxSide, fit: "inside" });

    if (mediaType === "image/png") return await smaller.png().toBuffer();
    if (mediaType === "image/webp") {
      return await smaller.webp({ quality: QUALITY }).toBuffer();
    }
    return await smaller.jpeg({ quality: QUALITY }).toBuffer();
  } catch (error) {
    noteErrorKind("uploads", "making an image smaller failed", error, { mediaType, size: bytes.length });
    console.error("[uploads] could not shrink an image", error);
    return bytes;
  }
}
