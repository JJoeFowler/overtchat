import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Alert } from "react-native";
import { Directory, File } from "expo-file-system";
import * as DocumentPicker from "expo-document-picker";
import { useQueryClient } from "@tanstack/react-query";
import {
  SettingsPage,
  Section,
  Row,
  Label,
  QueryState,
  Toggle,
  useAction,
} from "@/components/settings/SettingsUI";
import { authFetch, getApiBase } from "@/lib/api";
import { ERROR_DETAIL_PATH, type ErrorDetail } from "@overtchat/shared/diagnostics";
import { getAuthClient } from "@/lib/auth/client";
import { followErrorDetail } from "@/lib/diagnostics";
import { settingsRequest, useSettingsQuery } from "@/lib/queries/settings";
import { queryKeys } from "@/lib/queries/keys";

/** Settings requests add "/api" themselves. */
const DETAIL_PATH = ERROR_DETAIL_PATH.replace(/^\/api/, "");

/**
 * The settings page for the person's data: saving everything as a file, reading
 * such a file back, and, for administrators, how much the error log keeps.
 *
 * One action runs at a time, through `useAction`, which also notes and holds
 * its failure. `result` is the sentence about the last one that worked.
 *
 * The switch for full errors appears when the server has said how it is set. It
 * applies to the server and to every device that uses it, so only
 * administrators see it.
 */
export default function Data() {
  const { t } = useTranslation();
  const action = useAction();
  const [result, setResult] = useState("");
  const client = useQueryClient();
  const isAdmin = getAuthClient().useSession().data?.user.role === "admin";
  const errorDetail = useSettingsQuery<ErrorDetail>(DETAIL_PATH, true);
  /**
   * Changes on the server whether notes may quote full errors, and lets this
   * phone follow at once. The value that the server gives back is used, not the
   * one that was asked for. Without the last step, the phone would go on as
   * before until it next asks.
   *
   * @param fullErrors - Whether error messages are kept in full. They can
   *   contain private words.
   * @throws If the server refuses; `useAction` shows it.
   */
  async function changeErrorDetail(fullErrors: boolean) {
    const saved = await settingsRequest<ErrorDetail>(DETAIL_PATH, "PUT", { fullErrors });
    client.setQueryData(queryKeys.settings(DETAIL_PATH), saved);
    followErrorDetail(saved);
  }
  /**
   * Saves everything as one JSON file in a folder that the person picks.
   * Closing the picker ends it without a message. The file's name has the date
   * and time, without the characters that some systems don't allow in names.
   */
  async function exportData() {
    setResult("");
    let directory: Directory;
    try {
      directory = await Directory.pickDirectoryAsync();
    } catch (error) {
      if (error instanceof Error && /cancel/i.test(error.message)) return;
      throw error;
    }
    const response = await authFetch(`${getApiBase()}/api/export`);
    if (!response.ok)
      throw new Error(
        t("data.mobile.export.failedWithStatus", { status: response.status }),
      );
    const file = directory.createFile(
      `overtchat-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
      "application/json",
    );
    file.writeSync(new Uint8Array(await response.arrayBuffer()));
    setResult(t("data.mobile.export.saved"));
  }
  /**
   * Lets the person choose a file, asks once more, and sends it to the server.
   * Files above 50 MB are refused before anything is sent. Afterwards the lists
   * of chats, projects and memories are read again. The phone's temporary copy
   * is deleted once the sending has ended, also after a failure. It stays if
   * the file was too large or the question was answered with "Cancel".
   */
  async function selectImport() {
    const selection = await DocumentPicker.getDocumentAsync({
      type: [
        "application/json",
        "application/zip",
        "application/x-zip-compressed",
      ],
      copyToCacheDirectory: true,
    });
    if (selection.canceled) return;
    const selected = selection.assets[0];
    if ((selected.size ?? 0) > 50 * 1024 * 1024)
      throw new Error(t("data.mobile.import.tooLarge"));
    Alert.alert(
      t("data.mobile.import.confirmTitle"),
      t("data.mobile.import.confirmMessage", { name: selected.name }),
      [
        { text: t("common.actions.cancel"), style: "cancel" },
        {
          text: t("data.import.title"),
          onPress: () =>
            void action.run(async () => {
              setResult("");
              const file = new File(selected.uri);
              const form = new FormData();
              form.append("file", file as unknown as Blob, selected.name);
              try {
                const response = await authFetch(`${getApiBase()}/api/import`, {
                  method: "POST",
                  body: form,
                });
                const data = (await response.json()) as {
                  error?: string;
                  importedChats: number;
                  importedMessages: number;
                  importedMemories: number;
                };
                if (!response.ok)
                  throw new Error(data.error ?? t("data.import.failed"));
                await Promise.all([
                  client.invalidateQueries({ queryKey: queryKeys.chats() }),
                  client.invalidateQueries({ queryKey: queryKeys.projects() }),
                  client.invalidateQueries({
                    queryKey: queryKeys.personalization(),
                  }),
                ]);
                setResult(
                  t("data.mobile.import.complete", {
                    chats: t("data.import.chatCount", {
                      count: data.importedChats,
                    }),
                    messages: t("data.mobile.import.messageCount", {
                      count: data.importedMessages,
                    }),
                    memories: t("data.import.memoryCount", {
                      count: data.importedMemories,
                    }),
                  }),
                );
              } finally {
                if (file.exists) file.delete();
              }
            }),
        },
      ],
    );
  }
  return (
    <SettingsPage title={t("settings.mobile.index.dataAndBackups")}>
      <Section
        title={t("data.export.title")}
        description={t("data.mobile.export.description")}
      >
        <Row
          title={
            action.busy
              ? t("common.states.working")
              : t("data.mobile.export.action")
          }
          icon="download-outline"
          disabled={action.busy}
          onPress={() => void action.run(exportData)}
        />
      </Section>
      <Section
        title={t("data.import.title")}
        description={t("data.mobile.import.description")}
      >
        <Row
          title={t("data.mobile.import.chooseFile")}
          icon="push-outline"
          disabled={action.busy}
          onPress={() => void action.run(selectImport)}
        />
      </Section>
      {isAdmin && (
        <Section
          title={t("data.errorLog.title")}
          description={t("data.errorLog.fullErrorsDescription")}
        >
          <QueryState query={errorDetail} />
          {errorDetail.data && (
            <Toggle
              title={t("data.errorLog.fullErrors")}
              value={errorDetail.data.fullErrors}
              disabled={action.busy}
              onChange={(next) => void action.run(() => changeErrorDetail(next))}
            />
          )}
        </Section>
      )}
      {action.error && <Label error>{action.error}</Label>}
      {result && <Label>{result}</Label>}
    </SettingsPage>
  );
}
