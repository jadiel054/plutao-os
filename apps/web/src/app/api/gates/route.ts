import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { listPendingGates } from "@/lib/connectors/gates";
import { describeWriteGate } from "@/lib/connectors/gateDetailView";

export const runtime = "nodejs";

/** GET /api/gates — lista pending do usuário (opcional ?missionId=) */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const missionId = req.nextUrl.searchParams.get("missionId");
  const gates = await listPendingGates(user.id, missionId);
  return NextResponse.json({
    gates: gates.map((g) => ({
      id: g.id,
      provider: g.provider,
      capability: g.capability,
      target: g.target,
      summary: g.summary,
      contentPreview: g.contentPreview,
      status: g.status,
      missionId: g.missionId,
      createdAt: g.createdAt,
      // Prazo do card: a interface mostra a contagem regressiva a partir daqui.
      expiresAt: g.expiresAt ? new Date(g.expiresAt).toISOString() : null,
      // Detalhe rico do card (faz/não-faz/conta/reversível/quem pediu),
      // montado no servidor a partir do payload — o payload bruto não
      // vai ao cliente.
      detail: describeWriteGate({
        provider: g.provider,
        capability: g.capability,
        target: g.target,
        summary: g.summary,
        payload: (g.payload ?? {}) as Record<string, unknown>,
        missionId: g.missionId,
      }),
    })),
  });
}
