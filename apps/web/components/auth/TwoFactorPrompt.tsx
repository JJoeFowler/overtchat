"use client";

import { useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { Button } from "@/components/ui/button";
import { twoFactorQuery } from "@/lib/queries/auth";
import { motionClasses } from "@/lib/motion";
import { cn } from "@/lib/utils";

/** Set once this browser has shown the prompt, so it appears only once. */
export const TWO_FACTOR_PROMPT_STORAGE_KEY = "overtchat_two_factor_prompted";

/**
 * Whether the suggestion was closed in this browser before.
 *
 * Storage that can't be read is noted and counts as "yes". That the suggestion
 * was closed probably couldn't be stored either, so it could otherwise come
 * back on every visit.
 */
function alreadyPrompted() {
  try {
    return localStorage.getItem(TWO_FACTOR_PROMPT_STORAGE_KEY) !== null;
  } catch (error) {
    noteErrorKind("storage", "reading the browser's storage failed", error, { used: "two-factor prompt" });
    return true;
  }
}

/**
 * Suggests two-factor once per browser, after sign-in, to users who haven't set
 * it up. Administrators the server requires to use it get the setup screen
 * instead.
 *
 * @remarks The account's status is fetched only while the suggestion hasn't
 *   been closed in this browser, so that it costs nothing afterwards. Until the
 *   status is known, nothing is drawn. Nothing is drawn either when two-factor
 *   is already on, required, or pointless because the account has no password
 *   to protect.
 *
 * Closing it in any way, including through the button that leads to the setup,
 * counts as shown.
 */
export function TwoFactorPrompt() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(() => !alreadyPrompted());
  const { data: status } = useQuery({ ...twoFactorQuery, enabled: open });

  // An account without a password has nothing for a second factor to guard.
  if (
    !open ||
    !status ||
    status.enabled ||
    status.required ||
    status.passwordSignIn === false
  ) {
    return null;
  }

  /**
   * Hides the suggestion for good. The stored value is the current time, but
   * only its presence is ever checked. If storing fails, that is noted and the
   * dialog still closes.
   */
  function close() {
    try {
      localStorage.setItem(TWO_FACTOR_PROMPT_STORAGE_KEY, new Date().toISOString());
    } catch (error) {
      noteErrorKind("storage", "writing to the browser's storage failed", error, {
        used: "two-factor prompt",
      });
      // Storage is unavailable; the prompt may show again next time.
    }
    setOpen(false);
  }

  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={cn("fixed inset-0 z-40 bg-black/40", motionClasses.overlay)} />
        <Dialog.Popup
          className={cn(
            "fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-card p-6 text-card-foreground shadow-lg outline-none",
            motionClasses.dialog,
          )}
        >
          <ShieldCheck aria-hidden className="mb-3 size-6 text-ring" />
          <Dialog.Title className="text-lg font-semibold tracking-tight">
            {t("auth.twoFactor.prompt.title")}
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted-foreground">
            {t("auth.twoFactor.prompt.description")}
          </Dialog.Description>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={close}>
              {t("common.actions.notNow")}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                close();
                void navigate({ to: "/settings/account", search: { setup: "two-factor" } });
              }}
            >
              {t("auth.twoFactor.prompt.setup")}
            </Button>
          </div>
          <p className="mt-4 text-xs text-muted-foreground">
            {t("auth.twoFactor.prompt.settingsHint")}
          </p>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
