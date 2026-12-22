import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { createContext, useContext, type ComponentPropsWithoutRef } from "react";
import { cn } from "../../lib/utils";

const TooltipProviderContext = createContext(false);

/** Shared app-level provider so adjacent tooltips warm up and switch without delay. */
export function TooltipProvider({
  delayDuration = 350,
  skipDelayDuration = 300,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipProviderContext.Provider value>
      <TooltipPrimitive.Provider
        delayDuration={delayDuration}
        skipDelayDuration={skipDelayDuration}
        {...props}
      >
        {children}
      </TooltipPrimitive.Provider>
    </TooltipProviderContext.Provider>
  );
}

/** Reuses the shared provider when mounted, falling back to a local one in isolated tests. */
export function Tooltip({ children, ...props }: ComponentPropsWithoutRef<typeof TooltipPrimitive.Root>) {
  const hasSharedProvider = useContext(TooltipProviderContext);
  if (hasSharedProvider) {
    return <TooltipPrimitive.Root {...props}>{children}</TooltipPrimitive.Root>;
  }
  return (
    <TooltipPrimitive.Provider delayDuration={150} skipDelayDuration={100}>
      <TooltipPrimitive.Root {...props}>{children}</TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}

export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        sideOffset={sideOffset}
        className={cn(
          "animate-fade-in z-50 max-w-xs rounded-md bg-ink px-2 py-1 text-[11px] leading-relaxed text-canvas shadow-pop",
          className,
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="fill-ink" width={8} height={4} />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}
