"use client";

import { useEffect, useState } from "react";
import type { TFunction } from "i18next";
import type { DesktopUpdateState } from "@overtchat/shared/desktop";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { desktopBridge } from "@/lib/desktop";

/**
 * The state of the desktop app's own update, kept up to date.
 *
 * It listens first and then asks for the current state. A change can arrive
 * before the answer, and then the answer is older and is ignored. A failed
 * question is noted in the log, and the next change still arrives.
 *
 * @returns The state. Null in a browser, and until the app has answered.
 */
export function useDesktopUpdate(): DesktopUpdateState | null {
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge) return;
    let active = true;
    let receivedEvent = false;
    const unsubscribe = bridge.onUpdateState((next) => {
      receivedEvent = true;
      if (active) setState(next);
    });
    void bridge.getUpdateState().then((next) => {
      if (active && !receivedEvent) setState(next);
    }).catch((error) => {
      noteErrorKind("desktop", "reading the update state failed", error);
      // The app can be closing; a later state event will refresh the UI.
    });
    return () => { active = false; unsubscribe(); };
  }, []);
  return state;
}

export function desktopUpdateLabel(
  state: DesktopUpdateState | null,
  t: TFunction,
): string {
  switch (state?.status) {
    case "checking": return t("app.desktopUpdate.checking");
    case "available": return t("app.desktopUpdate.available");
    case "downloading": return t("app.desktopUpdate.downloading", { percent: state.downloadPercent ?? 0 });
    case "ready": return t("app.desktopUpdate.ready");
    case "installing": return t("app.desktopUpdate.installing");
    case "error": return t("app.desktopUpdate.error");
    case "blocked": return t("app.desktopUpdate.blocked");
    case "unsupported": return t("app.desktopUpdate.unsupported");
    default: return t("app.desktopUpdate.check");
  }
}
