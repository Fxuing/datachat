import { useId, useMemo, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { cn } from "../../lib/utils";
import { Input } from "./input";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

export interface SearchableSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  keywords?: string[];
}

export interface SearchableSelectProps {
  options: SearchableSelectOption[];
  value: string;
  onChange: (value: string) => void;
  allLabel?: string;
  placeholder?: string;
  ariaLabel: string;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
}

/** Searchable single-select combobox styled to match `SelectTrigger`. */
export function SearchableSelect({
  options,
  value,
  onChange,
  allLabel,
  placeholder = "请选择",
  ariaLabel,
  searchPlaceholder = "输入关键词筛选…",
  searchAriaLabel = "搜索选项",
  emptyText = "没有匹配的选项",
  disabled = false,
  className,
}: SearchableSelectProps) {
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const selectedOption = useMemo(
    () => options.find((option) => option.value === value) ?? null,
    [options, value],
  );

  const needle = query.trim().toLowerCase();
  const filteredOptions = useMemo(() => {
    if (!needle) return options;
    return options.filter((option) => {
      if (option.label.toLowerCase().includes(needle)) return true;
      if (option.sublabel && option.sublabel.toLowerCase().includes(needle)) return true;
      return option.keywords?.some((kw) => kw.toLowerCase().includes(needle)) ?? false;
    });
  }, [needle, options]);

  const visibleChoices = useMemo<SearchableSelectOption[]>(() => {
    if (!needle && allLabel !== undefined) {
      return [{ value: "", label: allLabel }, ...filteredOptions];
    }
    return filteredOptions;
  }, [allLabel, filteredOptions, needle]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled) return;
    setOpen(nextOpen);
    if (!nextOpen) {
      setQuery("");
      setActiveIndex(0);
    }
  };

  const selectValue = (nextValue: string) => {
    onChange(nextValue);
    setOpen(false);
    setQuery("");
    setActiveIndex(0);
  };

  const clampedActiveIndex =
    visibleChoices.length === 0 ? -1 : Math.min(activeIndex, visibleChoices.length - 1);

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-controls={listboxId}
          disabled={disabled}
          className={cn(
            "flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 text-xs text-ink shadow-sm transition-colors",
            "hover:border-linestrong focus-visible:border-brand/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            "disabled:cursor-not-allowed disabled:opacity-60",
            className,
          )}
        >
          <span
            className={cn(
              "truncate text-left",
              !selectedOption && allLabel === undefined && "text-muted",
            )}
          >
            {selectedOption ? selectedOption.label : (allLabel ?? placeholder)}
          </span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="w-[max(var(--radix-popover-trigger-width),14rem)] p-0"
      >
        <div className="flex items-center gap-2 border-b border-line px-2.5 py-2">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
          <Input
            autoFocus
            value={query}
            placeholder={searchPlaceholder}
            aria-label={searchAriaLabel}
            className="h-7 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((current) =>
                  visibleChoices.length === 0
                    ? 0
                    : Math.min(visibleChoices.length - 1, current + 1),
                );
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((current) => Math.max(0, current - 1));
              } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                const target =
                  clampedActiveIndex >= 0 ? visibleChoices[clampedActiveIndex] : undefined;
                if (target) {
                  event.preventDefault();
                  selectValue(target.value);
                }
              }
            }}
          />
          {query ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="清除搜索"
                  className="rounded p-0.5 text-muted hover:bg-subtle hover:text-ink"
                  onClick={() => {
                    setQuery("");
                    setActiveIndex(0);
                  }}
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">清除搜索</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
        <div id={listboxId} role="listbox" className="max-h-60 overflow-y-auto p-1">
          {visibleChoices.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted">{emptyText}</p>
          ) : (
            visibleChoices.map((option, idx) => {
              const isSelected = option.value === value;
              const isActive = idx === clampedActiveIndex;
              return (
                <button
                  key={option.value || "__all__"}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectValue(option.value)}
                  className={cn(
                    "relative flex w-full items-center gap-2 rounded-md py-1.5 pl-2 pr-7 text-left text-xs text-ink outline-none transition-colors",
                    isActive ? "bg-subtle text-ink" : "hover:bg-subtle",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.sublabel ? (
                    <span className="shrink-0 text-[11px] text-muted">{option.sublabel}</span>
                  ) : null}
                  {isSelected ? (
                    <span className="absolute right-2 flex h-3.5 w-3.5 items-center justify-center">
                      <Check className="h-3.5 w-3.5 text-brand" aria-hidden />
                    </span>
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
