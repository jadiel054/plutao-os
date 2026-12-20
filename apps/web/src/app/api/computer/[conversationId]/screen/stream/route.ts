/**
 * Fases 2+3 — STREAM DA TELA REAL (CDP Screencast → SSE autenticado).
 *
 * Frames JPEG do Chromium REAL da sessão, retransmitidos APENAS para o
 * dono da conversa. Nenhum token/host do provedor é exposto; a conexão
 * CDP fica entre o servidor Plutão e o provedor. Cliente reconecta com
 * Last-Event-ID/índice de frame (a sessão serve o frame mais recente).
 */
import { NextRequest } from "next/server";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { checkConversationOwnership } from "@/app/api/conversations/[id]/route";
import { computerSessions } from "@/lib/computer/sessionManager";
import { PersistenceUnavailableError } from "@/lib/computer/store";
import type { ComputerScreenFrame } from "@/lib/computer/provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 280;

const STREAM_MAX_MS = 240_000;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) {
    return new Response(JSON.stringify({ error: "Não autorizado" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }
  const { conversationId } = await params;
  const check = await checkConversationOwnership(conversationId, user.id);
  if (check.status === 404) {
    return new Response(JSON.stringify({ error: "Conversa não encontrada" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Garante o canal vivo DESTA instância a partir do registro durável
  // (cross-instance: assume o canal quando o lease do dono expira — abre
  // navegador novo no Free). Sem registro → 404; canal vivo em outra
  // instância ainda → 409 CHANNEL_BUSY (a UI tenta de novo); control plane
  // durável indisponível em produção → 503 PERSISTENCE_UNAVAILABLE (fail-safe:
  // nenhum navegador real sem garantia entre instâncias).
  // Prévia do card no chat (?viewer=preview) NÃO renova o lease do canal:
  // ela segurava o canal para sempre e a tela cheia do /navegador (outra
  // instância) recebia "tela aberta em outra janela" sem nunca assumir.
  // Quem renova é o espectador principal (workspace/sala do bot).
  const isPreview = req.nextUrl.searchParams.get("viewer") === "preview";
  let session: Awaited<ReturnType<typeof computerSessions.ensureSession>>;
  try {
    session = await computerSessions.ensureSession(conversationId, user.id, {
      renewChannel: !isPreview,
    });
  } catch (error) {
    if (error instanceof PersistenceUnavailableError) {
      return new Response(JSON.stringify({ error: "PERSISTENCE_UNAVAILABLE" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw error;
  }
  // Prévia do card com canal em OUTRA instância: attach efêmero no mesmo
  // browser nomeado só para capturar quadros — sem disputar o lease e sem
  // renovar. Antes era 409 eterno e o card ficava preto "Aguardando
  // tela…" com o /navegador mostrando o quadro vivo (teste da #303).
  let ephemeral: Awaited<ReturnType<typeof computerSessions.attachForAction>> = null;
  if (!session && isPreview) {
    ephemeral = await computerSessions.attachForAction(conversationId, user.id).catch(() => null);
    if (ephemeral) session = ephemeral;
  }
  if (!session) {
    // Sessão viva mas canal indisponível agora (outra instância ou
    // re-attach falhou): 409 para a UI tentar de novo sem declarar a
    // sessão morta. 404 só quando não há sessão viva.
    const record = await computerSessions
      .durableView(conversationId, user.id)
      .then((view) => (view.sessionId ? "CHANNEL_BUSY" : "SESSION_NOT_FOUND"));
    const status = record === "CHANNEL_BUSY" ? 409 : 404;
    return new Response(JSON.stringify({ error: record }), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  const encoder = new TextEncoder();
  let closed = false;
  const startedAt = Date.now();

  // Recursos do canal — declarados fora de start() para que `cancel()`,
  // watchdog, erro de enqueue e `finish()` compartilhem UM único cleanup
  // idempotente (auditoria P1: conexão abandonada não pode manter
  // heartbeat/timers/listener ativos).
  let statusTimer: ReturnType<typeof setInterval> | null = null;
  let captureTimer: ReturnType<typeof setInterval> | null = null;
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  let unsubscribe: (() => void) | null = null;

  const cleanup = () => {
    if (statusTimer) {
      clearInterval(statusTimer);
      statusTimer = null;
    }
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
    if (captureTimer) {
      clearInterval(captureTimer);
      captureTimer = null;
    }
    if (ephemeral) {
      const toClose = ephemeral;
      ephemeral = null;
      void toClose.close().catch(() => undefined);
    }
  };

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown, id?: number) => {
        if (closed) return;
        let chunk = "";
        if (id != null) chunk += `id: ${id}\n`;
        chunk += `event: ${event}\n`;
        chunk += `data: ${JSON.stringify(data)}\n\n`;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
          cleanup();
        }
      };

      let lastFrameIndex = 0;
      unsubscribe = session.subscribeScreen((frame: ComputerScreenFrame) => {
        send("frame", { data: frame.data, width: frame.width, height: frame.height, capturedAt: frame.capturedAt }, ++lastFrameIndex);
      });

      const finish = () => {
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            /* já fechado */
          }
        }
        // Cleanup SEMPRE — inclusive quando `closed` já era true (ex.: caminho
        // do watchdog pós-cancel): timers/listener não podem sobreviver.
        cleanup();
      };

      statusTimer = setInterval(() => {
        const snap = session.snapshot();
        // Heartbeat do canal para o store durável (mantém o lease da
        // instância viva enquanto existir espectador conectado). Se o
        // canal foi assumido por outra instância (ou o lease da prévia
        // expirou), este stream NÃO serve quadro velho: encerra com bye
        // e o cliente reanexa (409+retry ou attach efêmero da prévia).
        // Attach efêmero não é dono do canal por definição — fica.
        void computerSessions
          .heartbeat(session, { renewChannel: !isPreview })
          .then((ownsChannel) => {
            if (!ownsChannel && !ephemeral && !closed) {
              send("bye", { status: snap.status, reason: "channel_lost" });
              finish();
            }
          })
          .catch((error) => {
            console.error("[computer/stream] heartbeat periódico falhou (próximo tick retenta):", error);
          });
        send("status", { status: snap.status, controller: snap.controller, leaseExpiresAt: snap.leaseExpiresAt, error: snap.error, pageUrl: snap.pageUrl ?? null, pageTitle: snap.pageTitle ?? null });
      }, 2000);

      const last = (session as { getLastFrame?: () => ComputerScreenFrame | null }).getLastFrame?.();
      if (last) send("frame", { data: last.data, width: last.width, height: last.height, capturedAt: last.capturedAt });
      if (ephemeral && session.captureFrame) {
        // Attach efêmero não tem bomba de captura: captura sob demanda
        // a cada 4s alimenta a prévia do card.
        const capture = () => {
          void session
            .captureFrame?.()
            .then((frame) => {
              if (frame) send("frame", { data: frame.data, width: frame.width, height: frame.height, capturedAt: frame.capturedAt });
            })
            .catch(() => undefined);
        };
        capture();
        captureTimer = setInterval(capture, 4000);
      }

      watchdogTimer = setInterval(() => {
        const snap = session.snapshot();
        if (closed || Date.now() - startedAt > STREAM_MAX_MS || snap.status === "closed" || snap.status === "expired") {
          if (!closed) send("bye", { status: snap.status });
          finish();
        }
      }, 1000);
    },
    cancel() {
      closed = true;
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
