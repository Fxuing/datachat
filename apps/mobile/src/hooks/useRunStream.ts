import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  initialRunStreamState,
  runStreamReducer,
  subscribeRunStream,
  type ActiveRunTransport,
  type RunStreamState,
} from "@datachat/client-core";
import { abortRun, httpClient } from "../lib/api";
import { getStreamTransport } from "../lib/platform";
import { mobileQueryKeys } from "../lib/query";

export interface UseRunStreamOptions {
  runId: string | null;
  conversationId: string | null;
}

export interface UseRunStreamResult {
  state: RunStreamState;
  active: boolean;
  activeTransport: ActiveRunTransport | null;
  stop: () => void;
}

/**
 * Consumes a run's event stream using dual-transport `subscribeRunStream`
 * (fetch SSE with automatic fallback to incremental polling for restricted gateways).
 */
export function useRunStream({ runId, conversationId }: UseRunStreamOptions): UseRunStreamResult {
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(runStreamReducer, initialRunStreamState);
  const [activeTransport, setActiveTransport] = useState<ActiveRunTransport | null>(null);
  const invalidatedRef = useRef(false);

  useEffect(() => {
    dispatch({ type: "reset" });
    setActiveTransport(null);
    invalidatedRef.current = false;
    if (!runId) return;

    const preferredTransport = getStreamTransport();
    const unsubscribe = subscribeRunStream({
      runId,
      transport: preferredTransport,
      resolveUrl: (path) => httpClient.resolveUrl(path),
      getHeaders: () => httpClient.getAuthHeaders(),
      credentials: httpClient.getCredentials(),
      onTransportChange: (next) => setActiveTransport(next),
      onConnection: (connection) => dispatch({ type: "connection", connection }),
      onEvent: (seq, event) => {
        dispatch({ type: "event", seq, event });
      },
      onFailure: (message) => dispatch({ type: "failure", message }),
      onDone: () => {
        if (invalidatedRef.current) return;
        invalidatedRef.current = true;
        void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.conversations });
        if (conversationId) {
          void queryClient.invalidateQueries({
            queryKey: mobileQueryKeys.conversation(conversationId),
          });
        }
      },
    });

    return () => {
      unsubscribe();
    };
  }, [runId, conversationId, queryClient]);

  const stop = useCallback(() => {
    if (!runId) return;
    void abortRun(runId).catch(() => {
      // Best-effort abort; the run may have already ended.
    });
  }, [runId]);

  return {
    state,
    active: state.status === "queued" || state.status === "running",
    activeTransport,
    stop,
  };
}
