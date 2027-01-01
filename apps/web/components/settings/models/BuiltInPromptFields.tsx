/**
 * The form fields for a model's own wording of the app's built-in instructions.
 * What a set of changes means, and when a part counts as changed, is decided in
 * the shared package; this is only the form.
 */

"use client";

import {
  BUILT_IN_PROMPT_KEYS,
  BUILT_IN_PROMPT_MAX_LENGTH,
  type BuiltInPrompts,
  withBuiltInPrompt,
} from "@overtchat/shared";
import { useTranslation } from "react-i18next";
import { SettingsRow } from "../SettingsRows";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useBuiltInPrompts } from "@/lib/queries/modelConfigs";

/**
 * The app's own instructions, in the words that this model gets, each in a text
 * field that opens on a click.
 *
 * @remarks
 * The app adds instructions to a model's system prompt, for example for the
 * pictures it can make. Here an administrator can read them and change them for
 * one model. A changed one gets a button that brings the app's text back.
 *
 * Only differences are stored. A text that is the same as the app's isn't, so
 * that the model gets improvements of that text with a later version. An empty
 * text is a difference too: it sends nothing for that part.
 *
 * The app's texts come from the server. Until they have arrived, nothing is
 * shown, because without them a change couldn't be told from the original.
 *
 * @param props.value - The parts that this model words differently, or null.
 * @param props.onChange - Called with the new set after every change, and with
 *   null when no part differs any more.
 */
export function BuiltInPromptFields({
  value,
  onChange,
}: {
  value: BuiltInPrompts | null;
  onChange: (value: BuiltInPrompts | null) => void;
}) {
  const { t } = useTranslation();
  const { data: defaults } = useBuiltInPrompts();
  if (!defaults) return null;

  return (
    <SettingsRow
      title={t("models.builtInPrompts.title")}
      description={t("models.builtInPrompts.description")}
      align="start"
    >
      <div className="space-y-3">
        {BUILT_IN_PROMPT_KEYS.map((key) => {
          const title = t(`models.builtInPrompts.parts.${key}`);
          const text = value?.[key] ?? defaults[key];
          /**
           * Sets this part's text, for typing as well as for the button.
           * Setting the app's own text removes the part from what is stored.
           */
          const change = (next: string) =>
            onChange(withBuiltInPrompt(value, key, next, defaults[key]));
          return (
            <details key={key} className="rounded-lg border px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium">{title}</summary>
              <div className="mt-2 space-y-2">
                <Textarea
                  aria-label={title}
                  rows={8}
                  maxLength={BUILT_IN_PROMPT_MAX_LENGTH}
                  className="min-h-28 resize-y"
                  value={text}
                  onChange={(event) => change(event.target.value)}
                />
                {text !== defaults[key] && (
                  <Button type="button" variant="outline" size="sm" onClick={() => change(defaults[key])}>
                    {t("models.builtInPrompts.reset")}
                  </Button>
                )}
              </div>
            </details>
          );
        })}
      </div>
    </SettingsRow>
  );
}
