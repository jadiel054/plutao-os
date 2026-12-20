/**
 * Timeline humana da Execução (Sala do Bot, PR3).
 * JSON cru de ferramenta nunca vai para a tela: ACTION_OK,
 * WAITING_HUMAN_LOGIN e erros viram frases em PT-BR com a evidência real.
 */
import { shortUrlForDisplay } from "@/lib/chat/shortUrl";
import { humanizeActivityText, humanizeStateLabel } from "@/lib/chat/humanizeActivity";
import { deriveComputerPresence, gatePlatformLabel } from "@/lib/computer/sessionPhase";

export type TimelineItem = { when: string | null; label: string; detail: string };

export function humanizeExecutionText(content: string): string {
  const trimmed = content.trim();
  if (!trimmed.startsWith("{")) {
    return humanizeActivityText(trimmed);
  }
  try {
    const p = JSON.parse(trimmed) as Record<string, unknown>;
    const status = typeof p.status === "string" ? p.status : "";
    // Host + caminho curto: URL crua longa (query/token) não vai à tela.
    const url = typeof p.pageUrl === "string" ? shortUrlForDisplay(p.pageUrl) : null;
    const title = typeof p.pageTitle === "string" ? p.pageTitle : null;
    const detail = typeof p.detail === "string" ? p.detail : null;
    if (status === "ACTION_OK") {
      const where = title && url ? `“${title}” (${url})` : (title ?? url);
      return where ? `Abriu ${where} e leu a tela.` : "Executou a ação no computador.";
    }
    if (status === "WAITING_HUMAN_LOGIN") {
      const platform = gatePlatformLabel(url);
      return platform
        ? `Parou numa tela de login da ${platform} e pediu o método pelo card seguro.`
        : `Parou numa tela de login${url ? ` em ${url}` : ""} e pediu o método pelo card seguro.`;
    }
    if (status) return detail ? humanizeActivityText(detail) : "Registrou o resultado da ação.";
  } catch { /* texto comum */ }
  return "Registrou uma ação.";
}

const MISSION_LABELS: Record<string, string> = {
  CREATED: "Missão criada", RUNNING: "Missão em andamento", COMPLETED: "Missão concluída",
  FAILED: "Missão falhou", WAITING_APPROVAL: "Missão aguardando sua análise",
  PENDING: "Missão aguardando", CANCELLED: "Missão cancelada",
};

export function buildExecutionTimeline(input: {
  missions?: Array<{ objective: string; status: string; currentState?: string | null; evidenceCount?: number; errorCount?: number; updatedAt?: string | null }>;
  graphTasks?: Array<{ title: string; status: string; startedAt?: string | null; completedAt?: string | null }>;
  computerStatus?: string | null;
  messages?: Array<{ role: string; content: string; createdAt?: string | null }>;
  /** Eventos reais do computador (cauda): checkpoint/estado/intervenção. */
  events?: Array<{ source: string; type: string; payload: Record<string, unknown>; createdAt?: string | null }>;
  /** Tarefa anterior substituída por pedido novo (Fatia D: rótulo visível). */
  superseded?: { objective: string; finishedAt?: string | null } | null;
  /**
   * Presença do run/gate vigente — a Execução projeta a MESMA verdade
   * da sala/Escritório: esperando login vence "desligado", fantasma
   * pós-cancelamento não é "trabalhando".
   */
  /** false = gate ainda não lido: não afirmar desligado/sem tarefa. */
  presenceKnown?: boolean;
  presence?: {
    runStatus?: string | null;
    waitingLogin?: boolean;
    gateKind?: string | null;
    gatePlatform?: string | null;
    objective?: string | null;
    since?: string | null;
    lastGateClosed?: { outcome: string; at: string } | null;
  } | null;
}): TimelineItem[] {
  const items: TimelineItem[] = [];
  if (input.superseded?.objective) {
    items.push({
      when: input.superseded.finishedAt ?? null,
      label: "Tarefa substituída",
      detail: `A tarefa anterior (“${humanizeActivityText(input.superseded.objective).slice(0, 120)}”) foi substituída por este pedido novo.`,
    });
  }
  for (const m of input.missions ?? []) {
    const evidence = m.evidenceCount ? ` · ${m.evidenceCount} evidência(s)` : "";
    const errors = m.errorCount ? ` · ${m.errorCount} erro(s) registrado(s)` : "";
    items.push({ when: m.updatedAt ?? null, label: MISSION_LABELS[m.status] ?? "Missão", detail: `${humanizeActivityText(m.objective)}${evidence}${errors}` });
  }
  for (const t of input.graphTasks ?? []) {
    items.push({ when: t.completedAt ?? t.startedAt ?? null, label: "Etapa", detail: `${t.title} — ${t.status === "COMPLETED" ? "concluída" : t.status === "RUNNING" ? "em andamento" : "aguardando"}` });
  }
  const presence = input.presence
    ? deriveComputerPresence({
        status: input.computerStatus,
        loaded: input.presenceKnown,
        gatePending: Boolean(input.presence.waitingLogin),
        runStatus: input.presence.runStatus,
        waitingLogin: input.presence.waitingLogin,
        gateKind: input.presence.gateKind,
        gatePlatform: input.presence.gatePlatform,
        lastGateClosed: input.presence.lastGateClosed,
      })
    : null;
  if (presence && (presence.waitingLogin || presence.executing || presence.cancelledWait)) {
    const objective = input.presence?.objective
      ? humanizeActivityText(input.presence.objective).slice(0, 120)
      : null;
    items.push({
      when: input.presence?.since ?? null,
      label: presence.label.charAt(0).toUpperCase() + presence.label.slice(1),
      detail: presence.waitingLogin
        ? `A tarefa${objective ? ` (“${objective}”)` : ""} parou no login — conclua ou cancele no card da conversa; depois o bot retoma sozinho.`
        : presence.cancelledWait
          ? "A espera foi encerrada sem concluir e nenhum passo novo rodou — pronto para trabalhar num novo pedido."
          : objective
            ? `Tarefa em andamento: ${objective}. Veja a tela ao vivo na aba Computador.`
            : "Veja a tela ao vivo na aba Computador.",
    });
  } else if (input.presenceKnown === false) {
    items.push({
      when: null,
      label: "Verificando o estado…",
      detail: "Lendo o computador e a tarefa atual do bot.",
    });
  } else if (input.computerStatus) {
    // "creating" é ligando, nunca "desligado" (falso na bateria).
    // Fatia D: erro/expirado nomeados — nunca "desligado" falso.
    const label =
      input.computerStatus === "ready"
        ? "Computador ligado"
        : input.computerStatus === "reconnecting"
          ? "Computador reconectando"
          : input.computerStatus === "creating"
            ? "Computador ligando"
            : input.computerStatus === "error"
              ? "Computador com falha — pode ligar de novo"
              : input.computerStatus === "expired"
                ? "Sessão do computador encerrada pelo tempo limite"
                : "Computador desligado";
    items.push({ when: null, label, detail: "Veja a tela ao vivo na aba Computador." });
  }
  // Passos reais do loop a partir dos eventos persistidos: ações
  // concluídas do checkpoint mais recente + estado atual nomeado.
  const computerEvents = (input.events ?? []).filter(
    (e) => e.source === "computer" && e.type === "state_update" && e.payload?.computer === true
  );
  const lastComputer = computerEvents[computerEvents.length - 1];
  if (lastComputer) {
    const state = typeof lastComputer.payload.state === "string" ? lastComputer.payload.state : null;
    const checkpoint = (lastComputer.payload.checkpoint ?? null) as
      | { objective?: unknown; currentStep?: unknown; completedActions?: unknown }
      | null;
    const actions = Array.isArray(checkpoint?.completedActions)
      ? checkpoint.completedActions.filter((a): a is string => typeof a === "string")
      : [];
    for (const action of actions.slice(-8)) {
      items.push({ when: lastComputer.createdAt ?? null, label: "Passo do bot", detail: humanizeExecutionText(action).slice(0, 240) });
    }
    if (state === "waiting_human" && !presence?.waitingLogin) {
      items.push({
        when: lastComputer.createdAt ?? null,
        label: "Esperando você",
        detail: "Parou esperando sua parte (login/verificação) — card na conversa; depois retoma sozinho.",
      });
    } else if (state === "working" && typeof checkpoint?.currentStep === "string" && checkpoint.currentStep) {
      items.push({ when: lastComputer.createdAt ?? null, label: "Agora", detail: humanizeActivityText(checkpoint.currentStep).slice(0, 240) });
    } else if (state && state !== "idle") {
      items.push({
        when: lastComputer.createdAt ?? null,
        label: humanizeStateLabel(state),
        detail: "Estado atual do computador do bot.",
      });
    }
  }
  for (const msg of input.messages ?? []) {
    if (msg.role !== "assistant") continue;
    const detail = humanizeExecutionText(msg.content);
    if (detail) items.push({ when: msg.createdAt ?? null, label: "Ação do bot", detail: detail.slice(0, 240) });
  }
  const seen = new Set<string>();
  const deduped = items.filter((item) => {
    const key = `${item.label}:${item.detail.trim().toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return deduped.sort((a, b) => new Date(b.when ?? 0).getTime() - new Date(a.when ?? 0).getTime()).slice(0, 40);
}
