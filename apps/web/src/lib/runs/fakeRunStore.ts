/**
 * FAKE FIEL do RunStorePort para testes de integração sem banco
 * (Fatia A, §5.1: "teste de integração com banco real (fake fiel)").
 *
 * Reproduz as garantias que o serviço depende do Postgres:
 * - transação: commitAppend/createRun aplicam tudo ou nada (rollback
 *   em violação de unique, como o batch/transação real);
 * - CAS (epoch/status/last_seq): não casou → committed:false, nada escrito;
 * - unique (run, seq), unique parcial (run, idempotency_key),
 *   unique parcial 1 gate pending por run, unique parcial 1 run
 *   vigente por conversa — violações lançam erro "unique", como o PG;
 * - serialização de escritas concorrentes (mutex), como o lock de
 *   linha do UPDATE no banco.
 *
 * NÃO é usado em produção: só testes importam este arquivo.
 */
import { isTerminalRunStatus } from "@plutao/domain";
import type {
  CommitAppendInput,
  CreateRunInput,
  GateRecord,
  RunEventRecord,
  RunRecord,
  RunStorePort,
  UpdateRunBudgetCasInput,
} from "./runStore";

/** Igualdade jsonb do PG é semântica (ordem de chave não importa). */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function uniqueError(index: string): Error {
  return new Error(
    `duplicate key value violates unique constraint "${index}" (23505)`
  );
}

export class FakeRunStore implements RunStorePort {
  readonly runs = new Map<string, RunRecord>();
  readonly events: RunEventRecord[] = [];
  readonly gates = new Map<string, GateRecord>();
  /** Falha injetável: próxima escrita lança (prova de falha fechada). */
  failNextWrite: Error | null = null;
  /** Falha injetável: próxima leitura lança. */
  failNextRead: Error | null = null;
  private writeChain: Promise<unknown> = Promise.resolve();
  private clock = 0;

  private now(): Date {
    // Relógio monotônico: createdAt ordenável mesmo em criações rápidas.
    this.clock += 1;
    return new Date(1_800_000_000_000 + this.clock * 1000);
  }

  private async serialized<T>(fn: () => T): Promise<T> {
    const run = this.writeChain.then(fn, fn);
    this.writeChain = run.catch(() => undefined);
    return run;
  }

  private maybeFailRead(): void {
    if (this.failNextRead) {
      const err = this.failNextRead;
      this.failNextRead = null;
      throw err;
    }
  }

  private maybeFailWrite(): void {
    if (this.failNextWrite) {
      const err = this.failNextWrite;
      this.failNextWrite = null;
      throw err;
    }
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    this.maybeFailRead();
    const run = this.runs.get(runId);
    return run ? { ...run } : null;
  }

  async findActiveRunForConversation(
    conversationId: string
  ): Promise<RunRecord | null> {
    this.maybeFailRead();
    const active = [...this.runs.values()]
      .filter(
        (r) => r.conversationId === conversationId && !isTerminalRunStatus(r.status)
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return active[0] ? { ...active[0] } : null;
  }

  async findLatestRunForConversation(
    conversationId: string
  ): Promise<RunRecord | null> {
    this.maybeFailRead();
    const all = [...this.runs.values()]
      .filter((r) => r.conversationId === conversationId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return all[0] ? { ...all[0] } : null;
  }

  async findActiveRunForBot(botId: string): Promise<RunRecord | null> {
    this.maybeFailRead();
    const active = [...this.runs.values()]
      .filter((r) => r.botId === botId && !isTerminalRunStatus(r.status))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return active[0] ? { ...active[0] } : null;
  }

  async findActiveRunWithPendingGateForBot(
    botId: string
  ): Promise<RunRecord | null> {
    this.maybeFailRead();
    const pending = [...this.gates.values()]
      .filter((g) => g.status === "pending")
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    for (const gate of pending) {
      const run = this.runs.get(gate.runId);
      if (run && run.botId === botId && !isTerminalRunStatus(run.status)) {
        return { ...run };
      }
    }
    return null;
  }

  async listActiveRunsForBot(botId: string): Promise<RunRecord[]> {
    this.maybeFailRead();
    return [...this.runs.values()].filter(r=>r.botId===botId&&!isTerminalRunStatus(r.status))
      .sort((a,b)=>b.createdAt.getTime()-a.createdAt.getTime()).map(r=>({...r}));
  }
  async listEvents(runId: string): Promise<RunEventRecord[]> {
    this.maybeFailRead();
    return this.events
      .filter((e) => e.runId === runId)
      .sort((a, b) => a.seq - b.seq)
      .map((e) => ({ ...e }));
  }

  async getPendingGate(runId: string): Promise<GateRecord | null> {
    this.maybeFailRead();
    const gate = [...this.gates.values()].find(
      (g) => g.runId === runId && g.status === "pending"
    );
    return gate ? { ...gate } : null;
  }

  async getGate(gateId: string): Promise<GateRecord | null> {
    this.maybeFailRead();
    const gate = this.gates.get(gateId);
    return gate ? { ...gate } : null;
  }

  async getEventByIdempotencyKey(
    runId: string,
    idempotencyKey: string
  ): Promise<RunEventRecord | null> {
    this.maybeFailRead();
    const event = this.events.find(
      (e) => e.runId === runId && e.idempotencyKey === idempotencyKey
    );
    return event ? { ...event } : null;
  }

  async createRun(input: CreateRunInput): Promise<RunRecord> {
    return this.serialized(() => {
      this.maybeFailWrite();
      if (input.conversationId) {
        const clash = [...this.runs.values()].some(
          (r) =>
            r.conversationId === input.conversationId &&
            !isTerminalRunStatus(r.status)
        );
        if (clash) throw uniqueError("runs_conversation_active_uidx");
      }
      const now = this.now();
      const run: RunRecord = {
        id: input.id,
        userId: input.userId,
        botId: input.botId,
        conversationId: input.conversationId,
        objective: input.objective,
        status: "running",
        epoch: 1,
        createdBy: input.createdBy,
        supersedesRunId: input.supersedesRunId,
        dod: input.dod,
        budget: input.budget,
        lastSeq: 1,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      };
      this.runs.set(run.id, run);
      this.events.push({
        id: input.firstEvent.id,
        runId: run.id,
        epoch: 1,
        seq: 1,
        type: "plan_updated",
        actor: input.firstEvent.actor,
        correlationId: input.firstEvent.correlationId,
        idempotencyKey: input.firstEvent.idempotencyKey,
        payload: input.firstEvent.payload,
        createdAt: now,
      });
      return { ...run };
    });
  }

  async commitAppend(
    input: CommitAppendInput
  ): Promise<{ committed: true } | { committed: false; reason: "conflict" }> {
    return this.serialized(() => {
      this.maybeFailWrite();
      const run = this.runs.get(input.runId);
      if (
        !run ||
        run.epoch !== input.expectedEpoch ||
        run.status !== input.expectedStatus ||
        run.lastSeq !== input.expectedLastSeq
      ) {
        return { committed: false as const, reason: "conflict" as const };
      }
      const seq = input.expectedLastSeq + 1;
      const newEpoch = input.expectedEpoch + (input.advanceEpoch ? 1 : 0);

      // Valida uniques ANTES de aplicar qualquer coisa (rollback).
      if (this.events.some((e) => e.runId === run.id && e.seq === seq)) {
        throw uniqueError("run_events_run_seq_uidx");
      }
      if (
        input.event.idempotencyKey &&
        this.events.some(
          (e) =>
            e.runId === run.id &&
            e.idempotencyKey === input.event.idempotencyKey
        )
      ) {
        throw uniqueError("run_events_run_idempotency_uidx");
      }
      if (input.gateOp?.kind === "open") {
        const pending = [...this.gates.values()].some(
          (g) => g.runId === run.id && g.status === "pending"
        );
        if (pending) throw uniqueError("gates_run_pending_uidx");
      }
      if (
        run.conversationId &&
        !isTerminalRunStatus(input.newStatus) &&
        [...this.runs.values()].some(
          (r) =>
            r.id !== run.id &&
            r.conversationId === run.conversationId &&
            !isTerminalRunStatus(r.status)
        )
      ) {
        throw uniqueError("runs_conversation_active_uidx");
      }

      const now = this.now();
      run.status = input.newStatus;
      run.epoch = newEpoch;
      run.lastSeq = seq;
      run.updatedAt = now;
      if (isTerminalRunStatus(input.newStatus)) run.finishedAt = now;
      if (input.dod) run.dod = input.dod;
      if (input.budget) run.budget = input.budget;

      this.events.push({
        id: input.event.id,
        runId: run.id,
        epoch: newEpoch,
        seq,
        type: input.event.type,
        actor: input.event.actor,
        correlationId: input.event.correlationId,
        idempotencyKey: input.event.idempotencyKey,
        payload: input.event.payload,
        createdAt: now,
      });

      if (input.gateOp?.kind === "open") {
        const gate = input.gateOp.gate;
        this.gates.set(gate.id, {
          id: gate.id,
          runId: run.id,
          epoch: newEpoch,
          kind: gate.kind,
          platform: gate.platform,
          origin: gate.origin,
          accountLabel: gate.accountLabel,
          status: "pending",
          expiresAt: gate.expiresAt,
          resolvedAt: null,
          createdAt: now,
          updatedAt: now,
        });
      } else if (input.gateOp?.kind === "close") {
        const gate = this.gates.get(input.gateOp.gateId);
        if (gate && gate.status === "pending") {
          gate.status = input.gateOp.status;
          gate.resolvedAt = now;
          gate.updatedAt = now;
        }
      } else if (input.gateOp?.kind === "closePending") {
        for (const gate of this.gates.values()) {
          if (gate.runId === run.id && gate.status === "pending") {
            gate.status = input.gateOp.status;
            gate.resolvedAt = now;
            gate.updatedAt = now;
          }
        }
      }
      return { committed: true as const };
    });
  }
  async commitSupersedeAndCreate(input:{supersede:CommitAppendInput;create:CreateRunInput}) {
    return this.serialized(()=>{
      this.maybeFailWrite();
      const sup=input.supersede; const old=this.runs.get(sup.runId);
      if(!old||old.epoch!==sup.expectedEpoch||old.status!==sup.expectedStatus||old.lastSeq!==sup.expectedLastSeq)
        return {committed:false as const,reason:"conflict" as const};
      const c=input.create;
      if(c.conversationId&&[...this.runs.values()].some(r=>r.id!==old.id&&r.conversationId===c.conversationId&&!isTerminalRunStatus(r.status)))
        throw uniqueError("runs_conversation_active_uidx");
      const now=this.now(); const seq=sup.expectedLastSeq+1;
      old.status=sup.newStatus; old.lastSeq=seq; old.updatedAt=now; old.finishedAt=now;
      this.events.push({id:sup.event.id,runId:old.id,epoch:sup.expectedEpoch,seq,type:sup.event.type,actor:sup.event.actor,correlationId:sup.event.correlationId,idempotencyKey:sup.event.idempotencyKey,payload:sup.event.payload,createdAt:now});
      if(sup.gateOp?.kind==="close"){const g=this.gates.get(sup.gateOp.gateId);if(g&&g.status==="pending"){g.status="cancelled";g.resolvedAt=now;g.updatedAt=now;}}
      const run:RunRecord={id:c.id,userId:c.userId,botId:c.botId,conversationId:c.conversationId,objective:c.objective,status:"running",epoch:1,createdBy:c.createdBy,supersedesRunId:c.supersedesRunId,dod:c.dod,budget:c.budget,lastSeq:1,createdAt:now,updatedAt:now,finishedAt:null};
      this.runs.set(run.id,run);
      this.events.push({id:c.firstEvent.id,runId:run.id,epoch:1,seq:1,type:"plan_updated",actor:c.firstEvent.actor,correlationId:c.firstEvent.correlationId,idempotencyKey:c.firstEvent.idempotencyKey,payload:c.firstEvent.payload,createdAt:now});
      return {committed:true as const,run:{...run}};
    });
  }

  async updateRunBudgetCas(
    input: UpdateRunBudgetCasInput
  ): Promise<{ updated: true } | { updated: false; reason: "conflict" }> {
    // Serializado como o lock de linha do UPDATE real; CAS em
    // epoch/last_seq/budget, sem tocar status/updated_at (igual ao PG).
    return this.serialized(() => {
      this.maybeFailWrite();
      const run = this.runs.get(input.runId);
      if (
        !run ||
        run.epoch !== input.expectedEpoch ||
        run.lastSeq !== input.expectedLastSeq ||
        canonicalJson(run.budget) !== canonicalJson(input.expectedBudget)
      ) {
        return { updated: false as const, reason: "conflict" as const };
      }
      run.budget = input.budget;
      return { updated: true as const };
    });
  }
}
