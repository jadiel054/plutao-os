/**
 * Saída vazia do modelo (só <raciocinio>, sem <resposta>) NÃO é
 * resposta: a fila processava e a conversa recebia "Não consegui
 * gerar uma resposta agora" como se fosse o turno (bateria
 * 2026-12-19). Regra (Fatia E): um retry direto no MESMO modelo
 * pedindo só a resposta final; persistindo vazio, UM fallback de
 * modelo (pickFallbackConfig, quando o fallback automático está
 * ligado); só então a falha nomeada com recuperação. Puras aqui —
 * a rota injeta as chamadas reais.
 */
export function stripReasoningTags(raw: string): string {
  return raw
    .replace(/<raciocinio>[\s\S]*?<\/raciocinio>/gi, "")
    .replace(/<resposta>([\s\S]*?)<\/resposta>/gi, "$1")
    .replace(/<\/?raciocinio>/gi, "")
    .replace(/<\/?resposta>/gi, "")
    .trim();
}

export const EMPTY_ANSWER_RETRY_INSTRUCTION =
  "Sua saída anterior veio vazia (só raciocínio, sem resposta). Responda agora diretamente ao último pedido do usuário, com o contexto da conversa e das ferramentas já executadas, sem repetir raciocínio e sem prometer ação que não executou.";

export const EMPTY_ANSWER_NAMED_FAILURE =
  "O modelo devolveu saída vazia neste turno, mesmo após nova tentativa — não vou fingir uma resposta. Seu pedido e o contexto ficaram na conversa: me peça para continuar que eu retomo daqui, ou troque o modelo no seletor e reenvie.";

/**
 * `done` com texto vazio no cliente (Fatia E): não é sucesso
 * silencioso nem "Feito." inventado — interrupção nomeada com
 * recuperação, igual nas três superfícies (app, mobile, desktop).
 */
export const EMPTY_DONE_NAMED_MESSAGE =
  "A execução terminou sem devolver resposta — não vou fingir que concluiu. Sua mensagem ficou na conversa; peça para continuar que eu retomo a tarefa.";

export type EmptyAnswerResolution = {
  /** Resposta limpa final; "" = esgotou retry e fallback. */
  answer: string;
  /** O fallback de modelo foi tentado (uma vez). */
  fallbackAttempted: boolean;
  /** A resposta final veio do modelo de fallback. */
  usedFallback: boolean;
};

/**
 * Resolve uma saída vazia já limpa: retry no mesmo modelo, depois um
 * fallback de modelo (se houver), sem nunca inventar resposta.
 * `retrySameModel`/`fallbackModel` devolvem o texto JÁ limpo (ou ""
 * se vazio de novo); exceção numa etapa conta como vazio daquela
 * etapa e a próxima ainda é tentada.
 */
export async function resolveEmptyAnswer(opts: {
  /** Saída inicial já limpa; não-vazia nem chama retry/fallback. */
  initial: string;
  retrySameModel: () => Promise<string>;
  /** null = sem fallback (desligado, já caiu uma vez ou sem config). */
  fallbackModel: (() => Promise<string>) | null;
  onStageError?: (stage: "retry" | "fallback", err: unknown) => void;
}): Promise<EmptyAnswerResolution> {
  if (opts.initial.trim()) {
    return { answer: opts.initial, fallbackAttempted: false, usedFallback: false };
  }
  try {
    const retry = await opts.retrySameModel();
    if (retry.trim()) {
      return { answer: retry, fallbackAttempted: false, usedFallback: false };
    }
  } catch (err) {
    opts.onStageError?.("retry", err);
  }
  if (!opts.fallbackModel) {
    return { answer: "", fallbackAttempted: false, usedFallback: false };
  }
  try {
    const fallback = await opts.fallbackModel();
    if (fallback.trim()) {
      return { answer: fallback, fallbackAttempted: true, usedFallback: true };
    }
  } catch (err) {
    opts.onStageError?.("fallback", err);
  }
  return { answer: "", fallbackAttempted: true, usedFallback: false };
}
