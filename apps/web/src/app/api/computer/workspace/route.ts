/**
 * GET /api/computer/workspace — estado do workspace de Navegador.
 *
 * Devolve SOMENTE o que é real e necessário:
 *  - provedor ativo, se está configurado e QUAIS variáveis faltam (nomes);
 *  - plano de persistência do control plane (Neon x degradado);
 *  - cota mensal consumida;
 *  - sessões vivas do usuário + histórico recente (sem canal/token).
 *
 * Nunca abre sessão: criação continua em POST /api/computer/:conversationId/session.
 */
import { NextResponse } from "next/server";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { computerSessions } from "@/lib/computer/sessionManager";
import { PersistenceUnavailableError } from "@/lib/computer/store";
import {
  describeComputerProviderStatus,
  splitWorkspaceSessions,
  type ComputerProviderStatus,
} from "@/lib/computer/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  // Configuração derivada do AMBIENTE (só nomes) + confirmação do provedor real.
  const envStatus = describeComputerProviderStatus(process.env);
  const provider = computerSessions.getProvider();
  const status: ComputerProviderStatus = {
    ...envStatus,
    configured: provider.isConfigured(),
  };
  const limits = provider.limits();
  const persist = computerSessions.persistMode();

  try {
    const unitsUsed = await computerSessions.unitsUsed();
    const sessions = await computerSessions.listUserSessions(user.id, 25);
    const { live, recent } = splitWorkspaceSessions(sessions);
    return NextResponse.json(
      {
        provider: {
          kind: status.kind,
          activeKind: status.activeKind,
          preferredKind: status.preferredKind,
          configured: status.configured,
          missingEnvNames: status.missingEnvNames,
          detected: status.detected,
          reason: status.reason,
          message: status.message,
          limits,
        },
        persist,
        quota: { unitsUsed, unitsBudget: limits.monthlyBudgetUnits },
        live,
        recent,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    if (error instanceof PersistenceUnavailableError) {
      return NextResponse.json(
        {
          provider: {
            kind: status.kind,
            activeKind: status.activeKind,
            preferredKind: status.preferredKind,
            configured: status.configured,
            missingEnvNames: status.missingEnvNames,
            detected: status.detected,
            reason: status.reason,
            message: status.message,
            limits,
          },
          persist,
          quota: { unitsUsed: null, unitsBudget: limits.monthlyBudgetUnits },
          live: [],
          recent: [],
          persistence: {
            available: false,
            message:
              "Control plane durável indisponível (tabela computer_sessions ausente ou banco inacessível) — nenhuma sessão real pode ser listada ou aberta.",
          },
        },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw error;
  }
}
