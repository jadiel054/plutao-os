/**
 * Erros tipados da fila durável (runtime_jobs) e das rotas que a expõem.
 *
 * Regra: nenhuma rota da fila pode responder HTML. Toda falha — sessão, banco,
 * schema, módulo do worker — vira JSON com `code`, `message`, `retryable` e
 * `reference`. O `reference` é curto, aleatório e correlaciona o que o usuário
 * vê com a linha de log no servidor (o erro completo nunca sai do servidor).
 *
 * A classificação por SQLSTATE existe porque as migrations da fila (0024 e
 * 0035) são aplicadas manualmente no banco de produção e o bootstrap de DDL em
 * runtime é desligado em produção (`VERCEL_ENV === "production"`). Sem isso,
 * "coluna não existe" chega ao Cockpit como uma falha genérica.
 */

import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { sanitizeError } from "@/lib/security/sanitize";

export const RUNTIME_QUEUE_ERROR_CODES = [
  "UNAUTHORIZED",
  "INVALID_BODY",
  "QUEUE_UNAVAILABLE",
  "QUEUE_SCHEMA_MISMATCH",
  "PROCESSING_UNAVAILABLE",
  "PROCESS_FAILED",
  "MISSION_NOT_FOUND",
  "MISSION_ALREADY_TERMINAL",
  "MISSION_NOT_STARTED",
  "MISSION_ALREADY_ACTIVE",
  "MISSION_NOT_RECOVERABLE",
  "MISSION_RECOVERY_FAILED",
  "UNEXPECTED",
] as const;

export type RuntimeQueueErrorCode = (typeof RUNTIME_QUEUE_ERROR_CODES)[number];

export type RuntimeQueueErrorBody = {
  ok: false;
  code: RuntimeQueueErrorCode;
  message: string;
  retryable: boolean;
  reference: string;
  scope?: string;
};

type ErrorSpec = { status: number; message: string; retryable: boolean };

const SPECS: Record<RuntimeQueueErrorCode, ErrorSpec> = {
  UNAUTHORIZED: {
    status: 401,
    message: "Sessão expirada. Entre novamente para ler a fila do worker.",
    retryable: false,
  },
  INVALID_BODY: {
    status: 400,
    message: "Corpo da requisição inválido: maxJobs deve ser um inteiro entre 1 e 8.",
    retryable: false,
  },
  QUEUE_UNAVAILABLE: {
    status: 503,
    message: "A fila do worker não respondeu. Nova tentativa em alguns segundos.",
    retryable: true,
  },
  QUEUE_SCHEMA_MISMATCH: {
    status: 503,
    message:
      "O banco não tem o schema esperado pela fila (migration pendente). Nenhum job foi alterado.",
    retryable: false,
  },
  PROCESSING_UNAVAILABLE: {
    status: 503,
    message: "O executor de jobs não pôde ser carregado nesta instância. Tente novamente.",
    retryable: true,
  },
  PROCESS_FAILED: {
    status: 500,
    message: "O processamento da fila falhou antes de concluir. Nenhum job é dado como concluído sem evidência.",
    retryable: true,
  },
  MISSION_NOT_FOUND: {
    status: 404,
    message: "Missão não encontrada ou sem acesso.",
    retryable: false,
  },
  MISSION_ALREADY_TERMINAL: {
    status: 409,
    message: "Missão já finalizada: não há execução a retomar.",
    retryable: false,
  },
  MISSION_NOT_STARTED: {
    status: 409,
    message: "Missão ainda não iniciada. Use “Executar / retomar” para enfileirá-la.",
    retryable: false,
  },
  MISSION_ALREADY_ACTIVE: {
    status: 409,
    message: "Já existe um job ativo para esta missão. Aguarde o worker concluir.",
    retryable: true,
  },
  MISSION_NOT_RECOVERABLE: {
    status: 409,
    message: "A inconsistência desta missão não pode ser resolvida pelo reenfileiramento automático.",
    retryable: false,
  },
  MISSION_RECOVERY_FAILED: {
    status: 503,
    message:
      "Não foi possível reenfileirar a missão agora. O estado atual foi preservado e pode ser tentado de novo.",
    retryable: true,
  },
  UNEXPECTED: {
    status: 500,
    message: "Falha inesperada na fila do worker. Nenhum job é marcado como concluído por isso.",
    retryable: true,
  },
};

/** Marcador gravado em `runtime_jobs.last_error` quando a recuperação devolve o job à fila. */
export const RECOVERED_EXPIRED_LEASE_ERROR = "RECOVERED_EXPIRED_LEASE";

/**
 * Marcador gravado em `runtime_jobs.last_error` quando o publish do wake do
 * worker (`publishRuntimeWorkerWake`) falha no enqueue. O wake falho deixava
 * de ser um `console.warn` invisível e passa a aparecer no detalhe da missão
 * (o claim limpa `lastError`, então o marcador some quando o worker enfim
 * reivindica o job). Nunca carrega detalhe do provedor — só o código.
 */
export const WAKE_PUBLISH_FAILED = "WAKE_PUBLISH_FAILED";

export function newRuntimeErrorReference(prefix: "q" | "p" | "r" = "q"): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
}

type PgLikeError = { code?: unknown; message?: unknown; cause?: unknown };

/** Percorre a cadeia de `cause` procurando um SQLSTATE do Postgres/Neon. */
export function extractSqlState(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current === "object") {
      const candidate = (current as PgLikeError).code;
      if (typeof candidate === "string" && /^[0-9A-Z]{5}$/.test(candidate)) return candidate;
      current = (current as PgLikeError).cause;
      continue;
    }
    break;
  }
  return null;
}

const SQL_STATE_MAP: Record<string, { code: RuntimeQueueErrorCode; retryable: boolean; hint: string }> = {
  // undefined_table / undefined_column / undefined_object: migrations 0024/0035 não aplicadas.
  "42P01": { code: "QUEUE_SCHEMA_MISMATCH", retryable: false, hint: "tabela runtime_jobs ausente (migration 0024)" },
  "42703": { code: "QUEUE_SCHEMA_MISMATCH", retryable: false, hint: "coluna esperada pela fila ausente" },
  "42704": { code: "QUEUE_SCHEMA_MISMATCH", retryable: false, hint: "objeto de schema ausente" },
  // not_null_violation: migration 0035 (mission_id/execution_id nullable) não aplicada.
  "23502": { code: "QUEUE_SCHEMA_MISMATCH", retryable: false, hint: "mission_id/execution_id ainda NOT NULL (migration 0035)" },
  "23505": { code: "QUEUE_SCHEMA_MISMATCH", retryable: false, hint: "índice único da fila violado" },
  // Falhas transitórias de conexão/limite do pool.
  "08000": { code: "QUEUE_UNAVAILABLE", retryable: true, hint: "conexão encerrada" },
  "08003": { code: "QUEUE_UNAVAILABLE", retryable: true, hint: "conexão inexistente" },
  "08006": { code: "QUEUE_UNAVAILABLE", retryable: true, hint: "falha de conexão" },
  "53300": { code: "QUEUE_UNAVAILABLE", retryable: true, hint: "limite de conexões" },
  "57014": { code: "QUEUE_UNAVAILABLE", retryable: true, hint: "consulta cancelada/timeout" },
  "57P01": { code: "QUEUE_UNAVAILABLE", retryable: true, hint: "servidor encerrando conexão" },
  "40001": { code: "QUEUE_UNAVAILABLE", retryable: true, hint: "serialização/concorrência" },
  "40P01": { code: "QUEUE_UNAVAILABLE", retryable: true, hint: "deadlock" },
};

export type ClassifiedRuntimeError = {
  code: RuntimeQueueErrorCode;
  status: number;
  retryable: boolean;
  message: string;
  sqlState: string | null;
};

/**
 * Converte qualquer exceção em um erro tipado da fila.
 * A mensagem devolvida é sempre a de SPECS (nunca a mensagem crua do banco).
 */
export function classifyRuntimeQueueError(error: unknown): ClassifiedRuntimeError {
  const sqlState = extractSqlState(error);
  if (sqlState && SQL_STATE_MAP[sqlState]) {
    const mapped = SQL_STATE_MAP[sqlState];
    const spec = SPECS[mapped.code];
    return {
      code: mapped.code,
      status: spec.status,
      retryable: mapped.retryable,
      message: `${spec.message} (${mapped.hint})`,
      sqlState,
    };
  }
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "");
  if (/DATABASE_URL is not set/i.test(text)) {
    return {
      code: "QUEUE_UNAVAILABLE",
      status: SPECS.QUEUE_UNAVAILABLE.status,
      retryable: false,
      message: "A fila do worker não está configurada neste ambiente (banco ausente).",
      sqlState,
    };
  }
  if (/Cannot find module|ERR_MODULE_NOT_FOUND|is not a function|Cannot read propert/i.test(text)) {
    return {
      code: "PROCESSING_UNAVAILABLE",
      status: SPECS.PROCESSING_UNAVAILABLE.status,
      retryable: true,
      message: SPECS.PROCESSING_UNAVAILABLE.message,
      sqlState,
    };
  }
  return {
    code: "QUEUE_UNAVAILABLE",
    status: SPECS.QUEUE_UNAVAILABLE.status,
    retryable: true,
    message: SPECS.QUEUE_UNAVAILABLE.message,
    sqlState,
  };
}

/**
 * Serializa JSON sem nunca lançar. Se `NextResponse.json` falhar (payload não
 * serializável, resposta já consumida), cai para um `Response` cru — a resposta
 * continua sendo JSON, nunca HTML.
 */
export function safeJsonResponse(body: unknown, status: number): NextResponse {
  try {
    return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
  } catch {
    const minimal = JSON.stringify({
      ok: false,
      code: "UNEXPECTED",
      message: SPECS.UNEXPECTED.message,
      retryable: true,
      reference: "q_serialization",
    });
    return new Response(minimal, {
      status: status >= 400 ? status : 500,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    }) as unknown as NextResponse;
  }
}

export function runtimeQueueErrorResponse(opts: {
  code: RuntimeQueueErrorCode;
  reference: string;
  status?: number;
  retryable?: boolean;
  message?: string;
  scope?: string;
  extra?: Record<string, unknown>;
}): NextResponse {
  const spec = SPECS[opts.code] ?? SPECS.UNEXPECTED;
  const body: RuntimeQueueErrorBody & Record<string, unknown> = {
    ok: false,
    code: opts.code,
    message: opts.message ?? spec.message,
    retryable: opts.retryable ?? spec.retryable,
    reference: opts.reference,
    ...(opts.scope ? { scope: opts.scope } : {}),
    ...(opts.extra ?? {}),
  };
  return safeJsonResponse(body, opts.status ?? spec.status);
}

/**
 * Log server-side com a referência visível ao usuário. A mensagem passa pelo
 * sanitizador central (H3) antes de ir para o log.
 */
export function logRuntimeQueueError(scope: string, reference: string, error: unknown, code: string) {
  const safe = sanitizeError(error, "RUNTIME_QUEUE_ERROR");
  console.error(`[${scope}] ${code} ref=${reference}: ${safe}`);
}

/** Resposta padrão para qualquer exceção capturada em rota da fila. */
export function queueErrorFromException(opts: {
  scope: string;
  reference: string;
  error: unknown;
  fallbackCode?: RuntimeQueueErrorCode;
  isAuthError?: boolean;
}): NextResponse {
  if (opts.isAuthError) {
    return runtimeQueueErrorResponse({
      code: "UNAUTHORIZED",
      reference: opts.reference,
      scope: opts.scope,
    });
  }
  const classified = classifyRuntimeQueueError(opts.error);
  const code = classified.sqlState ? classified.code : opts.fallbackCode ?? classified.code;
  logRuntimeQueueError(opts.scope, opts.reference, opts.error, code);
  return runtimeQueueErrorResponse({
    code,
    reference: opts.reference,
    status: classified.sqlState ? classified.status : SPECS[code].status,
    retryable: classified.sqlState ? classified.retryable : SPECS[code].retryable,
    message: classified.sqlState ? classified.message : undefined,
    scope: opts.scope,
  });
}
