import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import { diagnoseBot } from "@/lib/bots/testPlan";
import { resolveCloudModelConfig } from "@/lib/runtime/model/resolveConfig";

export const runtime = "nodejs";

/**
 * POST /api/bots/[id]/test
 *
 * Dry-run da configuração: valida o bot e devolve diagnóstico + plano de teste.
 * NÃO chama modelo e NÃO executa ferramentas (nem arquivos, nem terminal,
 * nem conectores). O corpo é opcional e ignorado.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const { id } = await params;
  try {
    const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
    if (!bot) return NextResponse.json({ error: "Bot não encontrado." }, { status: 404 });

    let modelConfigured: boolean | undefined;
    if (bot.model) {
      try {
        modelConfigured = resolveCloudModelConfig(bot.model).ok;
      } catch {
        modelConfigured = false;
      }
    }

    const diagnosis = diagnoseBot(bot, { modelConfigured });
    return NextResponse.json({ diagnosis });
  } catch (err) {
    console.error("[POST /api/bots/[id]/test]", err);
    return NextResponse.json({ error: "Erro ao testar bot." }, { status: 500 });
  }
}
