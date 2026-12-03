import { useState } from "react";
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  X,
} from "lucide-react";
import { cn } from "../../lib/utils";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

export interface DatePickerProps {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  min?: string;
  max?: string;
  disabled?: boolean;
  className?: string;
}

interface CalendarCell {
  iso: string;
  day: number;
  inCurrentMonth: boolean;
}

const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatLocalIso(year: number, monthIndex: number, day: number): string {
  const date = new Date(year, monthIndex, day);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseLocalIso(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const probe = new Date(year, month, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month || probe.getDate() !== day) {
    return null;
  }
  return { year, month, day };
}

function todayLocalIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function buildCalendarCells(year: number, month: number): CalendarCell[] {
  const firstDay = new Date(year, month, 1);
  // Monday-first offset: Monday -> 0, ..., Sunday -> 6.
  const leadingDays = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const dayOffset = i - leadingDays + 1;
    const cellDate = new Date(year, month, dayOffset);
    cells.push({
      iso: formatLocalIso(cellDate.getFullYear(), cellDate.getMonth(), cellDate.getDate()),
      day: cellDate.getDate(),
      inCurrentMonth: dayOffset >= 1 && dayOffset <= daysInMonth,
    });
  }
  return cells;
}

/** Popover calendar date picker emitting local `YYYY-MM-DD` strings. */
export function DatePicker({
  value,
  onChange,
  ariaLabel,
  placeholder = "选择日期",
  min,
  max,
  disabled = false,
  className,
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const initialDate = parseLocalIso(value) ?? parseLocalIso(todayLocalIso())!;
  const [viewYear, setViewYear] = useState(initialDate.year);
  const [viewMonth, setViewMonth] = useState(initialDate.month);

  const todayIso = todayLocalIso();
  const cells = buildCalendarCells(viewYear, viewMonth);

  const isDisabledDay = (iso: string): boolean =>
    Boolean((min && iso < min) || (max && iso > max));

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled) return;
    if (nextOpen) {
      const target = parseLocalIso(value) ?? parseLocalIso(todayIso)!;
      setViewYear(target.year);
      setViewMonth(target.month);
    }
    setOpen(nextOpen);
  };

  const shiftMonth = (delta: number) => {
    const shifted = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(shifted.getFullYear());
    setViewMonth(shifted.getMonth());
  };

  const selectDay = (iso: string) => {
    if (isDisabledDay(iso)) return;
    onChange(iso);
    setOpen(false);
  };

  const todayDisabled = isDisabledDay(todayIso);

  return (
    <div className={cn("relative flex items-center", className)}>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={ariaLabel}
            aria-expanded={open}
            disabled={disabled}
            className={cn(
              "flex h-9 w-full items-center gap-2 rounded-lg border border-line bg-surface px-3 text-left text-xs shadow-sm transition-colors",
              "hover:border-linestrong focus-visible:border-brand/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              "disabled:cursor-not-allowed disabled:opacity-60",
              value && !disabled && "pr-7",
            )}
          >
            <Calendar className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
            <span className={cn("truncate", value ? "tabular-nums text-ink" : "text-muted")}>
              {value || placeholder}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="w-[272px] p-3"
        >
          <div className="flex items-center justify-between gap-1">
            <div className="flex items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="上一年"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-subtle hover:text-ink"
                    onClick={() => setViewYear((y) => y - 1)}
                  >
                    <ChevronsLeft className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">上一年</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="上一月"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-subtle hover:text-ink"
                    onClick={() => shiftMonth(-1)}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">上一月</TooltipContent>
              </Tooltip>
            </div>

            <span className="text-xs font-medium text-ink tabular-nums">
              {viewYear} 年 {viewMonth + 1} 月
            </span>

            <div className="flex items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="下一月"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-subtle hover:text-ink"
                    onClick={() => shiftMonth(1)}
                  >
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">下一月</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="下一年"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-subtle hover:text-ink"
                    onClick={() => setViewYear((y) => y + 1)}
                  >
                    <ChevronsRight className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">下一年</TooltipContent>
              </Tooltip>
            </div>
          </div>

          <div className="mt-2 grid grid-cols-7 gap-0.5 text-center">
            {WEEKDAY_LABELS.map((label) => (
              <div key={label} className="py-1 text-[11px] font-medium text-muted">
                {label}
              </div>
            ))}
            {cells.map((cell) => {
              const isSelected = cell.iso === value;
              const isToday = cell.iso === todayIso;
              const dayDisabled = isDisabledDay(cell.iso);
              return (
                <button
                  key={cell.iso}
                  type="button"
                  aria-label={cell.iso}
                  aria-pressed={isSelected}
                  disabled={dayDisabled}
                  onClick={() => selectDay(cell.iso)}
                  className={cn(
                    "flex h-8 w-full items-center justify-center rounded-md text-xs tabular-nums transition-colors",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                    "disabled:cursor-not-allowed disabled:opacity-35",
                    isSelected
                      ? "bg-brand font-medium text-brandink hover:bg-brandhover"
                      : isToday
                        ? "bg-brandsoft/70 font-medium text-brandtext hover:bg-brandsoft"
                        : cell.inCurrentMonth
                          ? "text-ink hover:bg-subtle"
                          : "text-muted/50 hover:bg-subtle",
                  )}
                >
                  {cell.day}
                </button>
              );
            })}
          </div>

          <div className="mt-2 flex items-center justify-between border-t border-line pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={todayDisabled}
              onClick={() => selectDay(todayIso)}
            >
              今天
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={!value}
              onClick={() => {
                onChange("");
                setOpen(false);
              }}
            >
              清除
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      {value && !disabled ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={`清除${ariaLabel}`}
              className="absolute right-2 flex h-5 w-5 items-center justify-center rounded text-muted transition-colors hover:bg-subtle hover:text-ink"
              onClick={() => onChange("")}
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">清除日期</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}
