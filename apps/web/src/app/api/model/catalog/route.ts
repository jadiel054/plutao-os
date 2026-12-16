import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { users } from "@plutao/db";
import { getPlanDefinition } from "@plutao/domain";
import { getDb } from "@/lib/db";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { getModelConfig } from "@/lib/runtime/model/config";
import { formatModelLabel } from "@/lib/runtime/model/label";
import { resolveCloudModelConfig } from "@/lib/runtime/model/resolveConfig";
import {
  CHAT_CLOUD_MODELS,
  type ChatModelCatalogResponse,
} from "@/lib/chat/modelOptions";

export const runtime = "nodejs";

/**
 * Catálogo real para o seletor de modelos do compositor.
 * Resolve cada rota no servidor e devolve só o estado honesto de cada
 * modelo (configurado / sem chave / fora do plano) — nenhuma chave,
 * nenhum valor de variável de ambiente sai daqui. Convidado também
 * lê: ele usa o chat e o seletor precisa dizer a verdade para ele.
 */
export async function GET() {
  const user = await getAuthOrGuestUser();
  if (!user) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  let plan: string | null = null;
  let preferredModel: string | null = null;
  if (!user.isGuest) {
    try {
      const rows = await getDb()
        .select({ plan: users.plan, preferredModel: users.preferredModel })
        .from(users)
        .where(eq(users.id, user.id))
        .limit(1);
      plan = rows[0]?.plan ?? null;
      preferredModel = rows[0]?.preferredModel ?? null;
    } catch (err) {
      // Sem leitura da conta, o catálogo continua honesto no resto:
      // plano gratuito e nenhuma preferência presumida.
      console.error("[model catalog] conta ilegível", err);
    }
  }
  const planDef = getPlanDefinition(plan);

  const autoConfig = getModelConfig();
  const body: ChatModelCatalogResponse = {
    auto: {
      configured: Boolean(autoConfig),
      label: autoConfig
        ? formatModelLabel(autoConfig.provider, autoConfig.model)
        : null,
    },
    models: CHAT_CLOUD_MODELS.map((model) => {
      const resolved = resolveCloudModelConfig(model.id);
      return {
        id: model.id,
        configured: resolved.ok,
        planAllowed: planDef.models.includes(model.tier),
        missingEnv: resolved.ok ? null : (resolved.missingEnv ?? null),
      };
    }),
    preferredModel,
  };
  return NextResponse.json(body);
}
