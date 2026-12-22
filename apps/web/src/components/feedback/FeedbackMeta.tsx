import {
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_STATUS_LABELS,
  type FeedbackCategory,
  type FeedbackStatus,
} from "@datachat/shared";
import { cn } from "../../lib/utils";

const STATUS_BADGE_CLASSES: Record<FeedbackStatus, string> = {
  open: "border-warning/30 bg-warning/10 text-warning",
  in_progress: "border-brand/30 bg-brandsoft text-brandtext",
  resolved: "border-success/30 bg-success/10 text-success",
  closed: "border-line bg-subtle text-muted",
};

export function FeedbackStatusBadge({
  status,
  className,
}: {
  status: FeedbackStatus;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4",
        STATUS_BADGE_CLASSES[status],
        className,
      )}
    >
      {FEEDBACK_STATUS_LABELS[status]}
    </span>
  );
}

export function FeedbackCategoryBadge({
  category,
  className,
}: {
  category: FeedbackCategory;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-md border border-line bg-subtle/70 px-1.5 py-0.5 text-[11px] text-inksoft",
        className,
      )}
    >
      {FEEDBACK_CATEGORY_LABELS[category]}
    </span>
  );
}
