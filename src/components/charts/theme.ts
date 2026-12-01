"use client";

import { useEffect, useState } from "react";

export type ChartTheme = {
  text: string;
  muted: string;
  border: string;
  primary: string;
  danger: string;
  surface: string;
};

const VARS: Record<keyof ChartTheme, string> = {
  text: "--foreground",
  muted: "--muted-foreground",
  border: "--border",
  primary: "--primary",
  danger: "--destructive",
  surface: "--popover",
};

/** echarts cannot parse oklch(); let the browser convert any CSS color to rgba via a canvas. */
function resolve(ctx: CanvasRenderingContext2D, value: string): string {
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "#000";
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgba(${r},${g},${b},${(a! / 255).toFixed(3)})`;
}

function read(): ChartTheme {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const cs = getComputedStyle(document.documentElement);
  const out = {} as ChartTheme;
  for (const k of Object.keys(VARS) as (keyof ChartTheme)[]) {
    out[k] = resolve(ctx, cs.getPropertyValue(VARS[k]).trim() || "#888");
  }
  return out;
}

/** Chart colors from the CSS variables. Null until mounted; re-reads when the theme class changes. */
export function useChartTheme(): ChartTheme | null {
  const [theme, setTheme] = useState<ChartTheme | null>(null);
  useEffect(() => {
    const update = () => setTheme(read());
    update();
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
    return () => mo.disconnect();
  }, []);
  return theme;
}
