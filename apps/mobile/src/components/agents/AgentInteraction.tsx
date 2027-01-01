import { ErrorNotice } from "@/components/ErrorNotice";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, View } from "react-native";
import type {
  AgentRuntimeSnapshot,
  AgentSessionCommand,
} from "@overtchat/agent-bridge";
import { safeExternalUrl } from "@overtchat/shared/agent-interaction";
import { approvalDetails } from "@/lib/agents/tool-details";
import { noteLinkFailed } from "@/lib/noteFailures";
import { AgentDetailSections } from "./AgentToolDetails";
import { AgentApprovalActions } from "./AgentApprovalActions";
import { AgentButton, AgentSheet, AgentText } from "./AgentPrimitives";

type Request = NonNullable<AgentRuntimeSnapshot["pendingInteraction"]>;
type Response = Omit<
  Extract<AgentSessionCommand, { type: "interaction_response" }>,
  "type" | "id"
>;

/**
 * The sheet for a question on which an agent is waiting. What it shows depends
 * on the request:
 *
 * - A permission for a tool: the details of what it would do, and the choices
 *   the agent offers, at the bottom. If an edit comes without its changes, the
 *   sheet says so, as the person would otherwise approve something unseen.
 * - A sign-in at another service: a button that opens the page, one to say it
 *   is done, and one to cancel. Only an address that `safeExternalUrl` accepts
 *   is opened. With any other, a warning stands in the button's place, "done"
 *   is locked, and only cancelling is left.
 * - Anything else can't be answered on the phone. The sheet refers to the web
 *   app and offers to cancel.
 *
 * If the phone can't open the page, that is noted without its address and
 * shown. The answer itself goes to the caller, who also knows whether it is on
 * its way and whether it failed.
 *
 * @param request - The open question, from the session's latest state.
 * @param onClose - Hides the sheet only. The agent goes on waiting.
 * @param pending - Whether an answer is on its way; all answers are locked
 *   then.
 * @param error - Why the last answer failed. It is shown instead of an error
 *   with the link.
 * @param onRespond - Sends the answer: a choice, a confirmation or a
 *   cancellation.
 */
export function AgentInteraction({
  request,
  visible,
  onClose,
  pending,
  error,
  onRespond,
}: {
  request: Request;
  visible: boolean;
  onClose: () => void;
  pending: boolean;
  error?: string;
  onRespond: (response: Response) => void;
}) {
  const { t } = useTranslation();
  const [linkError, setLinkError] = useState<string>();
  const approval = approvalDetails(request, t);
  const tool = approval.choices.length > 0;
  const url = safeExternalUrl(request.url);
  return (
    <AgentSheet
      title={approval.title}
      visible={visible}
      onClose={onClose}
      closeLabel={t("agents.mobile.interaction.closeLabel")}
      snapPoints={["70%", "90%"]}
      footer={
        tool ? (
          <AgentApprovalActions
            choices={approval.choices}
            disabled={pending}
            onChoose={(value) => onRespond({ value })}
          />
        ) : undefined
      }
    >
      {!!approval.message && <AgentText>{approval.message}</AgentText>}
      <AgentDetailSections sections={approval.sections} />
      {tool &&
        approval.category === "edit" &&
        !approval.sections.some(
          (section) =>
            section.kind === "diff" ||
            [
              t("agents.toolDetails.before"),
              t("agents.toolDetails.after"),
            ].includes(section.label),
        ) && (
          <AgentText muted>
            {t("agents.mobile.interaction.noChangePreview")}
          </AgentText>
        )}
      {request.method === "external" &&
        (url ? (
          <AgentButton
            label={t("agents.dialogs.openAuthPage")}
            onPress={() => {
              void Linking.openURL(url).catch((error) => {
                noteLinkFailed("agent sign-in")(error);
                setLinkError(t("agents.mobile.interaction.openAuthFailed"));
              });
            }}
          />
        ) : (
          <AgentText danger>
            {t("agents.mobile.interaction.invalidAuthUrl")}
          </AgentText>
        ))}
      {request.method !== "external" && !tool && (
        <AgentText muted>
          {t("agents.mobile.interaction.webAppRequired")}
        </AgentText>
      )}
      {!!(error || linkError) && (
        <ErrorNotice message={error || linkError} />
      )}
      {!tool && (
        <View style={{ gap: 4 }}>
          {request.method === "external" && (
            <AgentButton
              label={t("agents.mobile.interaction.submitResponse")}
              disabled={pending || !url}
              onPress={() => onRespond({ confirmed: true })}
            />
          )}
          <AgentButton
            label={t("agents.mobile.interaction.cancelRequest")}
            disabled={pending}
            onPress={() => onRespond({ cancelled: true })}
          />
        </View>
      )}
    </AgentSheet>
  );
}
