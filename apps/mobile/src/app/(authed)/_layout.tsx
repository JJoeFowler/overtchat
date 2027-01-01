import { useNotifications } from "@/lib/notifications/useNotifications";
import * as Crypto from "expo-crypto";
import { Stack } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RequiredTwoFactorNotice } from "@/components/RequiredTwoFactorNotice";
import { ChatSessionContext, type ChatSession } from "@/lib/chat/session";
import { holdSharedContent, type SharedContent } from "@/lib/chat/sharedContent";
import { useSharedContent } from "@/lib/chat/useSharedContent";
import { useScheduledRunRefresh } from "@/lib/queries/scheduledTasks";
import { useTwoFactorStatus } from "@/lib/queries/twoFactor";
import { useSignInRequestPrompt } from "@/lib/queries/signInRequests";
import { useTheme } from "@/lib/theme";
import { heldVoiceChat, onHeldVoiceChat } from "@/lib/voice/heldCall";

export { RouteErrorBoundary as ErrorBoundary } from "@/components/RouteErrorBoundary";

/**
 * The chat that is open: its id, whether the server knows it yet, and the
 * project it will belong to.
 */
type State = {
  id: string;
  isNew: boolean;
  projectId: string | null;
  /** Nobody chose this chat: it is the empty one that the app opens with. */
  unchosen?: boolean;
};

/**
 * The frame around every screen of a signed-in person. It holds which chat is
 * open, since the drawer, projects, notifications and shared content all change
 * it, and passes it down through `ChatSessionContext`.
 *
 * It begins with an empty chat that nobody chose, or with the chat of a voice
 * call that went on while its screen was gone. Such a call may also turn up a
 * moment later. Its chat then replaces the open one only while that is still
 * `unchosen`, so nobody is taken away from a chat they opened.
 *
 * A new chat gets its id here, on the phone, before the server knows of it.
 * Shared content is held under that id, and the chat's screen picks it up from
 * there.
 *
 * What must work whichever screen is showing is started here too:
 * notifications, content shared from other apps, following scheduled runs, and
 * questions about sign-ins on other devices. If the server demands two-factor
 * and the account has none, the notice about it stands in the place of every
 * screen.
 */
export default function AuthedLayout() {
  const { colors } = useTheme();
  const [state, setState] = useState<State>(() => heldVoiceChat() ?? {
    id: Crypto.randomUUID(),
    isNew: true,
    projectId: null,
    unchosen: true,
  });

  // A voice call that lost its screen out of sight gets its chat back.
  useEffect(() => onHeldVoiceChat((chat) => {
    setState((current) => (current.unchosen ? chat : current));
  }), []);

  const startNewChat = useCallback((projectId: string | null = null) => {
    setState({ id: Crypto.randomUUID(), isNew: true, projectId });
  }, []);

  const openChat = useCallback((id: string) => {
    setState({ id, isNew: false, projectId: null });
  }, []);

  const startSharedChat = useCallback((content: SharedContent) => {
    const id = Crypto.randomUUID();
    holdSharedContent(id, content);
    setState({ id, isNew: true, projectId: null });
  }, []);

  const session = useMemo<ChatSession>(
    () => ({
      activeChatId: state.id,
      isNewChat: state.isNew,
      activeProjectId: state.projectId,
      startNewChat,
      openChat,
    }),
    [state, startNewChat, openChat],
  );

  useNotifications(session);
  useSharedContent(startSharedChat);
  // Kept here, above every screen, so the task list, a task's runs and the
  // chat list follow a run whichever of them is showing.
  useScheduledRunRefresh();
  const twoFactor = useTwoFactorStatus();
  useSignInRequestPrompt({ enabled: twoFactor.data?.enabled === true });

  if (twoFactor.data?.required && !twoFactor.data.enabled) {
    return <RequiredTwoFactorNotice onCheckAgain={() => void twoFactor.refetch()} />;
  }

  return (
    <ChatSessionContext.Provider value={session}>
      <Stack
        screenOptions={{
          contentStyle: { backgroundColor: colors.background },
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.foreground,
          headerShadowVisible: false,
        }}
      >
        <Stack.Screen name="(drawer)" options={{ headerShown: false }} />
        <Stack.Screen name="settings" options={{ headerShown: false }} />
        <Stack.Screen name="personalization" />
        <Stack.Screen name="search" />
        <Stack.Screen name="projects/[id]" />
        <Stack.Screen name="scheduled/index" />
        <Stack.Screen name="scheduled/[id]" />
        <Stack.Screen name="sign-in-request" options={{ presentation: "modal" }} />
      </Stack>
    </ChatSessionContext.Provider>
  );
}
