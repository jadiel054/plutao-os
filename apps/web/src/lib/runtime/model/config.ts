import type { ModelConfig, ModelProviderId } from "./types";

/**
 * Rota global do ambiente. `groq` não é um ModelProviderId próprio: é
 * a rota OpenAI-compatível da Groq (mesma convenção de resolveConfig),
 * mas precisa ser reconhecida aqui — antes MODEL_PROVIDER=groq caía no
 * default xAI e uma chave só da Groq era simplesmente ignorada.
 */
type GlobalRouteId = ModelProviderId | "groq";

type RouteDefaults = {
  provider: ModelProviderId;
  model: string;
  baseUrl: string;
  /** Variável da chave DESTE provedor (nunca a de outro). */
  envKey: string | null;
};

const ROUTE_DEFAULTS: Record<GlobalRouteId, RouteDefaults> = {
  xai: {
    provider: "xai",
    model: "grok-4.6",
    baseUrl: "https://api.x.ai/v1",
    envKey: "XAI_API_KEY",
  },
  openai: {
    provider: "openai",
    model: "gpt-4o-mini",
    baseUrl: "https://api.openai.com/v1",
    envKey: "OPENAI_API_KEY",
  },
  gemini: {
    provider: "gemini",
    model: "gemini-3.1-flash-lite",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    envKey: "GEMINI_API_KEY",
  },
  groq: {
    provider: "openai",
    model: "openai/gpt-oss-120b",
    baseUrl: "https://api.groq.com/openai/v1",
    envKey: "GROQ_API_KEY",
  },
  local: {
    provider: "local",
    model: "local",
    baseUrl: "",
    envKey: null,
  },
};

function envValue(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

function asRouteId(v: string | undefined): GlobalRouteId | null {
  const normalized = v?.trim().toLowerCase();
  if (
    normalized === "xai" ||
    normalized === "openai" ||
    normalized === "gemini" ||
    normalized === "groq" ||
    normalized === "local"
  ) {
    return normalized;
  }
  return null;
}

/**
 * Lê env do servidor. Retorna null se não houver chave (caller trata).
 *
 * MODEL_PROVIDER=xai|openai|gemini|groq (sem ele, infere da chave
 * específica presente; MODEL_API_KEY sozinha mantém o default xai)
 * MODEL_API_KEY=...  (chave genérica DA rota declarada; ou a chave
 *                     específica do provedor: XAI/OPENAI/GEMINI/GROQ)
 * MODEL_NAME= opcional (default atual por provedor)
 * MODEL_BASE_URL= opcional
 *
 * Sem chave cruzada: a chave de um provedor NUNCA é tentada na rota de
 * outro (antes OPENAI_API_KEY ia para api.x.ai e vice-versa, gastando a
 * vaga de contingência num 401 garantido). Provedor declarado sem a
 * própria chave (nem MODEL_API_KEY) é null, não o vizinho.
 */
export function getModelConfig(): ModelConfig | null {
  const declared = asRouteId(process.env.MODEL_PROVIDER);
  const genericKey = envValue("MODEL_API_KEY");

  let routeId: GlobalRouteId;
  let apiKey: string | undefined;
  // MODEL_NAME/MODEL_BASE_URL descrevem a rota declarada/genérica. Na
  // inferência por chave específica eles não se aplicam: um MODEL_NAME
  // de outro provedor transformaria a rota inferida em modelo morto.
  let honorOverrides: boolean;

  if (declared) {
    routeId = declared;
    const specificKey = ROUTE_DEFAULTS[routeId].envKey
      ? envValue(ROUTE_DEFAULTS[routeId].envKey!)
      : undefined;
    apiKey = genericKey || specificKey;
    honorOverrides = true;
  } else if (genericKey) {
    // Compat: MODEL_API_KEY sem provedor declarado é a rota default.
    routeId = "xai";
    apiKey = genericKey;
    honorOverrides = true;
  } else {
    // Sem declaração nem chave genérica: a chave específica presente
    // define a rota (xai primeiro, default histórico). Só GROQ no
    // ambiente agora configura a Groq em vez de retornar null.
    const inferred = (["xai", "openai", "gemini", "groq"] as const).find(
      (id) => envValue(ROUTE_DEFAULTS[id].envKey!)
    );
    if (!inferred) return null;
    routeId = inferred;
    apiKey = envValue(ROUTE_DEFAULTS[routeId].envKey!);
    honorOverrides = false;
  }

  if (!apiKey) return null;

  const defaults = ROUTE_DEFAULTS[routeId];
  return {
    provider: defaults.provider,
    apiKey,
    model: (honorOverrides && envValue("MODEL_NAME")) || defaults.model,
    baseUrl: (honorOverrides && envValue("MODEL_BASE_URL")) || defaults.baseUrl,
  };
}
