import { NextRequest, NextResponse } from "next/server";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { checkConversationOwnership } from "@/app/api/conversations/[id]/route";
import {
  cancelPendingGate,
  pendingGateToDto,
  resolvePendingGate,
} from "@/lib/runs/gateView";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GATE POR IDENTIDADE (Fatia B, §5.2) — o card seguro/manual lê daqui,
 * não mais da janela de eventos da conversa.
 *
 * GET  /api/computer/:conversationId/gate?botId=
 *   → { gate: null | { id, kind, platform, origin, accountLabel,
 *        expiresAt, createdAt, reason },
 *       run:  null | { id, status, objective, botId, conversationId } }
 *   Run vigente da conversa; sem ele, fallback para o run ativo do bot
 *   (sala ≠ conversa da sessão) só com dono conferido. Gate vencido
 *   fecha como expired na leitura (lazy expiry) e volta gate: null.
 *
 * POST /api/computer/:conversationId/gate?botId=
 *   { action: "cancel", gateId } → { ok: true, gate: null }
 *   Cancelamento por identidade estrita: gateId diferente do pendente
 *   ou nenhum gate pendente = 409 nomeado, nada é cancelado.
 *
 * Falha de estado = 503 GATE_STATE_UNAVAILABLE (falha fechada): nunca
 * gate inventado, nunca "sem gate" silencioso com o banco fora.
 */

function gateStateUnavailable() {
  return NextResponse.json(
    {
      error: "GATE_STATE_UNAVAILABLE",
      message:
        "Não consegui ler o estado da espera de login agora — tente de novo em instantes.",
    },
    { status: 503 }
  );
}

async function authorize(conversationId: string) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) {
    return {
      user: null,
      response: NextResponse.json({ error: "Não autorizado" }, { status: 401 }),
    };
  }
  const check = await checkConversationOwnership(conversationId, user.id);
  if (check.status === 404) {
    return {
      user: null,
      response: NextResponse.json(
        { error: "Conversa não encontrada" },
        { status: 404 }
      ),
    };
  }
  return { user, response: null, conversationBotId: check.conversation?.botId ?? null };
}

function botIdParam(req: NextRequest): string | null {
  const raw = req.nextUrl.searchParams.get("botId");
  return raw && raw.trim() ? raw.trim() : null;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const { conversationId } = await params;
  let auth: Awaited<ReturnType<typeof authorize>>;
  try {
    auth = await authorize(conversationId);
  } catch {
    return gateStateUnavailable();
  }
  if (!auth.user) return auth.response;

  try {
    const resolution = await resolvePendingGate({
      conversationId,
      botId: botIdParam(req) ?? auth.conversationBotId ?? null,
      userId: auth.user.id,
    });
    return NextResponse.json(pendingGateToDto(resolution));
  } catch {
    return gateStateUnavailable();
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const { conversationId } = await params;
  let auth: Awaited<ReturnType<typeof authorize>>;
  try {
    auth = await authorize(conversationId);
  } catch {
    return gateStateUnavailable();
  }
  if (!auth.user) return auth.response;

  let body: { action?: unknown; gateId?: unknown; botId?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }
  if (body.action !== "cancel") {
    return NextResponse.json(
      { error: "Use action: cancel" },
      { status: 400 }
    );
  }
  if (typeof body.gateId !== "string" || !body.gateId.trim()) {
    return NextResponse.json(
      { error: "gateId é obrigatório para cancelar por identidade" },
      { status: 400 }
    );
  }
  const botId =
    botIdParam(req) ??
    (typeof body.botId === "string" && body.botId.trim()
      ? body.botId.trim()
      : (auth.conversationBotId ?? null));

  try {
    const result = await cancelPendingGate({
      conversationId,
      botId,
      userId: auth.user.id,
      gateId: body.gateId.trim(),
    });
    if (!result.ok) {
      return NextResponse.json(
        {
          ok: false,
          error:
            result.reason === "gate_mismatch"
              ? "GATE_MISMATCH"
              : "NO_PENDING_GATE",
          message:
            result.reason === "gate_mismatch"
              ? "A espera de login atual é outra — nada foi cancelado; recarregue o card."
              : "Não há espera de login pendente para cancelar.",
          gate: null,
        },
        { status: 409 }
      );
    }
    return NextResponse.json({ ok: true, gate: null });
  } catch {
    return gateStateUnavailable();
  }
}
