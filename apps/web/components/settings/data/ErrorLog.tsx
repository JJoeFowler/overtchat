/**
 * The part of the data settings that is about the error log. The choice is
 * stored on the server; `lib/queries/errorDetail.ts` reads and changes it, and
 * also applies it to the errors of this page.
 */

import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Switch } from "@/components/ui/switch";
import { errorDetailQuery, useChangeErrorDetail } from "@/lib/queries/errorDetail";
import { SettingsNotice, SettingsRow, SettingsSection } from "../SettingsRows";

/**
 * The switch that decides whether the error log keeps full error messages. For
 * administrators: the choice counts for everyone on this server.
 *
 * @remarks
 * It's off unless someone turns it on. Without it, an error is noted by its
 * kind and place only, because the full message can repeat what somebody wrote,
 * a file's name, or what another server answered. With it, errors are easier to
 * find.
 *
 * The switch moves at once and is off limits until the server has answered. If
 * the server refuses, it goes back to the last known state, and a notice says
 * that something failed. It also can't be used until the current state is
 * known, because it might be showing the wrong one.
 */
export function ErrorLog() {
  const { t } = useTranslation();
  const query = useQuery(errorDetailQuery);
  const change = useChangeErrorDetail();
  const failed = query.isError || change.isError;

  return (
    <SettingsSection title={t("data.errorLog.title")} description={t("data.errorLog.description")}>
      <SettingsRow
        title={t("data.errorLog.fullErrors")}
        description={t("data.errorLog.fullErrorsDescription")}
        htmlFor="full-errors"
        controlAlign="end"
        layout="toggle"
      >
        <Switch
          id="full-errors"
          checked={change.isPending ? change.variables.fullErrors : query.data?.fullErrors ?? false}
          disabled={!query.data || change.isPending}
          onCheckedChange={(fullErrors) => change.mutate({ fullErrors })}
          aria-label={t("data.errorLog.fullErrors")}
        />
      </SettingsRow>
      {failed && <SettingsNotice tone="error" className="py-3">{t("data.errorLog.failed")}</SettingsNotice>}
    </SettingsSection>
  );
}
