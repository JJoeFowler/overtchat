import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AgentRuntimeStatus } from "@overtchat/agent-bridge";
import { getApiBase } from "@/lib/api";
import { findAgentSession, groupWorkspaces } from "@/lib/agents/workspaces";
import { fetchAgentConnections } from "@/lib/queries/agents";
import { queryKeys } from "@/lib/queries/keys";
import { recordAgentTurn, useStoreReviewPrompt } from "@/lib/storeReview";
import { noteErrorKind } from "@/lib/noteFailures";

/**
 * Counts agent turns toward the rating prompt as chat replies are. A turn
 * counts when its result is seen, also one that finished while the person was
 * away, but only one that finishes in front of them is a moment to ask.
 *
 * Whether a turn completed, failed or was stopped is the connector's to say, so
 * it is read from the session list and not guessed from the status. When the
 * session opens without running, and each time its status changes to anything
 * but running, the list is asked for anew, without trying again. The session's
 * last turn is then passed to `recordAgentTurn`, which counts each turn only
 * once. If the list can't be loaded, that is noted, and the turn is counted the
 * next time the session is opened.
 *
 * @param id - The session on the screen.
 * @param status - Its live status: undefined while the session is not
 *   connected, and then nothing is looked up.
 * @param quiet - Passed on to `useStoreReviewPrompt`: whether nothing is in the
 *   way of asking.
 */
export function useAgentTurnReview(
  id: string,
  status: AgentRuntimeStatus | undefined,
  quiet: boolean,
) {
  const queryClient = useQueryClient();
  const [finishedAt, setFinishedAt] = useState(0);
  const sawItRun = useRef(false);
  useEffect(() => {
    const watched = sawItRun.current;
    sawItRun.current = status === "running";
    if (status === undefined || status === "running") return;
    void queryClient
      .fetchQuery({
        queryKey: queryKeys.agentConnections(getApiBase()),
        queryFn: fetchAgentConnections,
        staleTime: 0,
        retry: false,
      })
      .then((connections) => {
        const turn = findAgentSession(groupWorkspaces(connections), id)?.item
          .session.lastTurn;
        if (turn && recordAgentTurn(turn) && watched) setFinishedAt(Date.now());
      })
      // Counted the next time the session is opened.
      .catch((error) => noteErrorKind("agents", "could not look up a finished turn", error));
  }, [id, status, queryClient]);
  useStoreReviewPrompt(finishedAt, quiet);
}
