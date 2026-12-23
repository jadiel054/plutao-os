import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { checkMcpRateLimit } from "@/lib/mcp/audit";
import { streamModelWithContingency } from "@/lib/runtime/model/path";
import { resolveCloudModelConfig } from "@/lib/runtime/model/resolveConfig";
import {
  buildTalkMessages,
  sanitizeTalkHistory,
  FREE_LIVE_MAX_COMPLETION_TOKENS,
  FREE_LIVE_MAX_INPUT_CHARS,
} from "@/lib/voice/freeLive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Turno do Live grátis: texto transcrito → Groq gpt-oss-20b (free tier)
 * com contexto curto → resposta em streaming de texto puro, para o
 * aparelho falar frase a frase. Teto de tokens por turno protege a
 * franquia gratuita (8.000 tokens/min). Sem gravar nada: histórico vive
 * só na memória do cliente durante a conversa.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const limited = await checkMcpRateLimit(`nix-live-talk:${user.id}`);
  if (!limited.ok) {
    return NextResponse.json(
      {
        error: "RATE_LIMITED",
        message: "Muitos turnos em pouco tempo. Aguarde alguns segundos e fale de novo.",
        retryAfterSec: limited.retryAfterSec,
      },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } }
    );
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) {
    return NextResponse.json(
      { error: "EMPTY_TEXT", message: "Não ouvi nada nesse turno. Tente falar de novo." },
      { status: 400 }
    );
  }
  if (text.length > FREE_LIVE_MAX_INPUT_CHARS) {
    return NextResponse.json(
      { error: "TEXT_TOO_LONG", message: "Turno longo demais para a conversa por voz. Fale em frases mais curtas." },
      { status: 400 }
    );
  }

  const resolved = resolveCloudModelConfig("groq/openai/gpt-oss-20b");
  if (!resolved.ok) {
    return NextResponse.json(
      {
        error: "FREE_LIVE_NOT_CONFIGURED",
        message: "A conversa por voz grátis não está configurada no servidor.",
      },
      { status: 503 }
    );
  }

  const messages = buildTalkMessages({ text, history: sanitizeTalkHistory(body.history) });
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        // Live grátis: contingência só para o irmão Groq (não gasta
        // rota paga sem o usuário pedir), antes do primeiro delta.
        const sibling = resolveCloudModelConfig("groq/openai/gpt-oss-120b");
        for await (const delta of streamModelWithContingency({
          primary: resolved.config,
          messages,
          pathLabel: "live",
          fallbackConfigs: sibling.ok ? [sibling.config] : [],
          options: {
            maxCompletionTokens: FREE_LIVE_MAX_COMPLETION_TOKENS,
            signal: request.signal,
          },
        })) {
          controller.enqueue(encoder.encode(delta));
        }
        controller.close();
      } catch (error) {
        const status = (error as { http_status?: number })?.http_status;
        console.error("[nix-live-talk] model stream failed", status ?? "unknown");
        // Erro depois do início do stream: fecha com marcador honesto que
        // a UI reconhece, em vez de fingir que a resposta terminou.
        controller.enqueue(
          encoder.encode(
            status === 429
              ? "\n[[ERRO]] O modelo atingiu o limite de uso deste momento. Aguarde cerca de um minuto e tente de novo. Se acontecer com frequência, os planos do Plutão oferecem limites maiores."
              : "\n[[ERRO]] O modelo não respondeu agora. Tente de novo em instantes."
          )
        );
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
