import { SESSION_COOKIE } from "./auth/session";

/** Chromium (or playwright-core) is not installed or cannot start. Routes answer 501. */
export class PdfUnavailableError extends Error {
  constructor(message = "PDF export needs Chromium, which is not available on this server.") {
    super(message);
    this.name = "PdfUnavailableError";
  }
}

/** The print page refused the session or never became ready. */
export class PdfRenderError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
    this.name = "PdfRenderError";
  }
}

function baseUrl(): string {
  return (process.env.PDF_BASE_URL ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`).replace(/\/$/, "");
}

/**
 * Render an app print page to PDF with headless Chromium, signed in as the requester via their session cookie.
 * `path` must be an app path under /print/. `maskAmounts` adds ?mask=1 and pre-sets privacy mode so every
 * <Money/> renders masked. The page signals completion with `window.__READY = true`.
 */
export async function renderPdf(opts: {
  path: string;
  sessionToken: string;
  maskAmounts?: boolean;
  timeoutMs?: number;
}): Promise<Buffer> {
  if (!/^\/print\/[A-Za-z0-9/_\-.?=&%]*$/.test(opts.path) || opts.path.includes("..") || opts.path.includes("//")) {
    throw new PdfRenderError("Invalid print path", 400);
  }
  const origin = baseUrl();
  const url = new URL(opts.path, origin);
  if (opts.maskAmounts) url.searchParams.set("mask", "1");

  let pw: typeof import("playwright-core");
  try {
    pw = await import("playwright-core");
  } catch {
    throw new PdfUnavailableError();
  }

  let browser;
  try {
    browser = await pw.chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  } catch {
    throw new PdfUnavailableError();
  }

  try {
    const context = await browser.newContext({
      viewport: { width: 1000, height: 1400 },
      colorScheme: "light",
      // Charts skip animation under reduced motion, so they are fully drawn when __READY flips.
      reducedMotion: "reduce",
    });
    await context.addCookies([{ name: SESSION_COOKIE, value: opts.sessionToken, url: origin }]);
    await context.addInitScript((mask: boolean) => {
      try {
        localStorage.setItem("nw-privacy", JSON.stringify({ state: { hidden: mask }, version: 0 }));
        localStorage.setItem("theme", "light");
      } catch {
        /* storage blocked */
      }
    }, !!opts.maskAmounts);
    const page = await context.newPage();
    const res = await page.goto(url.toString(), { waitUntil: "load", timeout: opts.timeoutMs ?? 30_000 });
    if (!res || res.status() >= 400 || new URL(page.url()).pathname.startsWith("/login")) {
      throw new PdfRenderError("Could not open the report for printing", res && res.status() === 404 ? 404 : 502);
    }
    await page.waitForFunction("window.__READY === true", undefined, { timeout: opts.timeoutMs ?? 30_000 });
    await page.emulateMedia({ media: "print" });
    return Buffer.from(
      await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true, margin: { top: "14mm", bottom: "14mm", left: "12mm", right: "12mm" } }),
    );
  } catch (e) {
    if (e instanceof PdfRenderError) throw e;
    throw new PdfRenderError(e instanceof Error ? e.message : "PDF render failed");
  } finally {
    await browser.close().catch(() => {});
  }
}
