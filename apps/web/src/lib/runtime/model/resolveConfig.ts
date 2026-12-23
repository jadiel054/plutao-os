/**
 * Resolve catálogo PRESET_MODELS.id → endpoint real de API.
 * O id do catálogo NÃO é o nome do modelo na API.
 */

import { PRESET_MODELS } from "@plutao/domain";
import type { ModelConfig, ModelProviderId } from "./types";
import { getModelConfig } from "./config";

export type CloudRoute = {
  /** Provedor lógico no runtime Plutão */
  provider: ModelProviderId;
  /** Nome do modelo aceito pela API do provedor */
  apiModel: string;
  /** URL-base para API de conversação compatível. */
  baseUrl: string;
  /** Variável de ambiente preferida para a chave */
  envKeys: string[];
};

export type ResolveCloudResult =
  | { ok: true; config: ModelConfig; route: CloudRoute }
  | { ok: false; error: string; missingEnv?: string; route?: CloudRoute };

/**
 * Tabela explícita: id do catálogo → rota de API.
 * Modelos locais (Xenova/…) não entram aqui.
 */
const CLOUD_ROUTES: Record<string, CloudRoute> = {
  // Rotas do provedor remoto principal.
  "groq/llama-3.3-70b-versatile": {
    provider: "openai",
    apiModel: "llama-3.3-70b-versatile",
    baseUrl: "https://api.groq.com/openai/v1",
    envKeys: ["GROQ_API_KEY", "MODEL_API_KEY"],
  },
  "openai/gpt-oss-120b": {
    provider: "openai",
    apiModel: "openai/gpt-oss-120b",
    baseUrl: "https://api.groq.com/openai/v1",
    envKeys: ["GROQ_API_KEY", "MODEL_API_KEY"],
  },
  // gpt-oss-20b (substituto do llama-3.1-8b-instant, desligado em 2026-08-16).
  "openai/gpt-oss-20b": {
    provider: "openai",
    apiModel: "openai/gpt-oss-20b",
    baseUrl: "https://api.groq.com/openai/v1",
    envKeys: ["GROQ_API_KEY", "MODEL_API_KEY"],
  },
  // Formas "groq/<id>" usadas pelo Bot Loja (`groq/${model}`): resolução
  // explícita para não depender da inferência por prefixo.
  "groq/openai/gpt-oss-120b": {
    provider: "openai",
    apiModel: "openai/gpt-oss-120b",
    baseUrl: "https://api.groq.com/openai/v1",
    envKeys: ["GROQ_API_KEY", "MODEL_API_KEY"],
  },
  "groq/openai/gpt-oss-20b": {
    provider: "openai",
    apiModel: "openai/gpt-oss-20b",
    baseUrl: "https://api.groq.com/openai/v1",
    envKeys: ["GROQ_API_KEY", "MODEL_API_KEY"],
  },
  "groq/deepseek-r1-distill-llama-70b": {
    provider: "openai",
    apiModel: "deepseek-r1-distill-llama-70b",
    baseUrl: "https://api.groq.com/openai/v1",
    envKeys: ["GROQ_API_KEY", "MODEL_API_KEY"],
  },
  "groq/gpt-oss-120b": {
    provider: "openai",
    apiModel: "openai/gpt-oss-120b",
    baseUrl: "https://api.groq.com/openai/v1",
    envKeys: ["GROQ_API_KEY", "MODEL_API_KEY"],
  },
  // Id do catálogo PRESET_MODELS: sem rota explícita, a inferência por
  // prefixo mandaria "gpt-oss-20b" (sem o "openai/") para a Groq.
  "groq/gpt-oss-20b": {
    provider: "openai",
    apiModel: "openai/gpt-oss-20b",
    baseUrl: "https://api.groq.com/openai/v1",
    envKeys: ["GROQ_API_KEY", "MODEL_API_KEY"],
  },

  // Rotas remotas adicionais.
  "openai/gpt-4o-mini": {
    provider: "openai",
    apiModel: "gpt-4o-mini",
    baseUrl: "https://api.openai.com/v1",
    envKeys: ["OPENAI_API_KEY", "MODEL_API_KEY"],
  },
  "openai/gpt-4o": {
    provider: "openai",
    apiModel: "gpt-4o",
    baseUrl: "https://api.openai.com/v1",
    envKeys: ["OPENAI_API_KEY", "MODEL_API_KEY"],
  },

  // Endpoint remoto compatível adicional.
  "gemini/gemini-3.1-flash-lite": {
    provider: "gemini",
    apiModel: "gemini-3.1-flash-lite",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    envKeys: ["GEMINI_API_KEY"],
  },
  "gemini/gemini-3.1-pro": {
    provider: "gemini",
    apiModel: "gemini-3.1-pro",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    envKeys: ["GEMINI_API_KEY"],
  },

  // Rota de modelo compatível adicional.
  "anthropic/claude-sonnet-4.5": {
    provider: "openai",
    apiModel: "anthropic/claude-sonnet-4.5",
    baseUrl: "https://openrouter.ai/api/v1",
    envKeys: ["OPENROUTER_API_KEY", "MODEL_API_KEY"],
  },

  // Aliases opcionais de modelo remoto.
  "xai/grok-4.6": {
    provider: "xai",
    apiModel: "grok-4.6",
    baseUrl: "https://api.x.ai/v1",
    envKeys: ["XAI_API_KEY", "MODEL_API_KEY"],
  },
  "xai/grok-4.3": {
    provider: "xai",
    apiModel: "grok-4.3",
    baseUrl: "https://api.x.ai/v1",
    envKeys: ["XAI_API_KEY", "MODEL_API_KEY"],
  },
  "xai/grok-2-latest": {
    provider: "xai",
    apiModel: "grok-4.6",
    baseUrl: "https://api.x.ai/v1",
    envKeys: ["XAI_API_KEY", "MODEL_API_KEY"],
  },
};


/**
 * Política EXPLÍCITA de transitoriedade para fallback cloud.
 * NÃO classifica por regex de código HTTP sobre mensagem sanitizada:
 * usa httpStatus/http_status anexado pelo client.ts; sem status, só
 * falhas de rede/timeout identificadas (nomes/códigos conhecidos).
 * Fallback permitido: 408, 429, 5xx e falhas de rede/timeout.
 * Proibido: demais 4xx (400/401/402/403/404/413/422...).
 */
export function isTransientCloudFailure(err: unknown): boolean {
  const anyErr = err as { httpStatus?: unknown; http_status?: unknown; status?: unknown; code?: unknown } | null;
  const status = anyErr?.httpStatus ?? anyErr?.http_status ?? anyErr?.status;
  if (typeof status === "number" && Number.isFinite(status) && status >= 400) {
    return status === 408 || status === 429 || (status >= 500 && status <= 599);
  }
  const message = err instanceof Error ? err.message + " " + err.name : String(err ?? "");
  const code = typeof anyErr?.code === "string" ? anyErr.code : "";
  const haystack = (message + " " + code).toLowerCase();
  return /timed?[ _]?out|econnreset|econnrefused|enotfound|eai_again|socket hang up|fetch failed|failed to fetch|network error|premature close|undici/.test(haystack);
}
/**
 * Vale tentar OUTRA rota/modelo depois desta falha? (fallback automático
 * ligado pelo usuário é pré-requisito do chamador.)
 *
 * Além do transitório (408/429/5xx/rede), falha de CONFIGURAÇÃO da rota
 * primária (400 modelo/parâmetro recusado, 401/403 chave sem acesso à
 * rota, 402 sem crédito/saldo na rota, 404 modelo inexistente no
 * endpoint, 422) é exatamente o caso em
 * que outra rota/modelo resolve — antes ela propagava direto e cada
 * envio (pedido simples, retry, item da fila, recriar) repetia o mesmo
 * toast de erro sem nunca tentar a contingência. Erro embutido no SSE e
 * vazio por limite de tokens (code do client) também.
 * Exceção: recusa de conteúdo/segurança do provedor NÃO troca de modelo
 * para contornar a recusa.
 */
export function shouldAttemptModelFallback(err: unknown): boolean {
  if (isTransientCloudFailure(err)) return true;
  const anyErr = err as { code?: unknown; httpStatus?: unknown; http_status?: unknown; status?: unknown } | null;
  const code = typeof anyErr?.code === "string" ? anyErr.code : "";
  if (code === "MODEL_STREAM_ERROR" || code === "MODEL_EMPTY_LENGTH" || code === "MODEL_STREAM_NO_BODY" || code === "MODEL_TIMEOUT" || code === "MODEL_CIRCUIT_OPEN") {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err ?? "");
  if (/content[_ ]?(policy|filter)|safety|moderation|recusa de conte/i.test(message)) {
    return false;
  }
  const status = anyErr?.httpStatus ?? anyErr?.http_status ?? anyErr?.status;
  return (
    typeof status === "number" &&
    [400, 401, 402, 403, 404, 408, 413, 422, 429].includes(status)
  );
}

/**
 * Configs de contingência para falha da rota primária, em ordem de
 * tentativa. A contingência era tiro único e a ordem antiga
 * (global -> Gemini -> Groq) gastava a vaga num candidato morto: a
 * Groq provada nunca era alcançada. Agora é uma LISTA distinta para a
 * cadeia (attemptWithModelFallback, até 3 tentativas):
 *
 * 1. rotas de base DISTINTA da primária antes de irmão da mesma rota
 *    (irmão compartilha base/chave: se a rota morreu por chave/saldo,
 *    ele morre igual e só consome vaga);
 * 2. entre as distintas, a Groq (rota provada) primeiro, depois a
 *    config global do ambiente, Gemini, xAI, OpenAI e OpenRouter —
 *    candidato morto não fica na frente da rota que responde;
 * 3. sem duplicatas (mesma base+modelo) e sem a própria primária.
 */
export function pickFallbackConfigs(primary: ModelConfig): ModelConfig[] {
  const raw: Array<{ config: ModelConfig; priority: number }> = [];
  const push = (config: ModelConfig, priority: number) => raw.push({ config, priority });
  const globalCfg = getModelConfig();
  if (globalCfg) push(globalCfg, 1);
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    push({
      provider: "gemini",
      apiKey: geminiKey,
      model: "gemini-3.1-flash-lite",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    }, 2);
  }
  // Fallback Groq usa SÓ GROQ_API_KEY. MODEL_API_KEY é a chave do provedor
  // principal global — que pode ser a Apinex (sk-apx-...) ou outro gateway —
  // e NUNCA pode ser tentada contra api.groq.com (daria 401 e mataria o
  // fallback). Quando o Groq já é o principal global, ele já está na lista
  // via getModelConfig() acima, então nada se perde aqui.
  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (groqKey) {
    // Fallback Groq vivo: llama-3.3-70b-versatile e deepseek-r1-distill
    // foram desligados pela Groq em 2026-08-16 / 2025-10-02 — um fallback
    // para modelo morto é o mesmo bug de novo. Substitutos oficiais.
    // Rota provada na sala do Bot Loja (gpt-oss-20b) entra SEMPRE e
    // primeiro: antes ela só existia com primária Groq e ia para o fim
    // da fila, atrás de rotas mortas que consumiam as 3 tentativas.
    push({
      provider: "openai",
      apiKey: groqKey,
      model: "openai/gpt-oss-20b",
      baseUrl: "https://api.groq.com/openai/v1",
    }, -1);
    push({
      provider: "openai",
      apiKey: groqKey,
      model: "openai/gpt-oss-120b",
      baseUrl: "https://api.groq.com/openai/v1",
    }, 0);
    // Quando a primária JÁ é a rota Groq/gpt-oss-120b, oferecer um modelo DISTINTO
    // na MESMA rota (mesma chave), para o fallback não esbarrar em "sem
    // alternativa" quando só existe uma credencial configurada.
  }
  // Rotas com chave própria presente no ambiente (nunca MODEL_API_KEY
  // cruzada para host alheio — regra do fallback Groq acima).
  const xaiKey = process.env.XAI_API_KEY?.trim();
  if (xaiKey) {
    push({
      provider: "xai",
      apiKey: xaiKey,
      model: primary.model === "grok-4.3" ? "grok-4.6" : "grok-4.3",
      baseUrl: "https://api.x.ai/v1",
    }, 3);
  }
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if (openaiKey) {
    push({
      provider: "openai",
      apiKey: openaiKey,
      model: primary.model === "gpt-4o-mini" ? "gpt-4o" : "gpt-4o-mini",
      baseUrl: "https://api.openai.com/v1",
    }, 4);
  }
  const openrouterKey = process.env.OPENROUTER_API_KEY?.trim();
  if (openrouterKey) {
    push({
      provider: "openai",
      apiKey: openrouterKey,
      model: "anthropic/claude-sonnet-4.5",
      baseUrl: "https://openrouter.ai/api/v1",
    }, 5);
  }
  // Último recurso REAL com uma credencial só: outro modelo conhecido na
  // MESMA rota/chave da primária. Sem isto, conta só com MODEL_API_KEY
  // (primária = config global) tinha fallback null e o vazio/erro se
  // repetia em todo envio. Modelo morto/recusado na primária não condena
  // o irmão da mesma rota; chave inválida falha igual e vira a falha
  // nomeada única do chamador — nunca sucesso silencioso.
  const SAME_ROUTE_SIBLING: Record<string, string> = {
    "grok-4.6": "grok-4.3",
    "grok-4.3": "grok-4.6",
    "gemini-3.1-flash-lite": "gemini-3.1-pro",
    "gemini-3.1-pro": "gemini-3.1-flash-lite",
    "gpt-4o-mini": "gpt-4o",
    "gpt-4o": "gpt-4o-mini",
    "openai/gpt-oss-120b": "openai/gpt-oss-20b",
    "openai/gpt-oss-20b": "openai/gpt-oss-120b",
  };
  const sibling = SAME_ROUTE_SIBLING[primary.model];
  if (sibling && primary.apiKey) {
    push({ ...primary, model: sibling }, 7);
  }
  const identity = (c: ModelConfig) => `${c.baseUrl}\0${c.model}`;
  const seen = new Set<string>([identity(primary)]);
  return raw
    .filter(({ config }) => {
      const id = identity(config);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .sort((a, b) => {
      const proven = (c: ModelConfig) =>
        c.baseUrl === "https://api.groq.com/openai/v1" &&
        c.model === "openai/gpt-oss-20b";
      const aSameRoute =
        a.config.baseUrl === primary.baseUrl && !proven(a.config) ? 1 : 0;
      const bSameRoute =
        b.config.baseUrl === primary.baseUrl && !proven(b.config) ? 1 : 0;
      return aSameRoute - bSameRoute || a.priority - b.priority;
    })
    .map(({ config }) => config);
}

/**
 * Compatibilidade: primeira contingência da lista (chamadores de tiro
 * único). Quem pode, deve usar pickFallbackConfigs + cadeia.
 */
export function pickFallbackConfig(primary: ModelConfig): ModelConfig | null {
  return pickFallbackConfigs(primary)[0] ?? null;
}
function firstEnv(keys: string[]): string | null {
  for (const k of keys) {
    const v = process.env[k]?.trim();
    if (v) return v;
  }
  return null;
}

/** Inferência a partir do prefixo do id quando não há rota explícita. */
function inferRoute(modelId: string): CloudRoute | null {
  if (modelId.startsWith("Xenova/") || modelId.includes("local")) return null;

  if (modelId.startsWith("groq/")) {
    return {
      provider: "openai",
      apiModel: modelId.slice("groq/".length),
      baseUrl: "https://api.groq.com/openai/v1",
      envKeys: ["GROQ_API_KEY", "MODEL_API_KEY"],
    };
  }
  if (modelId.startsWith("openai/")) {
    return {
      provider: "openai",
      apiModel: modelId.slice("openai/".length),
      baseUrl: "https://api.openai.com/v1",
      envKeys: ["OPENAI_API_KEY", "MODEL_API_KEY"],
    };
  }
  if (modelId.startsWith("gemini/")) {
    return {
      provider: "gemini",
      apiModel: modelId.slice("gemini/".length),
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      envKeys: ["GEMINI_API_KEY"],
    };
  }
  if (modelId.startsWith("anthropic/")) {
    return {
      provider: "openai",
      apiModel: modelId,
      baseUrl: "https://openrouter.ai/api/v1",
      envKeys: ["OPENROUTER_API_KEY", "MODEL_API_KEY"],
    };
  }
  if (modelId.startsWith("xai/") || modelId.startsWith("grok-")) {
    return {
      provider: "xai",
      apiModel: modelId.startsWith("xai/") ? modelId.slice("xai/".length) : modelId,
      baseUrl: "https://api.x.ai/v1",
      envKeys: ["XAI_API_KEY", "MODEL_API_KEY"],
    };
  }
  return null;
}

export function getCloudRoute(modelId: string): CloudRoute | null {
  if (!modelId) return null;
  return CLOUD_ROUTES[modelId] ?? inferRoute(modelId);
}

export function isLocalCatalogModel(modelId: string): boolean {
  const preset = PRESET_MODELS.find((m) => m.id === modelId);
  if (preset?.providerType === "local") return true;
  return modelId.startsWith("Xenova/");
}

/**
 * Resolve um id de catálogo (ou id livre) para ModelConfig pronto para chatCompletion.
 */
export function resolveCloudModelConfig(modelId: string): ResolveCloudResult {
  if (isLocalCatalogModel(modelId)) {
    return {
      ok: false,
      error: `O modelo "${modelId}" é local (navegador). Use o modo offline/WebGPU no cliente — não há chamada de nuvem.`,
    };
  }

  const route = getCloudRoute(modelId);
  if (!route) {
    return {
      ok: false,
      error: `Modelo "${modelId}" sem rota de API conhecida. Verifique o catálogo ou MODEL_NAME.`,
    };
  }

  // Permitir override de base URL global só quando a rota usa MODEL_API_KEY genérica
  // e MODEL_BASE_URL está definido (compat com setup antigo).
  let baseUrl = route.baseUrl;
  const globalBase = process.env.MODEL_BASE_URL?.trim();
  if (globalBase && route.envKeys.includes("MODEL_API_KEY")) {
    // Só sobrescreve se a chave efetiva vier de MODEL_API_KEY e o provedor for o default do env
    const keyFromModel = process.env.MODEL_API_KEY?.trim();
    const keyFromSpecific = route.envKeys
      .filter((k) => k !== "MODEL_API_KEY")
      .map((k) => process.env[k]?.trim())
      .find(Boolean);
    if (keyFromModel && !keyFromSpecific) {
      baseUrl = globalBase;
    }
  }

  const apiKey = firstEnv(route.envKeys);
  if (!apiKey) {
    return {
      ok: false,
      error: `Chave ausente para ${modelId}. Configure uma de: ${route.envKeys.join(", ")}.`,
      missingEnv: route.envKeys[0],
      route,
    };
  }

  return {
    ok: true,
    route,
    config: {
      provider: route.provider,
      apiKey,
      model: route.apiModel,
      baseUrl,
    },
  };
}

/**
 * Resolve the effective cloud model used by mission runtime.
 * A user's catalog preference has precedence. Without one, use the same
 * environment contract as chat through getModelConfig.
 */
export function resolveConfiguredCloudModelConfig(modelId?: string | null): ResolveCloudResult {
  const preferredModel = modelId?.trim();
  if (preferredModel) return resolveCloudModelConfig(preferredModel);

  const config = getModelConfig();
  if (!config) {
    return {
      ok: false,
      error: "Nenhuma configuração de modelo cloud válida foi encontrada. Configure a chave do provedor e o modelo.",
      missingEnv: "MODEL_API_KEY",
    };
  }

  return {
    ok: true,
    config,
    route: {
      provider: config.provider,
      apiModel: config.model,
      baseUrl: config.baseUrl,
      envKeys: ["MODEL_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY", "OPENROUTER_API_KEY"],
    },
  };
}
