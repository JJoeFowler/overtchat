import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { shrinkImage } from "./shrink-image";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";

const notes = collectNotes();

/**
 * Makes a picture of one color. Its content doesn't matter here, only its size
 * and format.
 *
 * @param width - In pixels.
 * @param height - In pixels.
 * @returns The picture, still to be given a format.
 */
function picture(width: number, height: number) {
  return sharp({
    create: { width, height, channels: 3, background: "#4477aa" },
  });
}

/**
 * A large photo costs more than a small one with every message. Shrinking it
 * must not change anything else that the model sees.
 */
describe("shrinking images for the model", () => {
  /**
   * A picture that is squeezed, or that has another format than the message
   * says, would be misread or refused.
   */
  it.each([
    ["image/jpeg", "jpeg"],
    ["image/png", "png"],
    ["image/webp", "webp"],
  ] as const)("shrinks %s and keeps its shape and format", async (type, format) => {
    // Arrange: a photo in the size of a phone's camera.
    const original = await picture(4_000, 3_000).toFormat(format).toBuffer();
    const smaller = await sharp(await shrinkImage(original, type, 1_536)).metadata();
    expect(smaller).toMatchObject({ width: 1_536, height: 1_152, format });
  });

  /**
   * Phones save a photo as the camera saw it, with a mark that says how to turn
   * it. Shrinking removes the mark, so the photo has to be turned first, or the
   * model would see it lying on its side.
   */
  it("turns a photo that was saved sideways", async () => {
    // Arrange: a wide photo with the mark to turn it by a quarter.
    const original = await picture(4_000, 3_000)
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    // Act: shrink it.
    const smaller = await sharp(
      await shrinkImage(original, "image/jpeg", 1_536),
    ).metadata();
    // Assert: it is upright now, and has no mark that would turn it again.
    expect(smaller).toMatchObject({ width: 1_152, height: 1_536 });
    expect(smaller.orientation).toBeUndefined();
  });

  /**
   * The photo is sent again with every message. Other bytes would make the
   * provider charge the chat from there on in full.
   */
  it("gives the same bytes every time, so the cached chat stays valid", async () => {
    const original = await picture(4_000, 3_000).jpeg().toBuffer();
    const first = await shrinkImage(original, "image/jpeg", 1_024);
    expect(await shrinkImage(original, "image/jpeg", 1_024)).toEqual(first);
  });

  /**
   * Shrinking is an extra. Where there is nothing to gain, or it can't be done,
   * the original has to come back as it was, and not an error.
   */
  it("leaves an image within the limit, a GIF and a broken file alone", async () => {
    // Arrange, Act and Assert: an image that is small enough.
    const small = await picture(800, 600).jpeg().toBuffer();
    expect(await shrinkImage(small, "image/jpeg", 1_536)).toBe(small);

    // Arrange, Act and Assert: a GIF, although it is larger than the limit,
    // since it would lose its animation.
    const gif = await picture(2_000, 1_000).gif().toBuffer();
    expect(await shrinkImage(gif, "image/gif", 1_536)).toBe(gif);

    // Arrange, Act and Assert: a file that isn't an image. This one is noted,
    // since it wasn't left alone on purpose.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = Buffer.from("not an image");
    expect(await shrinkImage(broken, "image/jpeg", 1_536)).toBe(broken);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    expectNote(notes, "uploads", "making an image smaller failed", {
      mediaType: "image/jpeg", error: "Error",
    });
  });
});
