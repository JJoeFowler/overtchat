"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { i18n } from "@overtchat/shared/i18n";
import {
  SIGN_IN_APPROVAL_ENDED,
  SIGN_IN_APPROVAL_METHOD,
  TOTP_CODE_LENGTH,
  twoFactorErrorMessage,
  twoFactorSignInExpired,
  waitForSignInApproval,
  type SignInApprovalState,
} from "@overtchat/shared";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth/client";

/**
 * The ways to prove the second step: approval on another device, a code from an
 * authenticator app, or a backup code.
 */
type Method = "approval" | "totp" | "backup";

/** The method this browser last signed in with, so returning users start there. */
const METHOD_STORAGE_KEY = "overtchat_two_factor_method";

/**
 * Reads which method this browser used last.
 *
 * @returns `approval` or `totp`; null when nothing usable is stored or storage
 *   can't be read, which is noted. Never `backup`, see `rememberMethod`.
 */
function lastMethod(): Method | null {
  try {
    const value = localStorage.getItem(METHOD_STORAGE_KEY);
    return value === "approval" || value === "totp" ? value : null;
  } catch (error) {
    noteErrorKind("storage", "reading the browser's storage failed", error, { used: "two-factor method" });
    return null;
  }
}

/**
 * Keeps the method that has just worked, as the start for the next sign-in.
 *
 * A backup code is stored as `totp`. It works only once and is meant for
 * emergencies, so nobody should start there; the authenticator's form is also
 * the one with the link to backup codes.
 *
 * A failure is only noted, because the sign-in itself has succeeded.
 */
function rememberMethod(method: Method) {
  try {
    localStorage.setItem(METHOD_STORAGE_KEY, method === "approval" ? "approval" : "totp");
  } catch (error) {
    noteErrorKind("storage", "writing to the browser's storage failed", error, { used: "two-factor method" });
    // Storage is unavailable; the next sign-in starts with the default.
  }
}

/** The second sign-in step for accounts with two-factor turned on. */
export function TwoFactorCodeForm({
  methods,
  onVerified,
  onRestart,
}: {
  /** `twoFactorMethods` from the password step; servers before approval omit "otp". */
  methods: readonly string[];
  onVerified: () => void | Promise<void>;
  /** The pending sign-in ended; the user has to enter their password again. */
  onRestart: (message: string) => void;
}) {
  const canApprove = methods.includes(SIGN_IN_APPROVAL_METHOD);
  const [method, setMethod] = useState<Method>(() =>
    canApprove && lastMethod() !== "totp" ? "approval" : "totp",
  );
  // Shown on the code form when approval couldn't be used.
  const [notice, setNotice] = useState("");

  async function verified(used: Method) {
    rememberMethod(used);
    await onVerified();
  }

  if (method === "approval") {
    return (
      <SignInApproval
        onApproved={() => verified("approval")}
        onRestart={onRestart}
        onUnavailable={(message) => {
          setNotice(message);
          setMethod("totp");
        }}
        onUseCode={(code) => {
          setNotice("");
          setMethod(code);
        }}
      />
    );
  }
  return (
    <CodeForm
      key={method}
      backup={method === "backup"}
      notice={notice}
      canApprove={canApprove}
      onVerified={() => verified(method)}
      onRestart={onRestart}
      onSwitch={(next) => {
        setNotice("");
        setMethod(next);
      }}
    />
  );
}

function CodeForm({
  backup,
  notice,
  canApprove,
  onVerified,
  onRestart,
  onSwitch,
}: {
  backup: boolean;
  notice: string;
  canApprove: boolean;
  onVerified: () => void | Promise<void>;
  onRestart: (message: string) => void;
  onSwitch: (method: Method) => void;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    const { error } = backup
      ? await authClient.twoFactor.verifyBackupCode({ code: code.trim() })
      : await authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, "") });
    if (error) {
      setSubmitting(false);
      if (twoFactorSignInExpired(error)) {
        onRestart(twoFactorErrorMessage(error));
        return;
      }
      setError(twoFactorErrorMessage(error));
      return;
    }
    await onVerified();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <header>
        <h1 className="text-xl font-semibold tracking-tight">
          {t("auth.twoFactor.code.title")}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {backup
            ? t("auth.twoFactor.code.backupDescription")
            : t("auth.twoFactor.code.totpDescription")}
        </p>
      </header>

      {notice && <p className="text-sm text-muted-foreground">{notice}</p>}

      <div className="space-y-1.5">
        <Label htmlFor="two-factor-code">
          {backup
            ? t("auth.twoFactor.code.backupLabel")
            : t("auth.twoFactor.code.totpLabel")}
        </Label>
        <Input
          id="two-factor-code"
          autoFocus
          required
          autoComplete="one-time-code"
          inputMode={backup ? "text" : "numeric"}
          pattern={backup ? undefined : `[0-9 ]{${TOTP_CODE_LENGTH},7}`}
          maxLength={backup ? 11 : 7}
          spellCheck={false}
          autoCapitalize="none"
          // eslint-disable-next-line i18next/no-literal-string -- code format example
          placeholder={backup ? "xxxxx-xxxxx" : "123456"}
          className="font-mono tracking-widest"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            setError("");
          }}
        />
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <Button type="submit" disabled={submitting} className="w-full">
        {submitting
          ? t("auth.twoFactor.code.verifying")
          : t("auth.twoFactor.code.verify")}
      </Button>
      <div className="flex flex-col items-center">
        <Button
          type="button"
          variant="link"
          onClick={() => onSwitch(backup ? "totp" : "backup")}
        >
          {backup
            ? t("auth.twoFactor.methods.useAuthenticator")
            : t("auth.twoFactor.methods.useBackupCode")}
        </Button>
        {canApprove && (
          <Button type="button" variant="link" onClick={() => onSwitch("approval")}>
            {t("auth.twoFactor.methods.approveOnAnotherDevice")}
          </Button>
        )}
      </div>
      <p className="text-center text-sm text-muted-foreground">
        {t("auth.twoFactor.code.lostHelp")}
      </p>
    </form>
  );
}

type ApprovalView =
  | { step: "sending" }
  | { step: "waiting"; number: number }
  | { step: "verifying"; number: number }
  | { step: "ended"; message: string };

/**
 * Asks the person's other signed-in devices to approve this sign-in, shows the
 * number to choose there, and waits for the answer.
 *
 * @remarks
 * **The steps,** as `view` shows them: `sending` the request, `waiting` with
 * the number, `verifying` after the approval, and `ended` with a message and a
 * button for a new request. The number shows that the person approving looks at
 * this very sign-in.
 *
 * All of it runs in one effect for each attempt; the button raises `attempt`,
 * which starts the effect again. Closing the form or starting again stops
 * sending and waiting. The final check of the code can't be stopped, so it can
 * still sign the person in; only its result is ignored. After each wait the
 * code looks first whether it was stopped, so that an old attempt can't change
 * the screen of a new one.
 *
 * **Three kinds of failure lead to three places.** If the password step has
 * expired when the request is sent or the code is checked, everything starts
 * again from there; if it expires during the wait, this attempt ends and the
 * next one finds out. Any other refusal of the request makes the parent show
 * the form for a code. Anything else, including a lost connection, which is
 * noted, ends this attempt here and allows another.
 *
 * The callbacks go through effect events, so that a parent drawing again with
 * new functions doesn't send a second request to the devices.
 */
function SignInApproval({
  onApproved,
  onRestart,
  onUnavailable,
  onUseCode,
}: {
  onApproved: () => void | Promise<void>;
  onRestart: (message: string) => void;
  /** Approval can't be used for this sign-in; fall back to a code. */
  onUnavailable: (message: string) => void;
  onUseCode: (method: "totp" | "backup") => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<ApprovalView>({ step: "sending" });
  const [attempt, setAttempt] = useState(0);
  const approved = useEffectEvent(() => onApproved());
  const restart = useEffectEvent((message: string) => onRestart(message));
  const unavailable = useEffectEvent((message: string) => onUnavailable(message));

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function run() {
      const sent = await authClient.twoFactor.sendOtp({}, { signal });
      if (signal.aborted) return;
      if (sent.error) {
        if (twoFactorSignInExpired(sent.error)) {
          restart(twoFactorErrorMessage(sent.error));
        } else {
          unavailable(twoFactorErrorMessage(sent.error));
        }
        return;
      }
      let number = 0;
      const answer = await waitForSignInApproval({
        signal,
        onPending: (state) => {
          number = state.number;
          setView({ step: "waiting", number });
        },
        read: async (wait) => {
          const { data, error } = await authClient.$fetch<SignInApprovalState>(
            "/two-factor/approval",
            { method: "GET", query: wait ? { wait: "1" } : {}, signal },
          );
          if (error) {
            // The pending sign-in itself ended; sending again restarts it.
            if (twoFactorSignInExpired(error as { code?: string })) {
              return { status: "expired" } as const;
            }
            throw new Error(error.message ?? `HTTP ${error.status}`);
          }
          return data;
        },
      });
      if (answer.status !== "approved") {
        setView({ step: "ended", message: SIGN_IN_APPROVAL_ENDED[answer.status] });
        return;
      }
      setView({ step: "verifying", number });
      const { error } = await authClient.twoFactor.verifyOtp({ code: answer.code });
      if (signal.aborted) return;
      if (error) {
        if (twoFactorSignInExpired(error)) {
          restart(twoFactorErrorMessage(error));
        } else {
          setView({ step: "ended", message: twoFactorErrorMessage(error) });
        }
        return;
      }
      await approved();
    }

    // Start on the next tick: a mount that is immediately undone, like
    // StrictMode's, must not notify the user's devices.
    const start = setTimeout(() => {
      run().catch((error) => {
        if (signal.aborted) return;
        noteErrorKind("auth", "waiting for a sign-in approval failed", error);
        setView({
          step: "ended",
          message: i18n.t("auth.twoFactor.approval.networkError"),
        });
      });
    });
    return () => {
      clearTimeout(start);
      controller.abort();
    };
  }, [attempt]);

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-xl font-semibold tracking-tight">
          {t("auth.twoFactor.approval.title")}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("auth.twoFactor.approval.description")}
        </p>
      </header>

      {view.step === "ended" ? (
        <div className="space-y-4">
          <p role="alert" className="text-sm text-destructive">
            {view.message}
          </p>
          <Button
            type="button"
            className="w-full"
            onClick={() => {
              setView({ step: "sending" });
              setAttempt((n) => n + 1);
            }}
          >
            {t("auth.twoFactor.approval.sendNewRequest")}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3 rounded-lg border bg-muted/40 px-4 py-6">
          <p
            aria-live="polite"
            aria-label={
              view.step === "sending"
                ? t("auth.twoFactor.approval.sendingLabel")
                : t("auth.twoFactor.approval.numberLabel", { number: view.number })
            }
            className="font-mono text-5xl font-semibold tabular-nums tracking-tight"
          >
            {view.step === "sending" ? "··" : view.number}
          </p>
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
            {view.step === "sending"
              ? t("auth.twoFactor.approval.sending")
              : view.step === "verifying"
                ? t("auth.twoFactor.approval.verifying")
                : t("auth.twoFactor.approval.waiting")}
          </p>
        </div>
      )}

      <div className="flex flex-col items-center">
        <Button type="button" variant="link" onClick={() => onUseCode("totp")}>
          {t("auth.twoFactor.methods.useAuthenticator")}
        </Button>
        <Button type="button" variant="link" onClick={() => onUseCode("backup")}>
          {t("auth.twoFactor.methods.useBackupCode")}
        </Button>
      </div>
    </div>
  );
}
