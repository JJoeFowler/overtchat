import { i18n } from "@overtchat/shared/i18n";
import { useQuery } from "@tanstack/react-query";
import type { ImageCapability, VoiceCapability } from "@overtchat/shared";
import { authFetch, getApiBase } from "@/lib/api";
import { queryKeys } from "./keys";

/**
 * Asks the server what it can do, so that the app can hide what an older one
 * doesn't know. All parts are optional: one that is missing counts as "no". The
 * answer is taken as fresh for 30 seconds, so many components can ask without
 * many requests.
 *
 * @returns The query. Its error has a translated message.
 */
export function useCapabilities() {
  return useQuery({
    queryKey: queryKeys.capabilities(),
    queryFn: async (): Promise<{
      capabilities: {
        images?: ImageCapability;
        voice?: VoiceCapability;
        chatPinning?: boolean;
        /**
         * Whether a chat can be exported as Markdown, which "Copy chat" needs.
         * Absent on a server from before that.
         */
        chatMarkdownExport?: boolean;
        /** Absent on a server from before chats could fork. */
        chatForking?: boolean;
        /** Absent on a server from before a chat could choose its MCP servers. */
        chatMcpServers?: boolean;
        scheduledTasks?: boolean;
      };
    }> => {
      const response = await authFetch(`${getApiBase()}/api/capabilities`);
      if (!response.ok) throw new Error(i18n.t("common.mobile.errors.loadCapabilities"));
      return response.json();
    },
    staleTime: 30_000,
  });
}
