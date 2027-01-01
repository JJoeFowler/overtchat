"use client";

import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@base-ui/react/dialog";
import { Menu } from "@base-ui/react/menu";
import {
  Check,
  ChevronUp,
  CloudDownload,
  Clipboard,
  ExternalLink,
  FileText,
  LogOut,
  ServerCog,
  Settings,
  ShieldCheck,
  Smartphone,
  User,
  UserRound,
} from "lucide-react";
import { note } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { Button, buttonVariants } from "@/components/ui/button";
import { ProfileAvatar } from "@/components/ProfileAvatar";
import { MobileAppDialog } from "@/components/MobileAppDialog";
import { DesktopUpdateAction } from "@/components/DesktopUpdateAction";
import { UpdateActionTooltip } from "@/components/UpdateActionTooltip";
import { toast } from "@/components/ui/toast";
import { rememberSignedOut } from "@/lib/auth/signedOut";
import { authClient } from "@/lib/auth/client";
import { getApiOrigin } from "@/lib/api-url";
import { useResetAuthState } from "@/lib/queries/auth";
import { getErrorMessage } from "@/lib/errors";
import { motionClasses } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { APP_VERSION } from "@/lib/version";
import { useAppUpdate, useServerVersion } from "@/lib/queries/appUpdate";
import { desktopBridge } from "@/lib/desktop";
import { useDesktopUpdate } from "@/lib/useDesktopUpdate";
import { useSidebar } from "@/components/sidebar-context";
import { clearComposerDraftsForUser } from "@/lib/chat/composer-drafts";

const UPDATE_COMMANDS = {
  overtchat: "overtchat update",
  compose: "docker compose pull && docker compose up -d",
} as const;

/**
 * The account button at the bottom of the sidebar, its menu, and the update
 * buttons beside it.
 *
 * @remarks
 * The menu leads to the profile, the settings, the dialog for the phone app,
 * the administration pages (administrators only), the release notes and the
 * privacy page, and signs out. While the session is loading, a neutral icon and
 * "loading" stand in for the name.
 *
 * Two kinds of update appear here. A new server version is looked up only for
 * administrators, since only they can install it; opening the menu asks again
 * when the last answer is stale. The desktop app also updates itself, through
 * DesktopUpdateAction, which gets a way to open the server's dialog because an
 * app update can be blocked until the server is updated. The version line at
 * the bottom shows the desktop app's own version there, with the server's in
 * the tooltip, and otherwise the version of this page.
 *
 * State kept here: whether the server's update dialog is open, and the address
 * the phone dialog should show (null means closed). Both dialogs are drawn
 * outside the menu's popup, so that they stay open when the menu closes.
 */
export function AccountMenu() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const resetAuthState = useResetAuthState();
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [mobileAppOrigin, setMobileAppOrigin] = useState<string | null>(null);
  const { data: session, isPending } = authClient.useSession();
  const isAdmin = session?.user.role === "admin";
  const isDesktop = !!desktopBridge();
  const desktopUpdate = useDesktopUpdate();
  const { data: serverVersion } = useServerVersion(isDesktop);
  const { data: update, isStale, refetch } = useAppUpdate(isAdmin);
  const availableVersion = isAdmin && update?.updateAvailable
    ? update.latestVersion
    : null;
  const updateAvailable = availableVersion !== null;
  // Portal the menu into the drawer's Dialog.Popup on mobile so the Dialog's
  // dismiss logic recognizes menu-item taps as "inside" events. On desktop
  // the drawer isn't mounted, ref.current is null, and base-ui falls back to
  // portaling into <body>. See sidebar-context.tsx for the full explanation.
  const { closeMobile, drawerRef } = useSidebar();

  function handleOpenChange(open: boolean) {
    if (open && isAdmin && isStale) void refetch();
  }

  /**
   * Signs out and goes to the sign-in page.
   *
   * A refusal arrives as `error` in the answer, and a lost connection as a
   * thrown error; both show a message and leave the person signed in. After a
   * success the order matters: the person's unsent drafts are removed while
   * their id is still known, then the cached account data is cleared, then the
   * sign-out is remembered so that the sign-in page does not sign in again on
   * its own, and only then the page changes.
   *
   * Both are noted in the error log under different names, a refusal only with
   * its status.
   */
  async function logOut() {
    try {
      const { error } = await authClient.signOut();
      if (error) {
        note("auth", "signing out was refused", { status: error.status });
        toast.error({
          title: t("app.accountMenu.logOutErrorTitle"),
          description: getErrorMessage(error, t("app.accountMenu.logOutErrorFallback")),
        });
        return;
      }
      if (session?.user.id) clearComposerDraftsForUser(session.user.id);
      resetAuthState();
      rememberSignedOut();
      await navigate({ to: "/login", replace: true });
    } catch (err) {
      noteErrorKind("auth", "signing out failed", err);
      toast.error({
        title: t("app.accountMenu.logOutErrorTitle"),
        description: getErrorMessage(err, t("app.accountMenu.logOutErrorFallback")),
      });
    }
  }

  return (
    <Menu.Root onOpenChange={handleOpenChange}>
      <div className="flex min-w-0 items-center">
        <Menu.Trigger
          render={
            <Button
              variant="ghost"
              size="sm"
              className="h-auto min-w-0 flex-1 justify-start gap-2 px-2 py-1.5 text-sidebar-foreground hover:bg-sidebar-accent"
            />
          }
        >
          {isPending || !session ? (
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <User className="size-3.5" />
            </span>
          ) : (
            <ProfileAvatar
              id={session.user.id}
              name={session.user.name}
              image={session.user.image ?? null}
              size="sm"
            />
          )}
          <span className="min-w-0 flex-1 text-left">
            {isPending || !session ? (
              <span className="block truncate text-sm font-medium text-muted-foreground">
                {t("common.states.loading")}
              </span>
            ) : (
              <span className="block truncate text-sm font-medium">
                {session.user.name}
              </span>
            )}
          </span>
          <ChevronUp className="size-3.5 shrink-0 text-muted-foreground" />
        </Menu.Trigger>
        {updateAvailable && (
          <UpdateActionTooltip content={t("app.accountMenu.serverUpdateAvailable")}>
            <Button variant="ghost" size="sm" aria-label={t("app.accountMenu.serverUpdateAvailable")} onClick={() => setUpdateDialogOpen(true)} className="h-8 shrink-0 px-1.5 text-ring hover:bg-sidebar-accent">
              <CloudDownload className="size-3.5" aria-hidden="true" />
            </Button>
          </UpdateActionTooltip>
        )}
        {isDesktop && <DesktopUpdateAction onServerUpdate={updateAvailable ? () => setUpdateDialogOpen(true) : undefined} />}
      </div>
      <Menu.Portal container={drawerRef}>
        <Menu.Positioner side="top" align="start" sideOffset={6}>
          <Menu.Popup
            className={cn(
              "z-50 w-56 rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-md outline-none",
              motionClasses.popup,
            )}
          >
            <div className="flex min-w-0 items-center gap-2 px-2 py-2">
              {isPending || !session ? (
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <User className="size-3.5" />
                </span>
              ) : (
                <ProfileAvatar
                  id={session.user.id}
                  name={session.user.name}
                  image={session.user.image ?? null}
                  size="sm"
                />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium leading-tight">
                  {session?.user.name ?? t("common.states.loading")}
                </span>
                {session && (
                  <span className="truncate text-xs leading-tight text-muted-foreground">
                    {session.user.email}
                  </span>
                )}
              </span>
            </div>
            <Menu.Separator className="mx-1 my-1 h-px bg-border" />
            <Menu.Item
              render={
                <Link to="/settings/profile" onClick={closeMobile} />
              }
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none motion-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
            >
              <UserRound className="size-3.5 shrink-0 text-muted-foreground" />
              <span>{t("app.accountMenu.profile")}</span>
            </Menu.Item>
            <Menu.Item
              render={
                <Link to="/settings/general" onClick={closeMobile} />
              }
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none motion-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
            >
              <Settings className="size-3.5 shrink-0 text-muted-foreground" />
              <span>{t("app.pages.settings.title")}</span>
            </Menu.Item>
            <Menu.Item
              onClick={() => setMobileAppOrigin(getApiOrigin() || window.location.origin)}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none motion-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
            >
              <Smartphone className="size-3.5 shrink-0 text-muted-foreground" />
              <span>{t("app.accountMenu.getMobileApp")}</span>
            </Menu.Item>
            {isAdmin && (
              <Menu.Item
                render={
                  <Link to="/settings/models" onClick={closeMobile} />
                }
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none motion-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
              >
                <ServerCog className="size-3.5 shrink-0 text-muted-foreground" />
                <span>{t("app.accountMenu.administration")}</span>
              </Menu.Item>
            )}
            <Menu.Separator className="mx-1 my-1 h-px bg-border" />
            <Menu.Item
              render={
                <a
                  href="https://overtchat.com/releases/"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={closeMobile}
                />
              }
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none motion-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
            >
              <FileText className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="flex-1">{t("app.accountMenu.releaseNotes")}</span>
              <ExternalLink className="size-3 shrink-0 text-muted-foreground" />
            </Menu.Item>
            <Menu.Item
              render={
                <a
                  href="https://overtchat.com/privacy/"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={closeMobile}
                />
              }
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none motion-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
            >
              <ShieldCheck className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="flex-1">{t("app.accountMenu.privacy")}</span>
              <ExternalLink className="size-3 shrink-0 text-muted-foreground" />
            </Menu.Item>
            <Menu.Separator className="mx-1 my-1 h-px bg-border" />
            <Menu.Item
              onClick={logOut}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none motion-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
            >
              <LogOut className="size-3.5 shrink-0 text-muted-foreground" />
              <span>{t("app.accountMenu.logOut")}</span>
            </Menu.Item>
            <div className="px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground">
              {isDesktop && desktopUpdate ? (
                <UpdateActionTooltip
                  content={
                    serverVersion
                      ? t("app.accountMenu.versionTooltipWithServer", {
                          desktopVersion: desktopUpdate.currentVersion,
                          serverVersion,
                        })
                      : t("app.accountMenu.versionTooltip", {
                          desktopVersion: desktopUpdate.currentVersion,
                        })
                  }
                >
                  {/* eslint-disable-next-line i18next/no-literal-string -- product name */}
                  <span tabIndex={0} className="cursor-help">OvertChat v{desktopUpdate.currentVersion}</span>
                </UpdateActionTooltip>
              ) : isDesktop ? (
                // eslint-disable-next-line i18next/no-literal-string -- product name
                "OvertChat"
              ) : (
                // eslint-disable-next-line i18next/no-literal-string -- product name
                <>OvertChat v{APP_VERSION}</>
              )}
            </div>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
      {mobileAppOrigin && <MobileAppDialog origin={mobileAppOrigin} onClose={() => setMobileAppOrigin(null)} />}
      {availableVersion && (
        <AppUpdateDialog
          open={updateDialogOpen}
          version={availableVersion}
          method={update?.updateMethod ?? "overtchat"}
          onOpenChange={setUpdateDialogOpen}
        />
      )}
    </Menu.Root>
  );
}

/**
 * Tells an administrator how to update the server, with a command to copy.
 *
 * @remarks
 * The app can't update its own server, so the dialog only shows the command
 * that fits how the server was installed. The "copied" check mark stays until
 * the dialog closes, because closing resets it for the next opening.
 *
 * @param props.open - Whether the dialog shows; the parent owns this.
 * @param props.version - The new server version, named in the text.
 * @param props.method - How the server was installed: `overtchat` for the
 *   installer's own command, `compose` for Docker Compose.
 * @param props.onOpenChange - Called when the person closes the dialog.
 */
function AppUpdateDialog({
  open,
  version,
  method,
  onOpenChange,
}: {
  open: boolean;
  version: string;
  method: keyof typeof UPDATE_COMMANDS;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const command = UPDATE_COMMANDS[method];

  function handleOpenChange(next: boolean) {
    if (!next) setCopied(false);
    onOpenChange(next);
  }

  /**
   * Copies the update command. The browser can refuse, for example on a page
   * without HTTPS, where `navigator.clipboard` doesn't exist; then a message
   * says so, the failure is noted, and the command stays on screen to be
   * selected by hand.
   */
  async function copyUpdateCommand() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch (error) {
      noteErrorKind("clipboard", "copying failed", error);
      toast.error({
        title: t("app.accountMenu.updateDialog.copyErrorTitle"),
        description: getErrorMessage(error, t("app.accountMenu.updateDialog.copyErrorFallback")),
      });
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop
          className={cn("fixed inset-0 z-40 bg-black/40", motionClasses.overlay)}
        />
        <Dialog.Popup
          className={cn(
            "fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border bg-card p-6 text-card-foreground shadow-lg outline-none",
            motionClasses.dialog,
          )}
        >
          <Dialog.Title className="text-lg font-semibold tracking-tight">
            {t("app.accountMenu.serverUpdateAvailable")}
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted-foreground">
            {method === "compose"
              ? t("app.accountMenu.updateDialog.descriptionCompose", { version })
              : t("app.accountMenu.updateDialog.descriptionHost", { version })}
          </Dialog.Description>

          <div className="mt-4 flex items-center gap-2">
            <code
              aria-label={t("app.accountMenu.updateDialog.commandLabel")}
              className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md bg-muted px-3 py-2 text-sm"
            >
              {command}
            </code>
            <Button
              variant="outline"
              size="icon"
              onClick={() => void copyUpdateCommand()}
              aria-label={
                copied
                  ? t("app.accountMenu.updateDialog.commandCopied")
                  : t("app.accountMenu.updateDialog.copyCommand")
              }
              title={
                copied
                  ? t("common.states.copied")
                  : t("app.accountMenu.updateDialog.copyCommand")
              }
            >
              {copied ? <Check /> : <Clipboard />}
            </Button>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t pt-4">
            <a
              href="https://overtchat.com/releases/"
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              {t("app.accountMenu.updateDialog.viewReleaseNotes")}
              <ExternalLink />
            </a>
            <Dialog.Close render={<Button size="sm" />}>{t("common.actions.close")}</Dialog.Close>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
