import { NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { getOfficeOverview } from "@/lib/bots/office";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Encerra o SSE ANTES do teto serverless; o cliente reconecta via Last-Event-ID. */
export const maxDuration = 280;

const STREAM_MAX_MS = 240_000;
/** Poll serverless leve: o estado só é reenviado quando muda de verdade. */
const POLL_MS = 5_000;

/**
 * GET /api/escritorio/stream — SSE com o estado real do escritório.
 * Sem pub/sub (serverless Vercel): o servidor consulta os dados persistidos
 * em polling leve e envia somente quando o snapshot muda. Nenhum estado
 * fabricado — se a consulta falha, o evento `erro` é sinalizado e o cliente
 * mantém o último estado válido.
 */
export async function GET(_req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return new Response(JSON.stringify({ error: "Não autorizado" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const encoder = new TextEncoder();
  let closed = false;
  const startedAt = Date.now();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      let lastSnapshot = "";
      const tick = async () => {
        if (closed) return;
        try {
          const overview = await getOfficeOverview(user.id);
          const snapshot = JSON.stringify(overview);
          if (snapshot !== lastSnapshot) {
            lastSnapshot = snapshot;
            send("escritorio", overview);
          } else {
            // Heartbeat mantém a conexão viva sem dado novo.
            send("ping", { at: Date.now() });
          }
        } catch (err) {
          console.error("[api/escritorio/stream] poll falhou", err);
          send("erro", { message: "Falha temporária ao consultar o escritório." });
        }
      };

      controller.enqueue(encoder.encode(": escritorio-stream\n\n"));
      await tick();
      const interval = setInterval(tick, POLL_MS);
      const timeout = setTimeout(() => {
        closed = true;
        clearInterval(interval);
        try {
          controller.close();
        } catch {
          /* já fechado */
        }
      }, STREAM_MAX_MS);

      _req.signal?.addEventListener("abort", () => {
        closed = true;
        clearInterval(interval);
        clearTimeout(timeout);
        try {
          controller.close();
        } catch {
          /* já fechado */
        }
      });
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
