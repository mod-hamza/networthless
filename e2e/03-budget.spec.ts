import { expect, test } from "@playwright/test";
import { quickAdd, signUp } from "./helpers";

test("limits budget: allocate 100, spend 30, available 70", async ({ page }) => {
  await signUp(page, "bud", { starter: true });
  await page.goto("/budgets");
  await page.getByRole("button", { name: "New budget" }).first().click();
  await page.getByLabel("Name").fill("Monthly");
  await page.getByRole("button", { name: /create/i }).click();
  await page.waitForURL(/\/budgets\/.+/);
  await page.getByRole("button", { name: "Add categories" }).first().click();
  const dlg = page.getByRole("dialog");
  const first = dlg.getByRole("checkbox").first();
  const label = (await dlg.locator("label").first().innerText()).trim();
  await first.click();
  await dlg.getByRole("button", { name: /Add selected/ }).click();
  const alloc = page.getByRole("textbox", { name: /^Allocated for / });
  await expect(alloc).toBeVisible();
  const catName = ((await alloc.getAttribute("aria-label")) ?? "").replace("Allocated for ", "");
  await alloc.fill("100");
  await alloc.press("Enter");
  await expect(alloc).toHaveValue("100.00");
  await quickAdd(page, "spend 30", catName);
  await page.reload();
  await expect(page.getByText("$70.00").first()).toBeVisible();
  void label;
});
