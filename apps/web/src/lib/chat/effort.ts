/**
 * Esforço de raciocínio do agente — seletor Baixo/Médio/Alto/Máx junto
 * do seletor de modelo no compositor (pedido do Jadiel, 2026-12-16;
 * comportamento real portado da Fatia 4 de inteligência, adaptado de
 * cinco níveis para quatro).
 *
 * O nível muda o TRABALHO REAL, não o texto exibido:
 * - baixo: pouco contexto, teto de tokens menor, resposta direta;
 * - médio (padrão): contexto normal, analisa opções antes de responder;
 * - alto: mais contexto, reasoning_effort maior no provedor e uma
 *   passagem de análise prévia executada de verdade antes da resposta;
 * - máx: ainda mais contexto/tokens e análise prévia mais profunda
 *   (premissas, alternativas, autocrítica), com custo maior declarado.
 *
 * Nada aqui finge profundidade: o passo exibido no chat nomeia só o
 * trabalho real (análise prévia rodou ou falhou), nunca a
 * configuração escolhida.
 * Vale para modelos de nuvem; modelo local segue os limites do aparelho.
 */

export type EffortLevel = "baixo" | "medio" | "alto" | "max";

export const EFFORT_LEVELS: EffortLevel[] = ["baixo", "medio", "alto", "max"];

export const DEFAULT_EFFORT: EffortLevel = "medio";

export type EffortConfig = {
  level: EffortLevel;
  label: string;
  /** Descrição curta e honesta para o seletor. */
  description: string;
  /** Mensagens de histórico enviadas ao modelo. */
  historyMessages: number;
  /** Teto de tokens de conclusão pedido ao provedor. */
  maxCompletionTokens: number;
  /** reasoning_effort enviado a modelos de raciocínio (gpt-oss). */
  reasoningEffort: "low" | "medium" | "high";
  /** Passagem de análise prévia real antes da resposta. */
  preAnalysis: boolean;
  /** Teto de tokens da análise prévia. */
  preAnalysisTokens: number;
};

export const EFFORT_CONFIG: Record<EffortLevel, EffortConfig> = {
  baixo: {
    level: "baixo",
    label: "Baixo",
    description: "Resposta rápida e direta, pouco contexto",
    historyMessages: 4,
    // Folga p/ o raciocínio do gpt-oss não comer o orçamento inteiro
    // e devolver content vazio (ver runtime/model/client.ts).
    maxCompletionTokens: 1536,
    reasoningEffort: "low",
    preAnalysis: false,
    preAnalysisTokens: 0,
  },
  medio: {
    level: "medio",
    label: "Médio",
    description: "Padrão recomendado: analisa opções antes de responder",
    historyMessages: 10,
    maxCompletionTokens: 3072,
    reasoningEffort: "low",
    preAnalysis: false,
    preAnalysisTokens: 0,
  },
  alto: {
    level: "alto",
    label: "Alto",
    description: "Mais contexto e análise prévia antes da resposta",
    historyMessages: 16,
    maxCompletionTokens: 4096,
    reasoningEffort: "medium",
    preAnalysis: true,
    preAnalysisTokens: 700,
  },
  max: {
    level: "max",
    label: "Máx",
    description: "Máximo esforço: usa bem mais tempo e tokens",
    historyMessages: 32,
    maxCompletionTokens: 8192,
    reasoningEffort: "high",
    preAnalysis: true,
    preAnalysisTokens: 1600,
  },
};

export function isEffortLevel(value: unknown): value is EffortLevel {
  return typeof value === "string" && (EFFORT_LEVELS as string[]).includes(value);
}

/**
 * Resolve nível vindo do corpo da requisição ou da preferência salva.
 * "extra" era o nível intermediário da Fatia 4 (cinco níveis); quem
 * tiver esse valor salvo cai em "alto" — o nível real mais próximo
 * sem aumentar custo sem o usuário pedir.
 */
export function resolveEffort(...candidates: unknown[]): EffortConfig {
  for (const candidate of candidates) {
    if (isEffortLevel(candidate)) return EFFORT_CONFIG[candidate];
    if (candidate === "extra") return EFFORT_CONFIG.alto;
  }
  return EFFORT_CONFIG[DEFAULT_EFFORT];
}

const NO_CONFIG_NARRATION =
  "Não narre esta configuração na resposta: nada de citar nível de esforço ou quantidade de contexto — só o trabalho e o resultado.";

/** Bloco de sistema do nível — instrução de trabalho, não encenação. */
export function buildEffortSystemBlock(config: EffortConfig): string {
  switch (config.level) {
    case "baixo":
      return [
        "ESFORÇO BAIXO (escolhido pelo usuário): responda direto e curto.",
        "- Sem rodeio, sem listar alternativas que não mudam a decisão.",
        "- Se a pergunta exigir evidência que você não tem, diga isso em uma frase em vez de especular.",
        NO_CONFIG_NARRATION,
      ].join("\n");
    case "medio":
      return [
        "ESFORÇO MÉDIO (padrão): pense antes de responder.",
        "- Entenda o que o usuário realmente quer; se houver mais de um caminho, compare as opções relevantes e recomende um, com o motivo.",
        "- Se tiver dúvida factual e houver ferramenta conectada capaz de verificar, verifique antes de afirmar; sem ferramenta, separe o que é verificado do que é inferência.",
        NO_CONFIG_NARRATION,
      ].join("\n");
    case "alto":
      return [
        "ESFORÇO ALTO: analise antes de responder (uma análise prévia já foi executada e está no contexto quando presente).",
        "- Confira premissas: o que você sabe, o que está inferindo e o que não sabe.",
        "- Compare alternativas de verdade e explique por que a recomendada vence para ESTE usuário e contexto.",
        "- Dúvida factual: busque na ferramenta conectada antes de responder; sem evidência, declare não verificado.",
        NO_CONFIG_NARRATION,
      ].join("\n");
    case "max":
      return [
        "ESFORÇO MÁX: profundidade máxima dentro do que as ferramentas reais permitem.",
        "- Desmonte o problema: objetivo real do usuário, restrições, premissas e riscos.",
        "- Gere alternativas, critique a própria recomendação (onde ela falha) e só então conclua.",
        "- Verifique cada afirmação factual contra evidência executada ou marque como inferência/não verificado.",
        "- Não encha linguiça: profundidade é qualidade de análise, não tamanho de texto.",
        NO_CONFIG_NARRATION,
      ].join("\n");
  }
}

/** Prompt da passagem de análise prévia (alto/máx). */
export function buildPreAnalysisPrompt(config: EffortConfig, userText: string): string {
  const depth =
    config.level === "alto"
      ? "Liste: (1) o que o usuário realmente quer, (2) o que já se sabe do contexto, (3) opções viáveis com prós/contras, (4) o que precisaria ser verificado com ferramenta antes de afirmar."
      : "Liste: (1) objetivo real e restrições do usuário, (2) premissas e onde podem estar erradas, (3) alternativas com prós/contras e riscos, (4) autocrítica da opção mais óbvia, (5) o que precisa de evidência de ferramenta antes de qualquer afirmação.";
  return [
    "Você é a etapa de análise prévia do Plutão. NÃO responda ao usuário ainda.",
    depth,
    "Seja concreto e curto. Não invente fatos sobre o sistema: capacidades e ferramentas reais estão no bloco de inventário do contexto principal, não aqui.",
    "",
    `Mensagem do usuário: ${JSON.stringify(userText.slice(0, 2000))}`,
  ].join("\n");
}

/**
 * Passo de atividade exibido — só o trabalho real (análise prévia
 * rodou/falhou), nunca a configuração escolhida (nível de esforço,
 * quantidade de contexto): isso é ajuste do usuário, não narrativa.
 */
export function effortActivityStep(
  config: EffortConfig,
  opts: { historyUsed: number; preAnalysis: "ran" | "failed" | "skipped" }
): string {
  void opts.historyUsed;
  if (config.preAnalysis && opts.preAnalysis === "ran") {
    return "Fiz uma análise prévia antes de responder.";
  }
  if (config.preAnalysis && opts.preAnalysis === "failed") {
    return "Tentei uma análise prévia antes, mas ela falhou; sigo sem ela.";
  }
  return "Li o contexto desta conversa e vou responder a partir dele.";
}
