/**
 * The part of a model's settings that shows the instructions the app itself
 * sends to a model, and lets an administrator change them for this model.
 */

import {
  BUILT_IN_PROMPT_KEYS,
  BUILT_IN_PROMPT_MAX_LENGTH,
  type BuiltInPromptKey,
  type BuiltInPrompts,
  withBuiltInPrompt,
} from "@overtchat/shared";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsQuery } from "@/lib/queries/settings";
import { Field, Row } from "./SettingsUI";

/**
 * The app's own instructions, in the words that this model gets. One part at a
 * time is unfolded, because the texts are long. A part that was changed has a
 * row that brings the app's text back.
 *
 * The app's texts come from the server. Until they are there, nothing is shown,
 * and so nothing at all with a server from before this setting, which answers
 * with an error.
 *
 * Nothing is saved here. A change goes to the caller, which saves it with the
 * model's other settings.
 *
 * @param editable - Whether the person may change this model.
 * @param value - The model's own wording, with only the parts that differ from
 *   the app's; null if there are none.
 * @param onChange - Gets the new wording in the same form.
 */
export function BuiltInPromptFields({
  editable,
  value,
  onChange,
}: {
  editable: boolean;
  value: BuiltInPrompts | null;
  onChange: (value: BuiltInPrompts | null) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<BuiltInPromptKey | null>(null);
  // A server from before this setting answers with an error, and shows nothing.
  const { data } = useSettingsQuery<{ builtInPrompts: Record<BuiltInPromptKey, string> }>(
    "/model-configs/built-in-prompts",
    true,
  );
  const defaults = data?.builtInPrompts;
  if (!defaults) return null;

  return (
    <>
      <Row title={t("models.builtInPrompts.title")} detail={t("models.builtInPrompts.description")} />
      {BUILT_IN_PROMPT_KEYS.map((key) => {
        const title = t(`models.builtInPrompts.parts.${key}`);
        // An empty text is a choice too: that part is then not sent. So only a
        // missing one gets the app's.
        const text = value?.[key] ?? defaults[key];
        /**
         * Puts a new text for this part into the model's wording.
         * `withBuiltInPrompt` drops it if it is the app's own text, so that
         * this model goes on getting later improvements of it.
         *
         * @param next - The new text; empty to send nothing.
         */
        const change = (next: string) => onChange(withBuiltInPrompt(value, key, next, defaults[key]));
        return (
          <Fragment key={key}>
            <Row
              title={title}
              expanded={open === key}
              onPress={() => setOpen(open === key ? null : key)}
            />
            {open === key ? (
              <Field
                editable={editable}
                label={title}
                value={text}
                onChangeText={change}
                maxLength={BUILT_IN_PROMPT_MAX_LENGTH}
                multiline
                autoCapitalize="sentences"
              />
            ) : null}
            {open === key && text !== defaults[key] ? (
              <Row
                title={t("models.builtInPrompts.reset")}
                disabled={!editable}
                onPress={() => change(defaults[key])}
              />
            ) : null}
          </Fragment>
        );
      })}
    </>
  );
}
