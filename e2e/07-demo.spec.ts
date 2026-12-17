import { expect, test } from "@playwright/test";
import { signUp } from "./helpers";

test("enter and exit demo mode", async ({ page }) => {
  test.setTimeout(240_000);
  await signUp(page, "demo");
  await page.goto("/settings/demo");
  await page.getByRole("button", { name: "Enter demo" }).click();
  const banner = page.getByText(/Demo mode\. None of this money is real/);
  await expect(banner).toBeVisible({ timeout: 180_000 });
  await page.goto("/transactions");
  await expect(banner).toBeVisible();
  await expect(page.locator("main").getByText(/[$€£]\d/).locator("visible=true").first()).toBeVisible();
  await page.goto("/settings/demo");
  await page.getByRole("button", { name: "Back to my data" }).click();
  await expect(banner).toBeHidden({ timeout: 180_000 });
});
