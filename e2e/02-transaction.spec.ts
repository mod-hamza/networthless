import { expect, test } from "@playwright/test";
import { quickAdd, signUp } from "./helpers";

test("quick-add transaction updates list and balance", async ({ page }) => {
  await signUp(page, "txn");
  await quickAdd(page, "coffee 4.50 @Starbucks");
  await page.goto("/transactions");
  await expect(page.getByText("Starbucks").locator("visible=true").first()).toBeVisible();
  await page.goto("/accounts");
  await expect(page.getByText("$995.50").locator("visible=true").first()).toBeVisible();
});
