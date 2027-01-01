"use client";

import { useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useTranslation } from "react-i18next";
import { Download, LoaderCircle, RotateCw, TriangleAlert } from "lucide-react";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { Button, buttonVariants } from "@/components/ui/button";
import { UpdateActionTooltip } from "@/components/UpdateActionTooltip";
import { toast } from "@/components/ui/toast";
import { desktopBridge } from "@/lib/desktop";
import { getErrorMessage } from "@/lib/errors";
import { desktopUpdateLabel, useDesktopUpdate } from "@/lib/useDesktopUpdate";
import { motionClasses } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * The button that checks for, downloads and installs an update of the desktop
 * app: one button whose meaning follows the update's state.
 *
 * @remarks
 * The desktop app owns the update and reports its state; this component only
 * shows it and passes on clicks. In a browser there is no state, so nothing is
 * drawn. The sidebar also hides it while there's nothing to do (idle, checking
 * or unsupported). The settings page keeps it visible, with its words, so that
 * a person can check by hand.
 *
 * The button is off while a click is being handled and while the app is
 * checking, downloading or installing. An app that can't update itself gets a
 * link to the downloads page instead of a button.
 *
 * @param props.alwaysVisible - Show the button, with a text, even when there is
 *   nothing to do. Off by default, for the sidebar.
 * @param props.onServerUpdate - Opens the server's update instructions. Used
 *   when the app's update is blocked until the server is updated. Without it, a
 *   message explains the block.
 */
export function DesktopUpdateAction({ alwaysVisible = false, onServerUpdate }: {
  alwaysVisible?: boolean;
  onServerUpdate?: () => void;
}) {
  const { t } = useTranslation();
  const state = useDesktopUpdate();
  const [pending, setPending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  if (!state || (!alwaysVisible && ["idle", "checking", "unsupported"].includes(state.status))) return null;
  const ready = state.status === "ready";
  const downloading = state.status === "downloading";
  const busy = pending || ["checking", "downloading", "installing"].includes(state.status);
  const label = desktopUpdateLabel(state, t);
  const text = downloading || state.status === "installing" ? label
    : state.status === "error" ? t("common.actions.retry")
      : alwaysVisible ? state.status === "available" ? t("app.desktopUpdate.download") : label : null;
  const tooltip = state.message || label;
  const Icon = busy ? LoaderCircle : ready || state.status === "error" ? RotateCw
    : state.status === "blocked" ? TriangleAlert : Download;

  /**
   * Does what the update's current state calls for.
   *
   * In order: a ready update first asks for confirmation, because installing
   * restarts the app; a blocked one leads to the server's update; after that,
   * `ready` installs, `available` and `error` download (after an error that is
   * the retry, whatever had failed), and every other state checks for updates.
   * A failure is noted with the state it happened in and shown as a message.
   *
   * @param confirmed - True only from the confirmation dialog's button.
   */
  async function act(confirmed = false) {
    const bridge = desktopBridge();
    if (!bridge || !state || busy) return;
    if (ready && !confirmed) { setConfirmOpen(true); return; }
    if (state.status === "blocked") {
      if (onServerUpdate) onServerUpdate();
      else toast.error({ title: t("app.desktopUpdate.unavailableTitle"), description: state.message ?? t("app.desktopUpdate.unavailableFallback") });
      return;
    }
    setPending(true);
    try {
      if (ready) { await bridge.installUpdate(); setConfirmOpen(false); }
      else if (["available", "error"].includes(state.status)) await bridge.downloadUpdate();
      else await bridge.checkForUpdates();
    } catch (error) {
      noteErrorKind("desktop", "updating the app failed", error, { state: state.status });
      toast.error({ title: t("app.desktopUpdate.failedTitle"), description: getErrorMessage(error, t("app.desktopUpdate.failedFallback")) });
    } finally { setPending(false); }
  }

  if (state.status === "unsupported") {
    return <a href="https://overtchat.com/releases/" target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "ghost", size: "sm" })}>{t("app.desktopUpdate.downloadsLink")}</a>;
  }
  return (
    <>
      <UpdateActionTooltip content={tooltip}>
        <Button
          type="button" variant="ghost" size="sm" disabled={busy} aria-label={label}
          onClick={() => void act()}
          className={cn("h-8 shrink-0 gap-1 px-1.5 text-[11px] hover:bg-sidebar-accent", busy ? "text-muted-foreground" : state.status === "error" ? "text-destructive" : "text-ring")}
        >
          <Icon className={cn("size-3.5 shrink-0", busy && "animate-spin")} aria-hidden="true" />
          {text && <span className="whitespace-nowrap" aria-live="polite">{text}</span>}
        </Button>
      </UpdateActionTooltip>
      <Dialog.Root open={confirmOpen && ready} onOpenChange={setConfirmOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className={cn("fixed inset-0 z-40 bg-black/40", motionClasses.overlay)} />
          <Dialog.Popup className={cn("fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-card p-5 text-card-foreground shadow-lg outline-none", motionClasses.dialog)}>
            <Dialog.Title className="text-base font-semibold">{t("app.desktopUpdate.confirmTitle")}</Dialog.Title>
            <Dialog.Description className="mt-1 text-sm text-muted-foreground">{t("app.desktopUpdate.confirmDescription", { version: state.availableVersion })}</Dialog.Description>
            <div className="mt-4 flex justify-end gap-2">
              <Dialog.Close render={<Button variant="outline" size="sm" />}>{t("app.desktopUpdate.later")}</Dialog.Close>
              <Button size="sm" disabled={pending} onClick={() => void act(true)}>{t("app.desktopUpdate.updateAndRestart")}</Button>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
