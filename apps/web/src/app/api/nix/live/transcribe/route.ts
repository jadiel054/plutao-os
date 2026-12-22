import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { checkMcpRateLimit } from "@/lib/mcp/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Ouvido reserva do Live grátis: turno gravado no aparelho (WebView/APK,
 * onde SpeechRecognition não existe) → Whisper na Groq (free tier,
 * 8 h de áudio/dia) → texto. O áudio é transcrito e descartado: nada é
 * gravado no servidor. Teto de tamanho protege a franquia e a função.
 */
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
const WHISPER_MODEL = "whisper-large-v3-turbo";

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const limited = await checkMcpRateLimit(`nix-live-transcribe:${user.id}`);
  if (!limited.ok) {
    return NextResponse.json(
      {
        error: "RATE_LIMITED",
        message: "Muitas transcrições em pouco tempo. Aguarde alguns segundos.",
        retryAfterSec: limited.retryAfterSec,
      },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } }
    );
  }

  const apiKey = process.env.GROQ_API_KEY?.trim() || process.env.MODEL_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      {
        error: "FREE_LIVE_NOT_CONFIGURED",
        message: "A transcrição gratuita não está configurada no servidor.",
      },
      { status: 503 }
    );
  }

  const form = await request.formData().catch(() => null);
  const audio = form?.get("audio");
  if (!(audio instanceof File) || audio.size === 0) {
    return NextResponse.json(
      { error: "EMPTY_AUDIO", message: "Não chegou áudio para transcrever." },
      { status: 400 }
    );
  }
  if (audio.size > MAX_AUDIO_BYTES) {
    return NextResponse.json(
      { error: "AUDIO_TOO_LARGE", message: "Gravação longa demais. Fale em turnos mais curtos." },
      { status: 413 }
    );
  }

  const upstreamForm = new FormData();
  upstreamForm.append("file", audio, audio.name || "turno.webm");
  upstreamForm.append("model", WHISPER_MODEL);
  upstreamForm.append("language", "pt");
  upstreamForm.append("response_format", "json");

  try {
    const upstream = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: upstreamForm,
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    if (!upstream.ok) {
      console.error("[nix-live-transcribe] upstream failed", upstream.status);
      return NextResponse.json(
        {
          error: "TRANSCRIBE_UNAVAILABLE",
          message:
            upstream.status === 429
              ? "A transcrição atingiu o limite de uso deste momento. Aguarde cerca de um minuto e tente de novo."
              : "Não foi possível transcrever agora. Tente de novo em instantes.",
        },
        { status: upstream.status === 429 ? 429 : 502 }
      );
    }
    const payload = (await upstream.json()) as { text?: unknown };
    const text = typeof payload.text === "string" ? payload.text.trim() : "";
    return NextResponse.json(
      { text },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[nix-live-transcribe] request failed", error instanceof Error ? error.name : "unknown");
    return NextResponse.json(
      { error: "TRANSCRIBE_UNAVAILABLE", message: "A transcrição falhou agora. Tente de novo." },
      { status: 502 }
    );
  }
}
