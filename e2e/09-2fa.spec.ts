import { generateSync } from "otplib";
import { expect, test } from "@playwright/test";
import { signUp } from "./helpers";

test("2FA enrollment shows QR and recovery codes", async ({ page }) => {
  await signUp(page, "2fa");
  await page.goto("/settings/security");
  await page.getByRole("button", { name: "Set up two-factor" }).click();
  await expect(page.getByRole("img", { name: /QR code/ })).toBeVisible();
  const secret = (await page.locator("span.select-all").innerText()).trim();
  await page.getByLabel("Code from the app").fill(generateSync({ secret }));
  await page.getByRole("button", { name: "Confirm and turn on" }).click();
  await expect(page.getByText("Recovery codes", { exact: true })).toBeVisible();
  await expect(page.locator("ul.font-mono li").first()).toBeVisible();
});
