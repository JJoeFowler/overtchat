import { i18n } from "@overtchat/shared/i18n";
import { note, noteError } from "@overtchat/shared/diagnostics";
import * as Crypto from "expo-crypto";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { Alert, AppState, Platform } from "react-native";
import { useSyncExternalStore } from "react";
import { authFetch } from "@/lib/api";
import { noteErrorKind } from "@/lib/noteFailures";
import { parseNotificationTarget } from "./model";

export type NotificationPreferences = {
  chats: boolean;
  agents: boolean;
  previews: boolean;
  /** Asks this device to approve sign-ins to the account. */
  signIns: boolean;
};
export type NotificationScope = {
  server: string;
  userId: string;
  cookie: string;
};
type Settings = NotificationPreferences & { id: string; token?: string };
const cache = new Map<string, Settings>();
const listeners = new Set<() => void>();
let active: { scope: NotificationScope; viewing: string | null } | undefined;
let operations = Promise.resolve();
const paused = new Set<string>();
const errors = new Map<string, string>();
const INTRO_KEY = "overtchat.pushIntroShown";

function key(scope: NotificationScope) {
  // Encode every UTF-16 code unit, avoiding URL/user delimiter collisions and
  // SecureStore's restricted key alphabet. Each identity gets its own record.
  return (
    "overtchat.push." +
    JSON.stringify([scope.server, scope.userId])
      .split("")
      .map((char) => char.charCodeAt(0).toString(16).padStart(4, "0"))
      .join("")
  );
}
function emit() {
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Gives this phone's notification settings for one account on one server, from
 * memory or, the first time, from secure storage.
 *
 * Saved settings count only if every part has the right type. Settings from
 * before sign-in approval lack that part, and get it if the phone already
 * notifies of something. Everything else, including storage that can't be read
 * or a damaged text, starts opted out under a new id, since a phone must never
 * notify because of an error. A failed reading is noted without its message.
 *
 * The new settings aren't saved here, only kept in memory; that happens when
 * notifications are turned on.
 *
 * @param scope - The server and the account.
 * @returns The settings. The same object until they are saved, so that
 *   `useSyncExternalStore` sees no change where there is none.
 */
export function notificationSettings(scope: NotificationScope): Settings {
  const id = key(scope);
  let settings = cache.get(id);
  if (!settings) {
    try {
      const saved = JSON.parse(
        SecureStore.getItem(id) ?? "null",
      ) as (Omit<Settings, "signIns"> & { signIns?: unknown }) | null;
      if (
        saved &&
        typeof saved.id === "string" &&
        typeof saved.chats === "boolean" &&
        typeof saved.agents === "boolean" &&
        typeof saved.previews === "boolean"
      )
        settings = {
          ...saved,
          // Saved before sign-in approval: devices that already notify also
          // get sign-in requests.
          signIns:
            typeof saved.signIns === "boolean"
              ? saved.signIns
              : saved.chats || saved.agents,
        };
    } catch (error) {
      noteErrorKind("notifications", "could not read the saved settings", error);
      /* A missing/corrupt preference starts opted out. */
    }
    // Settings are saved once notifications are turned on. A phone that saved
    // them while previews started off keeps what it saved.
    settings ??= {
      id: Crypto.randomUUID(),
      chats: false,
      agents: false,
      previews: true,
      signIns: false,
    };
    cache.set(id, settings);
  }
  return settings;
}
function save(scope: NotificationScope, settings: Settings) {
  SecureStore.setItem(key(scope), JSON.stringify(settings));
  cache.set(key(scope), settings);
  emit();
}
export function useNotificationSettings(scope: NotificationScope) {
  const settings = useSyncExternalStore(
    subscribe,
    () => notificationSettings(scope),
    () => notificationSettings(scope),
  );
  const error = useSyncExternalStore(
    subscribe,
    () => errors.get(key(scope)),
    () => undefined,
  );
  return { settings, error };
}
function serialized(task: () => Promise<void>): Promise<void> {
  const operation = operations.then(task);
  operations = operation.catch(() => {});
  return operation;
}

/**
 * Tells the server about this phone: to notify it, or to stop. It uses the
 * cookie in `scope` and not the current session, because turning off also
 * happens while signing out.
 *
 * After ten seconds without an answer, that is noted and the request is
 * stopped, so that this request can't hold up signing out for long when the
 * server is gone. A 401 while turning off counts as done, because the session
 * is already over.
 *
 * @param scope - The server, the account and its cookie.
 * @param settings - What to notify about, with the phone's id and token.
 * @param enabled - Whether to register the phone or remove it.
 * @throws An error with a translated message when the server refuses, a special
 *   one for a server without notifications, or whatever `fetch` throws without
 *   an answer.
 */
async function updateServer(
  scope: NotificationScope,
  settings: Settings,
  enabled: boolean,
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    note("notifications", "the server did not answer in time", { enabled });
    controller.abort();
  }, 10_000);
  try {
    const response = await authFetch(`${scope.server}/api/push-devices`, {
      method: enabled ? "POST" : "DELETE",
      headers: { "Content-Type": "application/json", Cookie: scope.cookie },
      body: JSON.stringify(enabled ? settings : { id: settings.id }),
      signal: controller.signal,
    });
    if (!response.ok && !(response.status === 401 && !enabled)) {
      throw new Error(
        response.status === 404
          ? i18n.t("app.mobile.notifications.serverUpdateRequired")
          : i18n.t("app.mobile.notifications.saveFailed"),
      );
    }
  } finally {
    clearTimeout(timeout);
  }
}
async function permitted(request: boolean) {
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("chat-responses", {
      name: i18n.t("app.mobile.notifications.channels.chatResponses"),
      importance: Notifications.AndroidImportance.HIGH,
    });
    // The channel id predates alerts for requests and failures; its name says
    // what it carries now.
    await Notifications.setNotificationChannelAsync("agent-idle", {
      name: i18n.t("app.mobile.notifications.channels.agentActivity"),
      importance: Notifications.AndroidImportance.HIGH,
    });
    await Notifications.setNotificationChannelAsync("sign-in-requests", {
      name: i18n.t("app.mobile.notifications.channels.signInRequests"),
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
  let permission = await Notifications.getPermissionsAsync();
  if (request && !permission.granted && permission.canAskAgain)
    permission = await Notifications.requestPermissionsAsync();
  return (
    permission.granted ||
    permission.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
  );
}

/**
 * Brings the server and the phone to the same settings.
 *
 * 1. If anything is to be notified, the phone's permission is checked. Without
 *    it, the server is told to stop, and an error says that notifications are
 *    switched off on the phone.
 * 2. A push token is fetched, the address under which the push service finds
 *    this phone. A failure is noted with its message, which names the service's
 *    reason and nothing private, and becomes a sentence for the person.
 * 3. The server is told, and only after that are the settings saved, so that a
 *    new choice doesn't show as made before the server knows it.
 *
 * An account that is signing out (`paused`) is left alone, checked again after
 * the waiting for the token.
 *
 * @param scope - The server and the account.
 * @param preferences - What to notify about.
 * @param requestPermission - Whether Android or iOS may ask the person now.
 * @param devicePushToken - The token the push service just reported, so it is
 *   not fetched again.
 * @throws An error with a translated message if the phone's permission, the
 *   app's project id or the token is missing, and whatever `updateServer`
 *   throws.
 */
async function register(
  scope: NotificationScope,
  preferences: NotificationPreferences,
  requestPermission: boolean,
  /** The token the push service just reported, so it is not fetched again. */
  devicePushToken?: Notifications.DevicePushToken,
) {
  if (paused.has(key(scope))) return;
  let next = { ...notificationSettings(scope), ...preferences };
  const enabled = next.chats || next.agents || next.signIns;
  if (enabled) {
    if (!(await permitted(requestPermission))) {
      await updateServer(scope, next, false);
      throw new Error(i18n.t("app.mobile.notifications.permissionDisabled"));
    }
    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId ??
      Constants.easConfig?.projectId;
    if (!projectId)
      throw new Error(i18n.t("app.mobile.notifications.notConfigured"));
    try {
      next = {
        ...next,
        token: (
          await Notifications.getExpoPushTokenAsync({
            projectId,
            devicePushToken,
          })
        ).data,
      };
    } catch (error) {
      noteError("notifications", "could not get a push token", error);
      throw new Error(i18n.t("app.mobile.notifications.registerFailed"));
    }
  }
  if (paused.has(key(scope))) return;
  await updateServer(scope, next, enabled);
  save(scope, next);
}

/**
 * Offers to turn on notifications, once per phone. Called only from
 * authenticated, foreground routes.
 *
 * It does nothing while the app isn't in front, for an account that isn't the
 * active one or is signing out, or if notifications are on already. That the
 * offer was made is saved before it is shown, and also when nothing is shown
 * because notifications are on. If that can't be read or saved, it is noted and
 * nothing is shown, because the offer would come back at every start.
 *
 * The dialog can outlive the sign-in, so its button checks the account again
 * before it registers anything.
 *
 * @param scope - The account the offer is for.
 */
export function showNotificationIntro(scope: NotificationScope) {
  if (
    AppState.currentState !== "active" ||
    !active ||
    key(active.scope) !== key(scope) ||
    paused.has(key(scope))
  )
    return;
  try {
    if (SecureStore.getItem(INTRO_KEY) === "true") return;
    // Persist before showing: rerenders, relaunches, or switching accounts must
    // not repeatedly ask. An interrupted prompt can still be enabled in Settings.
    SecureStore.setItem(INTRO_KEY, "true");
  } catch (error) {
    noteError("notifications", "could not save that the introduction was shown", error);
    return;
  }
  const settings = notificationSettings(scope);
  if (settings.chats || settings.agents || settings.signIns) return;
  Alert.alert(
    i18n.t("app.mobile.notifications.introTitle"),
    i18n.t("app.mobile.notifications.introBody"),
    [
      { text: i18n.t("common.actions.notNow"), style: "cancel" },
      {
        text: i18n.t("app.alertsIntro.enable"),
        onPress: () => {
          // A dialog may outlive its login; never register a previous identity.
          if (
            !active ||
            key(active.scope) !== key(scope) ||
            paused.has(key(scope))
          )
            return;
          void changeNotificationPreferences(active.scope, {
            chats: true,
            agents: true,
            signIns: true,
          }).catch((error: unknown) => {
            if (active && key(active.scope) === key(scope)) {
              Alert.alert(
                i18n.t("app.mobile.notifications.enableFailedTitle"),
                error instanceof Error
                  ? error.message
                  : i18n.t("app.mobile.notifications.enableFailedFallback"),
              );
            }
          });
        },
      },
    ],
    { cancelable: true },
  );
}

/**
 * Changes what this phone notifies about, from the settings or the
 * introduction. The phone may ask for permission. Changes run one after the
 * other, so two quick taps can't arrive in the wrong order.
 *
 * A failure is noted without its message, kept as text for the settings page,
 * and passed on. The phone then keeps the old settings. The server may know
 * better: without the phone's permission it was told to stop, and an answer
 * that got lost may have followed a change it made.
 *
 * @param scope - The server and the account.
 * @param patch - Only what changes.
 * @returns A promise that ends when the server knows.
 * @throws What `register` throws, so that the caller can show it.
 */
export function changeNotificationPreferences(
  scope: NotificationScope,
  patch: Partial<NotificationPreferences>,
) {
  return serialized(async () => {
    try {
      await register(scope, { ...notificationSettings(scope), ...patch }, true);
      errors.delete(key(scope));
    } catch (error) {
      noteErrorKind("notifications", "could not save the settings", error);
      errors.set(
        key(scope),
        error instanceof Error
          ? error.message
          : i18n.t("app.mobile.notifications.updateFailed"),
      );
      throw error;
    } finally {
      emit();
    }
  });
}

/**
 * Renews this phone's registration: when the app starts or comes to the front,
 * when the network returns, and when the push service reports a new token. It
 * never asks for permission, and does nothing if notifications are off or the
 * account is signing out.
 *
 * A failure is noted without its message and shown on the settings page, but
 * not passed on, because nobody asked for this. The next of those moments tries
 * again.
 *
 * @param scope - The server and the account.
 * @param devicePushToken - A new token, if that is the reason for the call.
 * @returns A promise that always ends well.
 */
export function syncNotifications(
  scope: NotificationScope,
  devicePushToken?: Notifications.DevicePushToken,
) {
  if (paused.has(key(scope))) return Promise.resolve();
  const settings = notificationSettings(scope);
  if (!settings.chats && !settings.agents && !settings.signIns)
    return Promise.resolve();
  return serialized(async () => {
    try {
      await register(scope, notificationSettings(scope), false, devicePushToken);
      errors.delete(key(scope));
    } catch (error) {
      noteErrorKind("notifications", "could not renew the registration", error);
      errors.set(
        key(scope),
        error instanceof Error
          ? error.message
          : i18n.t("app.mobile.notifications.syncFailed"),
      );
    } finally {
      emit();
    }
  });
}
export function setActiveNotificationScope(
  scope: NotificationScope,
  viewing: string | null,
) {
  paused.delete(key(scope));
  active = { scope, viewing };
}
export function clearActiveNotificationScope(scope: NotificationScope) {
  if (active && key(active.scope) === key(scope)) active = undefined;
}

/**
 * Turns notifications off for an account that is signing out. The account is
 * marked first, so that nothing registers it again meanwhile. Then the server
 * is told, behind any change still under way.
 *
 * Whatever the server says, the notifications that are still shown are cleared,
 * because they can hold words from the account's chats. If that fails, it is
 * noted and signing out goes on.
 *
 * @param scope - The account that is leaving, with a cookie that is still good.
 * @throws What `updateServer` throws, after the clearing. The phone could then
 *   still be notified, which the caller notes.
 */
export async function revokeNotifications(scope: NotificationScope) {
  paused.add(key(scope));
  clearActiveNotificationScope(scope);
  try {
    await serialized(() =>
      updateServer(scope, notificationSettings(scope), false),
    );
  } finally {
    await Notifications.dismissAllNotificationsAsync().catch((error) =>
      noteError("notifications", "could not clear the shown notifications", error),
    );
    Notifications.clearLastNotificationResponse();
  }
}

// Install at module load so foreground delivery never shows an unscoped alert.
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const settings = active ? notificationSettings(active.scope) : undefined;
    const target = settings
      ? parseNotificationTarget(notification.request.content.data, settings.id)
      : null;
    const enabled =
      target?.kind === "chat"
        ? settings?.chats
        : target?.kind === "agent"
          ? settings?.agents
          : settings?.signIns;
    const show = Boolean(
      target &&
        enabled &&
        !(
          AppState.currentState === "active" &&
          // The app shows a sign-in request itself while it's open.
          (target.kind === "sign-in" ||
            active?.viewing === `${target.kind}:${target.targetId}`)
        ),
    );
    return {
      shouldShowBanner: show,
      shouldShowList: show,
      shouldPlaySound: show,
      shouldSetBadge: false,
    };
  },
});
