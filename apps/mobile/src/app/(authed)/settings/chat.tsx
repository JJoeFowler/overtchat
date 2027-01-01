import { useState } from "react";
import { useTranslation } from "react-i18next";
import { parseCentLimit } from "@overtchat/shared/turn-costs";
import { useChatPreferences, setChatPreferences } from "@/lib/chatPreferences";
import {
  SettingsPage,
  Section,
  Choice,
  Field,
  Toggle,
  Row,
  QueryState,
  Label,
  WebRow,
  useRefreshOnFocus,
} from "@/components/settings/SettingsUI";
import { getAuthClient } from "@/lib/auth/client";
import {
  setOpenUIEnabled,
  setWebSearchEnabled,
  useOpenUIEnabled,
  useWebSearchEnabled,
} from "@/lib/toolPreferences";
import { useSettingsQuery, useSettingsMutation } from "@/lib/queries/settings";
import type { AvailableMcpServer } from "@overtchat/shared/admin-settings";

/**
 * The settings page for chats and tools.
 *
 * Two kinds of settings stand side by side. How messages look, the cost limits,
 * web search and cards are kept on this phone and work at once. The MCP servers
 * are kept by the server: they are read again whenever the page comes to the
 * front, and one change is saved at a time.
 *
 * The two limits for costs appear only while the costs are shown, since they do
 * nothing without those numbers.
 */
export default function ChatSettings() {
  const { t } = useTranslation();
  const prefs = useChatPreferences();
  const web = useWebSearchEnabled();
  const openui = useOpenUIEnabled();
  const session = getAuthClient().useSession();
  const query = useSettingsQuery<{ mcpServers: AvailableMcpServer[] }>(
    "/mcp-server-preferences",
  );
  const mutation = useSettingsMutation();
  useRefreshOnFocus(query.refetch);
  const toolAccessOptions = [
    { value: "always", label: t("tools.accessChoice.alwaysAvailable") },
    { value: "on-demand", label: t("tools.accessChoice.onDemand") },
  ] as const;
  return (
    <SettingsPage title={t("settings.mobile.index.chatAndTools")}>
      <Section
        title={t("settings.general.messages.title")}
        description={t("settings.mobile.chat.messagesDescription")}
      >
        <Toggle
          title={t("settings.general.messages.expandActivity.title")}
          detail={t("settings.mobile.chat.expandActivityDetail")}
          value={prefs.expandActivity}
          onChange={(expandActivity) => setChatPreferences({ expandActivity })}
        />
        <Toggle
          title={t("settings.general.messages.messageStats.title")}
          detail={t("settings.mobile.chat.messageStatsDetail")}
          value={prefs.messageStats}
          onChange={(messageStats) => setChatPreferences({ messageStats })}
        />
        <Toggle
          title={t("settings.general.messages.contextMeter.title")}
          detail={t("settings.mobile.chat.contextMeterDetail")}
          value={prefs.contextMeter}
          onChange={(contextMeter) => setChatPreferences({ contextMeter })}
        />
        <Toggle
          title={t("settings.general.messages.sessionCost.title")}
          detail={t("settings.mobile.chat.sessionCostDetail")}
          value={prefs.sessionCost}
          onChange={(sessionCost) => setChatPreferences({ sessionCost })}
        />
        {prefs.sessionCost && (
          <>
            <CentLimitField
              label={t("settings.general.messages.costLimit.averageTitle")}
              hint={t("settings.general.messages.costLimit.averageDescription")}
              cents={prefs.averageCostLimit}
              onChange={(averageCostLimit) =>
                setChatPreferences({ averageCostLimit })
              }
            />
            <CentLimitField
              label={t("settings.general.messages.costLimit.riseTitle")}
              hint={t("settings.general.messages.costLimit.riseDescription")}
              cents={prefs.costRiseLimit}
              onChange={(costRiseLimit) => setChatPreferences({ costRiseLimit })}
            />
          </>
        )}
      </Section>
      <Section
        title={t("tools.builtIn.title")}
        description={t("tools.mobile.savedOnDevice")}
      >
        <Toggle
          title={t("tools.builtIn.webSearch.title")}
          detail={t("tools.mobile.webSearchDetail")}
          value={web}
          onChange={setWebSearchEnabled}
        />
      </Section>
      <Section
        title={t("tools.interactiveUi.title")}
        description={t("tools.mobile.interactiveUiDescription")}
      >
        <Choice
          title={t("tools.interactiveUi.toolAccessTitle")}
          detail={t("tools.mobile.interactiveUiToolAccessDetail")}
          value={openui ? "always" : "on-demand"}
          options={toolAccessOptions}
          onChange={(value) => setOpenUIEnabled(value === "always")}
        />
      </Section>
      <Section
        title={t("tools.mobile.connectedToolsTitle")}
        description={t("tools.mobile.connectedToolsDescription")}
      >
        <QueryState query={query} />
        {query.data?.mcpServers.map((server) => (
          <Toggle
            key={server.id}
            title={server.name}
            value={server.enabled}
            disabled={mutation.isPending}
            onChange={(enabled) =>
              mutation.mutate({
                path: `/mcp-server-preferences/${server.id}`,
                body: { enabled },
              })
            }
          />
        ))}
        {query.data?.mcpServers.length === 0 && <RowEmpty />}
      </Section>
      {mutation.error && <Label error>{mutation.error.message}</Label>}
      {session.data?.user.role === "admin" && (
        <Section title={t("tools.mobile.administrationTitle")}>
          <WebRow
            title={t("tools.mcp.manage.title")}
            path="/settings/tools"
            detail={t("tools.mobile.manageMcpDetail")}
          />
        </Section>
      )}
    </SettingsPage>
  );
}

/**
 * A limit in cents that is saved as it is typed. Empty means no warning.
 *
 * The text being typed is kept as it is, because "0." isn't a number yet, and
 * writing the saved number back into the field would take the point away again.
 * When the field loses the focus, it shows what was really saved, so a text
 * that isn't a number disappears there.
 *
 * @param label - What is limited.
 * @param hint - The sentence below it.
 * @param cents - The saved limit, or null for none.
 * @param onChange - Gets the new limit after every key.
 */
function CentLimitField({
  label,
  hint,
  cents,
  onChange,
}: {
  label: string;
  hint: string;
  cents: number | null;
  onChange: (cents: number | null) => void;
}) {
  const { t } = useTranslation();
  // What is being typed, such as "0.", is not always a number yet.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Field
      label={label}
      hint={hint}
      keyboardType="decimal-pad"
      placeholder={t("settings.general.messages.costLimit.off")}
      value={draft ?? cents?.toString() ?? ""}
      onChangeText={(text) => {
        setDraft(text);
        onChange(parseCentLimit(text));
      }}
      onBlur={() => setDraft(null)}
    />
  );
}
function RowEmpty() {
  const { t } = useTranslation();
  return (
    <Row
      title={t("tools.mobile.emptyTitle")}
      detail={t("tools.mobile.emptyDetail")}
    />
  );
}
