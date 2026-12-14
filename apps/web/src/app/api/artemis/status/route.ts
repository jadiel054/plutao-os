import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { sanitizeError } from "@/lib/security/sanitize";
import { listArtemisTasks } from "@/lib/artemis/service";
import { buildExecutorsHealth, buildExecutorsStatus } from "@/lib/artemis/status";

export const runtime = "nodejs";

/**
 * Configuração/health dos executores (E2): presença/ausência de cada
 * peça e horários de atividade — nunca valor de segredo, prefixo ou
 * nome de variável. Mesmo padrão do /api/nix/live/status.
 */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  try {
    const tasks = await listArtemisTasks({ userId: user.id, limit: 50 });
    return NextResponse.json({
      executors: buildExecutorsStatus(process.env),
      health: buildExecutorsHealth(
        tasks.map((task) => ({
          status: task.status,
          githubRunId: task.githubRunId,
          createdAt: task.createdAt instanceof Date ? task.createdAt.toISOString() : String(task.createdAt),
          updatedAt: task.updatedAt instanceof Date ? task.updatedAt.toISOString() : String(task.updatedAt),
        })),
      ),
      // Honesto: não há registro de poll; a reconciliação depende do
      // schedule do GitHub até a fatia E3.
      poller: {
        registered: false,
        note: "Sem registro de reconciliação: o resultado depende do agendamento do GitHub (correção na fatia E3).",
      },
    });
  } catch (error) {
    console.error("[artemis/status GET]", sanitizeError(error));
    return NextResponse.json({ error: "EXECUTORS_STATUS_UNAVAILABLE" }, { status: 503 });
  }
}
