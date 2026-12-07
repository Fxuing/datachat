import { FileText, Image as ImageIcon } from "lucide-react";
import type { AttachmentFileType } from "../../lib/api";

export function AttachmentTypeIcon({
  fileType,
  className = "h-3.5 w-3.5",
}: {
  fileType: AttachmentFileType | string;
  className?: string;
}) {
  if (fileType === "image") {
    return <ImageIcon className={className} aria-hidden />;
  }
  return <FileText className={className} aria-hidden />;
}
