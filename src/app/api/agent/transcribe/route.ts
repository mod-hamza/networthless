import { getContextOrNull } from "@/server/auth/session";
import { getSttProvider } from "@/server/ai/stt";
import { loadPolicy } from "@/server/agent/store";
import { AppError } from "@/server/errors";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return Response.json({ error: "Sign in first" }, { status: 401 });
  const policy = await loadPolicy(ctx.householdId);
  if (!policy.masterEnabled) return Response.json({ error: "Agent disabled" }, { status: 403 });
  const form = await req.formData().catch(() => null);
  const file = form?.get("audio");
  if (!(file instanceof Blob) || file.size === 0) return Response.json({ error: "Send an audio file" }, { status: 400 });
  try {
    const stt = await getSttProvider(ctx.householdId);
    const { text } = await stt.transcribe({
      audio: new Uint8Array(await file.arrayBuffer()),
      mimeType: file.type || "audio/webm",
      filename: file instanceof File ? file.name : "audio.webm",
    });
    return Response.json({ text });
  } catch (e) {
    if (e instanceof AppError) return Response.json({ error: e.message }, { status: e.status });
    return Response.json({ error: "Transcription failed" }, { status: 500 });
  }
}
