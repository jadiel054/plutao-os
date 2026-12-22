import { NextRequest, NextResponse } from "next/server";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { cancelGateById } from "@/lib/runs/gateView";
export const runtime = "nodejs";
export async function POST(req: NextRequest) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => null) as { gateId?: unknown } | null;
  if (typeof body?.gateId !== "string" || !body.gateId.trim())
    return NextResponse.json({ error: "gateId obrigatório" }, { status: 400 });
  try {
    const result = await cancelGateById({ gateId: body.gateId.trim(), userId: user.id });
    if (!result.ok) return NextResponse.json({ ok: false, error: result.reason,
      message: "Esta espera já mudou de estado — nada foi cancelado agora; a lista foi relida." }, { status: 409 });
    return NextResponse.json({ ok: true, gate: null });
  } catch {
    return NextResponse.json({ error: "CONFIRMATIONS_UNAVAILABLE", unknown: true }, { status: 503 });
  }
}
