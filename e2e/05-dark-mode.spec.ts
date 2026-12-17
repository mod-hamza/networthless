import { expect, test } from "@playwright/test";
import { signUp } from "./helpers";

test("dark mode persists after reload", async ({ page }) => {
  await signUp(page, "dark");
  await page.getByRole("button", { name: "Change theme" }).click();
  await page.getByRole("menuitem", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
});
