/**
 * Saída vazia do modelo (só <raciocinio>, sem <resposta>) NÃO é
 * resposta: a fila processava e a conversa recebia "Não consegui
 * gerar uma resposta agora" como se fosse o turno (bateria
 * 2026-12-19). Regra (Fatia E): um retry direto no MESMO modelo
 * pedindo só a resposta final; persistindo vazio, a cadeia de
 * contingência (pickFallbackConfigs, quando o fallback automático
 * está ligado); só então a falha nomeada com recuperação. Puras
 * aqui — a rota injeta as chamadas reais.
 */
export function stripReasoningTags(raw: string): string {
  return raw
    .replace(/<raciocinio>[\s\S]*?<\/raciocinio>/gi, "")
    // Raciocínio truncado sem fechamento (limite de tokens): o resto é
    // raciocínio, não resposta — vazio dispara retry/fallback.
    .replace(/<raciocinio>[\s\S]*$/gi, "")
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

/**
 * Identidade de rota para a cadeia: base + chave. Erro de chave/saldo
 * (401/402/403) condena a combinação inteira — irmão de mesma
 * base+chave falharia igual e só gastaria uma das 3 vagas.
 */
export type ModelRouteIdentity = { baseUrl: string; apiKey: string };

export type ModelFallbackCandidate<T> =
  | (() => Promise<T>)
  | { run: () => Promise<T>; config?: ModelRouteIdentity };

type NormalizedCandidate<T> = {
  run: () => Promise<T>;
  config?: ModelRouteIdentity;
  /** Índice na lista do chamador (para ele saber QUAL config respondeu). */
  index: number;
};

function normalizeCandidates<T>(
  candidates: ReadonlyArray<ModelFallbackCandidate<T>>
): Array<NormalizedCandidate<T>> {
  return candidates.map((candidate, index) =>
    typeof candidate === "function"
      ? { run: candidate, index }
      : { run: candidate.run, config: candidate.config, index }
  );
}

function errorHttpStatus(err: unknown): number | null {
  const anyErr = err as
    | { httpStatus?: unknown; http_status?: unknown; status?: unknown }
    | null;
  const status = anyErr?.httpStatus ?? anyErr?.http_status ?? anyErr?.status;
  return typeof status === "number" && Number.isFinite(status) ? status : null;
}

/** 401/402/403: chave/saldo da rota — mesma base+chave não se tenta de novo. */
function condemnsRouteKey(err: unknown): boolean {
  const status = errorHttpStatus(err);
  return status === 401 || status === 402 || status === 403;
}

function routeKey(config: ModelRouteIdentity): string {
  return `${config.baseUrl}\0${config.apiKey}`;
}

/** Teto da cadeia de contingência: até 3 candidatos TENTADOS por turno. */
export const MAX_MODEL_FALLBACK_ATTEMPTS = 3;

export type EmptyAnswerResolution = {
  /** Resposta limpa final; "" = esgotou retry e contingência. */
  answer: string;
  /** Algum candidato da cadeia de contingência foi tentado. */
  fallbackAttempted: boolean;
  /** A resposta final veio de um candidato da contingência. */
  usedFallback: boolean;
  /** Índice do candidato que respondeu; null se nenhum. */
  fallbackIndex: number | null;
};

/**
 * Resolve uma saída vazia já limpa: retry no mesmo modelo, depois a
 * cadeia de contingência (até 3 candidatos; vazio ou exceção de um
 * candidato avança para o próximo, pulando mesma base+chave após
 * 401/402/403), sem nunca inventar resposta. `retrySameModel` e cada
 * candidato devolvem o texto JÁ limpo (ou "" se vazio de novo).
 */
export async function resolveEmptyAnswer(opts: {
  /** Saída inicial já limpa; não-vazia nem chama retry/contingência. */
  initial: string;
  retrySameModel: () => Promise<string>;
  /** Compat: candidato único. Prefira `fallbackModels`. */
  fallbackModel?: (() => Promise<string>) | null;
  /** Cadeia ordenada (pickFallbackConfigs); vazia = sem contingência. */
  fallbackModels?: ReadonlyArray<ModelFallbackCandidate<string>>;
  /** Config da primária, para pular irmão condenado por 401/402/403 no retry. */
  primaryConfig?: ModelRouteIdentity;
  isAbort?: (err: unknown) => boolean;
  onStageError?: (stage: "retry" | "fallback", err: unknown) => void;
}): Promise<EmptyAnswerResolution> {
  if (opts.initial.trim()) {
    return { answer: opts.initial, fallbackAttempted: false, usedFallback: false, fallbackIndex: null };
  }
  const condemned = new Set<string>();
  try {
    const retry = await opts.retrySameModel();
    if (retry.trim()) {
      return { answer: retry, fallbackAttempted: false, usedFallback: false, fallbackIndex: null };
    }
  } catch (err) {
    if (opts.isAbort?.(err)) throw err;
    opts.onStageError?.("retry", err);
    if (condemnsRouteKey(err) && opts.primaryConfig) {
      condemned.add(routeKey(opts.primaryConfig));
    }
  }
  const candidates = normalizeCandidates(
    opts.fallbackModels ?? (opts.fallbackModel ? [opts.fallbackModel] : [])
  );
  let attempts = 0;
  for (const candidate of candidates) {
    if (attempts >= MAX_MODEL_FALLBACK_ATTEMPTS) break;
    if (candidate.config && condemned.has(routeKey(candidate.config))) continue;
    attempts += 1;
    try {
      const fallback = await candidate.run();
      if (fallback.trim()) {
        return {
          answer: fallback,
          fallbackAttempted: true,
          usedFallback: true,
          fallbackIndex: candidate.index,
        };
      }
    } catch (err) {
      if (opts.isAbort?.(err)) throw err;
      opts.onStageError?.("fallback", err);
      if (condemnsRouteKey(err) && candidate.config) {
        condemned.add(routeKey(candidate.config));
      }
    }
  }
  return {
    answer: "",
    fallbackAttempted: attempts > 0,
    usedFallback: false,
    fallbackIndex: null,
  };
}

/**
 * Falha de modelo esgotada (primária + contingência quando havia):
 * UMA mensagem nomeada na conversa, com recuperação — nunca toast de
 * erro genérico repetido a cada envio nem bolha vazia.
 */
export const MODEL_FAILURE_NAMED_MESSAGE =
  "O modelo não respondeu neste turno, mesmo tentando a rota de contingência — não vou fingir uma resposta. Seu pedido ficou na conversa: me peça para continuar que eu retomo daqui, ou troque o modelo no seletor e reenvie.";

export type ModelAttemptResult<T> =
  | { ok: true; value: T; usedFallback: boolean; fallbackIndex: number | null }
  | { ok: false; error: unknown; fallbackAttempted: boolean; fallbackAttempts: number };

/**
 * Uma tentativa na rota primária e, se a falha for de rota/modelo
 * (`shouldFallback`), a cadeia de contingência: até 3 candidatos
 * tentados, na ordem dada (pickFallbackConfigs). Candidato morto não
 * encerra o turno — o próximo é tentado; mesma base+chave de uma rota
 * que falhou com 401/402/403 (primária ou candidato) é pulada sem
 * gastar vaga. Esgotou: devolve a falha para o chamador nomear UMA
 * vez (done com MODEL_FAILURE_NAMED_MESSAGE), em vez de propagar
 * exceção que vira toast genérico a cada retry/fila/recriar. Abort do
 * usuário relança sempre — stop não é falha de modelo nem dispara
 * contingência. `usedFallback`/`fallbackIndex` só nascem com o
 * SUCESSO de um candidato: tentativa que falhou não promete
 * contingência no done.
 */
export async function attemptWithModelFallback<T>(opts: {
  primary: () => Promise<T>;
  /** Config da primária, para pular irmão de mesma base+chave após 401/402/403. */
  primaryConfig?: ModelRouteIdentity;
  /** Compat: candidato único. Prefira `fallbacks`. */
  fallback?: (() => Promise<T>) | null;
  /** Cadeia ordenada de contingência; vazia = sem contingência. */
  fallbacks?: ReadonlyArray<ModelFallbackCandidate<T>>;
  shouldFallback: (err: unknown) => boolean;
  isAbort?: (err: unknown) => boolean;
  onFallback?: (err: unknown, index: number) => void;
}): Promise<ModelAttemptResult<T>> {
  let lastError: unknown;
  try {
    return { ok: true, value: await opts.primary(), usedFallback: false, fallbackIndex: null };
  } catch (err) {
    if (opts.isAbort?.(err)) throw err;
    lastError = err;
  }
  const candidates = normalizeCandidates(
    opts.fallbacks ?? (opts.fallback ? [opts.fallback] : [])
  );
  if (candidates.length === 0 || !opts.shouldFallback(lastError)) {
    return { ok: false, error: lastError, fallbackAttempted: false, fallbackAttempts: 0 };
  }
  const condemned = new Set<string>();
  if (condemnsRouteKey(lastError) && opts.primaryConfig) {
    condemned.add(routeKey(opts.primaryConfig));
  }
  let attempts = 0;
  for (const candidate of candidates) {
    if (attempts >= MAX_MODEL_FALLBACK_ATTEMPTS) break;
    if (candidate.config && condemned.has(routeKey(candidate.config))) continue;
    attempts += 1;
    opts.onFallback?.(lastError, candidate.index);
    try {
      const value = await candidate.run();
      return { ok: true, value, usedFallback: true, fallbackIndex: candidate.index };
    } catch (err) {
      if (opts.isAbort?.(err)) throw err;
      lastError = err;
      if (condemnsRouteKey(err) && candidate.config) {
        condemned.add(routeKey(candidate.config));
      }
      // Recusa que não é de rota (ex.: conteúdo) não troca de modelo
      // de novo para contornar: a cadeia para aqui.
      if (!opts.shouldFallback(err)) break;
    }
  }
  return {
    ok: false,
    error: lastError,
    fallbackAttempted: attempts > 0,
    fallbackAttempts: attempts,
  };
}
