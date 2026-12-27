import { NextResponse } from "next/server";
import { and, desc, eq, ne } from "drizzle-orm";
import { createDb, runGates, runs } from "@plutao/db";
import { getSessionUser } from "@/lib/auth/session";
import { listDecidedWriteGates } from "@/lib/connectors/gates";
import { buildApprovalHistory } from "@/lib/connectors/approvalHistory";
import { humanizeActivityText } from "@/lib/chat/humanizeActivity";

export const runtime = "nodejs";

/**
 * GET /api/confirmations/history — auditoria das aprovações do dono:
 * o que foi aprovado, rejeitado, expirado ou executado, escrita e
 * espera de login numa fila só. Somente leitura, só a sessão do dono
 * (convidado não tem histórico), sem payload nem segredo. Falha de
 * leitura é 503 nomeado — histórico vazio nunca finge "nada decidido".
 */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  try {
    const writeGates = await listDecidedWriteGates(user.id, 30);
    const db = createDb();
    const runGateRows = await db
      .select({
        id: runGates.id,
        kind: runGates.kind,
        platform: runGates.platform,
        status: runGates.status,
        objective: runs.objective,
        resolvedAt: runGates.resolvedAt,
        updatedAt: runGates.updatedAt,
      })
      .from(runGates)
      .innerJoin(runs, eq(runGates.runId, runs.id))
      .where(and(eq(runs.userId, user.id), ne(runGates.status, "pending")))
      .orderBy(desc(runGates.updatedAt))
      .limit(30);

    return NextResponse.json({
      items: buildApprovalHistory(
        writeGates,
        runGateRows.map((g) => ({
          ...g,
          objective: humanizeActivityText(g.objective, { maxLength: 140 }),
        })),
        30
      ),
    });
  } catch {
    return NextResponse.json(
      { error: "APPROVAL_HISTORY_UNAVAILABLE", unknown: true },
      { status: 503 }
    );
  }
}
