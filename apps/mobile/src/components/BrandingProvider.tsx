import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { DEFAULT_BRANDING, type AppBranding } from "@datachat/client-core";
import { fetchBranding } from "../lib/api";
import { mobileQueryKeys } from "../lib/query";

const BrandingContext = createContext<AppBranding>(DEFAULT_BRANDING);

export function BrandingProvider({ children }: { children: ReactNode }) {
  const query = useQuery({
    queryKey: mobileQueryKeys.branding,
    queryFn: fetchBranding,
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const branding = query.data ?? DEFAULT_BRANDING;

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.title = branding.title;
    }
  }, [branding.title]);

  return <BrandingContext.Provider value={branding}>{children}</BrandingContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useBranding(): AppBranding {
  return useContext(BrandingContext);
}
