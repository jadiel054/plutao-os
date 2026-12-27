import { createHash, randomUUID } from "node:crypto";
import { scrubValue } from "@/lib/events/scrub";
import { sanitizeText } from "@/lib/security/sanitize";
import { sendTransactionalEmail } from "@/lib/email";

/**
 * Erro visível sem serviço pago (auditoria 2026-12-25, M1/M6):
 * - log estruturado JSON com scrub de segredo e request-id, pesquisável
 *   nos logs da Vercel pelo marcador `[plutao-error]`;
 * - contador por fingerprint na instância (catch engolido deixa rastro);
 * - alerta por e-mail opcional via Resend já existente, só quando
 *   `ERROR_ALERT_EMAIL` está configurado, com teto de 1 por fingerprint
 *   a cada 15 min para não virar spam nem custo.
 * Nunca lança: monitoramento não pode derrubar o caminho que ele observa.
 */

export type ErrorSeverity = "error" | "warn";

export type ReportServerErrorOptions = {
  severity?: ErrorSeverity;
  requestId?: string | null;
  context?: Record<string, unknown>;
  /** Injetável para teste; padrão usa o relógio real. */
  now?: number;
  /** Injetável para teste; padrão envia via Resend existente. */
  sendAlert?: (subject: string, text: string) => Promise<unknown>;
};

const ALERT_WINDOW_MS = 15 * 60_000;

type FingerprintState = { count: number; lastAlertAt: number | null };
const fingerprints = new Map<string, FingerprintState>();

/** Só para teste: limpa contador/janela de alerta da instância. */
export function __resetErrorReporterForTests() {
  fingerprints.clear();
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return sanitizeText(raw).slice(0, 500);
}

export function errorFingerprint(scope: string, error: unknown): string {
  return createHash("sha256")
    .update(`${scope}\n${errorName(error)}\n${errorMessage(error)}`)
    .digest("hex")
    .slice(0, 16);
}

async function defaultSendAlert(subject: string, text: string) {
  const to = process.env.ERROR_ALERT_EMAIL?.trim();
  if (!to) return { delivered: false as const };
  return sendTransactionalEmail({
    to,
    subject,
    text,
    html: `<pre>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>`,
  });
}

export function reportServerError(
  scope: string,
  error: unknown,
  options: ReportServerErrorOptions = {},
): { fingerprint: string; count: number; alerted: boolean } {
  const severity = options.severity ?? "error";
  const now = options.now ?? Date.now();
  const fingerprint = errorFingerprint(scope, error);
  const state = fingerprints.get(fingerprint) ?? { count: 0, lastAlertAt: null };
  state.count += 1;
  fingerprints.set(fingerprint, state);

  const entry = scrubValue({
    scope,
    severity,
    fingerprint,
    count: state.count,
    requestId: options.requestId ?? randomUUID(),
    errorType: errorName(error),
    error: errorMessage(error),
    context: options.context ?? {},
    time: new Date(now).toISOString(),
  });
  const line = `[plutao-error] ${JSON.stringify(entry)}`;
  if (severity === "warn") console.warn(line);
  else console.error(line);

  const alertConfigured = Boolean(process.env.ERROR_ALERT_EMAIL?.trim()) || Boolean(options.sendAlert);
  const withinWindow = state.lastAlertAt !== null && now - state.lastAlertAt < ALERT_WINDOW_MS;
  let alerted = false;
  if (severity === "error" && alertConfigured && !withinWindow) {
    state.lastAlertAt = now;
    alerted = true;
    const send = options.sendAlert ?? defaultSendAlert;
    const text = [
      `Erro em produção no Plutão (${scope})`,
      `Tipo: ${errorName(error)}`,
      `Mensagem: ${errorMessage(error)}`,
      `Ocorrências nesta instância: ${state.count}`,
      `Fingerprint: ${fingerprint}`,
      `Hora: ${new Date(now).toISOString()}`,
      "Detalhe completo nos logs da Vercel: buscar por [plutao-error]",
    ].join("\n");
    // Fire-and-forget: alerta nunca atrasa nem quebra a resposta.
    void Promise.resolve()
      .then(() => send(`[Plutão] Erro em produção: ${scope}`, text))
      .catch(() => undefined);
  }

  return { fingerprint, count: state.count, alerted };
}
