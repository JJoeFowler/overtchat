import { note } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { agentHostLabel } from "@/lib/agents/workspaces";
import "server-only";
import { createHash } from "node:crypto";
import type { AgentProviderId } from "@overtchat/agent-bridge";
import { i18n } from "@overtchat/shared/i18n";
import {
  agentNotificationSession,
  notificationDevices,
  removeInvalidPushDevice,
  signInRequestDevices,
} from "@/lib/db/pushNotifications";
import type { pushDevices } from "@/lib/db/schema";
import {
  agentNotificationText,
  type AgentAttentionEvent,
  type AgentNotification,
  type AgentNotificationReason,
} from "./agentNotification";
import { agentClientRegistry, planAgentNotification } from "./presence";
import { resolveInitialAgentSessionTitle } from "@/lib/agents/sessionTitle";

type PushDevice = typeof pushDevices.$inferSelect;
export type PushNotification = {
  userId: string;
  kind: "chat" | "agent";
  targetId: string;
  eventId: string;
  /** What every device gets. */
  title: string;
  body: string;
  /** What devices that allow previews get instead. */
  preview?: { title?: string; body?: string };
  channelId: string;
  data?: Record<string, string>;
};
type ExpoTicket = {
  status: "ok" | "error";
  details?: { error?: string };
};

/**
 * Notes which reasons Expo gave for refusing messages, and how many of each.
 *
 * Expo answers "fine" for the whole batch and refuses single messages inside
 * it, so this is the only trace of a phone that gets nothing. One note for each
 * reason, not for each phone. Expo's own words can carry a phone's token, so
 * only its fixed error name is kept, such as "InvalidCredentials".
 *
 * @param tickets - Expo's answers, one for each message of a group.
 */
function noteRefusals(tickets: ExpoTicket[]) {
  const reasons = new Map<string, number>();
  for (const ticket of tickets) {
    if (ticket.status === "ok") continue;
    const reason = String(ticket.details?.error ?? "none given");
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  for (const [reason, devices] of reasons) {
    note("push", "Expo refused to deliver", { reason, devices, of: tickets.length });
  }
}

/**
 * Sends a notification to Expo, which passes it on to the phones.
 *
 * The devices go in groups of up to 100, all groups side by side, and each has
 * 10 seconds. The answer has one ticket per message in the same order. A ticket
 * that says the app is gone from the phone removes that device. Other
 * complaints keep it, because they can come from this server's own settings.
 *
 * Delivery is best-effort: there is no retry queue or receipt polling. A group
 * that can't be sent is noted in the log with its size, and the others still
 * go. A group that Expo refuses, and an answer that doesn't fit the group, are
 * noted too, and refused messages by `noteRefusals`. The console also gets a
 * line for each, without any token.
 *
 * @param devices - Whom to tell. An empty list sends nothing.
 * @param message - Makes the message for one device, since not every device
 *   shows previews.
 * @returns Resolves when every group was sent or failed.
 */
async function deliver(
  devices: PushDevice[],
  message: (device: PushDevice) => Record<string, unknown>,
) {
  const batches = [];
  for (let index = 0; index < devices.length; index += 100) {
    batches.push(devices.slice(index, index + 100));
  }
  await Promise.all(
    batches.map(async (batch) => {
      const messages = batch.map((device) => ({
        to: device.token,
        ...message(device),
      }));
      try {
        const token = process.env.EXPO_PUSH_ACCESS_TOKEN;
        const response = await fetch("https://exp.host/--/api/v2/push/send", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(messages),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) {
          note("push", "Expo refused the notifications", { status: response.status, devices: batch.length });
          console.warn(`[push] Expo returned HTTP ${response.status}.`);
          return;
        }
        const { data } = (await response.json()) as { data?: ExpoTicket[] };
        if (!Array.isArray(data) || data.length !== batch.length) {
          note("push", "Expo's answer could not be used", {
            tickets: Array.isArray(data) ? data.length : null,
            devices: batch.length,
          });
          console.warn("[push] Unexpected Expo ticket response.");
          return;
        }
        noteRefusals(data);
        data.forEach((ticket, index) => {
          if (ticket.status === "ok") return;
          if (ticket.details?.error === "DeviceNotRegistered") {
            removeInvalidPushDevice(batch[index].id, batch[index].token);
          }
          // Credential errors are publisher configuration problems, not invalid
          // device registrations. Keep tokens so future sends work after a fix.
          console.warn(
            "[push] Expo rejected a notification. Check push credentials and device registration.",
          );
        });
      } catch (error) {
        noteErrorKind("push", "sending notifications failed", error, { devices: batch.length });
        // Never log tokens, message bodies, or provider responses.
        console.warn("[push] Could not send notification to Expo.");
      }
    }),
  );
}

function collapseId(id: string) {
  return createHash("sha256").update(id).digest("hex");
}

export async function sendPushNotification(notification: PushNotification) {
  const { userId, kind, targetId, eventId } = notification;
  await deliver(notificationDevices(userId, kind, targetId), (device) => {
    const id = `${kind}:${eventId}:${device.id}`;
    const preview = device.previews ? notification.preview : undefined;
    return {
      title: preview?.title || notification.title,
      body: preview?.body || notification.body,
      data: {
        kind,
        targetId,
        registrationId: device.id,
        notificationId: id,
        ...notification.data,
      },
      collapseId: collapseId(id),
      tag: id,
      channelId: notification.channelId,
      sound: "default",
      priority: "high",
      ttl: 3600,
    };
  });
}

/**
 * Asks the user's devices to approve a sign-in. The notification carries no
 * secret: the app loads the request over its own login and answers there.
 */
export async function notifySignInRequest(request: {
  userId: string;
  id: string;
  device: string;
  expiresAt: Date;
}) {
  const ttl = Math.max(
    1,
    Math.floor((request.expiresAt.getTime() - Date.now()) / 1000),
  );
  await deliver(signInRequestDevices(request.userId), (device) => {
    const id = `sign-in:${request.id}:${device.id}`;
    return {
      title: "Is this you signing in?",
      body: device.previews
        ? `${request.device} is signing in to your account. Tap to approve or deny.`
        : "Someone is signing in to your account. Tap to approve or deny.",
      data: {
        kind: "sign-in",
        targetId: request.id,
        registrationId: device.id,
        notificationId: id,
      },
      collapseId: collapseId(id),
      tag: id,
      channelId: "sign-in-requests",
      sound: "default",
      priority: "high",
      ttl,
    };
  });
}

/** What a phone shows when the device keeps previews off. */
const PLAIN_PUSH: Record<AgentNotificationReason, { title: string; body: string }> = {
  approval: { title: "An agent needs approval", body: "Tap to review the request." },
  question: { title: "An agent has a question", body: "Tap to answer." },
  completed: { title: "An agent finished", body: "Tap to view the session." },
  failed: { title: "An agent failed", body: "Tap to view the session." },
};

/**
 * Tells the owner about a request or a finished turn: the web or desktop
 * client they used most recently if one is present, otherwise their phones.
 */
export async function notifyAgentAttention(event: AgentAttentionEvent) {
  const session = agentNotificationSession(event.sessionId);
  if (!session) return;
  const text = agentNotificationText(event, {
    title: resolveInitialAgentSessionTitle(session) ?? "New session",
    workspaceName: session.workspaceName,
    hostName: agentHostLabel({ name: session.hostName, sshAlias: session.hostSshAlias }, i18n.t),
  });
  const notification: AgentNotification = {
    sessionId: event.sessionId,
    reason: event.reason,
    eventId: event.eventId,
    ...text,
    provider: session.provider as AgentProviderId,
  };
  const now = Date.now();
  const plan = planAgentNotification(
    agentClientRegistry.clients(session.userId, now),
    event.sessionId,
    now,
  );
  if (
    plan.recipient &&
    agentClientRegistry.deliver(session.userId, plan.recipient, notification)
  ) {
    return;
  }
  // A client whose stream dropped since the plan leaves the phones to it.
  if (!plan.recipient && !plan.push) return;
  await sendPushNotification({
    userId: session.userId,
    kind: "agent",
    targetId: event.sessionId,
    eventId: event.eventId,
    ...PLAIN_PUSH[event.reason],
    preview: text,
    // One channel for every agent alert: phones predating this still show it.
    channelId: "agent-idle",
    data: { reason: event.reason },
  });
}
