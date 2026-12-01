import { format as formatMoney } from "@/lib/money";

/** Plot value only (float is fine for pixels, never for stored money). */
export function plot(minor: string | number | bigint, decimals: number): number {
  return Number(minor) / 10 ** decimals;
}

export function moneyText(minor: string | number | bigint, currency: string, decimals: number): string {
  return formatMoney(minor, { code: currency, decimals });
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export const MASK = "••••";

/** Okabe-Ito, color-blind safe. Used when a category has no usable color. */
export const PALETTE = ["#0072B2", "#E69F00", "#009E73", "#CC79A7", "#56B4E9", "#D55E00", "#F0E442", "#999999"];

export function safeColor(c: string | null | undefined, fallback: string): string {
  return c && /^#[0-9a-f]{3,8}$/i.test(c) ? c : fallback;
}
