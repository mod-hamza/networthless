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

/** The design chart series, legible on both themes. Used when a category has no usable color. */
export const PALETTE = ["#2f45d0", "#d06c00", "#007d65", "#c44fbc", "#7a5c00", "#1b8fd0", "#9e2140", "#5b9130"];

export function safeColor(c: string | null | undefined, fallback: string): string {
  return c && /^#[0-9a-f]{3,8}$/i.test(c) ? c : fallback;
}
