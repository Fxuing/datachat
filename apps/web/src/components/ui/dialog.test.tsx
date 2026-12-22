import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

describe("Dialog layout primitives", () => {
  it("renders flex column content with aligned header, padded scrollable body, footer, and close clearance", async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();

    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent data-testid="dialog-content">
          <DialogHeader data-testid="dialog-header">
            <DialogTitle>示例标题</DialogTitle>
            <DialogDescription>示例描述</DialogDescription>
          </DialogHeader>
          <DialogBody data-testid="dialog-body">正文内容</DialogBody>
          <DialogFooter data-testid="dialog-footer">
            <button type="button">取消</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );

    const content = screen.getByTestId("dialog-content");
    expect(content).toHaveClass("flex", "flex-col");

    const header = screen.getByTestId("dialog-header");
    expect(header).toHaveClass("px-5", "py-3.5", "pr-10", "shrink-0");

    const body = screen.getByTestId("dialog-body");
    expect(body).toHaveClass("min-h-0", "flex-1", "overflow-y-auto", "px-5", "py-4");

    const footer = screen.getByTestId("dialog-footer");
    expect(footer).toHaveClass("px-5", "py-3", "shrink-0");

    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
