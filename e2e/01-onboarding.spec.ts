import { expect, test } from "@playwright/test";
import { signUp } from "./helpers";

test("register -> onboarding -> dashboard", async ({ page }) => {
  await signUp(page, "onb");
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole("main")).toBeVisible();
  await page.goto("/accounts");
  await expect(page.getByText("Checking").first()).toBeVisible();
});
