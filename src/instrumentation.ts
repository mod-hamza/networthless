export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { installLlmCategorizer } = await import("./server/ai/categorize-llm");
  installLlmCategorizer();
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_ENABLED !== "false") {
    try {
      const { startTelegramBot } = await import("./server/telegram");
      await startTelegramBot();
    } catch (e) {
      console.error("[telegram] failed to start", e instanceof Error ? e.message.replace(process.env.TELEGRAM_BOT_TOKEN, "[token]") : "error");
    }
  }
  if (process.env.JOBS_ENABLED === "false") return;
  try {
    const { startJobs } = await import("./server/jobs");
    await startJobs();
  } catch (e) {
    // Never take the web app down because the job runner failed to start.
    console.error("[jobs] failed to start", e);
  }
}
