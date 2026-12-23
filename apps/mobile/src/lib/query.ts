import { QueryClient } from "@tanstack/react-query";
import { setUnauthorizedHandler } from "./api";
import { clearAccessToken } from "./platform";

/**
 * In-memory query cache only: query rows and sensitive metadata are never
 * persisted to localStorage or IndexedDB.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 10_000,
    },
    mutations: {
      retry: false,
    },
  },
});

export const mobileQueryKeys = {
  branding: ["branding"] as const,
  me: ["me"] as const,
  datasources: ["datasources"] as const,
  conversations: ["conversations"] as const,
  conversationList: (q: string) => ["conversations", "search", q] as const,
  conversation: (id: string) => ["conversation", id] as const,
  artifact: (id: string) => ["artifact", id] as const,
  artifactRows: (id: string, offset: number) => ["artifactRows", id, offset] as const,
  reports: (q: string) => ["reports", q] as const,
  report: (id: string) => ["report", id] as const,
  notifications: ["notifications"] as const,
  runSuggestions: (runId: string) => ["run-suggestions", runId] as const,
  asrConfig: ["asr-config"] as const,
};

export function installUnauthorizedHandler(navigate: (path: string) => void): () => void {
  setUnauthorizedHandler(() => {
    clearAccessToken();
    queryClient.clear();
    if (typeof window !== "undefined" && window.location.pathname === "/login") return;
    navigate("/login");
  });
  return () => setUnauthorizedHandler(undefined);
}
