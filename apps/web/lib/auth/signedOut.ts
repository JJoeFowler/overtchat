import { noteErrorKind } from "@overtchat/shared/note-error-kind";

/**
 * The entry in the tab's storage. It only exists while the person has signed
 * out.
 */
const KEY = "overtchat:signed-out";

/**
 * Remembers, for this tab, that the person chose to sign out, so the login page
 * doesn't send them straight back in through the identity provider.
 *
 * It uses the storage of the tab, which ends with it, so a new tab signs in by
 * itself again. A failure is noted in the log and otherwise ignored.
 */
export function rememberSignedOut() {
  try {
    sessionStorage.setItem(KEY, "1");
  } catch (error) {
    noteErrorKind("storage", "writing to the browser's storage failed", error, { used: "sign-out" });
    // Storage is unavailable: the login page then acts as on a first visit.
  }
}

/**
 * Whether the person signed out in this tab.
 *
 * @returns False when nothing was remembered, and also when the storage can't
 *   be read. The login page then goes on as on a first visit. The failure is
 *   noted in the log.
 */
export function signedOutHere(): boolean {
  try {
    return sessionStorage.getItem(KEY) === "1";
  } catch (error) {
    noteErrorKind("storage", "reading the browser's storage failed", error, { used: "sign-out" });
    return false;
  }
}

/**
 * Forgets the sign-out, so that this tab may sign in by itself again. A failure
 * is noted in the log and otherwise ignored.
 */
export function forgetSignedOut() {
  try {
    sessionStorage.removeItem(KEY);
  } catch (error) {
    noteErrorKind("storage", "writing to the browser's storage failed", error, { used: "sign-out" });
    // Nothing was remembered.
  }
}
