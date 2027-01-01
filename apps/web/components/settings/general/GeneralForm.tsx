"use client";

import { useState, useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useTranslation } from "react-i18next";
import {
  LOCALE_NATIVE_NAMES,
  SUPPORTED_LOCALES,
  parseAppLanguage,
  type AppLanguage,
} from "@overtchat/shared/i18n";
import { parseCentLimit } from "@overtchat/shared/turn-costs";
import { useLanguagePreference } from "@/components/I18nProvider";
import { useLocalStorage } from "@/lib/useLocalStorage";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SettingsChoiceGroup } from "../SettingsChoiceGroup";
import { AccentPicker } from "./AccentPicker";
import { AgentAlertsSection } from "./AgentAlertsSection";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  SettingsPage,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
} from "../SettingsRows";
import {
  DEFAULT_FONT_ID,
  FONT_OPTIONS,
  FONT_STORAGE_KEY,
  type FontId,
} from "@/lib/fonts";
import {
  CONTEXT_METER_STORAGE_KEY,
  DEFAULT_CONTEXT_METER_ENABLED,
} from "@/lib/chat/context-meter";
import {
  AVERAGE_LIMIT_STORAGE_KEY,
  DEFAULT_SESSION_COST_ENABLED,
  RISE_LIMIT_STORAGE_KEY,
  SESSION_COST_STORAGE_KEY,
} from "@/lib/chat/session-cost";
import {
  DEFAULT_EXPAND_ACTIVITY,
  EXPAND_ACTIVITY_STORAGE_KEY,
} from "@/lib/chat/activity-expansion";

type ThemeValue = "light" | "dark" | "system";

const MESSAGE_STATS_STORAGE_KEY = "overtchat_stats_for_nerds";

const OPTIONS: Array<{ value: ThemeValue; icon: typeof Sun }> = [
  { value: "light", icon: Sun },
  { value: "dark", icon: Moon },
  { value: "system", icon: Monitor },
];

const LANGUAGES: AppLanguage[] = ["system", ...SUPPORTED_LOCALES];

/**
 * One line of the settings with a limit in cents, which is saved as it is
 * typed. Empty means no warning.
 *
 * @remarks
 * The text being typed and the saved number are kept apart. "0." is not a
 * number yet, and turning it into one while typing would take the point away
 * again. So the field shows the text while the person is in it and the saved
 * number after they leave it. Anything that isn't a number above zero is saved
 * as no limit, and the field is then empty.
 *
 * @param props.id - The field's id, which connects it with its title.
 * @param props.storageKey - Where this browser keeps the limit.
 * @param props.disabled - True while costs aren't shown at all, when a warning
 *   would have no place to appear. The limit is kept.
 */
function CentLimitRow({
  id,
  storageKey,
  title,
  description,
  disabled,
}: {
  id: string;
  storageKey: string;
  title: string;
  description: string;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [cents, setCents] = useLocalStorage<number | null>(storageKey, null);
  // What is being typed, such as "0.", is not always a number yet.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <SettingsRow
      title={title}
      description={description}
      htmlFor={id}
      align="center"
      controlAlign="end"
    >
      <Input
        id={id}
        inputMode="decimal"
        value={draft ?? cents ?? ""}
        placeholder={t("settings.general.messages.costLimit.off")}
        disabled={disabled}
        onChange={(event) => {
          setDraft(event.target.value);
          setCents(parseCentLimit(event.target.value));
        }}
        onBlur={() => setDraft(null)}
      />
    </SettingsRow>
  );
}

const subscribe = () => () => {};
const getSnapshot = () => true;
const getServerSnapshot = () => false;

/**
 * The settings for how the app looks and what it shows with messages: theme,
 * colors, font, language, message details, costs with their limits, and alerts.
 *
 * @remarks
 * Every choice counts from the moment it's made, so there is no button to save.
 * They belong to this browser, not to the account.
 *
 * The theme and the font are known only in the browser. The first drawing uses
 * the defaults, and the saved choice follows right after, so that both drawings
 * agree. A script applies the font when the page loads; `selectFont` also
 * changes it right away.
 */
export function GeneralForm() {
  const { t } = useTranslation();
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );
  // Keep the radio group controlled during hydration so it follows the saved theme.
  const current = (mounted ? (theme ?? "system") : "system") as ThemeValue;
  const [messageStatsEnabled, setMessageStatsEnabled] =
    useLocalStorage<boolean>(MESSAGE_STATS_STORAGE_KEY, false);
  const [contextMeterEnabled, setContextMeterEnabled] =
    useLocalStorage<boolean>(
      CONTEXT_METER_STORAGE_KEY,
      DEFAULT_CONTEXT_METER_ENABLED,
    );
  const [sessionCostEnabled, setSessionCostEnabled] = useLocalStorage<boolean>(
    SESSION_COST_STORAGE_KEY,
    DEFAULT_SESSION_COST_ENABLED,
  );
  const [expandActivity, setExpandActivity] = useLocalStorage<boolean>(
    EXPAND_ACTIVITY_STORAGE_KEY,
    DEFAULT_EXPAND_ACTIVITY,
  );
  const [fontId, setFontId] = useLocalStorage<FontId>(
    FONT_STORAGE_KEY,
    DEFAULT_FONT_ID,
  );
  const currentFont = mounted ? fontId : DEFAULT_FONT_ID;
  const [language, setLanguage] = useLanguagePreference();
  // Font and language names stay in their own words; only "System" is translated.
  const fontLabel = (id: FontId, label: string) =>
    id === "system" ? t("settings.appearance.font.system") : label;
  const languageLabel = (value: AppLanguage) =>
    value === "system"
      ? t("settings.appearance.language.system")
      : LOCALE_NATIVE_NAMES[value];

  function selectFont(next: FontId) {
    setFontId(next);
    // The blocking script only runs on page load; apply the change live too.
    const opt = FONT_OPTIONS.find((f) => f.id === next);
    const root = document.documentElement;
    if (!opt || opt.cssValue === null)
      root.style.removeProperty("--app-font-sans");
    else root.style.setProperty("--app-font-sans", opt.cssValue);
  }

  return (
    <SettingsPage>
      <SettingsPageHeader
        title={t("settings.general.title")}
        description={t("settings.general.description")}
      />

      <SettingsSection
        title={t("settings.appearance.title")}
        description={t("settings.appearance.description")}
      >
        <SettingsRow
          title={t("settings.appearance.theme.title")}
          description={t("settings.appearance.theme.description")}
          align="center"
          controlAlign="end"
        >
          <SettingsChoiceGroup
            label={t("settings.appearance.theme.title")}
            value={current}
            onValueChange={setTheme}
            options={OPTIONS.map(({ value, icon: Icon }) => ({
              value,
              label: (
                <>
                  <Icon aria-hidden="true" />
                  <span>{t(`settings.appearance.theme.${value}`)}</span>
                </>
              ),
            }))}
          />
        </SettingsRow>

        <SettingsRow
          title={t("settings.appearance.accent.title")}
          description={t("settings.appearance.accent.description")}
          controlAlign="end"
        >
          <AccentPicker />
        </SettingsRow>

        <SettingsRow
          title={t("settings.appearance.font.title")}
          description={t("settings.appearance.font.description")}
          htmlFor="interface-font"
          align="center"
          controlAlign="end"
        >
          <Select
            value={currentFont}
            onValueChange={(next) => selectFont(next as FontId)}
          >
            <SelectTrigger id="interface-font" className="w-full">
              <SelectValue>
                {fontLabel(
                  currentFont,
                  FONT_OPTIONS.find((font) => font.id === currentFont)?.label ?? "",
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {FONT_OPTIONS.map(({ id, label, cssValue }) => (
                <SelectItem
                  key={id}
                  value={id}
                  style={{
                    fontFamily: cssValue ?? "var(--font-plus-jakarta-sans)",
                  }}
                >
                  {fontLabel(id, label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>

        <SettingsRow
          title={t("settings.appearance.language.title")}
          description={t("settings.appearance.language.description")}
          htmlFor="interface-language"
          align="center"
          controlAlign="end"
        >
          <Select
            value={language}
            onValueChange={(next) => setLanguage(parseAppLanguage(next))}
          >
            <SelectTrigger id="interface-language" className="w-full">
              <SelectValue>{languageLabel(language)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {LANGUAGES.map((value) => (
                <SelectItem
                  key={value}
                  value={value}
                  lang={value === "system" ? undefined : value}
                >
                  {languageLabel(value)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title={t("settings.general.messages.title")}
        description={t("settings.general.messages.description")}
      >
        <SettingsRow
          title={t("settings.general.messages.expandActivity.title")}
          description={t("settings.general.messages.expandActivity.description")}
          htmlFor="expand-activity"
          align="center"
          controlAlign="end"
          layout="toggle"
        >
          <Switch
            id="expand-activity"
            checked={expandActivity}
            onCheckedChange={(next) => setExpandActivity(next)}
            aria-label={t("settings.general.messages.expandActivity.title")}
          />
        </SettingsRow>

        <SettingsRow
          title={t("settings.general.messages.messageStats.title")}
          description={t("settings.general.messages.messageStats.description")}
          htmlFor="message-stats"
          align="center"
          controlAlign="end"
          layout="toggle"
        >
          <Switch
            id="message-stats"
            checked={messageStatsEnabled}
            onCheckedChange={(next) => setMessageStatsEnabled(next)}
            aria-label={t("settings.general.messages.messageStats.toggle")}
          />
        </SettingsRow>

        <SettingsRow
          title={t("settings.general.messages.contextMeter.title")}
          description={t("settings.general.messages.contextMeter.description")}
          htmlFor="context-meter"
          align="center"
          controlAlign="end"
          layout="toggle"
        >
          <Switch
            id="context-meter"
            checked={contextMeterEnabled}
            onCheckedChange={(next) => setContextMeterEnabled(next)}
            aria-label={t("settings.general.messages.contextMeter.toggle")}
          />
        </SettingsRow>

        <SettingsRow
          title={t("settings.general.messages.sessionCost.title")}
          description={t("settings.general.messages.sessionCost.description")}
          htmlFor="session-cost"
          align="center"
          controlAlign="end"
          layout="toggle"
        >
          <Switch
            id="session-cost"
            checked={sessionCostEnabled}
            onCheckedChange={(next) => setSessionCostEnabled(next)}
            aria-label={t("settings.general.messages.sessionCost.toggle")}
          />
        </SettingsRow>

        <CentLimitRow
          id="average-cost-limit"
          storageKey={AVERAGE_LIMIT_STORAGE_KEY}
          title={t("settings.general.messages.costLimit.averageTitle")}
          description={t("settings.general.messages.costLimit.averageDescription")}
          disabled={!sessionCostEnabled}
        />

        <CentLimitRow
          id="cost-rise-limit"
          storageKey={RISE_LIMIT_STORAGE_KEY}
          title={t("settings.general.messages.costLimit.riseTitle")}
          description={t("settings.general.messages.costLimit.riseDescription")}
          disabled={!sessionCostEnabled}
        />
      </SettingsSection>

      <AgentAlertsSection />
    </SettingsPage>
  );
}
