/**
 * Catálogo de modelos selecionáveis no compositor do chat.
 *
 * Fonte única, derivada do que existe de verdade no código:
 * - modelos de nuvem do catálogo PRESET_MODELS (packages/domain), que
 *   têm rota real em lib/runtime/model/resolveConfig.ts;
 * - Grok 4.6/4.3 (xAI): rota real existe e é o padrão global do
 *   runtime (lib/runtime/model/config.ts), mas não estavam no
 *   catálogo — entram aqui para o seletor mostrar TODOS os modelos
 *   disponíveis, sem inventar nenhum.
 *
 * Fora da lista, de propósito: llama-3.3-70b e deepseek-r1-distill
 * (rotas antigas de modelos desligados pela Groq — ver comentários em
 * resolveConfig.ts) e o MiniLM local marcado comingSoon. Listar
 * modelo morto como opção seria simulação.
 *
 * Disponibilidade real (chave configurada no servidor, plano) NÃO é
 * decidida aqui: vem de GET /api/model/catalog, que resolve cada rota
 * no servidor sem expor chave nenhuma.
 */
import { PRESET_MODELS } from "@plutao/domain";

export type ChatModelOption = {
  id: string;
  name: string;
  /** Rótulo curto para a pílula do compositor (mobile primeiro). */
  shortName: string;
  providerName: string;
  description: string;
  tier: "economy" | "premium";
  recommended?: boolean;
};

/** Id da opção "Automático" (padrão da conta/servidor, sem preferência). */
export const AUTO_MODEL_ID = "auto";

const SHORT_NAMES: Record<string, string> = {
  "groq/gpt-oss-20b": "GPT-OSS 20B",
  "groq/gpt-oss-120b": "GPT-OSS 120B",
  "openai/gpt-4o-mini": "GPT-4o Mini",
  "openai/gpt-4o": "GPT-4o",
  "gemini/gemini-3.1-flash-lite": "Gemini Flash-Lite",
  "gemini/gemini-3.1-pro": "Gemini Pro",
  "anthropic/claude-sonnet-4.5": "Claude Sonnet",
  "xai/grok-4.6": "Grok 4.6",
  "xai/grok-4.3": "Grok 4.3",
};

const GROK_OPTIONS: ChatModelOption[] = [
  {
    id: "xai/grok-4.6",
    name: "Grok 4.6",
    shortName: SHORT_NAMES["xai/grok-4.6"],
    providerName: "xAI",
    description: "Modelo principal padrão do runtime Plutão (texto e imagem).",
    tier: "premium",
    recommended: true,
  },
  {
    id: "xai/grok-4.3",
    name: "Grok 4.3",
    shortName: SHORT_NAMES["xai/grok-4.3"],
    providerName: "xAI",
    description: "Geração anterior do Grok, rota xAI alternativa.",
    tier: "premium",
  },
];

export const CHAT_CLOUD_MODELS: ChatModelOption[] = [
  ...PRESET_MODELS.filter((m) => m.providerType === "cloud" && !m.comingSoon).map(
    (m): ChatModelOption => ({
      id: m.id,
      name: m.name,
      shortName: SHORT_NAMES[m.id] ?? m.name,
      providerName: m.providerName,
      description: m.description,
      tier: m.tier ?? "economy",
      recommended: m.isRecommended,
    })
  ),
  ...GROK_OPTIONS,
];

export function findChatCloudModel(id: string | null | undefined): ChatModelOption | null {
  if (!id) return null;
  return CHAT_CLOUD_MODELS.find((m) => m.id === id) ?? null;
}

export function isChatCloudModelId(value: unknown): value is string {
  return typeof value === "string" && CHAT_CLOUD_MODELS.some((m) => m.id === value);
}

/** Estado real de um modelo, resolvido no servidor (sem chave exposta). */
export type ChatModelAvailability = {
  id: string;
  /** Rota resolvida e chave presente no servidor. */
  configured: boolean;
  /** Liberado no plano atual do usuário. */
  planAllowed: boolean;
  /** Nome da variável que falta (só o nome, nunca o valor). */
  missingEnv?: string | null;
};

export type ChatModelCatalogResponse = {
  /** Modelo que o "Automático" usa hoje (padrão do servidor). */
  auto: { configured: boolean; label: string | null };
  models: ChatModelAvailability[];
  /** Preferência salva na conta (null = Automático). */
  preferredModel: string | null;
};
