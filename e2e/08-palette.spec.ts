import { expect, test } from "@playwright/test";
import { signUp } from "./helpers";

test("command palette navigates to Budgets", async ({ page }) => {
  await signUp(page, "pal");
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("Control+k");
  const input = page.getByPlaceholder(/Type a command/);
  await expect(input).toBeVisible();
  await input.fill("Budgets");
  await page.getByRole("option", { name: "Budgets" }).first().click();
  await page.waitForURL(/\/budgets/);
});
