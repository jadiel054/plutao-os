/**
 * Evidências do navegador do bot — persistidas como evento da conversa
 * (conversation_events, append-only, sem migration).
 *
 * Antes a evidência era só imagem+hora em memória da tela: vazia de
 * contexto e perdida ao sair. Agora guarda o que importa — página
 * (URL sem query/hash), título, quem controlava, ações com resultado,
 * resumo legível e miniatura do quadro real — e volta na listagem.
 * Evidência sem conteúdo é recusada (400), nunca salva vazia.
 */
import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { conversationEvents } from "@plutao/db";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { checkConversationOwnership } from "@/app/api/conversations/[id]/route";
import { getDb } from "@/lib/db";
import { appendConversationEvent } from "@/lib/events/appendConversationEvent";
import {
  buildBrowserEvidence,
  normalizeBrowserEvidence,
  type BrowserEvidence,
} from "@/lib/computer/browserEvidence";
import { computerSessions } from "@/lib/computer/sessionManager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function authorize(
  conversationId: string
): Promise<{ denied: NextResponse } | { userId: string }> {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) {
    return { denied: NextResponse.json({ error: "Não autorizado" }, { status: 401 }) };
  }
  const check = await checkConversationOwnership(conversationId, user.id);
  if (check.status === 404) {
    return {
      denied: NextResponse.json({ error: "Conversa não encontrada" }, { status: 404 }),
    };
  }
  return { userId: user.id };
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const { conversationId } = await params;
  const auth = await authorize(conversationId);
  if ("denied" in auth) return auth.denied;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }
  const evidence = normalizeBrowserEvidence(body);
  if (!evidence) {
    return NextResponse.json(
      {
        error: "EVIDENCE_EMPTY",
        message:
          "Evidência sem conteúdo (sem página, ação, resultado ou captura) não é salva.",
      },
      { status: 400 }
    );
  }

  // Página real pelo SERVIDOR quando o cliente não a conhecia (o estado
  // da tela só era semeado pelo resultado do input — que falhava — e a
  // evidência saía "Página não identificada" com a página na tela).
  let finalEvidence = evidence;
  if (!evidence.url || !evidence.title) {
    const attached = await computerSessions
      .attachForAction(conversationId, auth.userId)
      .catch(() => null);
    if (attached) {
      // Título/URL VIVOS da página — snapshot do attach podia vir sem
      // título (evidência sem título com a página aberta na tela).
      const live = await attached.refreshPageInfo?.().catch(() => null);
      const snap = attached.snapshot();
      await attached.close().catch(() => undefined);
      const pageUrl = live?.pageUrl ?? snap.pageUrl;
      if (pageUrl) {
        finalEvidence = buildBrowserEvidence({
          at: evidence.at,
          url: pageUrl ?? evidence.url,
          title: live?.pageTitle ?? snap.pageTitle ?? evidence.title,
          controller: evidence.controller,
          actions: evidence.actions,
          result: evidence.result,
          thumbnail: evidence.thumbnail,
        });
      }
    }
  }

  await appendConversationEvent({
    conversationId,
    type: "observation",
    source: "computer",
    preview: `evidência do navegador: ${finalEvidence.summary}`,
    payload: { computer: true, evidence: finalEvidence },
  });
  return NextResponse.json({ ok: true, evidence: finalEvidence });
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const { conversationId } = await params;
  const auth = await authorize(conversationId);
  if ("denied" in auth) return auth.denied;

  const db = getDb();
  const rows = await db
    .select()
    .from(conversationEvents)
    .where(
      and(
        eq(conversationEvents.conversationId, conversationId),
        eq(conversationEvents.source, "computer")
      )
    )
    .orderBy(desc(conversationEvents.seq))
    .limit(100);
  const evidences: BrowserEvidence[] = [];
  for (const row of rows) {
    const payload = (row.payload ?? {}) as Record<string, unknown>;
    if (!payload.evidence) continue;
    const normalized = normalizeBrowserEvidence(payload.evidence);
    if (normalized) evidences.push(normalized);
    if (evidences.length >= 10) break;
  }
  return NextResponse.json({ evidences });
}
