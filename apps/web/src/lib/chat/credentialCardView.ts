/**
 * CARD SEGURO DE CREDENCIAL (F5 do teste de fogo) — lógica pura.
 *
 * Fluxo do Jadiel (2026-12-17): o agente/bot para na tela de login,
 * diz, pergunta o método (email/senha ou email/código) e mostra o
 * card na conversa atual — igual no chat principal e no chat do bot.
 * O valor preenchido vai direto para a rota do cofre; nunca vira
 * mensagem, nunca passa pelo modelo. Aqui só derivação/validação.
 *
 * Fatia B (2026-12-20): o card é renderização do gate pendente
 * (`GET /api/computer/[conversationId]/gate`), consultado por
 * identidade — nunca mais inferido da janela de eventos da conversa
 * (causa raiz das regressões das baterias 1–4: bastavam 30 eventos
 * novos para o card sumir com a espera ainda ativa).
 */
import { normalizeSiteOrigin } from "@/lib/bots/botVaultView";
import { gatePlatformLabel } from "@/lib/computer/sessionPhase";
import { isAutomatedLoginForbiddenHost } from "@/lib/computer/loginDetect";
import {
  readInterventionStateFromEvents,
  type InterventionEventLike,
} from "./computerFlowView";

export type CredentialLoginMethod = "email_password" | "email_code";

/** Kinds de gate que o backend pode abrir (Fatia A/B). */
export type PendingGateKind =
  | "login_password"
  | "login_code"
  | "manual_login"
  | "approval"
  | "challenge";

/**
 * Contrato fechado de `GET /api/computer/[conversationId]/gate?botId=`.
 * `gate` não-nulo = gate pendente do run vigente (um por run);
 * `run` traz o objetivo da missão que está esperando.
 */
export type PendingGateDto = {
  gate: {
    id: string;
    kind: PendingGateKind | (string & {});
    platform: string | null;
    origin: string | null;
    accountLabel: string | null;
    expiresAt: string | null;
    createdAt: string | null;
    reason: string | null;
  } | null;
  run: {
    id: string;
    status: string;
    objective: string | null;
    botId: string | null;
    conversationId: string;
    updatedAt?: string | null;
  } | null;
  /** Fatia D: tarefa anterior substituída por este run (rótulo visível). */
  superseded?: { objective: string; finishedAt: string | null } | null;
  /** Fatia D: último fechamento de gate (resolved/cancelled/expired). */
  lastGateClosed?: { outcome: string; at: string } | null;
  /** Origem da resolução: conversa da tela ou fallback por bot. */
  source?: "conversation" | "bot" | null;
  /** Houve passo real após o fechamento do gate (null = desconhecido). */
  hasStepAfterGateClose?: boolean | null;
};

export type CredentialCardState = {
  /** Card deve aparecer: gate pendente numa origem identificável. */
  visible: boolean;
  /** Origem normalizada do site do login (identificação no cofre). */
  origin: string | null;
  /** Host legível para a tela (ex.: mercadolivre.com.br). */
  host: string | null;
  reason: string | null;
  objective: string | null;
  /** Identidade do gate pendente (cancelar/resolver por id, nunca "o último"). */
  gateId: string | null;
  kind: string | null;
  expiresAt: string | null;
  platform: string | null;
  accountLabel: string | null;
  /** kind=manual_login: login direto no navegador, sem método nem cofre. */
  manualOnly: boolean;
  /** Método que o gate já sabe (login_code/login_password), pré-selecionado. */
  preselectedMethod: CredentialLoginMethod | null;
  /** Bot dono do run (cofre padrão quando a conversa não tem bot). */
  runBotId: string | null;
  /** Gate fechou e o run segue executando: retomada em curso, sem gap. */
  resuming: boolean;
  /** Objetivo da tarefa substituída por este pedido (supersede visível). */
  supersededObjective: string | null;
};

const EMPTY_STATE: CredentialCardState = {
  visible: false,
  origin: null,
  host: null,
  reason: null,
  objective: null,
  gateId: null,
  kind: null,
  expiresAt: null,
  platform: null,
  accountLabel: null,
  manualOnly: false,
  preselectedMethod: null,
  runBotId: null,
  resuming: false,
  supersededObjective: null,
};

/**
 * Deriva o card do gate pendente (fonte única da Fatia B). Pura.
 * Visível com gate pendente E origem identificável — ou gate manual
 * com plataforma identificável (manual não guarda, não precisa de
 * origin/cofre); o objetivo é sempre o do run vigente que acompanha
 * o gate — nunca herdado de checkpoint/evento de outra missão.
 */
/** Janela da retomada real: gate resolvido há pouco + run executando. */
export const RESUMING_WINDOW_MS = 180_000;

export function credentialCardStateFromGate(
  dto: PendingGateDto | null | undefined,
  now: number = Date.now()
): CredentialCardState {
  const gate = dto?.gate ?? null;
  const supersededObjective = dto?.superseded?.objective || null;
  if (!gate) {
    const status = dto?.run?.status ?? null;
    // Fatia D: "Retomando a tarefa" só quando um gate foi RESOLVIDO
    // há pouco e o run segue executando. Cancelar/expirar nunca é
    // retomada (fantasma pós-cancelamento/reload da bateria C), e
    // run ativo sem gate nenhum também não é.
    const closed = dto?.lastGateClosed ?? null;
    const closedAt = closed ? Date.parse(closed.at) : NaN;
    const resuming = Boolean(
      closed?.outcome === "resolved" &&
        Number.isFinite(closedAt) &&
        now - closedAt >= 0 &&
        now - closedAt <= RESUMING_WINDOW_MS &&
        status &&
        ["running", "takeover"].includes(status)
    );
    return {
      ...EMPTY_STATE,
      runBotId: dto?.run?.botId ?? null,
      objective: dto?.run?.objective || null,
      resuming,
      supersededObjective,
    };
  }
  const origin = normalizeSiteOrigin(gate.origin);
  // Defesa #338: plataforma que proíbe automatizar a sessão logada
  // (Mercado Livre) é manual mesmo se o gate vier com kind errado ou
  // sem origin — nunca oferece método/cofre para ela.
  const platformOrigin = normalizeSiteOrigin(gate.platform);
  const forbiddenPlatform = Boolean(
    (origin && isAutomatedLoginForbiddenHost(origin)) ||
      (platformOrigin && isAutomatedLoginForbiddenHost(platformOrigin))
  );
  const manualOnly = gate.kind === "manual_login" || forbiddenPlatform;
  // Manual não guarda nada: sem origin, a plataforma identificável
  // basta para o card aparecer nomeado (bateria #349: gate manual do
  // ML sem origin sumia e a espera ficava sem card). Origin NÃO é
  // sintetizada a partir da plataforma — sem origin, sem cofre.
  // Card de credencial (não-manual) segue exigindo origin.
  const platformLabel = gatePlatformLabel(gate.platform);
  return {
    visible: Boolean(origin) || (manualOnly && Boolean(platformLabel)),
    origin,
    host: origin
      ? new URL(origin).hostname.replace(/^www\./, "")
      : manualOnly && platformOrigin
        ? new URL(platformOrigin).hostname.replace(/^www\./, "")
        : manualOnly
          ? platformLabel
          : null,
    reason: gate.reason ?? null,
    objective: dto?.run?.objective || null,
    gateId: gate.id,
    kind: gate.kind,
    expiresAt: gate.expiresAt ?? null,
    platform: gate.platform ?? null,
    accountLabel: gate.accountLabel ?? null,
    manualOnly,
    runBotId: dto?.run?.botId ?? null,
    resuming: false,
    supersededObjective,
    preselectedMethod: manualOnly
      ? null
      : gate.kind === "login_code"
        ? "email_code"
        : gate.kind === "login_password"
          ? "email_password"
          : null,
  };
}

/**
 * @deprecated Fatia B: o card não lê mais eventos — quem manda é o
 * gate pendente (`credentialCardStateFromGate`). Mantida só para os
 * testes legados da derivação por checkpoint; nenhum componente de
 * produção deve chamá-la.
 */
export function credentialCardStateFromEvents(
  events: InterventionEventLike[] | null | undefined
): CredentialCardState {
  const view = readInterventionStateFromEvents(events);
  const origin = view.waiting ? normalizeSiteOrigin(view.checkpoint?.pageUrl) : null;
  return {
    ...EMPTY_STATE,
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
