import { expect, type Page } from "@playwright/test";

export const PASSWORD = "e2e-test-password-123";
let n = 0;
export const uniqueEmail = (tag: string) => `${tag}-${Date.now()}-${process.pid}-${n++}@e2e.test`;

export async function register(page: Page, tag: string) {
  const email = uniqueEmail(tag);
  await page.goto("/register");
  await page.getByLabel("Name").fill("E2E User");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Base currency").selectOption("USD");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL(/\/onboarding/);
  return email;
}

/** Walk the wizard: USD, Checking 1000, optionally starter categories, then finish. */
export async function onboard(page: Page, opts: { starter?: boolean } = {}) {
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByRole("heading", { name: "Base currency" })).toBeVisible();
  await page.getByLabel("Currency", { exact: true }).selectOption("USD");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("heading", { name: "Time zone and week" })).toBeVisible();
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("heading", { name: "First accounts" })).toBeVisible();
  await page.getByLabel("Name").fill("Checking");
  await page.getByLabel("Opening balance").fill("1000");
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Checking" })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Budget style" })).toBeVisible();
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("heading", { name: "Starter categories" })).toBeVisible();
  if (opts.starter) {
    await page.getByRole("button", { name: "Add starter categories" }).click();
    await expect(page.getByText(/Added \d+ categories/)).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
  } else {
    await page.getByRole("button", { name: "Skip" }).click();
  }
  await expect(page.getByRole("heading", { name: "Providers" })).toBeVisible();
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("heading", { name: "All set" })).toBeVisible();
  await page.getByRole("button", { name: "Go to dashboard" }).click();
  await page.waitForURL(/\/dashboard/);
}

export async function signUp(page: Page, tag: string, opts: { starter?: boolean } = {}) {
  const email = await register(page, tag);
  await onboard(page, opts);
  return email;
}

/** Collect uncaught page errors + console errors. */
export function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  return errors;
}

/** Quick-add via FAB; submits and waits for the sheet to close. */
export async function quickAdd(page: Page, text: string, category?: string) {
  await page.getByRole("button", { name: "Quick add" }).click();
  const form = page.getByRole("form", { name: "Quick add" });
  await form.getByLabel("Quick entry").fill(text);
  if (category) {
    await form.getByRole("combobox", { name: "Category" }).click();
    await page.getByRole("option", { name: category, exact: true }).click();
  }
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form).toBeHidden();
}
