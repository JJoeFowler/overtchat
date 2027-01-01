/**
 * Finds out what kind of file the photo picker really handed over, so that a
 * photo is uploaded under a type and a name that fit its bytes.
 */

import { Platform } from "react-native";
import type { PickedFile } from "./useAttachments";

/**
 * The types a copy can be sent as, by extension. An extension that isn't here
 * says nothing reliable about the copy.
 */
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/**
 * Describes a photo as it will be uploaded. The picker hands over a copy, and
 * that copy can be another kind of file than the original, whose name and type
 * are still reported. A HEIC photo converted to JPEG, for example, would arrive
 * as "image/heic", and the server would refuse it or fail to read it.
 *
 * 1. The extension of the copy's own file name says what it is. On an iPhone,
 *    that is right. Android writes a JPEG for anything but a PNG, even when the
 *    copy is called .webp or .gif, so there every extension but .png counts as
 *    .jpg.
 * 2. If that extension is unknown or missing, as with a `content://` address,
 *    the picker's word is all there is, and JPEG if it gives none.
 * 3. The original name is kept if it fits the type. Otherwise its extension is
 *    replaced, so that the name doesn't contradict the bytes.
 *
 * Nothing is read from the disk; only names are looked at.
 *
 * @param asset - What the picker returned. `uri` is the copy, `fileName` and
 *   `mimeType` are about the original.
 * @returns The file for `uploadFile`. Without an original name, its name is the
 *   copy's, or "image.jpg".
 */
export function pickedImage(asset: {
  uri: string;
  fileName?: string | null;
  mimeType?: string;
}): PickedFile {
  const copy = asset.uri.split("?")[0]!.split("/").pop() ?? "";
  const copied = extensionOf(copy);
  const extension =
    Platform.OS === "android" && copied && copied !== "png" ? "jpg" : copied;
  const type = IMAGE_TYPES[extension];
  const name = asset.fileName ?? (copy || "image.jpg");
  if (!type) {
    return { uri: asset.uri, name, type: asset.mimeType ?? "image/jpeg" };
  }
  const named = IMAGE_TYPES[extensionOf(name)] === type;
  return {
    uri: asset.uri,
    name: named ? name : `${name.replace(/\.[^.]*$/, "")}.${extension}`,
    type,
  };
}

/**
 * Takes the extension from a file name.
 *
 * @param name - A name without folders.
 * @returns It in small letters and without the dot, or an empty text if there
 *   is no dot.
 */
function extensionOf(name: string): string {
  return name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
}
