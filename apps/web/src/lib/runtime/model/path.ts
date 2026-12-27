import { chatCompletion, streamChatCompletion, type CompletionOptions } from "./client";
import { getModelConfig } from "./config";
import {
  pickFallbackConfigs,
  resolveCloudModelConfig,
  shouldAttemptModelFallback,
} from "./resolveConfig";
import type { ModelConfig, ModelMessage, ModelStepResult } from "./types";

/**
 * Um caminho de modelo (PR-3 da auditoria).
 *
 * Antes: texto principal honrava seletor/bot/preferência, navegador
 * usava só a config global, sala era Groq fixo sem contingência,
 * missão/live/plano sem cadeia, nenhum timeout e payload idêntico
 * reenviado à contingência. Agora a primária resolve num lugar só
 * (`resolvePrimaryModelConfig`) e toda chamada cloud passa pelo
 * mesmo executor com contingência (`callModelWithContingency` /
 * `streamModelWithContingency`), com orçamento por rota, timeout e
 * circuit-breaker dentro do cliente (client.ts).
 */

export type PrimaryModelSource = "selector" | "bot" | "preference" | "global" | "vision";

export type PrimaryModelCandidate = {
  /** Id do catálogo (seletor/bot/preferência); null = pula. */
  modelId: string | null | undefined;
  source: Exclude<PrimaryModelSource, "global" | "vision">;
  /** Tier exigido pelo plano; caller decide se libera. */
  allowed: boolean;
};

export type PrimaryModelResolution = {
  config: ModelConfig | null;
  source: PrimaryModelSource | null;
  /** Id do catálogo que venceu (null = global/visão). */
  modelId: string | null;
  warnings: string[];
};

/**
 * Primária única: seletor do compositor > modelo do bot >
 * preferência da conta > config global. Anexo visual força a rota
 * de visão quando configurada (comportamento histórico do texto,
 * agora igual em todos os caminhos). Candidato sem rota/chave ou
 * fora do plano cai para o próximo com aviso nomeado — nunca quebra
 * a conversa nem diverge por tela.
 */
export function resolvePrimaryModelConfig(opts: {
  candidates?: PrimaryModelCandidate[];
  hasImageOrBinary?: boolean;
}): PrimaryModelResolution {
  const warnings: string[] = [];
  if (opts.hasImageOrBinary) {
    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    if (geminiKey) {
      return {
        config: {
          provider: "gemini",
          apiKey: geminiKey,
          model: "gemini-3.1-flash-lite",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        },
        source: "vision",
        modelId: null,
        warnings,
      };
    }
    warnings.push("anexo visual sem GEMINI_API_KEY: segue na primária resolvida");
  }
  for (const candidate of opts.candidates ?? []) {
    const modelId = candidate.modelId?.trim();
    if (!modelId) continue;
    if (!candidate.allowed) {
      warnings.push(`${candidate.source}:${modelId} fora do plano`);
      continue;
    }
    const resolved = resolveCloudModelConfig(modelId);
    if (resolved.ok) {
      return { config: resolved.config, source: candidate.source, modelId, warnings };
    }
    warnings.push(`${candidate.source}:${modelId} sem rota/chave (${resolved.error})`);
  }
  const global = getModelConfig();
  return {
    config: global,
    source: global ? "global" : null,
    modelId: null,
    warnings,
  };
}

function routeLabel(config: ModelConfig): string {
  return `${config.provider}:${config.model}@${config.baseUrl}`;
}

function errorLabel(err: unknown): string {
  const status = (err as { httpStatus?: unknown; http_status?: unknown } | null)?.httpStatus ??
    (err as { http_status?: unknown } | null)?.http_status;
  const code = (err as { code?: unknown } | null)?.code;
  const message = err instanceof Error ? err.message : String(err ?? "");
  return [typeof status === "number" ? `HTTP ${status}` : null, typeof code === "string" ? code : null, message]
    .filter(Boolean)
    .join(" ")
    .slice(0, 300);
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  const name = err instanceof Error ? err.name : "";
  const code = (err as { code?: unknown } | null)?.code;
  return name === "AbortError" && code !== "MODEL_TIMEOUT";
}

export type ModelCallOutcome = {
  result: ModelStepResult;
  usedFallback: boolean;
  config: ModelConfig;
};

/**
 * Chamada não-stream com contingência: primária e até 3 candidatos
 * de `pickFallbackConfigs`, cada um com o payload ajustado ao
 * orçamento DAQUELA rota (client.ts). Falha de chave/saldo
 * (401/402/403) pula irmão de mesma base+chave. Abort do usuário
 * relança; recusa de conteúdo não troca de modelo.
 */
export async function callModelWithContingency(opts: {
  primary: ModelConfig;
  messages: ModelMessage[];
  options?: CompletionOptions;
  /** false = interruptor de contingência desligado pelo usuário. */
  autoFallback?: boolean;
  /** Rótulo do caminho para o log nomeado (chat, sala, missao, live...). */
  pathLabel: string;
  /** Conteúdo vazio = falha de rota (troca de candidato), não sucesso. */
  requireContent?: boolean;
  /** Candidatos explícitos (ex.: Live grátis só aceita irmão Groq). */
  fallbackConfigs?: ModelConfig[];
}): Promise<ModelCallOutcome> {
  const candidates =
    opts.autoFallback === false
      ? []
      : (opts.fallbackConfigs ?? pickFallbackConfigs(opts.primary)).slice(0, 3);
  const condemned = new Set<string>();
  let lastError: unknown;
  const attempts: Array<{ config: ModelConfig; isPrimary: boolean }> = [
    { config: opts.primary, isPrimary: true },
    ...candidates.map((config) => ({ config, isPrimary: false })),
  ];
  for (const attempt of attempts) {
    const key = `${attempt.config.baseUrl}\0${attempt.config.apiKey}`;
    if (!attempt.isPrimary && condemned.has(key)) continue;
    try {
      const result = await chatCompletion(attempt.config, opts.messages, opts.options);
      if (opts.requireContent && !result.content.trim()) {
        const empty = new Error(
          `modelo ${attempt.config.model} devolveu conteúdo vazio`
        ) as Error & { code?: string };
        empty.code = "MODEL_EMPTY_LENGTH";
        throw empty;
      }
      if (!attempt.isPrimary) {
        console.warn(
          `[model-path:${opts.pathLabel}] contingência respondeu: ${routeLabel(attempt.config)}`
        );
      }
      // Identidade honesta: o resultado carrega quem respondeu de fato
      // e, havendo troca, qual era a primária — nenhum chamador precisa
      // (nem pode) registrar a primária como se ela tivesse respondido.
      return {
        result: {
          ...result,
          provider: attempt.config.provider,
          model: attempt.config.model,
          usedFallback: !attempt.isPrimary,
          primaryProvider: opts.primary.provider,
          primaryModel: opts.primary.model,
        },
        usedFallback: !attempt.isPrimary,
        config: attempt.config,
      };
    } catch (err) {
      if (isAbortError(err, opts.options?.signal)) throw err;
      lastError = err;
      const status = (err as { httpStatus?: unknown; http_status?: unknown } | null)?.httpStatus ??
        (err as { http_status?: unknown } | null)?.http_status;
      if (status === 401 || status === 402 || status === 403) condemned.add(key);
      console.warn(
        `[model-path:${opts.pathLabel}] rota falhou: ${routeLabel(attempt.config)} — ${errorLabel(err)}`
      );
      if (!shouldAttemptModelFallback(err)) break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("MODEL_CALL_FAILED");
}

/**
 * Stream com contingência: só troca de rota se a falha acontece
 * ANTES do primeiro delta (depois de emitir texto, trocar duplicaria
 * a resposta). Devolve os deltas e a config que respondeu.
 */
export async function* streamModelWithContingency(opts: {
  primary: ModelConfig;
  messages: ModelMessage[];
  options?: CompletionOptions;
  autoFallback?: boolean;
  pathLabel: string;
  fallbackConfigs?: ModelConfig[];
}): AsyncGenerator<
  string,
  { config: ModelConfig; usedFallback: boolean; primaryConfig: ModelConfig },
  void
> {
  const candidates =
    opts.autoFallback === false
      ? []
      : (opts.fallbackConfigs ?? pickFallbackConfigs(opts.primary)).slice(0, 3);
  const attempts: Array<{ config: ModelConfig; isPrimary: boolean }> = [
    { config: opts.primary, isPrimary: true },
    ...candidates.map((config) => ({ config, isPrimary: false })),
  ];
  let lastError: unknown;
  for (const attempt of attempts) {
    let emitted = false;
    try {
      const generator = streamChatCompletion(attempt.config, opts.messages, opts.options);
      for (;;) {
        const step = await generator.next();
        if (step.done) {
          return {
            config: attempt.config,
            usedFallback: !attempt.isPrimary,
            primaryConfig: opts.primary,
          };
        }
        emitted = true;
        yield step.value;
      }
    } catch (err) {
      if (emitted || isAbortError(err, opts.options?.signal)) throw err;
      lastError = err;
      console.warn(
        `[model-path:${opts.pathLabel}] rota falhou: ${routeLabel(attempt.config)} — ${errorLabel(err)}`
      );
      if (!shouldAttemptModelFallback(err)) break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("MODEL_CALL_FAILED");
}
