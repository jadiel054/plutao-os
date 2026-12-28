/**
 * Fases 1+4 — GERENCIADOR DE SESSÕES DO COMPUTADOR DO PLUTÃO.
 *
 * ARQUITETURA (correção da auditoria): separação entre
 *   - CONTROL PLANE DURÁVEL: metadados em `computer_sessions` no Neon via
 *     SessionStore — reserva única, autorização, controller (CAS em SQL),
 *     cota mensal, lease e dono do canal. Sobrevive a instâncias Vercel
 *     distintas e é a fonte de verdade entre elas.
 *   - CANAL VIVO (data plane): a conexão CDP/screencast/input é LOCAL à
 *     instância que abriu o navegador (`channel_instance` + lease
 *     heartbeat `channel_expires_at`). Outra instância só assume o canal
 *     quando o lease expira — e, no Browserless Free, isso abre um
 *     navegador NOVO (estado do navegador não preservado; o estado que
 *     sobrevive é o do sandbox da conversa).
 *
 * Responsabilidades neste módulo (nunca no provedor, nunca no frontend):
 *  - Escolha do provedor por ambiente (PLUTAO_COMPUTER_PROVIDER), sem
 *    tocar no Chat ao trocar de provedor.
 *  - UMA sessão simultânea por instalação — gate atômico no store
 *    (índice único parcial via SQL; ver DB_PROPOSTA_COMPUTER_SESSIONS).
 *  - Autorização por usuário + conversa em toda operação.
 *  - Controle agente x humano EXCLUSIVO por CAS durável (UPDATE ... WHERE
 *    controller = ...). NÃO usa last-write-wins de eventos como garantia:
 *    eventos são só o acompanhamento observável no Chat.
 *  - Guarda de ação humana em andamento: devolução é recusada enquanto
 *    houver input executando (human_action_until, TTL auto-libera).
 *  - Cota durável: unidades por sessão no store; bloqueia novas sessões
 *    quando o orçamento gratuito termina; nenhuma cobrança automática.
 *  - Segredos apenas no servidor; info de conexão autorizada não contém
 *    tokens nem endpoints do provedor.
 */
import { randomUUID } from "node:crypto";
import {
  ComputerProviderError,
  type ComputerConnectionInfo,
  type ComputerController,
  type ComputerProvider,
  type ComputerProviderKind,
  type ComputerSession,
  type ComputerSessionSnapshot,
  type ComputerSessionStatus,
} from "./provider";
import {
  CHANNEL_LEASE_MS,
  HUMAN_ACTION_TTL_MS,
  UNIT_MS,
  PersistenceUnavailableError,
  ResilientSessionStore,
  type BotLifecycle,
  type FencedCloseOutcome,
  type SessionRecord,
  type SessionStore,
  type StoreDescribe,
  type UserSessionSummary,
  isLiveRecord,
  monthKeyOf,
} from "./store";
import { createBrowserlessProvider, readBrowserlessConfig } from "./providers/browserless";
import { createSelfHostedProvider, readSelfHostedConfig } from "./providers/self-hosted";
import { createKernelProvider, readKernelConfig, KERNEL_DEFAULT_MAX_SESSION_MS } from "./providers/kernel";
import { providerKindFromEnv } from "./workspace";
import { sanitizeUrlForEvidence } from "./browserEvidence";
import { getDb } from "@/lib/db";

export type ReserveReason =
  | "ok"
  | "PROVIDER_UNCONFIGURED"
  | "SESSION_LIMIT"
  | "QUOTA_EXHAUSTED"
  | "PROVIDER_UNAVAILABLE"
  | "PERSISTENCE_UNAVAILABLE"
  /**
   * 0041 — corrida arquivamento × reserva: o gate ATÔMICO no banco (INSERT
   * ...SELECT ... FROM agents ... FOR UPDATE) recusa a reserva de um bot
   * arquivado (ou em processo de arquivamento) MESMO quando a checagem de
   * rota viu o bot ativo. Nunca é apenas verificação em TypeScript.
   */
  | "BOT_ARCHIVED"
  /**
   * 0042 — CONFIRMAÇÃO DE RESERVA: a reserva durável foi encerrada por outra
   * operação (arquivamento de outra instância, sweep, fechamento explícito)
   * ENQUANTO `provider.createSession()` estava em andamento. O navegador
   * recém-criado é descartado (best-effort físico) e a operação NUNCA é
   * registrada como sessão ativa — nada ressuscita uma reserva encerrada.
   */
  | "RESERVATION_CANCELLED";

export type SessionManagerOptions = {
  now?: () => number;
  /** Injeta provedor (testes/troca programática); default: por ambiente. */
  providerFactory?: () => ComputerProvider;
  /** Injeta o store durável (testes usam memória; default: Neon resiliente). */
  store?: SessionStore;
  /** Identificador da instância dona do canal vivo (default: UUID do processo). */
  channelInstance?: string;
  channelLeaseMs?: number;
  /** Intervalo de renovação do lock de ação humana (default: TTL/3). */
  humanActionRenewIntervalMs?: number;
  /** Lease do lock de ação humana (default: HUMAN_ACTION_TTL_MS). */
  humanActionTtlMs?: number;
};

/**
 * Sessão genérica viva em OUTRA conversa (a vaga única da instalação).
 * Metadados seguros: conversa dona só para o próprio dono; outro
 * usuário vê apenas "ocupado", sem conversa, sem sessão, sem canal.
 */
export type ElsewhereSession = {
  conversationId: string | null;
  since: number | null;
  controller: ComputerController | null;
  leaseExpiresAt: number | null;
  /** Ociosa do próprio dono: a transferência automática pode fechar. */
  canTransfer: boolean;
  blockedBy: "other_user" | "human" | "active" | null;
};

/** Ociosidade mínima p/ transferir a vaga sozinho (canal já expirado). */
export const GENERIC_TRANSFER_IDLE_MS = 15_000;

export type SessionView = {
  sessionId: string | null;
  conversationId: string | null;
  /** 0041 — bot dono da sessão (NULL = sessão genérica do navegador). */
  botId: string | null;
  provider: ComputerProviderKind | null;
  status: ComputerSessionSnapshot["status"] | "offline";
  controller: ComputerController;
  createdAt: number | null;
  leaseExpiresAt: number | null;
  lastSeenAt: number | null;
  unitsUsed: number;
  /** -1 = sem cota monetária (self-hosted). */
  unitsBudget: number;
  error: string | null;
  /** True quando existe sessão ativa em OUTRA conversa/instância. */
  activeElsewhere: boolean;
  /** Sessão genérica em outra conversa (null = vaga livre/desta conversa). */
  elsewhere?: ElsewhereSession | null;
  /** Onde está o canal vivo do Chromium. */
  channelOwner: "here" | "elsewhere" | "free" | null;
  /**
   * P2 — página real atual (origem+caminho, sem query/hash; "about:blank"
   * quando em branco), SÓ quando o canal vivo é desta instância e o
   * snapshot a conhece. Sessão viva em outra instância ou desligada:
   * null — desconhecido se declara, nunca se inventa. Alimenta o estado
   * vivo no prompt do Nix (lib/agente/nixPrompt.ts).
   */
  pageUrl: string | null;
  /** Título real conhecido da página atual; null = ainda não confirmado. */
  pageTitle: string | null;
  /** Plano de persistência do control plane (Neon vs fallback memória). */
  persist: StoreDescribe;
  limits: ComputerProvider["limits"] extends () => infer L ? L : never;
};

export type ControllerChangeResult = {
  ok: boolean;
  controller: ComputerController;
  reason?: "SESSION_NOT_FOUND" | "CONTROL_CONFLICT" | "ACTION_INFLIGHT";
};

/**
 * FENCING TOKEN: a ação humana perdeu o lock (expirou e outra ação assumiu,
 * ou a renovação falhou). A ação é abortada — nenhum comando CDP segue depois
 * de o lock ser perdido e a ação antiga NÃO interfere na ação mais recente.
 */
export class HumanActionLockLostError extends Error {
  constructor(message = "lock da ação humana perdido — ação abortada.") {
    super(message);
    this.name = "HumanActionLockLostError";
  }
}

export type DurableControllerState = "agent" | "human" | "unknown";

type ManagedEntry = {
  session: ComputerSession;
  conversationId: string;
  userId: string;
  /** 0041 — bot dono da sessão (NULL = sessão genérica do navegador). */
  botId: string | null;
};

/** Attach efêmero de input humano fica quente entre ações (clique/scroll/tecla). */
const EPHEMERAL_INPUT_IDLE_MS = 45_000;

type EphemeralInputEntry = {
  session: ComputerSession;
  conversationId: string;
  userId: string;
  timer: ReturnType<typeof setTimeout> | null;
};

export class ComputerSessionManager {
  /** Sessões cujo canal vivo é DESTA instância (o CDP não atravessa instância). */
  private localSessions = new Map<string, ManagedEntry>();
  /** Attach efêmero por actionId — fechado (só desanexa) no fim da ação. */
  private ephemeralByAction = new Map<string, { session: ComputerSession; cached: boolean }>();
  /**
   * Cache do attach efêmero de INPUT humano por sessão durável: sem ele,
   * cada clique/scroll/tecla que caía numa instância sem o lease do canal
   * pagava um attach CDP novo inteiro (segundos por ação, fila serial
   * arrastando). O attach NÃO disputa o lease do canal e só desanexa ao
   * expirar por ociosidade — a sessão durável segue única.
   */
  private ephemeralInputCache = new Map<string, EphemeralInputEntry>();
  /** Janela de criação da sessão (após gate do store, antes de conectar). */
  private creating = 0;
  private now: () => number;
  private providerFactory: () => ComputerProvider;
  private store: SessionStore;
  private channelInstance: string;
  private channelLeaseMs: number;
  private humanActionRenewIntervalMs: number;
  private humanActionTtlMs: number;

  constructor(options: SessionManagerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.channelInstance = options.channelInstance ?? randomUUID();
    this.channelLeaseMs = options.channelLeaseMs ?? CHANNEL_LEASE_MS;
    this.providerFactory = options.providerFactory ?? (() => this.createEnvProvider());
    this.humanActionRenewIntervalMs =
      options.humanActionRenewIntervalMs ?? Math.max(250, Math.floor(HUMAN_ACTION_TTL_MS / 3));
    this.humanActionTtlMs = options.humanActionTtlMs ?? HUMAN_ACTION_TTL_MS;
    // getDb lança apenas na PRIMEIRA operação (lazy) — falha de
    // DATABASE_URL/tabela degrada para memória (testes/desenv) ou recusa a
    // sessão real em produção (PersistenceUnavailableError).
    this.store = options.store ?? new ResilientSessionStore(() => getDb());
  }

  private createEnvProvider(): ComputerProvider {
    switch (providerKindFromEnv()) {
      case "kernel":
        return createKernelProvider(
          readKernelConfig() ?? { apiKey: "", maxSessionMs: KERNEL_DEFAULT_MAX_SESSION_MS }
        );
      case "self-hosted":
        return createSelfHostedProvider(
          readSelfHostedConfig() ?? {
            token: "",
            endpoint: "",
            maxSessionMs: 30 * 60 * 1000,
            monthlyBudgetUnits: Number.POSITIVE_INFINITY,
          }
        );
      case "browserless":
      default:
        return createBrowserlessProvider(
          readBrowserlessConfig() ?? {
            token: "",
            endpoint: "",
            maxSessionMs: 2 * 60 * 1000,
            monthlyBudgetUnits: 1000,
          }
        );
    }
  }

  getProvider(): ComputerProvider {
    return this.providerFactory();
  }

  limits() {
    return this.getProvider().limits();
  }

  unitsBudget(): number {
    return this.limits().monthlyBudgetUnits;
  }

  /** Consumo mensal DURÁVEL (store) — não depende de memória de instância. */
  async unitsUsed(): Promise<number> {
    return this.store.monthlyUnitsUsed(monthKeyOf(this.now()));
  }

  persistMode(): StoreDescribe {
    return this.store.describe();
  }

  /**
   * Sessões do usuário (vivas + histórico) para o workspace de Navegador.
   * Lê o control plane durável; nunca inclui canal, token ou endpoint.
   */
  async listUserSessions(userId: string, limit = 20): Promise<UserSessionSummary[]> {
    return this.store.listByUser(userId, limit);
  }

  private unitsFromSnapshot(snap: ComputerSessionSnapshot): number {
    const end = snap.leaseExpiresAt > 0 ? Math.min(this.now(), snap.leaseExpiresAt) : this.now();
    return Math.max(snap.unitsUsed, Math.ceil(Math.max(0, end - snap.createdAt) / UNIT_MS));
  }

  /**
   * RESERVA ATÔMICA ENTRE INSTÂNCIAS: o gate é o INSERT no store (índice
   * único parcial recusa a 2ª linha viva) ANTES de abrir o navegador.
   */
  async reserve(opts: {
    conversationId: string;
    userId: string;
    /** 0041 — bot dono da sessão; ausente/NULL = sessão genérica. */
    botId?: string | null;
  }): Promise<
    | { ok: true; session: ComputerSession }
    | { ok: false; reason: ReserveReason; detail?: string; elsewhere?: ElsewhereSession | null }
  > {
    const provider = this.getProvider();
    if (!provider.isConfigured()) return { ok: false, reason: "PROVIDER_UNCONFIGURED" };
    const limits = provider.limits();

    const sessionId = `cmp-${randomUUID()}`;
    let gate: Awaited<ReturnType<SessionStore["tryReserve"]>>;
    // Fluxo completo (2026-12-28): vaga genérica ocupada por resíduo
    // ocioso do PRÓPRIO usuário em outra conversa transfere sozinha —
    // nunca é beco. Controle humano, espera de login, uso recente ou
    // outro usuário recusam nomeados (SESSION_LIMIT + elsewhere).
    for (let attempt = 0; ; attempt++) {
      try {
        gate = await this.store.tryReserve({
          sessionId,
          conversationId: opts.conversationId,
          userId: opts.userId,
          provider: provider.kind,
          leaseExpiresAt: this.now() + limits.maxSessionMs,
          monthlyBudgetUnits: limits.monthlyBudgetUnits,
          botId: opts.botId ?? null,
        });
      } catch (error) {
        if (error instanceof PersistenceUnavailableError) {
          return { ok: false, reason: "PERSISTENCE_UNAVAILABLE" };
        }
        throw error;
      }
      if (gate.ok) break;
      if (gate.reason !== "SESSION_LIMIT" || (opts.botId ?? null) !== null) {
        return { ok: false, reason: gate.reason };
      }
      if (attempt === 0 && (await this.tryTransferGeneric(opts))) continue;
      const elsewhere = await this.elsewhereInfo(opts.userId, opts.conversationId).catch(() => null);
      return {
        ok: false,
        reason: "SESSION_LIMIT",
        elsewhere,
        detail:
          elsewhere?.blockedBy === "human"
            ? "O computador está aberto em outra conversa sob o seu controle — não encerro sem você devolver ou encerrar lá."
            : elsewhere?.blockedBy === "other_user"
              ? "O computador está ocupado por outra sessão agora — tente de novo em instantes."
              : "O computador está aberto em outra conversa (uso recente ou espera de login) — encerre a anterior pelo painel para ligar aqui.",
      };
    }

    let attach: "ok" | "BUSY" | "NOT_FOUND";
    try {
      attach = await this.store.attachChannel(sessionId, this.channelInstance, this.channelLeaseMs);
    } catch (error) {
      if (error instanceof PersistenceUnavailableError) {
        return { ok: false, reason: "PERSISTENCE_UNAVAILABLE" };
      }
      throw error;
    }
    if (attach !== "ok") {
      await this.store.close(sessionId, "error", "canal vivo ocupado na reserva").catch(() => undefined);
      return { ok: false, reason: "SESSION_LIMIT" };
    }

    this.creating += 1;
    let session: ComputerSession;
    try {
      session = await provider.createSession({
        conversationId: opts.conversationId,
        userId: opts.userId,
        sessionId,
      });
    } catch (error) {
      this.creating -= 1;
      console.error(
        "[computer/sessionManager] criação da sessão falhou:",
        errorMessage(error)
      );
      await this.store.close(sessionId, "error", errorMessage(error)).catch((closeErr) => {
        console.error("[computer/sessionManager] store.close pós-falha de criação falhou (sweep por lease cobre):", closeErr);
      });
      // Causa nomeada (já sanitizada pelo provedor) para a tela: sem
      // isto a rota só conseguia dizer "falha ao conectar" genérico.
      return {
        ok: false,
        reason: toReserveReason(error),
        detail: errorMessage(error),
      };
    }
    this.creating -= 1;
    // CONFIRMAÇÃO DE RESERVA (0042): a criação física pode levar segundos —
    // nesse intervalo o bot pode ter sido ARQUIVADO por outra instância (o
    // arquivamento fecha o registro durável via strict close). Registrar a
    // sessão sem revalidar deixaria um computador ativo para um bot sem
    // autorização durável. Antes de declarar sucesso: registro vivo + bot
    // autorizado — senão o navegador recém-criado é descartado.
    const confirmation = await this.confirmReservation(sessionId, opts.userId, opts.botId ?? null);
    if (!confirmation.ok) {
      await this.discardUnconfirmedSession(session, sessionId);
      return { ok: false, reason: confirmation.reason };
    }
    this.localSessions.set(session.id, {
      session,
      conversationId: opts.conversationId,
      userId: opts.userId,
      botId: opts.botId ?? null,
    });
    // REVALIDAÇÃO PÓS-REGISTRO: a confirmação é uma leitura pontual; entre ela
    // e o registro local o arquivamento pode ter comitado e o strict close
    // fechado o registro durável (a captura do arquivador não vê uma entrada
    // local que ainda não existia). Revalidar DEPOIS de registrar garante a
    // ordem: fechamento que comita antes daqui é recusado aqui; o que comitar
    // depois encontra a entrada já registrada e a encerra (fenced close).
    if (!(await this.revalidateRegistered(sessionId, opts.userId))) {
      this.localSessions.delete(session.id);
      await this.discardUnconfirmedSession(session, sessionId);
      return { ok: false, reason: "RESERVATION_CANCELLED" };
    }
    // A criação física pode passar do lease do canal (12s): renova/reassume
    // o canal agora — sem isto o primeiro stream em outra instância
    // roubava o canal de uma sessão recém-nascida e a sala ficava sem
    // quadro/"outra janela". Se um espectador já assumiu, a reserva segue
    // válida (mesmo browser nomeado); quem serve o quadro é ele.
    await this.heartbeat(session).catch(() => undefined);
    return { ok: true, session };
  }

  /** Info segura da sessão genérica em outra conversa (null = vaga livre). */
  async elsewhereInfo(
    userId: string,
    excludeConversationId: string
  ): Promise<ElsewhereSession | null> {
    const record = await this.store.findLiveGeneric();
    if (!record || record.conversationId === excludeConversationId) return null;
    return this.elsewhereFromRecord(record, userId);
  }

  private elsewhereFromRecord(record: SessionRecord, userId: string): ElsewhereSession {
    if (record.userId !== userId) {
      return {
        conversationId: null, since: null, controller: null,
        leaseExpiresAt: null, canTransfer: false, blockedBy: "other_user",
      };
    }
    const now = this.now();
    const channelLive = record.channelExpiresAt !== null && record.channelExpiresAt > now;
    const humanAction =
      record.humanActionUntil !== null && record.humanActionUntil > now;
    const idle =
      record.controller === "agent" &&
      !humanAction &&
      !channelLive &&
      record.lastSeenAt <= now - GENERIC_TRANSFER_IDLE_MS;
    return {
      conversationId: record.conversationId,
      since: record.createdAt,
      controller: record.controller,
      leaseExpiresAt: record.leaseExpiresAt,
      canTransfer: idle,
      blockedBy: idle ? null : record.controller === "human" || humanAction ? "human" : "active",
    };
  }

  /**
   * Transferência automática: fecha a anterior ociosa do próprio dono
   * (escrita atômica com guardas no store) e limpa o canal local se
   * esta instância o detinha. False = protegida (humano/login/ativa/
   * outro usuário) — quem chama recusa nomeado, sem roubar nada.
   */
  private async tryTransferGeneric(opts: {
    conversationId: string;
    userId: string;
  }): Promise<boolean> {
    const record = await this.store.findLiveGeneric().catch(() => null);
    if (!record || record.conversationId === opts.conversationId) return false;
    if (!this.elsewhereFromRecord(record, opts.userId).canTransfer) return false;
    const closed = await this.store
      .closeGenericForTransfer({
        sessionId: record.id,
        userId: opts.userId,
        excludeConversationId: opts.conversationId,
        idleBefore: this.now() - GENERIC_TRANSFER_IDLE_MS,
      })
      .catch(() => false);
    if (!closed) return false;
    await this.discardLocalPhysical(record.id);
    return true;
  }

  /**
   * Ação explícita do dono ("Encerrar anterior e ligar aqui", com
   * confirmação na tela): fecha a genérica anterior do próprio
   * usuário mesmo com espera de login/uso recente. Controle humano
   * ou outro usuário continuam intocáveis.
   */
  async closePreviousGeneric(userId: string, excludeConversationId: string): Promise<boolean> {
    const record = await this.store.findLiveGeneric();
    if (!record || record.conversationId === excludeConversationId) return false;
    const closed = await this.store.closeGenericForTransfer({
      sessionId: record.id,
      userId,
      excludeConversationId,
      idleBefore: this.now(),
      force: true,
    });
    if (!closed) return false;
    await this.discardLocalPhysical(record.id);
    return true;
  }

  /** Fecha o navegador físico local de uma sessão já encerrada no durável. */
  private async discardLocalPhysical(sessionId: string): Promise<void> {
    this.evictEphemeralInput(sessionId);
    const local = this.localSessions.get(sessionId);
    if (!local) return;
    this.localSessions.delete(sessionId);
    await local.session.close().catch(() => undefined);
  }

  /**
   * 0042 — CONFIRMAÇÃO DE RESERVA: valida que a reserva continua autorizada
   * DEPOIS da criação física do navegador.
   *  1. Registro durável ainda vivo (não foi encerrado por arquivamento/
   *     sweep/fechamento explícito durante a criação);
   *  2. Para sessões de bot: ciclo de vida lido DO BANCO (`getBotLifecycle`)
   *     ainda autorizado — cobre a janela em que o arquivamento COMITOU mas o
   *     strict close ainda não fechou o registro;
   *  3. Falha de consulta PROPAGA como fail-closed (`PERSISTENCE_UNAVAILABLE`):
   *     quem não consegue confirmar a autorização NÃO declara sucesso.
   * Nunca escreve no control plane — nada aqui pode reabrir ou ressuscitar
   * uma reserva duravelmente encerrada.
   */
  private async confirmReservation(
    sessionId: string,
    userId: string,
    botId: string | null
  ): Promise<{ ok: true } | { ok: false; reason: ReserveReason }> {
    try {
      const record = await this.store.get(sessionId);
      if (!isLiveRecord(record) || record.userId !== userId) {
        return { ok: false, reason: "RESERVATION_CANCELLED" };
      }
      if (botId != null) {
        const life = await this.store.getBotLifecycle(userId, botId);
        if (!life || life.archived) return { ok: false, reason: "BOT_ARCHIVED" };
        // 0043 — IGUALDADE DE GERAÇÃO: a reserva só é confirmada na MESMA
        // geração em que foi autorizada (vínculo durável gravado NO GATE).
        // `archived=false` sozinho não basta: uma criação iniciada na geração
        // 10 não pode ser aceita depois de arquivar (11) e restaurar (12).
        // NULL (pré-protocolo) também recusa — fail-closed, re-reserva com
        // vínculo correto. Divergência → navegador descartado, nada é
        // registrado e NADA reabre a reserva.
        if (record.authorizedGeneration === null || record.authorizedGeneration !== life.generation) {
          console.warn(
            "[computer/sessionManager] reserva recusada por divergência de geração (0043): o bot mudou de ciclo de vida durante a criação",
            {
              sessionId,
              botId,
              authorizedGeneration: record.authorizedGeneration,
              currentGeneration: life.generation,
            }
          );
          return { ok: false, reason: "RESERVATION_CANCELLED" };
        }
      }
      return { ok: true };
    } catch (error) {
      console.error(
        "[computer/sessionManager] confirmação da reserva falhou (fail-closed: nada é registrado sem autorização confirmada):",
        error
      );
      return { ok: false, reason: "PERSISTENCE_UNAVAILABLE" };
    }
  }

  /**
   * 0042 — Descarte IDEMPOTENTE de um navegador cuja reserva perdeu a
   * autorização durável durante a criação. APENAS best-effort FÍSICO:
   * nenhuma escrita no control plane (a reserva já foi encerrada pela
   * operação concorrente — escrever aqui poderia ressuscitá-la). Falha da
   * limpeza física é coberta pelo TTL do provedor e NUNCA reabre a reserva.
   */
  private async discardUnconfirmedSession(session: ComputerSession, sessionId: string): Promise<void> {
    try {
      await session.close();
    } catch (error) {
      console.error(
        "[computer/sessionManager] fechamento físico do navegador não-confirmado falhou (TTL do provedor cobre; reserva durável permanece encerrada):",
        error
      );
    }
    try {
      await this.store.releaseChannel(sessionId, this.channelInstance);
    } catch (error) {
      console.error("[computer/sessionManager] releaseChannel do navegador não-confirmado falhou (best-effort):", error);
    }
  }

  /**
   * REVALIDAÇÃO PÓS-REGISTRO: o registro durável precisa continuar VIVO e do
   * próprio usuário NO MOMENTO da ativação local. Fecha a janela entre a
   * confirmação (leitura pontual, incluindo leitura de lifecycle em voo que
   * envelheceu) e o `localSessions.set`. Falha de consulta é FAIL-CLOSED:
   * quem não consegue confirmar NÃO declara sucesso. Nada aqui escreve no
   * control plane — nunca ressuscita um registro encerrado.
   */
  private async revalidateRegistered(sessionId: string, userId: string): Promise<boolean> {
    try {
      const record = await this.store.get(sessionId);
      return isLiveRecord(record) && record.userId === userId;
    } catch (error) {
      console.error(
        "[computer/sessionManager] revalidação pós-registro falhou (fail-closed: nada é ativado sem confirmação durável):",
        error
      );
      return false;
    }
  }

  /** Sessão com canal vivo NESTA instância, só para o dono (usuário+conversa). */
  activeFor(conversationId: string | null | undefined, userId: string | null | undefined): ComputerSession | null {
    if (!conversationId) return null;
    for (const entry of this.localSessions.values()) {
      if (entry.conversationId !== conversationId || entry.userId !== userId) continue;
      if (this.localExpired(entry)) {
        // Varredura preguiçosa fire-and-forget: não falha a leitura, mas a
        // falha de control plane é REGISTRADA (não engolida em silêncio).
        void this.closeLocal(entry.session, "expired").catch((error) => {
          console.error("[computer/sessionManager] sweep local de sessão expirada falhou (retry no próximo acesso):", error);
        });
        return null;
      }
      return entry.session;
    }
    return null;
  }

  private localExpired(entry: ManagedEntry): boolean {
    const snap = entry.session.snapshot();
    return snap.leaseExpiresAt > 0 && this.now() > snap.leaseExpiresAt + 5_000;
  }

  /**
   * Rota de acesso ao canal vivo a partir de QUALQUER instância: usa o
   * registro durável; se o canal está livre/expirado, assume abrindo o
   * navegador de novo (Free: estado do navegador perdido — documentado e
   * sinalizado na UI com "navegador novo na reconexão").
   */
  async ensureSession(
    conversationId: string,
    userId: string,
    opts?: { renewChannel?: boolean }
  ): Promise<ComputerSession | null> {
    const local = this.activeFor(conversationId, userId);
    if (local) {
      let ownsChannel: boolean;
      try {
        ownsChannel = await this.heartbeat(local, opts);
      } catch (error) {
        // FAIL-CLOSED: sem confirmação durável (registro vivo) a sessão não é
        // reanexada — o estado local permanece para reconciliação no próximo
        // acesso com o store recuperado.
        console.error(
          "[computer/sessionManager] heartbeat na re-attach falhou (fail-closed: sessão não reanexada; próximo acesso reconcilia):",
          error
        );
        return null;
      }
      // O heartbeat encerrou a sessão (registro durável fechado/expirado com
      // commit confirmado): NADA é devolvido como ativo.
      if (!this.localSessions.has(local.id)) return null;
      // Canal vivo é de OUTRA instância (lease dela válido): esta entrada
      // local é velha e NÃO serve quadro/input — devolvê-la era o quadro
      // morto/"outra janela" eterno da sala (o stream ficava preso no CDP
      // velho e nunca reanexava). Null faz o chamador tentar de novo
      // (stream: 409+retry; prévia/input: attach efêmero no mesmo browser).
      // A entrada local fica: se o lease alheio expirar, o heartbeat
      // reassume o canal e ela volta a servir sem recriar navegador.
      if (!ownsChannel) return null;
      return local;
    }
    // Leitura/prévia NUNCA assume o canal: attachChannel aqui roubava o
    // lease do espectador principal (sala/workspace) e ele recebia
    // CHANNEL_BUSY/"outra janela" até o lease expirar. Sem canal local,
    // prévia usa attach efêmero (captura sem disputar lease).
    if (opts?.renewChannel === false) return null;
    const record = await this.store.findLiveByConversation(conversationId);
    if (!record || record.userId !== userId) return null;
    const attach = await this.store.attachChannel(record.id, this.channelInstance, this.channelLeaseMs);
    if (attach !== "ok") return null;
    const provider = this.getProvider();
    if (!provider.isConfigured()) return null;
    let session: ComputerSession;
    try {
      // Mesmo id durável; navegador novo quando o estado remoto não existe.
      session = await provider.createSession({
        conversationId,
        userId,
        sessionId: record.id,
      });
    } catch (error) {
      // Re-attach falhou (provedor fora do ar, cota, CDP recusado): a
      // sessão durável NÃO morre por isso. Antes este catch fechava o
      // registro e a tela caía para "desligado" sem erro nenhum — o
      // usuário via a sessão sumir sozinha. Agora: libera o canal para
      // a próxima tentativa, grava a causa nomeada no registro (a view
      // mostra) e devolve null para o stream tentar de novo. Quem
      // encerra sessão é o usuário, o lease ou o arquivamento.
      console.error(
        "[computer/sessionManager] re-attach do canal falhou (sessão mantida; próxima tentativa assume):",
        errorMessage(error)
      );
      await this.store
        .renew(record.id, { error: errorMessage(error) })
        .catch(() => undefined);
      await this.store
        .releaseChannel(record.id, this.channelInstance)
        .catch(() => undefined);
      return null;
    }
    if (record.controller === "human") {
      session.compareAndSetController("agent", "human");
    }
    // CONFIRMAÇÃO DE RESERVA (0042) — re-attach entre instâncias: o registro
    // foi lido vivo ANTES da criação; o arquivamento pode ter fechado o
    // registro (ou comitado) enquanto `createSession` rodava. Mesma regra:
    // sem autorização durável confirmada, o navegador é descartado e nada é
    // registrado localmente.
    const confirmation = await this.confirmReservation(record.id, userId, record.botId);
    if (!confirmation.ok) {
      await this.discardUnconfirmedSession(session, record.id);
      return null;
    }
    this.localSessions.set(session.id, { session, conversationId, userId, botId: record.botId });
    // MESMA revalidação pós-registro do reserve(): o registro pode ter sido
    // fechado pelo ciclo de vida entre a confirmação e o registro local.
    if (!(await this.revalidateRegistered(record.id, userId))) {
      this.localSessions.delete(session.id);
      await this.discardUnconfirmedSession(session, record.id);
      return null;
    }
    // createSession pode passar do lease: renova/reassume o canal antes de
    // servir. Se um espectador assumiu no meio, esta instância não serve
    // quadro velho — null e o chamador retenta/anexa efêmero.
    const ownsChannel = await this.heartbeat(session, opts).catch(() => false);
    if (!ownsChannel || !this.localSessions.has(session.id)) return null;
    return session;
  }

  /**
   * Heartbeat do canal + contabilidade durável (chamado por SSE/input).
   * `renewChannel: false` = reconciliação de LEITURA (views de estado):
   * confere se o registro segue vivo e contabiliza, mas NÃO renova o
   * lease do canal. Renovar na consulta era o bug do quadro que nunca
   * chega: o polling de estado (3–5s) caía na instância dona de vez em
   * quando e mantinha vivo um canal sem espectador, enquanto o stream
   * em outra instância recebia CHANNEL_BUSY para sempre.
   */
  /**
   * Retorna `true` só quando ESTA instância é dona do canal vivo (lease
   * válido em seu nome). `false` = canal de outra instância, lease
   * expirado sem renovação (leitura) ou sessão encerrada — quem serve
   * quadro/input NÃO pode usar esta entrada local.
   */
  async heartbeat(
    session: ComputerSession,
    opts?: { renewChannel?: boolean }
  ): Promise<boolean> {
    const snap = session.snapshot();
    const record = await this.store.get(snap.sessionId);
    // Lease durável vencido = sessão morta, mesmo com snapshot local
    // "ready" de um re-attach que nasceu com prazo novo: o teto é o da
    // reserva original, reconectar não ressuscita nem estica.
    if (isLiveRecord(record) && record.leaseExpiresAt + 5_000 <= this.now()) {
      await this.closeLocal(session, "expired");
      return false;
    }
    if (!isLiveRecord(record)) {
      // Registro não-vivo: confirmação durável do fechamento local é
      // strict (falha propaga, estado local só cai após o commit).
      await this.closeLocal(session, snap.status === "closed" ? "closed" : "expired");
      return false;
    }
    const channelLeaseLive = (record.channelExpiresAt ?? 0) > this.now();
    const ownsChannel =
      record.channelInstance === this.channelInstance && channelLeaseLive;
    if (snap.status === "closed" || snap.status === "expired") {
      if (!ownsChannel && record.channelInstance !== this.channelInstance) {
        // Canal local morreu, mas a sessão vive em outra instância:
        // fechar o registro aqui derrubava a sessão viva (oscilação
        // DESLIGADO × CONECTADO entre polls). Só descarta o local.
        this.localSessions.delete(snap.sessionId);
        await session.close().catch(() => undefined);
        return false;
      }
      await this.closeLocal(session, snap.status === "closed" ? "closed" : "expired");
      return false;
    }
    // Controller durável manda sobre o snapshot local: assumir/devolver
    // em outra instância/tela reflete aqui (stream, input e agente leem
    // o snapshot — velho, ele desfazia o takeover na tela da sala).
    if (snap.controller !== record.controller) {
      session.compareAndSetController(snap.controller, record.controller);
    }
    if (opts?.renewChannel !== false) {
      const renewed = await this.store.renewChannel(snap.sessionId, this.channelInstance, this.channelLeaseMs);
      if (!renewed) {
        // Lease expirado/livre (ninguém renovando): reassume o canal sem
        // recriar navegador. Lease válido de outra instância: BUSY e
        // esta entrada local não serve — nunca rouba de espectador vivo.
        const attach = await this.store.attachChannel(
          snap.sessionId,
          this.channelInstance,
          this.channelLeaseMs
        );
        if (attach !== "ok") return false;
      }
    } else if (!ownsChannel) {
      // Leitura de estado/prévia sem o canal: nunca renova, nunca assume,
      // nunca escreve status/erro/prazo — snapshot velho ("conexão CDP
      // perdida", reconnecting) sobrescrevia o estado vivo do dono.
      return false;
    }
    await this.store.renew(snap.sessionId, {
      status: snap.status,
      lastSeenAt: Math.max(snap.lastSeenAt, this.now()),
      // Teto original da reserva: heartbeat/re-attach nunca empurram
      // o lease durável para além dele (sessão ociosa morre no prazo).
      leaseExpiresAt: Math.min(snap.leaseExpiresAt, record.leaseExpiresAt),
      unitsUsed: this.unitsFromSnapshot(snap),
      // Sessão pronta limpa erro velho de canal morto (CDP perdida);
      // erro nomeado de re-attach continua visível até resolver.
      ...(snap.status === "ready" && /CDP perdida/i.test(record.error ?? "")
        ? { error: null }
        : {}),
    });
    return true;
  }

  /**
   * Fechamento LOCAL do canal vivo desta instância.
   *
   * SEMÂNTICA (auditoria da rodada 6 — sem falha silenciosa):
   *  - BEST-EFFORT (com log, nunca mascarado): última contabilidade de
   *    unidades (`renew` — `store.close` também contabiliza, então uma falha
   *    aqui não perde o ledger), fechamento FÍSICO do navegador remoto
   *    (`session.close` — se falhar, o TTL do provedor derruba o navegador
   *    órfão; o fechamento DURÁVEL abaixo é autoritativo) e liberação do
   *    canal (`releaseChannel` — `store.close` também zera o canal).
   *  - STRICT: `store.close` é a CONFIRMAÇÃO DURÁVEL no control plane. A
   *    falha PROPAGA — nenhum chamador pode tratar como encerrado algo que
   *    o banco não confirmou (`closeForBot`/`closeBotComputerSessionStrict`
   *    recusam o arquivamento; heartbeat/log registram; retry é seguro e
   *    idempotente pois `close` só age em linha viva).
   *  - O estado local só é descartado DEPOIS do commit durável: enquanto o
   *    store não confirmar, a sessão continua endereçável localmente e um
   *    retry encontra a mesma sessão (não vira órfã invisível).
   */
  private async closeLocal(session: ComputerSession, status: ComputerSessionStatus): Promise<void> {
    const snap = session.snapshot();
    await this.store
      .renew(snap.sessionId, { unitsUsed: this.unitsFromSnapshot(snap), lastSeenAt: snap.lastSeenAt })
      .catch((error) => {
        console.error(
          "[computer/sessionManager] contabilidade pré-fechamento falhou (best-effort; store.close contabiliza):",
          error
        );
      });
    try {
      await session.close();
    } catch (error) {
      // Navegador remoto: falha física não invalida o encerramento — o TTL
      // do provedor cobre o processo órfão; o control plane manda.
      console.error(
        "[computer/sessionManager] fechamento físico do navegador falhou (TTL do provedor cobre):",
        error
      );
    }
    await this.store.releaseChannel(snap.sessionId, this.channelInstance).catch((error) => {
      console.error(
        "[computer/sessionManager] releaseChannel falhou (best-effort; store.close zera o canal):",
        error
      );
    });
    // STRICT — confirmação DURÁVEL: propaga falha de control plane.
    await this.store.close(snap.sessionId, status);
    // Só DEPOIS do commit durável: descarta o estado local.
    this.localSessions.delete(snap.sessionId);
  }

  /** Apenas testes: descarta estado local sem rede (store injetado é do teste). */
  resetForTests(): void {
    this.localSessions.clear();
    this.ephemeralByAction.clear();
    for (const entry of this.ephemeralInputCache.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      void entry.session.close().catch(() => undefined);
    }
    this.ephemeralInputCache.clear();
    this.creating = 0;
  }

  /** Descarta o attach efêmero quente de uma sessão (só desanexa). */
  private evictEphemeralInput(sessionId: string): void {
    const entry = this.ephemeralInputCache.get(sessionId);
    if (!entry) return;
    this.ephemeralInputCache.delete(sessionId);
    if (entry.timer) clearTimeout(entry.timer);
    void entry.session.close().catch(() => undefined);
  }

  /**
   * Dono do canal a partir do registro durável: lease EXPIRADO é canal
   * livre, mesmo com o nome da instância velha gravado — dizer
   * "elsewhere" com lease morto prendia a tela em "aberta em outra
   * janela" enquanto o stream já podia reassumir.
   */
  private channelOwnerOf(
    record: SessionRecord | null | undefined
  ): "here" | "elsewhere" | "free" {
    if (!record?.channelInstance || (record.channelExpiresAt ?? 0) <= this.now()) {
      return "free";
    }
    return record.channelInstance === this.channelInstance ? "here" : "elsewhere";
  }

  private scheduleEphemeralInputEviction(sessionId: string): void {
    const entry = this.ephemeralInputCache.get(sessionId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => this.evictEphemeralInput(sessionId), EPHEMERAL_INPUT_IDLE_MS);
    entry.timer.unref?.();
  }

  /** Indicador de criação em andamento (gate já preso no store). */
  isReserving(): boolean {
    return this.creating > 0;
  }

  /** Só a SESSÃO REMOTA local: humano no controle para esta conversa+usuário. */
  isHumanInControlFor(conversationId: string, userId: string): boolean {
    const session = this.activeFor(conversationId, userId);
    return session ? session.snapshot().controller === "human" : false;
  }

  /** Fonte durável da pausa do agente — vale entre instâncias. */
  async isHumanInControlDurable(conversationId: string, userId: string): Promise<boolean> {
    return (await this.durableControllerState(conversationId, userId)) === "human";
  }

  /**
   * Controller DURÁVEL com três estados: `agent` (confirmado no store),
   * `human` (confirmado) ou `unknown` (sem registro durável legível).
   * Estado persistido PREVALECE sobre snapshots locais: quem não consegue
   * confirmar quem tem o controle NÃO envia comandos (fail-safe).
   */
  async durableControllerState(conversationId: string, userId: string): Promise<DurableControllerState> {
    const record = await this.recordFor(conversationId, userId);
    if (!isLiveRecord(record) || record.userId !== userId) return "unknown";
    return record.controller;
  }

  private async recordFor(conversationId: string, userId: string): Promise<SessionRecord | null> {
    const local = this.activeFor(conversationId, userId);
    const record = local
      ? await this.store.get(local.id)
      : await this.store.findLiveByConversation(conversationId);
    if (!record || !isLiveRecord(record) || record.userId !== userId) return null;
    return record;
  }

  async closeConversation(conversationId: string, userId: string): Promise<boolean> {
    const local = this.activeFor(conversationId, userId);
    if (local) this.evictEphemeralInput(local.id);
    if (local) {
      await this.closeLocal(local, "closed");
      return true;
    }
    const record = await this.store.findLiveByConversation(conversationId);
    if (record && record.userId === userId) {
      // Canal vivo em outra instância: encerra o control plane; o navegador
      // remoto morre pelo TTL do provedor (Free: 2 min).
      await this.store.close(record.id, "closed");
      return true;
    }
    return false;
  }

  /**
   * 0041 — Escritório Digital: sessão do bot é identificada PELO BOT (não
   * pela "conversa mais recente"). Entrada local desta instância cujo
   * (userId, botId) casa — independente da conversa associada.
   */
  private localForBot(userId: string, botId: string): ManagedEntry | null {
    for (const entry of this.localSessions.values()) {
      if (entry.userId === userId && entry.botId === botId) return entry;
    }
    return null;
  }

  /**
   * 0041 — view DURÁVEL da sessão de computador de UM bot.
   * Fonte entre instâncias: lê o control plane persistido por (user, bot).
   * A sessão genérica (Navegador) NUNCA aparece aqui — políticas separadas.
   */
  async durableViewForBot(userId: string, botId: string): Promise<SessionView> {
    const provider = this.getProvider();
    const limits = provider.limits();
    const persist = this.store.describe();
    const unconfigured = !provider.isConfigured() ? computeUnconfiguredMessage() : null;
    const local = this.localForBot(userId, botId);
    if (local) {
      await this.heartbeat(local.session, { renewChannel: false }).catch((error) => {
        console.error("[computer/sessionManager] heartbeat da sala do bot falhou (view segue; próximo acesso reconcilia):", error);
      });
      const snap = local.session.snapshot();
      const record = await this.store.get(snap.sessionId);
      // Registro durável encerrado (em outra instância/tela) manda sobre
      // o snapshot local ainda "ready": sem isto o chat seguia dizendo
      // "No navegador/Sessão pronta" depois de encerrar (reteste #306).
      if (record && !isLiveRecord(record)) {
        return {
          sessionId: null, conversationId: null, botId: null, provider: null,
          status: "offline", controller: "agent", createdAt: null,
          leaseExpiresAt: null, lastSeenAt: null, unitsUsed: 0,
          unitsBudget: toBudget(limits.monthlyBudgetUnits), error: unconfigured,
          activeElsewhere: false, elsewhere: null, channelOwner: null, ...NO_PAGE, persist, limits,
        };
      }
      return {
        sessionId: snap.sessionId,
        conversationId: local.conversationId,
        botId,
        provider: snap.provider,
        status: record && isLiveRecord(record) ? record.status : snap.status,
        controller: record?.controller ?? snap.controller,
        createdAt: snap.createdAt,
        leaseExpiresAt: record?.leaseExpiresAt ?? snap.leaseExpiresAt,
        lastSeenAt: Math.max(snap.lastSeenAt, record?.lastSeenAt ?? 0),
        unitsUsed: record?.unitsUsed ?? this.unitsFromSnapshot(snap),
        unitsBudget: toBudget(limits.monthlyBudgetUnits),
        error:
          record && isLiveRecord(record) && record.status === "ready" &&
          /CDP perdida/i.test(record.error ?? "")
            ? unconfigured
            : (record?.error ?? snap.error ?? unconfigured),
        activeElsewhere: false,
        elsewhere: null,
        channelOwner: this.channelOwnerOf(record),
        // Página só é conhecida quando o canal vivo é DESTA instância;
        // snapshot local velho não inventa a página atual do dono.
        ...(this.channelOwnerOf(record) === "here" ? pageFromSnapshot(snap) : NO_PAGE),
        persist,
        limits,
      };
    }
    const record = await this.store.findLiveByBot(userId, botId);
    if (record && record.userId === userId) {
      return {
        sessionId: record.id,
        conversationId: record.conversationId,
        botId: record.botId,
        provider: record.provider,
        status: record.status,
        controller: record.controller,
        createdAt: record.createdAt,
        leaseExpiresAt: record.leaseExpiresAt,
        lastSeenAt: record.lastSeenAt,
        unitsUsed: record.unitsUsed,
        unitsBudget: toBudget(limits.monthlyBudgetUnits),
        error:
          record.status === "ready" && /CDP perdida/i.test(record.error ?? "")
            ? unconfigured
            : (record.error ?? unconfigured),
        activeElsewhere: false,
        elsewhere: null,
        channelOwner: this.channelOwnerOf(record),
        ...NO_PAGE,
        persist,
        limits,
      };
    }
    // Sem sessão viva DESTE bot. `activeElsewhere` é falso por definição:
    // o índice (user_id, bot_id) impede outra sessão viva do mesmo bot, e
    // sessões genéricas/de outros bots têm política separada (não bloqueiam).
    return {
      sessionId: null,
      conversationId: null,
      botId: null,
      provider: null,
      status: "offline",
      controller: "agent",
      createdAt: null,
      leaseExpiresAt: null,
      lastSeenAt: null,
      unitsUsed: 0,
      unitsBudget: toBudget(limits.monthlyBudgetUnits),
      error: unconfigured,
      activeElsewhere: false,
      elsewhere: null,
      channelOwner: null,
      ...NO_PAGE,
      persist,
      limits,
    };
  }

  /**
   * 0041 — encerra APENAS a sessão viva deste bot: nenhuma outra sessão
   * (de outro bot ou genérica) é afetada.
   */
  async closeForBot(userId: string, botId: string): Promise<boolean> {
    const local = this.localForBot(userId, botId);
    if (local) this.evictEphemeralInput(local.session.id);
    if (local) {
      await this.closeLocal(local.session, "closed");
      return true;
    }
    const record = await this.store.findLiveByBot(userId, botId);
    if (record && record.userId === userId) {
      // Canal vivo em outra instância: encerra o control plane; o navegador
      // remoto morre pelo TTL do provedor.
      await this.store.close(record.id, "closed");
      return true;
    }
    return false;
  }

  /**
   * 0042 — Ciclo de vida do bot lido DO BANCO (fencing do ciclo de vida na
   * rota de bots). `null` = bot inexistente/alheio. Falha PROPAGA.
   */
  async botLifecycleFor(userId: string, botId: string): Promise<BotLifecycle | null> {
    return this.store.getBotLifecycle(userId, botId);
  }

  /**
   * 0042 — CAPTURA da sessão viva do bot (por id) para o strict close com
   * fencing: a rota de ciclo de vida captura os ids ANTES de encerrar e só
   * fecha esses ids — uma sessão criada por uma GERAÇÃO mais recente do bot
   * (restauração concorrente) tem outro id e NUNCA é tocada por uma
   * operação antiga. Após o commit do arquivamento o gate de reserva recusa
   * novas sessões, então o conjunto capturado é completo e estável.
   */
  async liveSessionIdForBot(userId: string, botId: string): Promise<string | null> {
    const local = this.localForBot(userId, botId);
    if (local) return local.session.snapshot().sessionId;
    const record = await this.store.findLiveByBot(userId, botId);
    return record && record.userId === userId ? record.id : null;
  }

  /**
   * 0042 — Fecha UMA sessão específica de um bot (por id, com validação de
   * ownership dupla userId+botId). Base do strict close COM FENCING:
   *  - idempotente: registro já fechado → `false` (nada a fazer, sem erro);
   *  - fail-closed: a confirmação durável (`store.close`) PROPAGA;
   *  - isolado: só toca na sessão informada, se pertencer ao (userId, botId).
   */
  async closeBotSessionByRecord(userId: string, botId: string, sessionId: string): Promise<boolean> {
    this.evictEphemeralInput(sessionId);
    const local = this.localSessions.get(sessionId);
    if (local) {
      if (local.userId !== userId || local.botId !== botId) return false;
      await this.closeLocal(local.session, "closed");
      return true;
    }
    const record = await this.store.get(sessionId);
    if (!record || record.userId !== userId || record.botId !== botId) return false;
    if (!isLiveRecord(record)) return false; // já encerrada (sweep/operação concorrente): idempotente
    await this.store.close(sessionId, "closed");
    return true;
  }

  /**
   * 0042/0043 — FENCING ATÔMICO de fechamento (usado pelo strict close da
   * rota de ciclo de vida): a verificação da geração e a escrita durável são
   * O MESMO statement SQL do store (`closeBotSessionFenced`) — sem janela
   * TOCTOU entre consultar a geração e fechar. Ordem coerente com a rodada 6:
   * o commit DURÁVEL vem primeiro (rejeita/recusa antes de qualquer efeito
   * local); o encerramento FÍSICO do navegador local acontece DEPOIS, como
   * best-effort — a falha física não desfaz o fechamento durável (TTL do
   * provedor cobre) e nunca deixa a sessão local utilizável após a perda de
   * autorização. `fencing_refused` não toca em nada: a transição concorrente
   * que venceu é a dona da higiene.
   */
  async closeBotSessionFenced(
    userId: string,
    botId: string,
    sessionId: string,
    expectedGeneration: number
  ): Promise<FencedCloseOutcome> {
    const outcome = await this.store.closeBotSessionFenced(userId, botId, sessionId, expectedGeneration);
    if (outcome !== "fencing_refused") {
      this.evictEphemeralInput(sessionId);
      const local = this.localSessions.get(sessionId);
      if (local && local.userId === userId && local.botId === botId) {
        try {
          await this.closeLocal(local.session, "closed");
        } catch (error) {
          console.error(
            "[computer/sessionManager] fechamento físico local pós-fencing falhou (registro durável JÁ fechado; TTL do provedor cobre):",
            error
          );
        }
      }
    }
    return outcome;
  }

  /**
   * Shutdown da instância — BEST-EFFORT EXPLÍCITO: a falha de um fechamento
   * não impede os demais (isolation entre sessões) nem derruba o shutdown;
   * o sweep por lease da 0031 cobre o que ficar para trás.
   */
  async closeAll(): Promise<void> {
    for (const sessionId of [...this.ephemeralInputCache.keys()]) {
      this.evictEphemeralInput(sessionId);
    }
    for (const entry of [...this.localSessions.values()]) {
      try {
        await this.closeLocal(entry.session, "closed");
      } catch (error) {
        console.error(
          "[computer/sessionManager] closeAll: falha ao encerrar sessão no shutdown (sweep por lease cobre):",
          error
        );
      }
    }
  }

  /**
   * CAS do controle DURÁVEL (SQL): agente → humano. Falha se perder a
   * corrida — exclusividade atômica entre instâncias.
   */
  async takeHumanControl(
    conversationId: string,
    userId: string
  ): Promise<ControllerChangeResult> {
    return this.changeController(conversationId, userId, "agent", "human");
  }

  /**
   * Humano → agente com guarda de ação em andamento: enquanto houver input
   * humano executando (human_action_until válido), a devolução falha com
   * ACTION_INFLIGHT — a ação nunca continua depois que o controle volta.
   */
  async releaseToAgent(
    conversationId: string,
    userId: string
  ): Promise<ControllerChangeResult> {
    return this.changeController(conversationId, userId, "human", "agent");
  }

  private async changeController(
    conversationId: string,
    userId: string,
    from: ComputerController,
    to: ComputerController
  ): Promise<ControllerChangeResult> {
    const record = await this.recordFor(conversationId, userId);
    if (!record) {
      return { ok: false, controller: from === "human" ? "human" : "agent", reason: "SESSION_NOT_FOUND" };
    }
    const ok = await this.store.casController(record.id, from, to);
    if (ok) {
      this.localForSessionId(record.id)?.session.compareAndSetController(from, to);
    }
    const after = await this.store.get(record.id);
    const controller = after?.controller ?? (ok ? to : from);
    const inflight =
      !ok && from === "human" && controller === "human" && (after?.humanActionUntil ?? 0) > this.now();
    return { ok, controller, reason: inflight ? "ACTION_INFLIGHT" : ok ? undefined : "CONTROL_CONFLICT" };
  }

  private localForSessionId(sessionId: string): ManagedEntry | null {
    return this.localSessions.get(sessionId) ?? null;
  }

  /**
   * ATTACH EFÊMERO para executar ação quando o canal de tela vive em
   * outra instância: conecta no MESMO browser nomeado (attachOnly, sem
   * screencast, sem disputar o lease do canal) e devolve a sessão para
   * UMA ação — quem chama fecha (só desanexa). Era a causa do input
   * morto: o stream renovava o lease a cada 2s e toda requisição de
   * input em outra instância morria em CHANNEL_BUSY.
   */
  async attachForAction(
    conversationId: string,
    userId: string
  ): Promise<ComputerSession | null> {
    const record = await this.store.findLiveByConversation(conversationId);
    if (!record || record.userId !== userId) return null;
    const provider = this.getProvider();
    if (!provider.isConfigured()) return null;
    try {
      const session = await provider.createSession({
        conversationId,
        userId,
        sessionId: record.id,
        attachOnly: true,
      });
      if (record.controller === "human") {
        session.compareAndSetController("agent", "human");
      }
      return session;
    } catch (error) {
      console.error(
        "[computer/sessionManager] attach efêmero para ação falhou:",
        errorMessage(error)
      );
      return null;
    }
  }

  /**
   * INÍCIO de ação humana (mouse/teclado/scroll/navegação): garante canal,
   * controle humano VIGENTE no plano durável e marca a ação como em
   * andamento — enquanto marcada, devolver o controle é recusado.
   */
  async beginHumanAction(
    conversationId: string,
    userId: string
  ): Promise<
    | { ok: true; session: ComputerSession; actionId: string }
    | { ok: false; code: "SESSION_NOT_FOUND" | "CHANNEL_BUSY" | "NOT_HUMAN_CONTROLLED" | "ACTION_INFLIGHT" }
  > {
    // Sem fallback para activeFor: ensureSession null = canal de outra
    // instância; a entrada local velha não pode executar input.
    let session = await this.ensureSession(conversationId, userId);
    let ephemeral: ComputerSession | null = null;
    if (!session) {
      // Canal de tela em outra instância (lease renovado pelo stream):
      // input NÃO espera o lease — attach efêmero no mesmo browser,
      // reaproveitado entre ações (cache quente) em vez de um attach CDP
      // novo por clique/scroll/tecla.
      const record = await this.store.findLiveByConversation(conversationId);
      if (!record || record.userId !== userId) {
        return { ok: false, code: "SESSION_NOT_FOUND" };
      }
      if (record.controller !== "human") return { ok: false, code: "NOT_HUMAN_CONTROLLED" };
      ephemeral = await this.attachForHumanInput(record, conversationId, userId);
      if (!ephemeral) return { ok: false, code: "CHANNEL_BUSY" };
      session = ephemeral;
    }
    const record = await this.store.get(session.id);
    if (!isLiveRecord(record) || record.controller !== "human") {
      if (ephemeral) this.scheduleEphemeralInputEviction(session.id);
      return {
        ok: false,
        code: isLiveRecord(record) ? "NOT_HUMAN_CONTROLLED" : "SESSION_NOT_FOUND",
      };
    }
    const actionId = `act-${randomUUID()}`;
    if (
      !(await this.store.setHumanActionInflight(
        session.id,
        this.now() + this.humanActionTtlMs,
        actionId
      ))
    ) {
      if (ephemeral) this.scheduleEphemeralInputEviction(session.id);
      return { ok: false, code: "ACTION_INFLIGHT" };
    }
    if (ephemeral) this.ephemeralByAction.set(actionId, { session: ephemeral, cached: true });
    return { ok: true, session, actionId };
  }

  /**
   * Attach efêmero de input humano com cache quente por sessão durável.
   * Valida dono/conversa/status a cada reuso e sincroniza o controller
   * com o registro durável; attach morto é descartado e refeito.
   */
  private async attachForHumanInput(
    record: SessionRecord,
    conversationId: string,
    userId: string
  ): Promise<ComputerSession | null> {
    const cached = this.ephemeralInputCache.get(record.id);
    if (
      cached &&
      cached.conversationId === conversationId &&
      cached.userId === userId &&
      cached.session.snapshot().status === "ready"
    ) {
      if (cached.timer) {
        clearTimeout(cached.timer);
        cached.timer = null;
      }
      const snapController = cached.session.snapshot().controller;
      if (snapController !== record.controller) {
        cached.session.compareAndSetController(snapController, record.controller);
      }
      return cached.session;
    }
    if (cached) this.evictEphemeralInput(record.id);
    const session = await this.attachForAction(conversationId, userId);
    if (!session) return null;
    this.ephemeralInputCache.set(record.id, {
      session,
      conversationId,
      userId,
      timer: null,
    });
    return session;
  }

  /** FIM de ação humana: libera PELO TOKEN (ação antiga não afeta a nova). */
  async endHumanAction(
    sessionId: string,
    actionId: string
  ): Promise<{ controller: ComputerController | null }> {
    const ephemeral = this.ephemeralByAction.get(actionId);
    if (ephemeral) {
      this.ephemeralByAction.delete(actionId);
      if (ephemeral.cached) {
        // Fica quente para a próxima ação; expira sozinho por ociosidade
        // (só desanexa — nunca fecha o browser da sessão durável).
        this.scheduleEphemeralInputEviction(sessionId);
      } else {
        await ephemeral.session.close().catch(() => undefined);
      }
    }
    await this.store
      .clearHumanAction(sessionId, actionId)
      .catch(() => undefined);
    const record = await this.store.get(sessionId).catch(() => null);
    return { controller: isLiveRecord(record) ? record.controller : null };
  }

  /**
   * LOCK RENOVÁVEL DE AÇÃO HUMANA COM FENCING TOKEN:
   *  - `actionId` (token exclusivo) é a identidade da ação no store — a
   *    renovação e a liberação são CAS pelo TOKEN;
   *  - renovação em loop durante TODA a execução (navegação pode levar 30s
   *    > TTL fixo), com liberação garantida no finally;
   *  - falha de renovação NÃO é engolida: se o store recusar ou falhar, o
   *    lock foi perdido — a ação é ABORTADA (AbortSignal) e a promise
   *    rejeita com HumanActionLockLostError (nenhum comando CDP depois da
   *    perda do lock; ação antiga nunca interfere na mais recente);
   *  - enquanto o lock está vivo, CAS humano→agente falha (ACTION_INFLIGHT):
   *    o agente NUNCA recebe o controle com ação humana em voo.
   */
  async runHumanAction<T>(
    session: ComputerSession,
    action: (signal: AbortSignal) => Promise<T>,
    actionId: string
  ): Promise<T> {
    const sessionId = session.snapshot().sessionId;
    const abort = new AbortController();
    let renewing = true;
    let lockError: unknown = null;
    const renewal = (async () => {
      while (renewing) {
        await new Promise((resolve) => setTimeout(resolve, this.humanActionRenewIntervalMs).unref?.());
        if (!renewing) break;
        try {
          const renewed = await this.store.renewHumanAction(
            sessionId,
            this.now() + this.humanActionTtlMs,
            actionId
          );
          if (!renewed) {
            lockError = new HumanActionLockLostError("lock expirado ou assumido por ação mais recente.");
            renewing = false;
            abort.abort();
            return;
          }
        } catch (error) {
          // FALHA DE RENOVAÇÃO NÃO É ENGOLIDA: sem confirmação durável do
          // lock, a ação NÃO continua (fail-safe) e nada é mascarado.
          lockError = error;
          renewing = false;
          abort.abort();
          return;
        }
      }
    })();
    const lost = (async () => {
      while (lockError === null && renewing) {
        await new Promise((resolve) => setTimeout(resolve, 25).unref?.());
      }
      if (lockError !== null) throw lockError;
      await new Promise<void>(() => undefined);
    })();
    try {
      return (await Promise.race([action(abort.signal), lost])) as T;
    } finally {
      renewing = false;
      abort.abort();
      await this.store
        .clearHumanAction(sessionId, actionId)
        .catch(() => undefined);
      await renewal.catch(() => undefined);
      lost.catch(() => undefined);
    }
  }

  /** View saneada LOCAL (rápida): NUNCA token, host do provedor ou URL com segredo. */
  view(conversationId?: string, userId?: string): SessionView {
    const provider = this.getProvider();
    const limits = provider.limits();
    const persist = this.store.describe();
    const unconfigured = !provider.isConfigured() ? computeUnconfiguredMessage() : null;
    const entry =
      conversationId && userId
        ? [...this.localSessions.values()].find(
            (e) => e.conversationId === conversationId && e.userId === userId
          ) ?? null
        : null;
    if (!entry) {
      return {
        sessionId: null,
        conversationId: null,
        botId: null,
        provider: null,
        status: "offline",
        controller: "agent",
        createdAt: null,
        leaseExpiresAt: null,
        lastSeenAt: null,
        unitsUsed: 0,
        unitsBudget: toBudget(limits.monthlyBudgetUnits),
        error: unconfigured,
        activeElsewhere: this.localSessions.size > 0 || this.creating > 0,
        elsewhere: (() => {
          const other = [...this.localSessions.values()].find(
            (e) => e.conversationId !== conversationId
          );
          if (!other || !userId) return null;
          return other.userId === userId
            ? {
                conversationId: other.conversationId,
                since: other.session.snapshot().createdAt,
                controller: other.session.snapshot().controller,
                leaseExpiresAt: other.session.snapshot().leaseExpiresAt,
                canTransfer: false,
                blockedBy: "active" as const,
              }
            : {
                conversationId: null, since: null, controller: null,
                leaseExpiresAt: null, canTransfer: false,
                blockedBy: "other_user" as const,
              };
        })(),
        channelOwner: this.localSessions.size > 0 ? "here" : null,
        ...NO_PAGE,
        persist,
        limits,
      };
    }
    const snap = entry.session.snapshot();
    return {
      sessionId: snap.sessionId,
      conversationId: entry.conversationId,
      botId: entry.botId,
      provider: snap.provider,
      status: snap.status,
      controller: snap.controller,
      createdAt: snap.createdAt,
      leaseExpiresAt: snap.leaseExpiresAt,
      lastSeenAt: snap.lastSeenAt,
      unitsUsed: this.unitsFromSnapshot(snap),
      unitsBudget: toBudget(limits.monthlyBudgetUnits),
      error: snap.error ?? unconfigured,
      activeElsewhere: false,
      elsewhere: null,
      channelOwner: "here",
      ...pageFromSnapshot(snap),
      persist,
      limits,
    };
  }

  /** View DURÁVEL (fonte entre instâncias) — usada pelas rotas do Chat. */
  async durableView(conversationId?: string, userId?: string): Promise<SessionView> {
    const provider = this.getProvider();
    const limits = provider.limits();
    const persist = this.store.describe();
    const unconfigured = !provider.isConfigured() ? computeUnconfiguredMessage() : null;
    const local = this.activeFor(conversationId, userId);
    if (local) {
      await this.heartbeat(local, { renewChannel: false }).catch((error) => {
        console.error("[computer/sessionManager] heartbeat da view durável falhou (view segue; próximo acesso reconcilia):", error);
      });
      const snap = local.snapshot();
      const record = await this.store.get(snap.sessionId);
      // Idem durableViewForBot: encerrado no durável = offline, nunca o
      // snapshot local "ready" (card AO VIVO × interior desligado e
      // "Sessão pronta" após encerrar nasciam desta divergência).
      if (record && !isLiveRecord(record)) {
        // Encerrada aqui pode ser transferência: a vaga pode já estar
        // viva em outra conversa — a view nomeia, não diz só offline.
        const elsewhere =
          conversationId && userId
            ? await this.elsewhereInfo(userId, conversationId).catch(() => null)
            : null;
        return {
          sessionId: null, conversationId: null, botId: null, provider: null,
          status: "offline", controller: "agent", createdAt: null,
          leaseExpiresAt: null, lastSeenAt: null, unitsUsed: 0,
          unitsBudget: toBudget(limits.monthlyBudgetUnits), error: unconfigured,
          activeElsewhere: Boolean(elsewhere), elsewhere,
          channelOwner: null, ...NO_PAGE, persist, limits,
        };
      }
      return {
        sessionId: snap.sessionId,
        conversationId: conversationId ?? null,
        botId: this.localSessions.get(local.id)?.botId ?? null,
        provider: snap.provider,
        status: record && isLiveRecord(record) ? record.status : snap.status,
        controller: record?.controller ?? snap.controller,
        createdAt: snap.createdAt,
        leaseExpiresAt: record?.leaseExpiresAt ?? snap.leaseExpiresAt,
        lastSeenAt: Math.max(snap.lastSeenAt, record?.lastSeenAt ?? 0),
        unitsUsed: record?.unitsUsed ?? this.unitsFromSnapshot(snap),
        unitsBudget: toBudget(limits.monthlyBudgetUnits),
        error:
          record && isLiveRecord(record) && record.status === "ready" &&
          /CDP perdida/i.test(record.error ?? "")
            ? unconfigured
            : (record?.error ?? snap.error ?? unconfigured),
        activeElsewhere: false,
        elsewhere: null,
        channelOwner: this.channelOwnerOf(record),
        // Página só é conhecida quando o canal vivo é DESTA instância;
        // snapshot local velho não inventa a página atual do dono.
        ...(this.channelOwnerOf(record) === "here" ? pageFromSnapshot(snap) : NO_PAGE),
        persist,
        limits,
      };
    }
    const record = conversationId ? await this.store.findLiveByConversation(conversationId) : null;
    if (record && userId && record.userId === userId) {
      return {
        sessionId: record.id,
        conversationId: conversationId ?? null,
        botId: record.botId,
        provider: record.provider,
        status: record.status,
        controller: record.controller,
        createdAt: record.createdAt,
        leaseExpiresAt: record.leaseExpiresAt,
        lastSeenAt: record.lastSeenAt,
        unitsUsed: record.unitsUsed,
        unitsBudget: toBudget(limits.monthlyBudgetUnits),
        error:
          record.status === "ready" && /CDP perdida/i.test(record.error ?? "")
            ? unconfigured
            : (record.error ?? unconfigured),
        activeElsewhere: false,
        elsewhere: null,
        channelOwner: this.channelOwnerOf(record),
        ...NO_PAGE,
        persist,
        limits,
      };
    }
    // Sem sessão DESTA conversa: a vaga genérica pode estar viva em
    // outra conversa — dizer "desligado/sem sessão" era a mentira que
    // prendia o usuário (reteste pós-#378). A view nomeia onde está.
    const elsewhere =
      conversationId && userId
        ? await this.elsewhereInfo(userId, conversationId).catch(() => null)
        : null;
    const occupiedByOther =
      Boolean(record && userId && record.userId !== userId) ||
      elsewhere?.blockedBy === "other_user";
    return {
      sessionId: null,
      conversationId: null,
      botId: null,
      provider: null,
      status: "offline",
      controller: "agent",
      createdAt: null,
      leaseExpiresAt: null,
      lastSeenAt: null,
      unitsUsed: 0,
      unitsBudget: toBudget(limits.monthlyBudgetUnits),
      error: unconfigured,
      activeElsewhere: Boolean(elsewhere) || occupiedByOther,
      elsewhere:
        elsewhere ??
        (occupiedByOther
          ? {
              conversationId: null, since: null, controller: null,
              leaseExpiresAt: null, canTransfer: false,
              blockedBy: "other_user" as const,
            }
          : null),
      channelOwner: null,
      ...NO_PAGE,
      persist,
      limits,
    };
  }

  /** Info de conexão autorizada para a UI — endpoints proxy do Plutão apenas. */
  connectionInfoFor(conversationId: string, userId: string): ComputerConnectionInfo | null {
    const session = this.activeFor(conversationId, userId);
    if (!session) return null;
    return session.connectionInfo(
      `/api/computer/${encodeURIComponent(conversationId)}/screen/stream`,
      `/api/computer/${encodeURIComponent(conversationId)}/session/input`
    );
  }
}

function toBudget(units: number): number {
  return units === Number.POSITIVE_INFINITY ? -1 : units;
}

/** P2 — página do snapshot local, saneada p/ view/prompt (sem query/hash). */
function pageFromSnapshot(snap: ComputerSessionSnapshot): {
  pageUrl: string | null;
  pageTitle: string | null;
} {
  return {
    pageUrl:
      snap.pageUrl === "about:blank"
        ? "about:blank"
        : sanitizeUrlForEvidence(snap.pageUrl),
    pageTitle: snap.pageTitle?.trim() ? snap.pageTitle : null,
  };
}

const NO_PAGE = { pageUrl: null, pageTitle: null } as const;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "falha desconhecida";
}

export type UnconfiguredCode =
  | "SELF_HOSTED_ENDPOINT_MISSING"
  | "KERNEL_API_KEY_MISSING"
  | "BROWSERLESS_TOKEN_MISSING";

export function computeUnconfiguredCode(): UnconfiguredCode {
  const kind = providerKindFromEnv();
  return kind === "self-hosted"
    ? "SELF_HOSTED_ENDPOINT_MISSING"
    : kind === "kernel"
      ? "KERNEL_API_KEY_MISSING"
      : "BROWSERLESS_TOKEN_MISSING";
}

export function computeUnconfiguredMessage(code: UnconfiguredCode = computeUnconfiguredCode()): string {
  return code === "SELF_HOSTED_ENDPOINT_MISSING"
    ? "provedor self-hosted selecionado, mas o endpoint do navegador próprio não está configurado"
    : code === "KERNEL_API_KEY_MISSING"
      ? "navegador hospedado (Kernel) exige a chave KERNEL_API_KEY configurada no servidor"
      : "computador remoto exige o token do provedor configurado no servidor";
}

function toReserveReason(error: unknown): "PROVIDER_UNCONFIGURED" | "QUOTA_EXHAUSTED" | "PROVIDER_UNAVAILABLE" {
  if (error instanceof ComputerProviderError) {
    if (error.reason === "QUOTA_EXHAUSTED") return "QUOTA_EXHAUSTED";
    if (error.reason === "PROVIDER_UNCONFIGURED") return "PROVIDER_UNCONFIGURED";
  }
  return "PROVIDER_UNAVAILABLE";
}

export const computerSessions = new ComputerSessionManager();

/** Apenas testes: limpa tudo por `reset` — inclui sessões ativas (sem close de rede). */
export function resetComputerSessionsForTests(): void {
  computerSessions.resetForTests();
}
