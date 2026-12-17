import { expect, test } from "@playwright/test";
import { signUp } from "./helpers";

test("privacy mode masks amounts and title", async ({ page }) => {
  await signUp(page, "priv");
  await page.goto("/accounts");
  const money = page.locator("span.tabular-nums");
  await expect(money.first()).toBeVisible();
  await expect(money.filter({ hasText: /\d/ }).first()).toBeVisible(); // unmasked first
  await page.getByRole("button", { name: "Hide amounts" }).click();
  await expect(page.getByRole("button", { name: "Show amounts" })).toBeVisible();
  for (const path of ["/dashboard", "/accounts"]) {
    await page.goto(path);
    await expect(page.getByRole("button", { name: "Show amounts" })).toBeVisible();
    await expect(money.first()).toBeVisible();
    const texts = await money.allInnerTexts();
    for (const t of texts) expect(t).not.toMatch(/\d/);
    await expect.poll(() => page.title()).not.toMatch(/\d/);
  }
});
