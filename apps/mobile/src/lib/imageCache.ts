import { Image } from "expo-image";
import { noteError } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@/lib/noteFailures";

/**
 * Drops the images the image library keeps in memory and on disk. They are the
 * images of the account's chats and agent sessions, fetched with its session,
 * so the next account on this phone must not find them.
 *
 * Both caches are cleared at the same time and nobody waits for it. If one
 * fails, that is noted and the other goes on. The note about the disk leaves
 * the error's message out, because it can name a file.
 */
export function clearCachedImages(): void {
  void Image.clearMemoryCache().catch((error) =>
    noteError("app", "could not clear the pictures in memory", error),
  );
  void Image.clearDiskCache().catch((error) =>
    noteErrorKind("app", "could not clear the pictures on disk", error),
  );
}
