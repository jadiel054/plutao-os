/**
 * CARD SEGURO DE CREDENCIAL (F5 do teste de fogo) — lógica pura.
 *
 * Fluxo do Jadiel (2026-12-17): o agente/bot para na tela de login,
 * diz, pergunta o método (email/senha ou email/código) e mostra o
 * card na conversa atual — igual no chat principal e no chat do bot.
 * O valor preenchido vai direto para a rota do cofre; nunca vira
 * mensagem, nunca passa pelo modelo. Aqui só derivação/validação.
 */
import { normalizeSiteOrigin } from "@/lib/bots/botVaultView";
import {
  readInterventionStateFromEvents,
  type InterventionEventLike,
} from "./computerFlowView";

export type CredentialLoginMethod = "email_password" | "email_code";

export type CredentialCardState = {
  /** Card deve aparecer: esperando humano numa página identificável. */
  visible: boolean;
  /** Origem normalizada do site do login (identificação no cofre). */
  origin: string | null;
  /** Host legível para a tela (ex.: mercadolivre.com.br). */
  host: string | null;
  reason: string | null;
  objective: string | null;
};

/** Deriva o card do checkpoint durável (mesma fonte da intervenção). Pura. */
export function credentialCardStateFromEvents(
  events: InterventionEventLike[] | null | undefined
): CredentialCardState {
  const view = readInterventionStateFromEvents(events);
  const origin = view.waiting ? normalizeSiteOrigin(view.checkpoint?.pageUrl) : null;
  return {
    visible: Boolean(view.waiting && origin),
    origin,
    host: origin ? new URL(origin).hostname.replace(/^www\./, "") : null,
    reason: view.reason,
    objective: view.checkpoint?.objective || null,
  };
}

export type CredentialCardForm = {
  method: CredentialLoginMethod;
  username: string;
  password: string;
};

export type CredentialCardPayloadResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; message: string };

/**
 * Monta o corpo da rota do cofre a partir do formulário do card.
 * Email/código não guarda código nenhum (é de uso único): guarda só
 * o email identificado e o método, para o agente saber como entrar
 * na próxima vez. Pura.
 */
export function buildCredentialCardPayload(
  origin: string | null,
  form: CredentialCardForm
): CredentialCardPayloadResult {
  if (!origin) return { ok: false, message: "Não identifiquei o site do login." };
  const username = form.username.trim();
  if (!username) {
    return {
      ok: false,
      message:
        form.method === "email_code"
          ? "Informe o email que recebe o código."
          : "Informe o email/usuário do login.",
    };
  }
  if (form.method === "email_password" && !form.password) {
    return { ok: false, message: "Informe a senha — ela não volta a aparecer depois de salva." };
  }
  return {
    ok: true,
    body: {
      purpose: "site_login",
      site: origin,
      username,
      secret: form.method === "email_password" ? form.password : "",
      method: form.method,
    },
  };
}
