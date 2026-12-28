/**
 * Fases 1+4 — STORE DURÁVEL do Computador do Plutão (control plane).
 *
 * SEPARAÇÃO DE PLANOS (correção da auditoria da PR #204):
 *   - CONTROL PLANE: metadados da SESSÃO (reserva única, autorização,
 *     controller, cota, lease, canal) persistidos NO NEON via
 *     `computer_sessions` — atômicos entre instâncias Vercel.
 *   - DATA/LIVE PLANE: o canal vivo do Chromium (conexão CDP, screencast,
 *     input) é LOCAL À INSTÂNCIA que o abriu (`channel_instance`),
 *     re-attachável por lease heartbeat — outra instância assume abrindo
 *     navegador novo (no Free o estado do navegador não é preservado).
 *
 * Duas implementações com SEMÂNTICA IDÊNTICA:
 *   - MemorySessionStore: mesma disciplina de índice único/CAS/conta em um
 *     único objeto — usada nos testes e como fallback honesto.
 *   - NeonSessionStore: SQL cru (db.execute) contra `computer_sessions`;
 *     NÃO cria tabela nem roda migration — se a tabela não existe (42P01)
 *     degrada para memória (ResilientSessionStore) e o schema real fica a
 *     cargo do ChatGPT (ver docs/DB_PROPOSTA_COMPUTER_SESSIONS.md).
 *
 * Garantia da tabela (0041 — índices parciais únicos no PostgreSQL):
 *   - Sessão de bot (bot_id NOT NULL): UMA linha viva por (user_id, bot_id).
 *   - Sessão genérica (bot_id NULL): UMA linha viva por instalação
 *     (`((1)) WHERE closed_at IS NULL AND bot_id IS NULL`) — política da
 *     0031 preservada e separada da equipe de bots.
 */
import { sql } from "drizzle-orm";
import type { Db } from "@plutao/db";
import type {
  ComputerController,
  ComputerProviderKind,
  ComputerSessionStatus,
} from "./provider";

export const LIVE_STATUSES: readonly ComputerSessionStatus[] = ["creating", "ready", "reconnecting"];

export const UNIT_MS = 30_000;
/** Tolerância antes de declarar expirado (mesma do ciclo local). */
export const EXPIRE_TOLERANCE_MS = 5_000;
/** TTL da ação humana em andamento (auto-libera em crash da request). */
export const HUMAN_ACTION_TTL_MS = 5_000;
/**
 * Lease do canal entre instâncias (renovado SÓ por uso real do canal:
 * heartbeat do stream SSE a cada 2s, input, ação do agente).
 * Curto de propósito: a sessão nasce numa instância serverless e o
 * stream quase sempre cai em outra — o espectador só assume o canal
 * quando este lease expira. Com 30s + consulta de estado renovando, o
 * dono sem espectador segurava o canal para sempre e o quadro nunca
 * chegava (reteste 2026-12-15). Consulta de estado NÃO renova.
 */
export const CHANNEL_LEASE_MS = 12_000;

export type SessionRecord = {
  id: string;
  conversationId: string;
  userId: string;
  status: ComputerSessionStatus;
  provider: ComputerProviderKind;
  controller: ComputerController;
  controllerChangedAt: number | null;
  leaseExpiresAt: number;
  lastSeenAt: number;
  unitsUsed: number;
  /** 'YYYY-MM' — contabilidade mensal durável da cota. */
  billingMonth: string;
  channelInstance: string | null;
  channelExpiresAt: number | null;
  humanActionUntil: number | null;
  /** FENCING TOKEN da ação humana em voo — só o dono deste token renova/libera. */
  humanActionToken: string | null;
  error: string | null;
  /** 0041 — bot dono da sessão (NULL = sessão genérica do navegador). */
  botId: string | null;
  /**
   * 0043 — geração do ciclo de vida que AUTORIZOU a reserva (NULL = sessão
   * genérica ou pré-protocolo). Gravada NO MESMO statement do gate; a
   * confirmação pós-createSession exige igualdade com a geração atual do bot.
   */
  authorizedGeneration: number | null;
  createdAt: number;
  closedAt: number | null;
};

export type StoreReserveInput = {
  sessionId: string;
  conversationId: string;
  userId: string;
  provider: ComputerProviderKind;
  leaseExpiresAt: number;
  /** Number.POSITIVE_INFINITY = sem cota monetária (self-hosted). */
  monthlyBudgetUnits: number;
  /**
   * 0041 — Escritório Digital: bot dono da sessão. NULL = sessão genérica
   * do navegador (política da 0031 preservada: 1 viva por instalação).
   * Bot definido → exclusividade por (user_id, bot_id) no PostgreSQL
   * (`computer_sessions_bot_live_uidx`): bots distintos do mesmo usuário
   * trabalham em paralelo.
   */
  botId?: string | null;
};

export type StoreReserveOutcome =
  | {
      ok: true;
      /**
       * 0043 — geração que autorizou a reserva (bot) já persistida NO MESMO
       * statement do gate; `null` para sessão genérica.
       */
      authorizedGeneration: number | null;
    }
  | {
      ok: false;
      reason: "SESSION_LIMIT" | "QUOTA_EXHAUSTED" | "BOT_ARCHIVED";
    };

/**
 * 0042 — Estado do CICLO DE VIDA do bot lido do banco (fencing).
 * `generation` é o token monotônico incrementado a cada transição concluída
 * (arquivar/restaurar); `null` de `getBotLifecycle` = bot inexistente ou de
 * outro usuário. Usado pela CONFIRMAÇÃO DE RESERVA (sessionManager) e pelo
 * FENCING do strict close (rota de ciclo de vida).
 */
export type BotLifecycle = {
  archived: boolean;
  status: string;
  generation: number;
};

/**
 * 0042/0043 — resultado do FENCING ATÔMICO de fechamento
 * (`closeBotSessionFenced`): a verificação da geração e a escrita durável do
 * fechamento são O MESMO statement SQL (sem janela TOCTOU). Falha de
 * persistência NÃO é um resultado — PROPAGA (nunca é declarada como
 * fechamento confirmado).
 */
export type FencedCloseOutcome =
  /** Fechamento durável confirmado neste statement. */
  | "closed"
  /** Registro já encerrado (sweep/operação concorrente) ou inexistente/alheio — idempotente. */
  | "already_closed"
  /** FENCING: a geração do bot mudou — uma transição concorrente venceu e é a dona da higiene. */
  | "fencing_refused";

export type AttachOutcome = "ok" | "BUSY" | "NOT_FOUND";

/**
 * Transferência da vaga genérica (fluxo completo 2026-12-28): fechar a
 * sessão anterior SÓ nas condições seguras, numa escrita atômica.
 * `force` = ação explícita do dono ("encerrar anterior e ligar aqui",
 * com confirmação na tela): dispensa ociosidade e espera de login, mas
 * NUNCA dispensa ownership, controle do agente ou ausência de ação
 * humana em voo — controle humano/outro usuário jamais são roubados.
 */
export type CloseGenericForTransferInput = {
  sessionId: string;
  userId: string;
  /** Conversa que vai receber a vaga; a anterior precisa ser outra. */
  excludeConversationId: string;
  /** Ociosa = canal expirado e sem sinal desde este instante (ms). */
  idleBefore: number;
  force?: boolean;
};

export type StoreDescribe = { mode: "memory" | "neon"; degraded: boolean };

export type RenewPatch = {
  lastSeenAt?: number;
  leaseExpiresAt?: number;
  status?: ComputerSessionStatus;
  /** Unidades CUMULATIVAS do provedor — store mantém o máximo (sem duplicar). */
  unitsUsed?: number;
  error?: string | null;
};

/** Linha de sessão do usuário — leitura saneada (sem canal/token). */
export type UserSessionSummary = {
  id: string;
  conversationId: string;
  status: ComputerSessionStatus;
  provider: ComputerProviderKind;
  controller: ComputerController;
  createdAt: number;
  lastSeenAt: number;
  leaseExpiresAt: number;
  unitsUsed: number;
  error: string | null;
  /** 0041 — bot dono da sessão (NULL = sessão genérica do navegador). */
  botId: string | null;
  closedAt: number | null;
};

function toUserSessionSummary(record: SessionRecord): UserSessionSummary {
  return {
    id: record.id,
    conversationId: record.conversationId,
    status: record.status,
    provider: record.provider,
    controller: record.controller,
    createdAt: record.createdAt,
    lastSeenAt: record.lastSeenAt,
    leaseExpiresAt: record.leaseExpiresAt,
    unitsUsed: record.unitsUsed,
    error: record.error,
    botId: record.botId,
    closedAt: record.closedAt,
  };
}

export type SessionStore = {
  readonly mode: "memory" | "neon";
  describe(): StoreDescribe;
  /**
   * Gate atômico de reserva + cota mensal (exclusividade garantida pelos
   * índices parciais únicos do PostgreSQL — 0041; a memória reproduz a
   * MESMA semântica para testes/fallback).
   */
  tryReserve(input: StoreReserveInput): Promise<StoreReserveOutcome>;
  /**
   * 0042 — Ciclo de vida do bot lido do banco (isArchived/status/generation).
   * `null` = bot inexistente ou de outro usuário (fail-closed no chamador).
   * Falha de consulta PROPAGA — nunca é interpretada como "arquivado" nem
   * como "autorizado".
   */
  getBotLifecycle(userId: string, botId: string): Promise<BotLifecycle | null>;
  /**
   * 0042/0043 — FENCING ATÔMICO de fechamento: fecha a sessão SOMENTE quando,
   * no MESMO statement SQL: a sessão pertence ao (userId, botId), ainda está
   * viva E `agents.lifecycle_generation = expectedGeneration`. Sem consulta
   * de geração seguida de UPDATE separado — sem janela TOCTOU. Falha de
   * persistência PROPAGA.
   */
  closeBotSessionFenced(
    userId: string,
    botId: string,
    sessionId: string,
    expectedGeneration: number
  ): Promise<FencedCloseOutcome>;
  get(id: string): Promise<SessionRecord | null>;
  findLiveByConversation(conversationId: string): Promise<SessionRecord | null>;
  /**
   * 0041 — Sessão viva de um bot específico (dono user_id+bot_id).
   * Fonte de recuperação entre instâncias para a sala do bot no Escritório.
   */
  findLiveByBot(userId: string, botId: string): Promise<SessionRecord | null>;
  /** Sessão genérica viva da instalação (bot_id NULL), se houver. */
  findLiveGeneric(): Promise<SessionRecord | null>;
  /**
   * Fecha a sessão genérica anterior para transferir a vaga, somente se
   * TODAS as guardas seguirem verdadeiras na escrita (CAS): mesmo dono,
   * outra conversa, controller do agente, sem ação humana em voo e —
   * sem `force` — canal expirado/ocioso e sem espera de login pendente
   * na conversa anterior. `false` = nada foi fechado.
   */
  closeGenericForTransfer(input: CloseGenericForTransferInput): Promise<boolean>;
  /**
   * Sessões do usuário (vivas e histórico), mais recentes primeiro.
   * Usado pelo workspace de Navegador — nunca expõe canal nem segredo.
   */
  listByUser(userId: string, limit?: number): Promise<UserSessionSummary[]>;
  /** CAS durável do controle; devolução falha com ação humana em andamento. */
  casController(id: string, from: ComputerController, to: ComputerController): Promise<boolean>;
  /** Marca ação em andamento COM fENCING TOKEN — só este token renova/libera. */
  setHumanActionInflight(id: string, until: number, token: string): Promise<boolean>;
  /**
   * Renova o lock de ação por TOKEN: um CAS explícito — a ação antiga (token
   * diferente, ex. após expirar o TTL e outra ação assumir) NÃO renova o
   * lock da ação mais recente.
   */
  renewHumanAction(id: string, until: number, token: string): Promise<boolean>;
  /**
   * Libera o lock pelo TOKEN: liberações STALE (ação antiga correndo atrás de
   * uma mais recente) não afetam o lock da ação atual.
   */
  clearHumanAction(id: string, token: string): Promise<boolean>;
  /** Dono do canal vivo; steal-só-se-expirado entre instâncias. */
  attachChannel(id: string, instanceId: string, leaseMs: number): Promise<AttachOutcome>;
  renewChannel(id: string, instanceId: string, leaseMs: number): Promise<boolean>;
  releaseChannel(id: string, instanceId: string): Promise<void>;
  renew(id: string, patch: RenewPatch): Promise<SessionRecord | null>;
  close(id: string, status: ComputerSessionStatus, error?: string | null): Promise<void>;
  monthlyUnitsUsed(monthKey: string): Promise<number>;
  sweepExpired(): Promise<number>;
};

export function isLiveStatus(status: ComputerSessionStatus): boolean {
  return (LIVE_STATUSES as readonly string[]).includes(status);
}

export function isLiveRecord(record: SessionRecord | null | undefined): record is SessionRecord {
  return Boolean(record && record.closedAt === null && isLiveStatus(record.status));
}

export function monthKeyOf(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

/* ------------------------------------------------------------------ */
/* Memória — mesmas semânticas, injetável no relógio (testes/fallback) */
/* ------------------------------------------------------------------ */

export class MemorySessionStore implements SessionStore {
  readonly mode = "memory" as const;
  private rows = new Map<string, SessionRecord>();
  private now: () => number;
  /**
   * Guard INJETÁVEL de ciclo de vida do bot (testes/fallback): replica o gate
   * SQL (`FROM agents ... FOR UPDATE` + getBotLifecycle) do NeonSessionStore —
   * MESMA semântica nos dois planos. NULL = sem consulta a bots (comportamento
   * padrão: nenhum bot arquivado, generation 0). A forma antiga `isBotArchived`
   * (boolean) continua aceita por compatibilidade e é normalizada para
   * `{archived, generation: 0}`.
   */
  private hasPendingLoginGate:
    | ((conversationId: string) => boolean | Promise<boolean>)
    | null;
  private botLifecycle:
    | ((input: { userId: string; botId: string }) => BotLifecycle | null | Promise<BotLifecycle | null>)
    | null;

  constructor(
    options: {
      now?: () => number;
      /** Forma nova (0042): devolve o ciclo de vida completo ou null (inexistente/alheio). */
      botLifecycle?: (input: {
        userId: string;
        botId: string;
      }) => BotLifecycle | null | Promise<BotLifecycle | null>;
      /** Forma antiga (rodada 6) — mantida por compatibilidade; vira generation 0. */
      isBotArchived?: (input: { userId: string; botId: string }) => boolean | Promise<boolean>;
      /** Espera de login pendente por conversa (testes; no Neon é JOIN gates/runs). */
      hasPendingLoginGate?: (conversationId: string) => boolean | Promise<boolean>;
    } = {}
  ) {
    this.now = options.now ?? Date.now;
    this.hasPendingLoginGate = options.hasPendingLoginGate ?? null;
    if (options.botLifecycle) {
      this.botLifecycle = options.botLifecycle;
    } else if (options.isBotArchived) {
      const legacy = options.isBotArchived;
      this.botLifecycle = async (input) => ({ archived: await legacy(input), status: "active", generation: 0 });
    } else {
      this.botLifecycle = null;
    }
  }

  /** Ciclo de vida do bot pela MESMA fonte do gate (nunca leitura separada). */
  async getBotLifecycle(userId: string, botId: string): Promise<BotLifecycle | null> {
    if (!this.botLifecycle) return { archived: false, status: "active", generation: 0 };
    return this.botLifecycle({ userId, botId });
  }

  describe(): StoreDescribe {
    return { mode: "memory", degraded: false };
  }

  private sweepRow(row: SessionRecord): boolean {
    if (row.closedAt !== null || !isLiveStatus(row.status)) return false;
    if (row.leaseExpiresAt + EXPIRE_TOLERANCE_MS > this.now()) return false;
    row.status = "expired";
    row.closedAt = this.now();
    this.accountWallClockUnits(row);
    return true;
  }

  private accountWallClockUnits(row: SessionRecord): void {
    if (row.closedAt === null) return;
    const elapsed = Math.max(0, row.closedAt - row.createdAt);
    row.unitsUsed = Math.max(row.unitsUsed, Math.ceil(elapsed / UNIT_MS));
  }

  private sweep(): number {
    let count = 0;
    for (const row of this.rows.values()) {
      if (this.sweepRow(row)) count += 1;
    }
    return count;
  }

  private sumMonth(monthKey: string): number {
    let total = 0;
    for (const row of this.rows.values()) {
      if (row.billingMonth === monthKey) total += row.unitsUsed;
    }
    return total;
  }

  async tryReserve(input: StoreReserveInput): Promise<StoreReserveOutcome> {
    this.sweep();
    // MESMA SEMÂNTICA DO GATE SQL DO NEON (INSERT ... SELECT ... FROM agents
    // ... FOR UPDATE): reserva de bot inexistente/alheio/arquivado é recusada
    // ANTES da verificação de exclusividade — a corrida arquivamento ×
    // reserva é decidida no gate, não em checagens de rota. `null` (bot
    // inexistente/alheio) também recusa — nunca autoriza por omissão.
    // 0043 — a geração que autoriza fica vinculada à reserva NO GATE.
    let authorizedGeneration: number | null = null;
    if (input.botId != null) {
      const life = await this.getBotLifecycle(input.userId, input.botId);
      if (!life || life.archived) return { ok: false, reason: "BOT_ARCHIVED" };
      authorizedGeneration = life.generation;
    }
    // MESMA SEMÂNTICA DOS ÍNDICES PARCIAIS ÚNICOS DO POSTGRESQL (0041):
    //   - botId definido → `computer_sessions_bot_live_uidx`: conflita APENAS
    //     com a sessão viva do MESMO (user_id, bot_id); bots distintos (e
    //     usuários distintos) reservam em paralelo.
    //   - botId NULL → `computer_sessions_single_generic_live_uidx`: conflita
    //     com QUALQUER sessão viva genérica (1 por instalação).
    for (const row of this.rows.values()) {
      if (row.closedAt !== null || !isLiveStatus(row.status)) continue;
      if (input.botId != null) {
        if (row.botId !== null && row.botId === input.botId && row.userId === input.userId) {
          return { ok: false, reason: "SESSION_LIMIT" };
        }
      } else if (row.botId === null) {
        return { ok: false, reason: "SESSION_LIMIT" };
      }
    }
    if (input.monthlyBudgetUnits !== Number.POSITIVE_INFINITY) {
      const used = this.sumMonth(monthKeyOf(this.now()));
      if (used >= input.monthlyBudgetUnits) {
        return { ok: false, reason: "QUOTA_EXHAUSTED" };
      }
    }
    const now = this.now();
    this.rows.set(input.sessionId, {
      id: input.sessionId,
      conversationId: input.conversationId,
      userId: input.userId,
      status: "creating",
      provider: input.provider,
      controller: "agent",
      controllerChangedAt: null,
      leaseExpiresAt: input.leaseExpiresAt,
      lastSeenAt: now,
      unitsUsed: 0,
      billingMonth: monthKeyOf(now),
      channelInstance: null,
      channelExpiresAt: null,
      humanActionUntil: null,
      humanActionToken: null,
      error: null,
      botId: input.botId ?? null,
      authorizedGeneration,
      createdAt: now,
      closedAt: null,
    });
    return { ok: true, authorizedGeneration };
  }

  async get(id: string): Promise<SessionRecord | null> {
    this.sweep();
    const row = this.rows.get(id);
    return row ? { ...row } : null;
  }

  async findLiveByConversation(conversationId: string): Promise<SessionRecord | null> {
    this.sweep();
    for (const row of this.rows.values()) {
      if (row.closedAt === null && isLiveStatus(row.status) && row.conversationId === conversationId) {
        return { ...row };
      }
    }
    return null;
  }

  async findLiveByBot(userId: string, botId: string): Promise<SessionRecord | null> {
    this.sweep();
    for (const row of this.rows.values()) {
      if (
        row.closedAt === null &&
        isLiveStatus(row.status) &&
        row.userId === userId &&
        row.botId === botId
      ) {
        return { ...row };
      }
    }
    return null;
  }

  async findLiveGeneric(): Promise<SessionRecord | null> {
    this.sweep();
    for (const row of this.rows.values()) {
      if (row.closedAt === null && isLiveStatus(row.status) && row.botId === null) {
        return { ...row };
      }
    }
    return null;
  }

  async closeGenericForTransfer(input: CloseGenericForTransferInput): Promise<boolean> {
    this.sweep();
    const row = this.rows.get(input.sessionId);
    if (!isLiveRecord(row)) return false;
    if (row.botId !== null || row.userId !== input.userId) return false;
    if (row.conversationId === input.excludeConversationId) return false;
    if (row.controller !== "agent") return false;
    const now = this.now();
    if (row.humanActionUntil !== null && row.humanActionUntil > now) return false;
    if (!input.force) {
      const channelLive = row.channelExpiresAt !== null && row.channelExpiresAt > now;
      if (channelLive) return false;
      if (row.lastSeenAt > input.idleBefore) return false;
      if (this.hasPendingLoginGate && (await this.hasPendingLoginGate(row.conversationId))) {
        return false;
      }
      // A leitura do gate yielda: re-deriva a linha antes de fechar
      // (controle/ação humana podem ter mudado durante o await).
      const current = this.rows.get(input.sessionId);
      if (!isLiveRecord(current) || current.controller !== "agent") return false;
      if (current.humanActionUntil !== null && current.humanActionUntil > this.now()) return false;
      if (current.channelExpiresAt !== null && current.channelExpiresAt > this.now()) return false;
    }
    await this.close(input.sessionId, "closed", "sessão anterior encerrada para liberar o computador");
    return true;
  }

  async listByUser(userId: string, limit = 20): Promise<UserSessionSummary[]> {
    this.sweep();
    const rows = [...this.rows.values()]
      .filter((row) => row.userId === userId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, Math.max(1, limit));
    return rows.map((row) => toUserSessionSummary({ ...row }));
  }

  async casController(id: string, from: ComputerController, to: ComputerController): Promise<boolean> {
    this.sweep();
    const row = this.rows.get(id);
    if (!isLiveRecord(row)) return false;
    if (row.controller !== from) return false;
    if (
      from === "human" &&
      to === "agent" &&
      row.humanActionUntil !== null &&
      row.humanActionUntil > this.now()
    ) {
      return false;
    }
    row.controller = to;
    row.controllerChangedAt = this.now();
    row.humanActionUntil = null;
    row.humanActionToken = null;
    return true;
  }

  async setHumanActionInflight(id: string, until: number, token: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (!isLiveRecord(row)) return false;
    const now = this.now();
    if (row.controller !== "human") return false;
    if (row.humanActionUntil !== null && row.humanActionUntil > now) return false;
    row.humanActionUntil = until;
    row.humanActionToken = token;
    return true;
  }

  async renewHumanAction(id: string, until: number, token: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (!isLiveRecord(row) || row.controller !== "human") return false;
    if (row.humanActionToken !== token) return false;
    row.humanActionUntil = Math.max(row.humanActionUntil ?? 0, until);
    return true;
  }

  async clearHumanAction(id: string, token: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.humanActionToken !== token) return false;
    row.humanActionUntil = null;
    row.humanActionToken = null;
    return true;
  }

  async attachChannel(id: string, instanceId: string, leaseMs: number): Promise<AttachOutcome> {
    const row = this.rows.get(id);
    if (!isLiveRecord(row)) return "NOT_FOUND";
    const now = this.now();
    if (
      row.channelInstance !== null &&
      row.channelInstance !== instanceId &&
      row.channelExpiresAt !== null &&
      row.channelExpiresAt > now
    ) {
      return "BUSY";
    }
    row.channelInstance = instanceId;
    row.channelExpiresAt = now + leaseMs;
    return "ok";
  }

  async renewChannel(id: string, instanceId: string, leaseMs: number): Promise<boolean> {
    const row = this.rows.get(id);
    if (!isLiveRecord(row)) return false;
    if (row.channelInstance !== instanceId) return false;
    row.channelExpiresAt = this.now() + leaseMs;
    return true;
  }

  async releaseChannel(id: string, instanceId: string): Promise<void> {
    const row = this.rows.get(id);
    if (row && row.channelInstance === instanceId) {
      row.channelInstance = null;
      row.channelExpiresAt = null;
    }
  }

  async renew(id: string, patch: RenewPatch): Promise<SessionRecord | null> {
    const row = this.rows.get(id);
    if (!isLiveRecord(row)) return null;
    if (patch.lastSeenAt !== undefined) row.lastSeenAt = Math.max(row.lastSeenAt, patch.lastSeenAt);
    if (patch.leaseExpiresAt !== undefined) row.leaseExpiresAt = Math.max(row.leaseExpiresAt, patch.leaseExpiresAt);
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.unitsUsed !== undefined) row.unitsUsed = Math.max(row.unitsUsed, patch.unitsUsed);
    if (patch.error !== undefined) row.error = patch.error;
    return { ...row };
  }

  async close(id: string, status: ComputerSessionStatus, error?: string | null): Promise<void> {
    const row = this.rows.get(id);
    if (!row || row.closedAt !== null) return;
    row.status = status;
    row.closedAt = this.now();
    row.humanActionUntil = null;
    row.humanActionToken = null;
    row.channelInstance = null;
    row.channelExpiresAt = null;
    this.accountWallClockUnits(row);
    if (error) row.error = error;
  }

  /**
   * 0042/0043 — FENCING de fechamento no Memory store (mesma semântica do
   * statement único do Neon). Guard SÍNCRONO: a leitura da geração, a
   * decisão e a escrita do fechamento acontecem na MESMA seção síncrona —
   * nenhum microtask entra entre o gate e o close (equivalente à CTE
   * atômica do Neon, que bloqueia e reavalia no banco). Guard assíncrona
   * (apenas testes/legado): a leitura yielda e pode ENVELHECER (devolver
   * geração capturada antes de uma transição concorrente) — FAIL-SAFE: o
   * valor capturado antes do yield NUNCA decide; relê DEPOIS do await e
   * decide com a leitura mais recente, re-derivando o estado da linha
   * (fechamento concorrente durante a leitura vira `already_closed`,
   * idempotente). Quem não garante atomicidade não autoriza fechamento com
   * geração potencialmente obsoleta. Falha de `getBotLifecycle` PROPAGA.
   */
  async closeBotSessionFenced(
    userId: string,
    botId: string,
    sessionId: string,
    expectedGeneration: number
  ): Promise<FencedCloseOutcome> {
    this.sweep();
    const row = this.rows.get(sessionId);
    if (!row || row.userId !== userId || row.botId !== botId) return "already_closed";
    if (row.closedAt !== null) return "already_closed";
    if (botId != null) {
      const readLifecycle = (): BotLifecycle | null | Promise<BotLifecycle | null> =>
        this.botLifecycle
          ? this.botLifecycle({ userId, botId })
          : ({ archived: false, status: "active", generation: 0 } as BotLifecycle);
      const isPromise = (value: unknown): value is Promise<BotLifecycle | null> =>
        typeof (value as PromiseLike<unknown> | null | undefined)?.then === "function";
      const first = readLifecycle();
      if (!isPromise(first)) {
        // Decisão com valor lido SEM yield: a seção é atômica no event loop.
        const current = this.rows.get(sessionId);
        if (!current || current.userId !== userId || current.botId !== botId) return "already_closed";
        if (current.closedAt !== null) return "already_closed";
        if (!first || first.generation !== expectedGeneration) return "fencing_refused";
      } else {
        await first;
        // O valor de `first` foi capturado antes do yield e pode ser STALE:
        // relê e decide com a leitura MAIS RECENTE (fail-safe).
        const second = readLifecycle();
        const life = isPromise(second) ? await second : second;
        const current = this.rows.get(sessionId);
        if (!current || current.userId !== userId || current.botId !== botId) return "already_closed";
        if (current.closedAt !== null) return "already_closed";
        if (!life || life.generation !== expectedGeneration) return "fencing_refused";
      }
    }
    // `close` aplica a mutação sincronamente na chamada: nenhum yield entre
    // a decisão do fence e a escrita durável.
    await this.close(sessionId, "closed");
    return "closed";
  }

  async monthlyUnitsUsed(monthKey: string): Promise<number> {
    this.sweep();
    return this.sumMonth(monthKey);
  }

  async sweepExpired(): Promise<number> {
    return this.sweep();
  }

  /** Apenas testes: esvazia o store. */
  resetForTests(): void {
    this.rows.clear();
  }
}

/* ------------------------------------------------------------------ */
/* Neon — SQL cru via db.execute (sem migration, sem DDL)              */
/* ------------------------------------------------------------------ */

function pgCode(error: unknown): string | null {
  const direct = (error as { code?: string } | null)?.code;
  if (typeof direct === "string") return direct;
  const cause = (error as { cause?: { code?: string } } | null)?.cause?.code;
  return typeof cause === "string" ? cause : null;
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type Row = Record<string, unknown>;

function toMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return new Date(value).getTime();
  if (typeof value === "number") return value;
  return 0;
}

function toRecord(row: Row): SessionRecord {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    userId: String(row.user_id),
    status: row.status as ComputerSessionStatus,
    provider: row.provider as ComputerProviderKind,
    controller: row.controller as ComputerController,
    controllerChangedAt: row.controller_changed_at ? toMs(row.controller_changed_at) : null,
    leaseExpiresAt: toMs(row.lease_expires_at),
    lastSeenAt: toMs(row.last_seen_at),
    unitsUsed: Number(row.units_used ?? 0),
    billingMonth: String(row.billing_month),
    channelInstance:
      row.channel_instance === null || row.channel_instance === undefined
        ? null
        : String(row.channel_instance),
    channelExpiresAt: row.channel_expires_at ? toMs(row.channel_expires_at) : null,
    humanActionUntil: row.human_action_until ? toMs(row.human_action_until) : null,
    humanActionToken:
      row.human_action_token === null || row.human_action_token === undefined
        ? null
        : String(row.human_action_token),
    error: row.error === null || row.error === undefined ? null : String(row.error),
    botId:
      row.bot_id === null || row.bot_id === undefined ? null : String(row.bot_id),
    authorizedGeneration:
      row.authorized_generation === null || row.authorized_generation === undefined
        ? null
        : Number(row.authorized_generation),
    createdAt: toMs(row.created_at),
    closedAt: row.closed_at === null || row.closed_at === undefined ? null : toMs(row.closed_at),
  };
}

export class NeonSessionStore implements SessionStore {
  readonly mode = "neon" as const;
  private tableExistsCache: boolean | null = null;

  constructor(private readonly db: () => Db) {}

  describe(): StoreDescribe {
    return { mode: "neon", degraded: this.tableExistsCache === false };
  }

  /** Erro de tabela ausente (migration ainda não aplicada pelo ChatGPT). */
  async assertTable(): Promise<void> {
    if (this.tableExistsCache !== null && this.tableExistsCache) return;
    const result = (await this.db().execute(
      sql`SELECT to_regclass('public.computer_sessions') AS reg`
    )) as unknown as { rows: Row[] };
    const reg = result.rows?.[0]?.reg;
    this.tableExistsCache = reg !== null && reg !== undefined;
    if (!this.tableExistsCache) {
      const error = new Error('relation "computer_sessions" does not exist') as Error & { code?: string };
      error.code = "42P01";
      throw error;
    }
  }

  /**
   * 0042 — Ciclo de vida do bot lido do banco. Falha PROPAGA (fail-closed):
   * nunca é interpretada como "arquivado" nem como "autorizado". Retorna
   * `null` para bot inexistente ou de outro usuário.
   */
  async getBotLifecycle(userId: string, botId: string): Promise<BotLifecycle | null> {
    await this.assertTable();
    const result = (await this.db().execute(sql`
      SELECT is_archived, status, lifecycle_generation
      FROM agents
      WHERE id = ${botId}::uuid AND user_id = ${userId}::uuid
      LIMIT 1
    `)) as unknown as { rows: Row[] };
    const row = result.rows?.[0];
    if (!row) return null;
    return {
      archived: row.is_archived === true,
      status: String(row.status ?? ""),
      generation: Number(row.lifecycle_generation ?? 0),
    };
  }

  async tryReserve(input: StoreReserveInput): Promise<StoreReserveOutcome> {
    await this.assertTable();
    await this.sweepExpired();
    const nowMs = Date.now();
    // 0043 — geração que autorizou a reserva (bot); `null` = genérica.
    let authorizedGeneration: number | null = null;
    try {
      if (input.botId != null) {
        // GATE DE BOT (0041 + 0042) — exclusividade E validade do bot em UMA
        // instrução atômica COM LOCK DE LINHA:
        //
        //   INSERT ... SELECT ... FROM agents a
        //     WHERE a.id = bot AND a.user_id = usuário
        //       AND a.is_archived = false AND a.status = 'active'
        //     FOR UPDATE OF a
        //
        // Por que `FOR UPDATE` e não apenas o WHERE (rodada 7): sob READ
        // COMMITTED, um EXISTS/WHERE sem lock avalia o SNAPSHOT do statement —
        // um `UPDATE agents SET is_archived=true` concorrente que comita no
        // meio não é visto e a reserva seria autorizada com leitura ANTIGA do
        // estado do bot. Com `FOR UPDATE`:
        //   1. o SELECT BLOQUEIA no lock de linha do arquivamento (e vice-
        //      versa: o arquivamento bloqueia no lock da reserva) — as duas
        //      operações se serializam na MESMA fila do PostgreSQL;
        //   2. ao adquirir o lock, o PostgreSQL REAVALIA a linha com a versão
        //      mais recente (EvalPlanQual) — se o arquivamento comitou, o
        //      predicado `is_archived = false` falha e a linha some: 0 linhas
        //      → BOT_ARCHIVED, nenhuma sessão criada;
        //   3. se a reserva venceu a fila, o arquivamento captura a sessão
        //      viva DEPOIS do commit e a encerra (protocolo commit → strict
        //      close → revert da rota de bots).
        // Nenhuma transação fica aberta durante chamada ao provedor: este é
        // um statement único em autocommit — o lock só vive o tempo do INSERT.
        // 0043 — a geração que AUTORIZA a reserva é gravada NO MESMO
        // statement (`authorized_generation` = a.lifecycle_generation): fica
        // vinculada duravelmente à reserva; a confirmação pós-createSession
        // exige igualdade com a geração ATUAL do bot.
        const result = (await this.db().execute(sql`
          INSERT INTO computer_sessions
            (id, conversation_id, user_id, status, provider, controller,
             lease_expires_at, last_seen_at, units_used, billing_month, bot_id,
             authorized_generation, created_at)
          SELECT
            ${input.sessionId}, ${input.conversationId}, ${input.userId},
            'creating', ${input.provider}, 'agent',
            ${new Date(input.leaseExpiresAt)}, ${new Date(nowMs)}, 0,
            ${monthKeyOf(nowMs)}, a.id, a.lifecycle_generation, ${new Date(nowMs)}
          FROM agents a
          WHERE a.id = ${input.botId}::uuid
            AND a.user_id = ${input.userId}::uuid
            AND a.is_archived = false
            AND a.status = 'active'
          FOR UPDATE OF a
          -- PostgreSQL nao permite referenciar a tabela-fonte no RETURNING de
          -- INSERT...SELECT; a coluna-destino authorized_generation ja contem
          -- exatamente a.lifecycle_generation da linha inserida.
          RETURNING id, authorized_generation
        `)) as unknown as { rows: Row[] };
        if (Number(result.rows?.length ?? 0) === 0) {
          return { ok: false, reason: "BOT_ARCHIVED" };
        }
        authorizedGeneration = Number(result.rows[0].authorized_generation ?? 0);
      } else {
        // GATE GENÉRICO (0041) — política da 0031 preservada (1 viva por
        // instalação), garantida pelo índice parcial único: 23505 →
        // SESSION_LIMIT de qualquer instância Vercel. Sem interação com
        // `agents` — sessões genéricas não têm bot.
        await this.db().execute(sql`
          INSERT INTO computer_sessions
            (id, conversation_id, user_id, status, provider, controller,
             lease_expires_at, last_seen_at, units_used, billing_month, bot_id, created_at)
          VALUES (
            ${input.sessionId}, ${input.conversationId}, ${input.userId},
            'creating', ${input.provider}, 'agent',
            ${new Date(input.leaseExpiresAt)}, ${new Date(nowMs)}, 0,
            ${monthKeyOf(nowMs)}, NULL, ${new Date(nowMs)}
          )
        `);
      }
    } catch (error) {
      if (pgCode(error) === "23505") return { ok: false, reason: "SESSION_LIMIT" };
      throw error;
    }
    if (input.monthlyBudgetUnits !== Number.POSITIVE_INFINITY) {
      const used = await this.monthlyUnitsUsed(monthKeyOf(nowMs));
      if (used >= input.monthlyBudgetUnits) {
        await this.close(input.sessionId, "closed", "cota mensal esgotada no momento da reserva");
        return { ok: false, reason: "QUOTA_EXHAUSTED" };
      }
    }
    return { ok: true, authorizedGeneration };
  }

  async get(id: string): Promise<SessionRecord | null> {
    const result = (await this.db().execute(
      sql`SELECT * FROM computer_sessions WHERE id = ${id} LIMIT 1`
    )) as unknown as { rows: Row[] };
    const row = result.rows?.[0];
    return row ? toRecord(row) : null;
  }

  async findLiveByConversation(conversationId: string): Promise<SessionRecord | null> {
    await this.sweepExpired();
    const result = (await this.db().execute(sql`
      SELECT * FROM computer_sessions
      WHERE conversation_id = ${conversationId} AND closed_at IS NULL
        AND status IN ('creating', 'ready', 'reconnecting')
      ORDER BY created_at DESC LIMIT 1
    `)) as unknown as { rows: Row[] };
    const row = result.rows?.[0];
    return row ? toRecord(row) : null;
  }

  async findLiveByBot(userId: string, botId: string): Promise<SessionRecord | null> {
    await this.sweepExpired();
    const result = (await this.db().execute(sql`
      SELECT * FROM computer_sessions
      WHERE user_id = ${userId} AND bot_id = ${botId} AND closed_at IS NULL
        AND status IN ('creating', 'ready', 'reconnecting')
      ORDER BY created_at DESC LIMIT 1
    `)) as unknown as { rows: Row[] };
    const row = result.rows?.[0];
    return row ? toRecord(row) : null;
  }

  async findLiveGeneric(): Promise<SessionRecord | null> {
    await this.assertTable();
    await this.sweepExpired();
    const result = (await this.db().execute(sql`
      SELECT * FROM computer_sessions
      WHERE bot_id IS NULL AND closed_at IS NULL
        AND status IN ('creating', 'ready', 'reconnecting')
      ORDER BY created_at DESC LIMIT 1
    `)) as unknown as { rows: Row[] };
    const row = result.rows?.[0];
    return row ? toRecord(row) : null;
  }

  /**
   * Fechamento p/ transferência em UM statement: todas as guardas são
   * predicados do UPDATE (sem janela TOCTOU entre ler e fechar).
   * Espera de login pendente = gate pending de login do run da conversa
   * anterior ainda não expirado. Contabilização igual ao close().
   */
  async closeGenericForTransfer(input: CloseGenericForTransferInput): Promise<boolean> {
    await this.assertTable();
    const idleGuard = input.force
      ? sql``
      : sql`AND (channel_expires_at IS NULL OR channel_expires_at <= now())
            AND last_seen_at <= ${new Date(input.idleBefore)}
            AND NOT EXISTS (
              SELECT 1 FROM gates g
              JOIN runs r ON r.id = g.run_id
              WHERE r.conversation_id::text = computer_sessions.conversation_id
                AND g.status = 'pending'
                AND g.kind IN ('login_password', 'login_code', 'manual_login')
                AND (g.expires_at IS NULL OR g.expires_at > now())
            )`;
    const result = (await this.db().execute(sql`
      UPDATE computer_sessions
      SET status = 'closed', closed_at = now(), human_action_until = NULL,
          human_action_token = NULL,
          channel_instance = NULL, channel_expires_at = NULL,
          units_used = GREATEST(
            units_used,
            CEIL(EXTRACT(EPOCH FROM (now() - created_at)) / ${UNIT_MS / 1000})::int
          ),
          error = 'sessão anterior encerrada para liberar o computador'
      WHERE id = ${input.sessionId}
        AND user_id = ${input.userId}
        AND bot_id IS NULL
        AND conversation_id <> ${input.excludeConversationId}
        AND controller = 'agent'
        AND (human_action_until IS NULL OR human_action_until <= now())
        AND closed_at IS NULL
        AND status IN ('creating', 'ready', 'reconnecting')
        ${idleGuard}
      RETURNING id
    `)) as unknown as { rows: Row[] };
    return Number(result.rows?.length ?? 0) > 0;
  }

  async listByUser(userId: string, limit = 20): Promise<UserSessionSummary[]> {
    await this.assertTable();
    await this.sweepExpired();
    const safeLimit = Math.min(50, Math.max(1, Math.trunc(limit)));
    const result = (await this.db().execute(sql`
      SELECT * FROM computer_sessions
      WHERE user_id = ${userId}
      ORDER BY created_at DESC LIMIT ${safeLimit}
    `)) as unknown as { rows: Row[] };
    return (result.rows ?? []).map((row) => toUserSessionSummary(toRecord(row)));
  }

  async casController(
    id: string,
    from: ComputerController,
    to: ComputerController
  ): Promise<boolean> {
    await this.assertTable();
    const inflightGuard =
      from === "human"
        ? sql` AND (human_action_until IS NULL OR human_action_until < now())`
        : sql``;
    const result = (await this.db().execute(sql`
      UPDATE computer_sessions
      SET controller = ${to}, controller_changed_at = now(),
          human_action_until = NULL, human_action_token = NULL
      WHERE id = ${id} AND controller = ${from} AND closed_at IS NULL${inflightGuard}
      RETURNING id
    `)) as unknown as { rows: Row[] };
    return Number(result.rows?.length ?? 0) > 0;
  }

  async setHumanActionInflight(id: string, until: number, token: string): Promise<boolean> {
    const result = (await this.db().execute(sql`
      UPDATE computer_sessions
      SET human_action_until = ${new Date(until)}, human_action_token = ${token}
      WHERE id = ${id} AND closed_at IS NULL AND controller = 'human'
        AND (human_action_until IS NULL OR human_action_until < now())
      RETURNING id
    `)) as unknown as { rows: Row[] };
    return Number(result.rows?.length ?? 0) > 0;
  }

  async renewHumanAction(id: string, until: number, token: string): Promise<boolean> {
    const result = (await this.db().execute(sql`
      UPDATE computer_sessions
      SET human_action_until = ${new Date(until)}
      WHERE id = ${id} AND closed_at IS NULL AND controller = 'human'
        AND human_action_token = ${token}
      RETURNING id
    `)) as unknown as { rows: Row[] };
    return Number(result.rows?.length ?? 0) > 0;
  }

  async clearHumanAction(id: string, token: string): Promise<boolean> {
    const result = (await this.db().execute(sql`
      UPDATE computer_sessions
      SET human_action_until = NULL, human_action_token = NULL
      WHERE id = ${id} AND human_action_token = ${token}
      RETURNING id
    `)) as unknown as { rows: Row[] };
    return Number(result.rows?.length ?? 0) > 0;
  }

  async attachChannel(id: string, instanceId: string, leaseMs: number): Promise<AttachOutcome> {
    const record = await this.get(id);
    if (!isLiveRecord(record)) return "NOT_FOUND";
    if (
      record.channelInstance !== null &&
      record.channelInstance !== instanceId &&
      record.channelExpiresAt !== null &&
      record.channelExpiresAt > Date.now()
    ) {
      return "BUSY";
    }
    // Condicional no UPDATE: só assume o canal se continuar livre/expirado.
    const result = (await this.db().execute(sql`
      UPDATE computer_sessions
      SET channel_instance = ${instanceId},
          channel_expires_at = now() + ${leaseMs} * interval '1 millisecond'
      WHERE id = ${id} AND closed_at IS NULL
        AND (channel_instance IS NULL OR channel_instance = ${instanceId}
             OR channel_expires_at < now())
      RETURNING id
    `)) as unknown as { rows: Row[] };
    return Number(result.rows?.length ?? 0) > 0 ? "ok" : "BUSY";
  }

  async renewChannel(id: string, instanceId: string, leaseMs: number): Promise<boolean> {
    const result = (await this.db().execute(sql`
      UPDATE computer_sessions
      SET channel_expires_at = now() + ${leaseMs} * interval '1 millisecond',
          last_seen_at = now()
      WHERE id = ${id} AND channel_instance = ${instanceId} AND closed_at IS NULL
      RETURNING id
    `)) as unknown as { rows: Row[] };
    return Number(result.rows?.length ?? 0) > 0;
  }

  async releaseChannel(id: string, instanceId: string): Promise<void> {
    await this.db().execute(sql`
      UPDATE computer_sessions
      SET channel_instance = NULL, channel_expires_at = NULL
      WHERE id = ${id} AND channel_instance = ${instanceId}
    `);
  }

  async renew(id: string, patch: RenewPatch): Promise<SessionRecord | null> {
    await this.assertTable();
    // Contabilidade sem duplicação: GREATEST mantém o maior valor cumulativo
    // informado pelo dono do canal (só há um dono por lease).
    const result = (await this.db().execute(sql`
      UPDATE computer_sessions
      SET last_seen_at = GREATEST(last_seen_at, COALESCE(${patch.lastSeenAt !== undefined ? new Date(patch.lastSeenAt) : null}, last_seen_at)),
          lease_expires_at = GREATEST(lease_expires_at, COALESCE(${patch.leaseExpiresAt !== undefined ? new Date(patch.leaseExpiresAt) : null}, lease_expires_at)),
          units_used = GREATEST(units_used, COALESCE(${patch.unitsUsed !== undefined ? Math.max(0, Math.floor(patch.unitsUsed)) : null}, units_used)),
          status = COALESCE(${patch.status ?? null}, status),
          error = CASE WHEN ${patch.error === null} THEN NULL ELSE COALESCE(${patch.error !== undefined ? patch.error : null}, error) END
      WHERE id = ${id} AND closed_at IS NULL
      RETURNING *
    `)) as unknown as { rows: Row[] };
    const row = result.rows?.[0];
    return row ? toRecord(row) : null;
  }

  async close(id: string, status: ComputerSessionStatus, error?: string | null): Promise<void> {
    // Contabiliza o consumo real mesmo sem heartbeat: qualquer fechamento
    // (explicito, erro ou sweep) garante no ledger as unidades de tempo de
    // parede decorridas (created_at → now), sem depender da instância dona.
    await this.db().execute(sql`
      UPDATE computer_sessions
      SET status = ${status}, closed_at = now(), human_action_until = NULL,
          human_action_token = NULL,
          channel_instance = NULL, channel_expires_at = NULL,
          units_used = GREATEST(
            units_used,
            CEIL(EXTRACT(EPOCH FROM (now() - created_at)) / ${UNIT_MS / 1000})::int
          ),
          error = COALESCE(${error ?? null}, error)
      WHERE id = ${id} AND closed_at IS NULL
    `);
  }

  async monthlyUnitsUsed(monthKey: string): Promise<number> {
    const result = (await this.db().execute(sql`
      SELECT COALESCE(SUM(units_used), 0) AS used FROM computer_sessions
      WHERE billing_month = ${monthKey}
    `)) as unknown as { rows: Row[] };
    return Number(result.rows?.[0]?.used ?? 0);
  }

  /**
   * 0042/0043 — FENCING ATÔMICO de fechamento. UM ÚNICO statement SQL
   * (CTE com SELECT...FOR UPDATE + UPDATE — ver comentário no corpo):
   *
   *   WITH gate AS (SELECT ... FROM agents WHERE gen = expected FOR UPDATE)
   *   UPDATE computer_sessions cs ... FROM gate WHERE cs viva E do bot
   *
   * A verificação da geração e a escrita durável do fechamento são A MESMA
   * operação — sem janela TOCTOU entre "consultar geração" e "fechar". Sob
   * READ COMMITTED, uma transição que comita antes do snapshot do statement
   * é vista (fencing recusa); se comitar DEPOIS, o FOR UPDATE da CTE BLOQUEIA
   * e o EvalPlanQual reavalia a geração com a versão mais recente — geração
   * divergente → 0 linhas (fencing_refused), e a transição nova captura/fecha
   * as sessões dela com a própria geração (protocolo commit → captura →
   * strict close). Contabilização de cotas idêntica ao `close()` (GREATEST
   * wall-clock). 0 linhas → leitura de apoio apenas para DISTINGUIR o motivo
   * (nada aqui autoriza escrita). Falha de persistência PROPAGA.
   */
  async closeBotSessionFenced(
    userId: string,
    botId: string,
    sessionId: string,
    expectedGeneration: number
  ): Promise<FencedCloseOutcome> {
    await this.assertTable();
    // CTE com FOR UPDATE (rodada 8, corrigido): um UPDATE...FROM simples NAO
    // bloqueia nem reavalia a linha de `agents` alterada por uma transicao
    // concorrente — o fence poderia fechar com geracao STALE (provo em teste
    // pg com barreira). O SELECT ... FOR UPDATE dentro da CTE BLOQUEIA no
    // lock de linha da transicao e, ao adquira-lo, o EvalPlanQual REAVALIA
    // `a.lifecycle_generation = expected` com a versao mais recente: se a
    // geracao mudou, a CTE fica vazia e o UPDATE aplica 0 linhas. Statement
    // unico em autocommit — nenhuma transacao aberta durante I/O externo.
    const result = (await this.db().execute(sql`
      WITH gate AS (
        SELECT a.id
        FROM agents a
        WHERE a.id = ${botId}::uuid
          AND a.user_id = ${userId}::uuid
          AND a.lifecycle_generation = ${expectedGeneration}
        FOR UPDATE
      )
      UPDATE computer_sessions cs
      SET status = 'closed', closed_at = now(), human_action_until = NULL,
          human_action_token = NULL,
          channel_instance = NULL, channel_expires_at = NULL,
          units_used = GREATEST(
            units_used,
            CEIL(EXTRACT(EPOCH FROM (now() - cs.created_at)) / ${UNIT_MS / 1000})::int
          )
      FROM gate
      WHERE cs.id = ${sessionId}
        AND cs.user_id = ${userId}
        AND cs.bot_id = ${botId}
        AND cs.closed_at IS NULL
        AND cs.status IN ('creating', 'ready', 'reconnecting')
        AND gate.id = cs.bot_id::uuid
      RETURNING cs.id
    `)) as unknown as { rows: Row[] };
    if (Number(result.rows?.length ?? 0) > 0) return "closed";
    // 0 linhas: distinguir (leitura de apoio — nunca autoriza escrita).
    const probe = (await this.db().execute(sql`
      SELECT cs.closed_at, a.lifecycle_generation
      FROM computer_sessions cs
      LEFT JOIN agents a ON a.id = cs.bot_id::uuid AND a.user_id = cs.user_id::uuid
      WHERE cs.id = ${sessionId} AND cs.user_id = ${userId} AND cs.bot_id = ${botId}
      LIMIT 1
    `)) as unknown as { rows: Row[] };
    const row = probe.rows?.[0];
    if (!row) return "already_closed"; // inexistente/alheio: nada a fazer
    if (row.closed_at !== null && row.closed_at !== undefined) return "already_closed";
    if (Number(row.lifecycle_generation ?? 0) !== expectedGeneration) return "fencing_refused";
    // Viva com geração igual, mas 0 linhas no UPDATE: fechada por concorrência
    // estreita entre o UPDATE e o probe — idempotente.
    return "already_closed";
  }

  async sweepExpired(): Promise<number> {
    // Mesma contabilidade do close(): a sessão abandonada entra no ledger
    // mensal com o tempo de parede consumido antes de perder o status vivo.
    const result = (await this.db().execute(sql`
      UPDATE computer_sessions
      SET status = 'expired', closed_at = now(), human_action_until = NULL,
          human_action_token = NULL,
          channel_instance = NULL, channel_expires_at = NULL,
          units_used = GREATEST(
            units_used,
            CEIL(EXTRACT(EPOCH FROM (now() - created_at)) / ${UNIT_MS / 1000})::int
          )
      WHERE closed_at IS NULL AND status IN ('creating', 'ready', 'reconnecting')
        AND lease_expires_at + ${EXPIRE_TOLERANCE_MS} * interval '1 millisecond' < now()
      RETURNING id
    `)) as unknown as { rows: Row[] };
    return Number(result.rows?.length ?? 0);
  }
}

/* ------------------------------------------------------------------ */
/* Resiliente — Neon com degradação honesta para memória               */
/* ------------------------------------------------------------------ */

/**
 * Wrapper usado pelo gerenciador: tenta o store Neon; se a tabela não
 * existe (42P01) ou o banco não está configurado, degrada UMA vez para
 * memória e passa a reportar `degraded: true` na view (UI informa
 * garantias reduzidas). Nenhum DDL é executado em nenhuma hipótese.
 */
/**
 * Erro tipado quando o control plane durável NÃO está disponível e a política
 * NÃO permite degradar para memória (produção): nenhuma sessão real deve ser
 * aberta sem garantia de exclusividade/cota entre instâncias.
 */
export class PersistenceUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      "Control plane durável indisponível (tabela computer_sessions ausente ou Neon inacessível) — recusando sessão real em produção.",
      cause instanceof Error ? { cause } : { cause: new Error(String(cause)) }
    );
    this.name = "PersistenceUnavailableError";
  }
}

export class ResilientSessionStore implements SessionStore {
  readonly mode = "neon" as const;
  private fallback: SessionStore;
  private degraded = false;
  private primaryNeon: NeonSessionStore | null = null;

  constructor(
    private readonly makeDb: () => Db,
    fallback?: SessionStore,
    private readonly allowDegraded: boolean = process.env.NODE_ENV !== "production"
  ) {
    this.fallback = fallback ?? new MemorySessionStore();
  }

  describe(): StoreDescribe {
    return this.degraded
      ? { mode: "memory", degraded: true }
      : { mode: "neon", degraded: false };
  }

  private isTableMissing(error: unknown): boolean {
    return pgCode(error) === "42P01" || /relation .*computer_sessions.* does not exist/i.test(errMsg(error));
  }

  private isUnusableDbClient(error: unknown): boolean {
    return error instanceof TypeError && /\.execute is not a function/i.test(errMsg(error));
  }

  private primary(): NeonSessionStore {
    if (!this.primaryNeon) this.primaryNeon = new NeonSessionStore(this.makeDb);
    return this.primaryNeon;
  }

  private degrade(error: unknown): void {
    if (!this.allowDegraded) {
      throw new PersistenceUnavailableError(error);
    }
    this.degraded = true;
    console.error(
      "[computer/store] store Neon indisponível — degradando para memória (sem garantia entre instâncias):",
      errMsg(error)
    );
  }

  private async run<T>(
    op: (store: SessionStore) => Promise<T>,
    fallbackOp: (fallback: SessionStore) => Promise<T>
  ): Promise<T> {
    if (this.degraded) {
      // Defesa em profundidade: um estado degradado persistente é inválido
      // fora de dev/test — nenhuma operação pode silenciosamente usar memória.
      if (!this.allowDegraded) throw new PersistenceUnavailableError(new Error("store degradado sem permissão"));
      return fallbackOp(this.fallback);
    }
    try {
      return await op(this.primary());
    } catch (error) {
      // FAIL-CLOSED INCONDICIONAL EM PRODUÇÃO: ANTES de qualquer classificação,
      // sem `allowDegraded` NENHUM erro dá fallback para memória — inclusive
      // 42P01 (tabela ausente), DATABASE_URL ausente, cliente DB indisponível
      // e erro de rede. Fallback em memória é EXCLUSIVO de dev/test.
      if (!this.allowDegraded) {
        throw new PersistenceUnavailableError(error);
      }
      if (
        this.isTableMissing(error) ||
        this.isUnusableDbClient(error) ||
        /DATABASE_URL is not set/i.test(errMsg(error))
      ) {
        this.degrade(error);
        return fallbackOp(this.fallback);
      }
      throw error;
    }
  }

  tryReserve(input: StoreReserveInput) {
    return this.run(
      (store) => store.tryReserve(input),
      (fallback) => fallback.tryReserve(input)
    );
  }

  /** 0042 — falha PROPAGA (fail-closed): nunca vira "arquivado" nem "autorizado". */
  getBotLifecycle(userId: string, botId: string) {
    return this.run(
      (store) => store.getBotLifecycle(userId, botId),
      (fallback) => fallback.getBotLifecycle(userId, botId)
    );
  }

  /** 0042/0043 — fencing atômico de fechamento; falha PROPAGA. */
  closeBotSessionFenced(
    userId: string,
    botId: string,
    sessionId: string,
    expectedGeneration: number
  ) {
    return this.run(
      (store) => store.closeBotSessionFenced(userId, botId, sessionId, expectedGeneration),
      (fallback) => fallback.closeBotSessionFenced(userId, botId, sessionId, expectedGeneration)
    );
  }

  get(id: string) {
    return this.run(
      (store) => store.get(id),
      (fallback) => fallback.get(id)
    );
  }

  findLiveByConversation(conversationId: string) {
    return this.run(
      (store) => store.findLiveByConversation(conversationId),
      (fallback) => fallback.findLiveByConversation(conversationId)
    );
  }

  findLiveByBot(userId: string, botId: string) {
    return this.run(
      (store) => store.findLiveByBot(userId, botId),
      (fallback) => fallback.findLiveByBot(userId, botId)
    );
  }

  findLiveGeneric() {
    return this.run(
      (store) => store.findLiveGeneric(),
      (fallback) => fallback.findLiveGeneric()
    );
  }

  closeGenericForTransfer(input: CloseGenericForTransferInput) {
    return this.run(
      (store) => store.closeGenericForTransfer(input),
      (fallback) => fallback.closeGenericForTransfer(input)
    );
  }

  listByUser(userId: string, limit?: number) {
    return this.run(
      (store) => store.listByUser(userId, limit),
      (fallback) => fallback.listByUser(userId, limit)
    );
  }

  casController(id: string, from: ComputerController, to: ComputerController) {
    return this.run(
      (store) => store.casController(id, from, to),
      (fallback) => fallback.casController(id, from, to)
    );
  }

  setHumanActionInflight(id: string, until: number, token: string) {
    return this.run(
      (store) => store.setHumanActionInflight(id, until, token),
      (fallback) => fallback.setHumanActionInflight(id, until, token)
    );
  }

  renewHumanAction(id: string, until: number, token: string) {
    return this.run(
      (store) => store.renewHumanAction(id, until, token),
      (fallback) => fallback.renewHumanAction(id, until, token)
    );
  }

  clearHumanAction(id: string, token: string) {
    return this.run(
      (store) => store.clearHumanAction(id, token),
      (fallback) => fallback.clearHumanAction(id, token)
    );
  }

  attachChannel(id: string, instanceId: string, leaseMs: number) {
    return this.run(
      (store) => store.attachChannel(id, instanceId, leaseMs),
      (fallback) => fallback.attachChannel(id, instanceId, leaseMs)
    );
  }

  renewChannel(id: string, instanceId: string, leaseMs: number) {
    return this.run(
      (store) => store.renewChannel(id, instanceId, leaseMs),
      (fallback) => fallback.renewChannel(id, instanceId, leaseMs)
    );
  }

  releaseChannel(id: string, instanceId: string) {
    return this.run(
      (store) => store.releaseChannel(id, instanceId),
      (fallback) => fallback.releaseChannel(id, instanceId)
    );
  }

  renew(id: string, patch: RenewPatch) {
    return this.run(
      (store) => store.renew(id, patch),
      (fallback) => fallback.renew(id, patch)
    );
  }

  close(id: string, status: ComputerSessionStatus, error?: string | null) {
    return this.run(
      (store) => store.close(id, status, error),
      (fallback) => fallback.close(id, status, error)
    );
  }

  monthlyUnitsUsed(monthKey: string) {
    return this.run(
      (store) => store.monthlyUnitsUsed(monthKey),
      (fallback) => fallback.monthlyUnitsUsed(monthKey)
    );
  }

  sweepExpired() {
    return this.run(
      (store) => store.sweepExpired(),
      (fallback) => fallback.sweepExpired()
    );
  }
}
