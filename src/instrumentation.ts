export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { installLlmCategorizer } = await import("./server/ai/categorize-llm");
  installLlmCategorizer();
  if (process.env.JOBS_ENABLED === "false") return;
  try {
    const { startJobs } = await import("./server/jobs");
    await startJobs();
  } catch (e) {
    // Never take the web app down because the job runner failed to start.
    console.error("[jobs] failed to start", e);
  }
}
