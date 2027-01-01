"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { Button } from "@/components/ui/button";
import { getApiOrigin } from "@/lib/api-url";
import { desktopBridge } from "@/lib/desktop";

/**
 * The page shown when the app itself could not be shown, such as when a route's
 * guard or its rendering failed.
 *
 * @remarks
 * Recovery must remain available even when route guards never render the UI, so
 * this page needs nothing from the rest of the app. "Try again" reloads the
 * whole page, and the desktop app also offers another server, in case the
 * address is what's wrong. The desktop app names the server's address. The
 * error's message is on the page only behind "details".
 *
 * The error is noted once for each error, in an effect rather than while
 * rendering, because React may render the same error several times.
 *
 * @param props.error - Whatever was thrown. Anything that isn't an `Error`
 *   still shows the page, only without the details.
 */
export function AppError({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const bridge = desktopBridge();
  const origin = getApiOrigin();
  const [changing, setChanging] = useState(false);
  const [changeError, setChangeError] = useState("");

  useEffect(() => noteErrorKind("page", "the app could not be shown", error), [error]);

  /**
   * Asks the desktop app to choose another server. The button is off while it
   * runs. A failure is noted and shown under the buttons, and the button works
   * again afterwards.
   */
  async function changeServer() {
    setChanging(true);
    setChangeError("");
    try {
      await bridge?.changeServer();
    } catch (error) {
      noteErrorKind("desktop", "changing the server failed", error);
      setChangeError(t("app.error.changeServerError"));
    } finally {
      setChanging(false);
    }
  }

  return (
    <AuthFrame>
      <section className="space-y-5" aria-labelledby="app-error-title">
        <header>
          <h1 id="app-error-title" className="text-xl font-semibold tracking-tight">{t("app.error.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("app.error.description")}
          </p>
          {bridge && origin && <p className="mt-2 break-all text-sm text-muted-foreground">{t("app.error.server", { origin })}</p>}
        </header>
        <div className="flex flex-col gap-2">
          {/* A full reload also reruns the desktop's compatibility/connection check. */}
          <Button onClick={() => window.location.reload()}>{t("common.actions.tryAgain")}</Button>
          {bridge && (
            <Button variant="outline" disabled={changing} onClick={() => void changeServer()}>
              {changing ? t("app.error.changingServer") : t("app.error.changeServer")}
            </Button>
          )}
        </div>
        {changeError && <p role="alert" className="text-sm text-destructive">{changeError}</p>}
        {error instanceof Error && (
          <details className="text-sm text-muted-foreground">
            <summary className="cursor-pointer">{t("app.error.details")}</summary>
            <p className="mt-2 break-words whitespace-pre-wrap">{error.message}</p>
          </details>
        )}
      </section>
    </AuthFrame>
  );
}
