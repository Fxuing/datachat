import { useState } from "react";
import { Clock } from "lucide-react";
import { cn } from "../../lib/utils";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

export interface TimePickerProps {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
}

const HOURS = Array.from({ length: 24 }, (_, idx) => String(idx).padStart(2, "0"));
const MINUTES = Array.from({ length: 60 }, (_, idx) => String(idx).padStart(2, "0"));

function normalizeTime(value: string): { hour: string; minute: string; label: string } {
  const match = /^(\d{1,2}):(\d{1,2})$/.exec(value.trim());
  if (!match) return { hour: "09", minute: "00", label: "09:00" };
  const h = Math.min(23, Math.max(0, Number(match[1])));
  const m = Math.min(59, Math.max(0, Number(match[2])));
  const hour = String(h).padStart(2, "0");
  const minute = String(m).padStart(2, "0");
  return { hour, minute, label: `${hour}:${minute}` };
}

/** Popover 24-hour `HH:MM` time picker styled to match `SelectTrigger` and `DatePicker`. */
export function TimePicker({
  value,
  onChange,
  ariaLabel,
  disabled = false,
  className,
}: TimePickerProps) {
  const [open, setOpen] = useState(false);
  const { hour, minute, label } = normalizeTime(value);

  return (
    <Popover open={open} onOpenChange={(next) => !disabled && setOpen(next)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          aria-expanded={open}
          disabled={disabled}
          className={cn(
            "flex h-9 w-full items-center gap-2 rounded-lg border border-line bg-surface px-3 text-left text-xs text-ink shadow-sm transition-colors",
            "hover:border-linestrong focus-visible:border-brand/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            "disabled:cursor-not-allowed disabled:opacity-60",
            className,
          )}
        >
          <Clock className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
          <span className="truncate tabular-nums">{label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} collisionPadding={8} className="w-[220px] p-2.5">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <p className="mb-1 text-center text-[11px] font-medium text-muted">时</p>
            <div className="h-48 space-y-0.5 overflow-y-auto pr-1">
              {HOURS.map((hh) => {
                const selected = hh === hour;
                return (
                  <button
                    key={hh}
                    type="button"
                    aria-label={`${hh} 时`}
                    aria-pressed={selected}
                    onClick={() => onChange(`${hh}:${minute}`)}
                    className={cn(
                      "flex h-7 w-full items-center justify-center rounded-md text-xs tabular-nums transition-colors",
                      selected
                        ? "bg-brand font-medium text-brandink hover:bg-brandhover"
                        : "text-ink hover:bg-subtle",
                    )}
                  >
                    {hh}
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <p className="mb-1 text-center text-[11px] font-medium text-muted">分</p>
            <div className="h-48 space-y-0.5 overflow-y-auto pr-1">
              {MINUTES.map((mm) => {
                const selected = mm === minute;
                return (
                  <button
                    key={mm}
                    type="button"
                    aria-label={`${mm} 分`}
                    aria-pressed={selected}
                    onClick={() => onChange(`${hour}:${mm}`)}
                    className={cn(
                      "flex h-7 w-full items-center justify-center rounded-md text-xs tabular-nums transition-colors",
                      selected
                        ? "bg-brand font-medium text-brandink hover:bg-brandhover"
                        : "text-ink hover:bg-subtle",
                    )}
                  >
                    {mm}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <div className="mt-2 flex justify-end border-t border-line pt-2">
          <Button type="button" size="sm" className="h-7 px-3 text-xs" onClick={() => setOpen(false)}>
            确定
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
