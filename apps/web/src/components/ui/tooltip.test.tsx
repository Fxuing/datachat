import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

describe("Tooltip and TooltipProvider", () => {
  it("works standalone without an outer TooltipProvider", async () => {
    const user = userEvent.setup();
    render(
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button">单独按钮</button>
        </TooltipTrigger>
        <TooltipContent>独立提示</TooltipContent>
      </Tooltip>,
    );

    await user.hover(screen.getByRole("button", { name: "单独按钮" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("独立提示");
  });

  it("shares an outer TooltipProvider across sibling tooltips", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider delayDuration={0} skipDelayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button">按钮一</button>
          </TooltipTrigger>
          <TooltipContent>提示一</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button">按钮二</button>
          </TooltipTrigger>
          <TooltipContent>提示二</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );

    await user.tab();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("提示一");

    await user.tab();
    await waitFor(() => {
      expect(screen.getByRole("tooltip")).toHaveTextContent("提示二");
    });
  });
});
