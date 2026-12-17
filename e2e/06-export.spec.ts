import { expect, test } from "@playwright/test";
import { signUp } from "./helpers";

test("transactions csv export", async ({ page }) => {
  await signUp(page, "exp");
  const res = await page.request.get("/api/export/transactions");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("text/csv");
  const body = await res.text();
  expect(body.split(/\r?\n/)[0]).toMatch(/date/i);
});
