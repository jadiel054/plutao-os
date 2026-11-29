import { eq } from "drizzle-orm";
import { users } from "@plutao/db";
import { getPlanDefinition, PRESET_MODELS } from "@plutao/domain";
import { getDb } from "@/lib/db";
import { resolveConfiguredCloudModelConfig, type ResolveCloudResult } from "./resolveConfig";

export type UserCloudModelResolution = ResolveCloudResult & {
  preferredModel: string | null;
};

/** Resolve the same effective model contract for a specific owned user. */
export async function resolveUserCloudModelConfig(userId: string): Promise<UserCloudModelResolution> {
  const rows = await getDb()
    .select({ preferredModel: users.preferredModel })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const preferredModel = rows[0]?.preferredModel?.trim() || null;
  return {
    ...resolveConfiguredCloudModelConfig(preferredModel),
    preferredModel,
  } as UserCloudModelResolution;
}

export type UserBotCloudModelResolution = ResolveCloudResult & {
  preferredModel: string | null;
  selectedModel: string | null;
  source: "bot" | "account";
  code?: "BOT_MODEL_INVALID" | "BOT_MODEL_NOT_ALLOWED_BY_PLAN";
};

/** Resolve a durable bot's explicit cloud model, or the account preference when unset. */
export async function resolveUserBotCloudModelConfig(
  userId: string,
  botModelId?: string | null
): Promise<UserBotCloudModelResolution> {
  const rows = await getDb()
    .select({ preferredModel: users.preferredModel, plan: users.plan })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const preferredModel = rows[0]?.preferredModel?.trim() || null;
  const selectedBotModel = botModelId?.trim() || null;

  if (selectedBotModel) {
    const preset = PRESET_MODELS.find((model) => model.id === selectedBotModel);
    if (!preset || preset.providerType !== "cloud") {
      return {
        ok: false,
        error: `O modelo configurado no bot ("${selectedBotModel}") não é um modelo cloud válido do catálogo.`,
        preferredModel,
        selectedModel: selectedBotModel,
        source: "bot",
        code: "BOT_MODEL_INVALID",
      };
    }
    const requiredTier = preset.tier === "premium" ? "premium" : "economy";
    if (!getPlanDefinition(rows[0]?.plan).models.includes(requiredTier)) {
      return {
        ok: false,
        error: `O plano atual não permite o modelo ${preset.name} configurado neste bot.`,
        preferredModel,
        selectedModel: selectedBotModel,
        source: "bot",
        code: "BOT_MODEL_NOT_ALLOWED_BY_PLAN",
      };
    }
    return {
      ...resolveConfiguredCloudModelConfig(selectedBotModel),
      preferredModel,
      selectedModel: selectedBotModel,
      source: "bot",
    };
  }

  return {
    ...resolveConfiguredCloudModelConfig(preferredModel),
    preferredModel,
    selectedModel: preferredModel,
    source: "account",
  };
}
