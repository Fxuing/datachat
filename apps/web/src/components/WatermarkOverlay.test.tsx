import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrandingProvider } from "./BrandingProvider";
import { WatermarkOverlay } from "./WatermarkOverlay";
import { DEFAULT_BRANDING, DEFAULT_WATERMARK, type WatermarkConfig } from "../lib/branding";
import { queryKeys } from "../lib/query";
import { setTheme } from "../lib/theme";

function renderWatermark(
  watermarkOverrides: Partial<WatermarkConfig> = {},
  queryClient = new QueryClient(),
) {
  const branding = {
    ...DEFAULT_BRANDING,
    watermark: {
      ...DEFAULT_WATERMARK,
      ...watermarkOverrides,
    },
  };

  return {
    queryClient,
    ...render(
      <BrandingProvider initialBranding={branding}>
        <QueryClientProvider client={queryClient}>
          <div data-testid="app-root">
            <WatermarkOverlay />
          </div>
        </QueryClientProvider>
      </BrandingProvider>,
    ),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  setTheme("light");
});

describe("WatermarkOverlay", () => {
  it("renders nothing when watermark is disabled", () => {
    renderWatermark({ enabled: false, text: "DataChat" });
    expect(screen.queryByTestId("page-watermark")).not.toBeInTheDocument();
  });

  it("renders non-interactive fixed overlay when enabled without triggering fetch", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    renderWatermark({ enabled: true, text: "内部数据" });

    const el = screen.getByTestId("page-watermark");
    expect(el).toHaveAttribute("aria-hidden", "true");
    expect(el.style.position).toBe("fixed");
    expect(el.style.pointerEvents).toBe("none");
    expect(el.style.userSelect).toBe("none");
    expect(el.style.zIndex).toBe("70");
    expect(el.style.backgroundImage).toContain("data:image/svg+xml");
    expect(decodeURIComponent(el.style.backgroundImage)).toContain("内部数据");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reacts passively to cached queryKeys.me updates and theme switches", () => {
    const queryClient = new QueryClient();
    renderWatermark({ enabled: true, text: "内部数据", showUser: true }, queryClient);

    const el = screen.getByTestId("page-watermark");
    expect(decodeURIComponent(el.style.backgroundImage)).not.toContain("alice");
    expect(decodeURIComponent(el.style.backgroundImage)).toContain('fill="#18181b"');

    act(() => {
      queryClient.setQueryData(queryKeys.me, {
        user: {
          id: "u1",
          username: "alice",
          displayName: "Alice",
          role: "user",
          status: "active",
        },
        permissions: ["chat.use"],
        roles: [],
      });
    });

    expect(decodeURIComponent(screen.getByTestId("page-watermark").style.backgroundImage)).toContain(
      "Alice (alice)",
    );

    act(() => {
      setTheme("dark");
    });

    expect(decodeURIComponent(screen.getByTestId("page-watermark").style.backgroundImage)).toContain(
      'fill="#f5f5f6"',
    );
  });

  it("restores tampered style attributes and remounts if removed from DOM", async () => {
    renderWatermark({ enabled: true, text: "防篡改水印" });

    const el = screen.getByTestId("page-watermark");
    el.style.display = "none";
    el.style.opacity = "0";
    el.setAttribute("hidden", "");

    await waitFor(() => {
      expect(el.style.display).toBe("");
      expect(el.style.opacity).toBe("");
      expect(el.hasAttribute("hidden")).toBe(false);
      expect(el.style.backgroundImage).toContain("data:image/svg+xml");
    });

    el.remove();

    await waitFor(() => {
      const remounted = screen.getByTestId("page-watermark");
      expect(remounted).not.toBe(el);
      expect(decodeURIComponent(remounted.style.backgroundImage)).toContain("防篡改水印");
    });
  });
});
