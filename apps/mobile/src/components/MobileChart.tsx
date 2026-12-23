import { useEffect, useMemo, useRef } from "react";
import { init, use as setupECharts, type EChartsType } from "echarts/core";
import { BarChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { LabelLayout } from "echarts/features";
import {
  adaptChartOptionForMobile,
  normalizeChartOption,
  type ChartOption,
} from "@datachat/client-core";
import { cn } from "../lib/utils";

setupECharts([
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  LabelLayout,
  CanvasRenderer,
]);

export interface MobileChartProps {
  option: ChartOption | null | undefined;
  className?: string;
  ariaLabel?: string;
}

type AxisLike = Record<string, unknown>;

function applyWorkbenchTheme(option: ChartOption): ChartOption {
  const ink = "#3f3f46";
  const line = "#e4e4e7";
  const styleAxis = (axis: unknown): unknown => {
    if (Array.isArray(axis)) return axis.map(styleAxis);
    if (!axis || typeof axis !== "object") return axis;
    const value = axis as AxisLike;
    const axisLine = (value.axisLine as AxisLike | undefined) ?? {};
    const splitLine = (value.splitLine as AxisLike | undefined) ?? {};
    return {
      ...value,
      nameTextStyle: { color: ink, ...(value.nameTextStyle as object | undefined) },
      axisLabel: { color: ink, ...(value.axisLabel as object | undefined) },
      axisLine: {
        ...axisLine,
        lineStyle: { color: line, ...(axisLine.lineStyle as object | undefined) },
      },
      splitLine: {
        ...splitLine,
        lineStyle: { color: line, ...(splitLine.lineStyle as object | undefined) },
      },
    };
  };

  return {
    backgroundColor: "transparent",
    animationDuration: 260,
    ...option,
    xAxis: styleAxis(option.xAxis),
    yAxis: styleAxis(option.yAxis),
    tooltip: {
      backgroundColor: "#ffffff",
      borderColor: line,
      borderWidth: 1,
      textStyle: { color: "#18181b", fontSize: 12 },
      ...(option.tooltip as object | undefined),
    },
  };
}

export function MobileChart({ option, className, ariaLabel }: MobileChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<EChartsType | null>(null);

  const preparedOption = useMemo(() => {
    if (!option || Object.keys(option).length === 0) return null;
    try {
      const normalized = normalizeChartOption(option);
      return applyWorkbenchTheme(adaptChartOptionForMobile(normalized ?? option));
    } catch {
      return applyWorkbenchTheme(adaptChartOptionForMobile(option));
    }
  }, [option]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !preparedOption) return;

    let instance: EChartsType | null = null;
    try {
      instance = init(el, undefined, { renderer: "canvas" });
      instanceRef.current = instance;
      instance.setOption(preparedOption, true);
    } catch {
      return;
    }

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            instance?.resize();
          })
        : null;
    observer?.observe(el);

    return () => {
      observer?.disconnect();
      instance?.dispose();
      instanceRef.current = null;
    };
  }, [preparedOption]);

  if (!preparedOption) {
    return (
      <div
        className={cn(
          "flex h-44 items-center justify-center rounded-lg bg-subtle text-xs text-muted",
          className,
        )}
      >
        暂无图表数据
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel ?? "数据图表"}
      className={cn("h-56 w-full", className)}
    />
  );
}
