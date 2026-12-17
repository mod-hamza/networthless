import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { collectErrors, signUp } from "./helpers";

// Parse NAV_ITEMS hrefs from source (the module is a client component and not loadable under node).
const NAV_HREFS = [...fs.readFileSync(path.resolve("src/components/nav.tsx"), "utf8").matchAll(/\{ href: "(\/[^"]+)", label/g)].map((m) => m[1]!);

// Nav entries whose page is not built yet (Phase 5). Remove when /agent lands. Sidebar prefetch of these
// also logs a 404 resource error on every page, so that exact message is tolerated while this list is non-empty.
const KNOWN_MISSING: string[] = [];

const BAD = /Application error|Something went wrong|This page could not be found|Internal Server Error/i;

test("every top-level route renders cleanly", async ({ page }) => {
  test.setTimeout(180_000);
  expect(NAV_HREFS.length).toBeGreaterThan(10);
  await signUp(page, "routes");
  const errors = collectErrors(page);
  const failures: string[] = [];
  for (const href of NAV_HREFS.filter((h) => !KNOWN_MISSING.includes(h))) {
    errors.length = 0;
    const res = await page.goto(href, { timeout: 30_000 });
    await page.waitForTimeout(500);
    const body = await page.locator("body").innerText();
    if (!res || res.status() >= 400) failures.push(`${href}: status ${res?.status()}`);
    else if (BAD.test(body)) failures.push(`${href}: error text`);
    const real = errors.filter((e) => !(KNOWN_MISSING.length && /status of 404/.test(e)));
    if (real.length) failures.push(`${href}: ${real.join(" | ")}`);
  }
  expect(failures).toEqual([]);
});
