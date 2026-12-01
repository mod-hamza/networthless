"use client";

import dynamic from "next/dynamic";
import { Skeleton } from "@/components/skeleton";

/** echarts is large: load it only when a chart mounts. */
export const LazyEChart = dynamic(() => import("./echart"), {
  ssr: false,
  loading: () => <Skeleton className="h-full min-h-40 w-full" />,
});
