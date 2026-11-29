# WORKER_RUNTIME.md — Fila durável do worker (runtime_jobs)

**Escopo:** cadeia real de jobs (`runtime_jobs` → `executions` → missão), o painel
do Cockpit, o endpoint `POST /api/missions/[id]/recover` e a recuperação de jobs
presos. Documento de engenharia: descreve o que o código faz hoje, o que ele
garante e o que ele **não** garante.

**Data:** 2026-11-29 · branch `feat/vision-worker`.

---

## 1. Diagnóstico do 500 HTML em `/api/runtime/queue`

### Sintoma observado

O Cockpit exibia apenas “Falha ao ler fila do worker” ao consultar
`GET /api/runtime/queue`. O painel não distinguia três situações muito
diferentes:

1. resposta JSON tipada de erro (ex.: 503 `QUEUE_UNAVAILABLE`);
2. erro HTML de 500 gerado pelo framework (antes de o handler rodar);
3. timeout/erro de rede.

### Por que a causa não pode ser “o handler lançou exceção”

O handler antigo já envolvia **tudo** em `try/catch` (auth, leitura, retry,
serialização) e devolvia `NextResponse.json`. Para o navegador receber **HTML
500**, a falha precisa acontecer **fora** do `try`:

- **avaliação de módulo** da própria rota (imports estáticos) — é o caminho mais
  provável: a rota importava estaticamente `processUserJobs`, que puxa
  `runAutonomousMissionServer` → `serialMissionExecutor` → agent loop →
  dispatcher de tools → `chatBuildJobRunner` → `buildRunner` → tools de
  filesystem/export/process/computer. **Qualquer** erro de carregamento nessa
  cadeia (pacote externo ausente no bundle serverless, ESM/CJS, `require` de
  dependência opcional) derrubava até o GET, que só lê agregados;
- falha de bootstrap do runtime da função (sem handler executado).

### Fatores que agravavam o sintoma

- **Schema aplicado manualmente.** `runtime_jobs` nasce na migration `0024` e a
  `0035` (mission_id/execution_id nullable + índice único parcial de
  `chat_build`) é aplicada manualmente no banco. O bootstrap de DDL em runtime é
  **desligado em produção** (`isRuntimeDdlEnabled()` retorna `false` quando
  `VERCEL_ENV=production`), então deriva de schema aparece como erro de SQL:
  `42P01` (tabela), `42703` (coluna), `23502` (NOT NULL ainda ativo).
- **Retry sem espera.** A “nova tentativa” era imediata; numa indisponibilidade
  do Neon HTTP as duas tentativas caíam juntas e o erro voltava como 503
  genérico.
- **POST devolvia `e.message` cru** (potencial vazamento de DSN/host) e sem
  código estável.
- **O painel nunca lia o corpo da resposta em falha** (`if (!res.ok) → toast
  genérico`), o que fazia um 503 JSON, um 500 HTML e um 504 parecerem idênticos.

### O que foi corrigido

| Causa/fator | Correção |
|---|---|
| GET dependia do grafo do worker | GET é somente leitura e **não** importa mais o executor; o import é dinâmico, apenas no POST (`PROCESSING_UNAVAILABLE` se falhar) |
| Exceções fora do fluxo feliz | `safeJsonResponse` + `runtimeQueueErrorResponse`: toda resposta é JSON com `code`, `message`, `retryable`, `reference` — inclusive quando `NextResponse.json` falha (fallback `Response` cru JSON) |
| Deriva de schema | classificação por SQLSTATE (`42P01`, `42703`, `23502`, `08006`, `53300`, `57014`…) → `QUEUE_SCHEMA_MISMATCH` com a migration pendente na mensagem |
| Erro cru no POST | mensagens vêm de tabela fixa; detalhe só no log do servidor, correlacionado por `reference` |
| Painel cego | lê o JSON tipado, mostra código, mensagem sanitizada, `ref` e botão “Nova tentativa” |

**Ressalva honesta:** a causa exata em produção não pôde ser confirmada nesta
sessão (sem acesso a logs de produção, sem credenciais). O que está provado é
que (a) o handler antigo não tinha como devolver HTML por exceção própria,
(b) a rota arrastava o grafo inteiro do worker para uma leitura de agregados e
(c) o painel mascarava qualquer diferença entre os tipos de falha. O ajuste
elimina as duas condições estruturais e torna qualquer falha restante
diagnosticável pelo `code`/`reference` que o painel agora exibe.

---

## 2. Arquitetura da cadeia real

```
enqueue (chat/autonomous-run)        cron (CRON_SECRET)            Cockpit (sessão)
        │                                   │                            │
        └──────────────► runtime_jobs ◄─────┴──── POST /api/runtime/queue
                         (fonte única)                  │
                                                        ├─ recoverStuckRuntimeJobs(user)
                                                        └─ processUserRuntimeJobs(user, N)
                                   │
                    claimNextRuntimeJob({ userId? })   ← FONTE ÚNICA de claim
                                   │  (UPDATE … FOR UPDATE SKIP LOCKED, attempts)
                                   ▼
             runAutonomousMissionServer / processChatBuildJob
                                   │
                    resolveRuntimeJobOutcome(execution.status, mission.status)
                                   ▼
             SUCCEEDED (só com execution COMPLETED) | FAILED | CANCELLED | PENDING
```

- **Fonte de verdade:** a linha em `runtime_jobs`. Vercel Queues/`publishRuntimeWorkerWake`
  é apenas um *sinal de acordar* — perder o wake não perde trabalho (o cron
  drena a fila).
- **Worker cron** (`POST /api/cron/runtime-worker`, `Bearer CRON_SECRET`) e
  **processamento manual** (`POST /api/runtime/queue`, sessão) usam as mesmas
  funções de `lib/runtime/durableJobs.ts`: claim, lease/heartbeat, retry,
  conclusão, recuperação.
- **Falha isolada:** cada job tem seu próprio `try/catch`; a falha de um job
  termina em um estado explícito (FAILED/REQUEUED) e o lote continua.
- **`COMPLETED` não foi alterado:** `resolveRuntimeJobOutcome` continua exigindo
  `executions.status = COMPLETED` para `SUCCEEDED`. Recuperação e reconciliação
  **nunca** gravam `SUCCEEDED`.

---

## 3. Invariantes

1. **Nenhum sucesso inventado.** `runtime_jobs.SUCCEEDED` só existe com
   `executions.COMPLETED` (`resolveRuntimeJobOutcome`).
2. **Nenhum HTML na fila.** GET/POST de `/api/runtime/queue` e
   `POST /api/missions/[id]/recover` sempre respondem JSON com `code`,
   `message`, `retryable`, `reference`.
3. **Claim atômico.** `FOR UPDATE SKIP LOCKED` + `attempts < max_attempts`;
   dois workers nunca pegam o mesmo job.
4. **Contagem de tentativas = execuções iniciadas.** O claim soma 1, exceto
   quando o job acabou de voltar da recuperação (`last_error LIKE
   'RECOVERED_EXPIRED_LEASE%'`): a tentativa do crash já foi contabilizada ali.
5. **Lease vivo não é roubado.** Recuperação só age em `RUNNING` com
   `locked_at` expirado (ou sem lock há mais que o lease) e faz CAS por
   `id + status='RUNNING' + lock_token`.
6. **Reenfileirar não é concluir.** `requeueRuntimeJobForRecovery` devolve a
   `PENDING`; a conclusão continua dependendo da execution.
7. **Escopo por dono.** O processamento manual só reivindica jobs do próprio
   usuário (`claimNextRuntimeJob({ userId })`); a recuperação do POST é
   `recoverStuckRuntimeJobs({ userId })`.
8. **Recuperação é best-effort.** Se ela falhar, o POST segue processando e
   devolve `recovery: { ok: false, code: "RECOVERY_SKIPPED" }`.

---

## 4. Recuperação de jobs presos — `recoverStuckRuntimeJobs()`

| Situação | Ação | Campos alterados |
|---|---|---|
| `RUNNING` com `locked_at < now - 8 min` (ou `locked_at IS NULL` e `updated_at` antigo), `attempts + 1 < max_attempts` | volta a `PENDING` | `attempts + 1`, `locked_at/lock_token = null`, `available_at = now`, `last_error = 'RECOVERED_EXPIRED_LEASE: …'` |
| Mesma situação, mas `attempts + 1 >= max_attempts` | `FAILED` | `attempts + 1`, `completed_at = now`, `last_error = 'JOB_ATTEMPTS_EXHAUSTED: …'` |
| `PENDING` com `attempts >= max_attempts` (o claim nunca o pegaria — ficaria preso para sempre) | `FAILED` | `completed_at = now`, `last_error = 'JOB_ATTEMPTS_EXHAUSTED: …'` |
| `PENDING` com `available_at` mais antigo que 15 min | **somente relatório** `STALE_PENDING` | nada |
| `PENDING` recente, `RUNNING` com lease vivo, `WAITING_APPROVAL`, terminais | intocado | nada |

Constantes em `durableJobs.ts`: `RUNTIME_JOB_LEASE_MS = 8 min`,
`RUNTIME_JOB_RETRY_DELAY_MS = 30 s`, `RUNTIME_JOB_STALE_PENDING_MS = 15 min`,
`RUNTIME_JOB_RECOVERY_LIMIT = 50` por passagem.

Chamada por: `POST /api/cron/runtime-worker` (global) e
`POST /api/runtime/queue` (escopo do usuário, antes do claim).

---

## 5. Reconciliação de missão

`assessMissionRuntimeConsistency()` (puro, sem banco) recebe
`missionStatus`, a execution mais recente e os jobs da missão e devolve
`{ state, consistent, canRecover, code, message }`.

| `state` | Consistente | Recuperável | Significado |
|---|---|---|---|
| `TERMINAL` | sim | não | missão em COMPLETED/INCONCLUSIVE/CANCELLED/FAILED |
| `NOT_STARTED` | sim | não | missão criada, sem execution |
| `ACTIVE_JOB` | sim | não | job PENDING/RUNNING/WAITING_APPROVAL vivo |
| `STALE_RUNNING_JOB` | não | sim | RUNNING com lease expirado ou sem lock |
| `STALE_PENDING_JOB` | não | sim | PENDING há mais de 15 min sem claim |
| `EXECUTING_WITHOUT_ACTIVE_JOB` | não | sim | missão em andamento sem job (com ou sem execution) |
| `DEAD_JOB_WITH_OPEN_EXECUTION` | não | sim | job mais recente FAILED/CANCELLED/SUCCEEDED com execution aberta |
| `EXECUTION_TERMINAL_MISSION_OPEN` | não | sim | execution FAILED/CANCELLED e missão aberta → nova execution |
| `EXECUTION_COMPLETED_MISSION_OPEN` | não | **não** | execution COMPLETED com missão aberta → verificar DoD (não reenfileira) |

A rota de overview (`GET /api/missions/[id]/overview`) devolve
`runtimeConsistency` calculado a partir das linhas que ela já lê (sem query
extra). A página de detalhe mostra um banner “ESTADO INCONSISTENTE” com código,
mensagem e o botão **“Retomar missão”** quando `canRecover = true`.

### `POST /api/missions/[id]/recover`

| Resultado | HTTP | Corpo |
|---|---|---|
| Reenfileirou (job existente devolvido à fila, ou nova execution enfileirada) | 202 | `{ ok: true, outcome: "REQUEUED", code: "MISSION_REQUEUED", jobId, executionId, action }` |
| Missão de outro usuário/inexistente | 404 | `code: "MISSION_NOT_FOUND"` |
| Missão já terminal | 409 | `code: "MISSION_ALREADY_TERMINAL"` |
| Já existe job ativo | 409 | `code: "MISSION_ALREADY_ACTIVE", retryable: true` |
| Missão não iniciada | 409 | `code: "MISSION_NOT_STARTED"` |
| Inconsistência que exige DoD/intervenção manual | 409 | `code: "MISSION_NOT_RECOVERABLE"` |
| Falha ao reenfileirar (fila/grafo indisponível) | 503 | `code: "MISSION_RECOVERY_FAILED", outcome: "FAILED_RETRYABLE", retryable: true, detail` |

`FAILED_RETRYABLE` é um **código de resultado**, não um status persistido: o
banco continua com os status reais (`executions`: PENDING/RUNNING/PAUSED/
INTERRUPTED/COMPLETED/FAILED/CANCELLED; missão: os de
`lib/missions/lifecycle`). Nenhum valor novo foi inventado em coluna alguma.
Na falha, o estado fica **intacto** e a ação pode ser repetida — e a missão
nunca é declarada concluída por esta rota.

O reenfileiramento zera `attempts` (decisão humana explícita: sem isso o claim
recusaria o job quando o orçamento de tentativas já tivesse acabado) e registra
`last_error = 'MISSION_RECOVERY_REQUEUE:<state>'` + telemetria
`runtime.telemetry` (`status: "requeued"`).

---

## 6. Códigos de erro (`lib/runtime/runtimeJobErrors.ts`)

| Código | HTTP | Retryable | Quando |
|---|---|---|---|
| `UNAUTHORIZED` | 401 | não | sessão ausente/expirada |
| `INVALID_BODY` | 400 | não | `maxJobs` fora de 1–8 ou não inteiro |
| `QUEUE_UNAVAILABLE` | 503 | sim | banco/Neon indisponível, timeout, conexão |
| `QUEUE_SCHEMA_MISMATCH` | 503 | não | SQLSTATE 42P01/42703/23502/23505 — migration 0024/0035 pendente |
| `PROCESSING_UNAVAILABLE` | 503 | sim | import do executor falhou nesta instância |
| `PROCESS_FAILED` | 500 | sim | exceção no processamento do lote |
| `MISSION_NOT_FOUND` | 404 | não | missão inexistente/de outro usuário |
| `MISSION_ALREADY_TERMINAL` | 409 | não | missão já finalizada |
| `MISSION_NOT_STARTED` | 409 | não | missão criada e não enfileirada |
| `MISSION_ALREADY_ACTIVE` | 409 | sim | job ativo conduzindo a missão |
| `MISSION_NOT_RECOVERABLE` | 409 | não | exige DoD/intervenção |
| `MISSION_RECOVERY_FAILED` | 503 | sim | reenfileiramento falhou (`outcome: FAILED_RETRYABLE`) |
| `UNEXPECTED` | 500 | sim | serialização/inesperado |

O `reference` (`q_…` GET, `p_…` POST da fila, `r_…` recover) aparece na UI e no
log `[api/runtime/queue GET] CODE ref=…: <erro sanitizado>` (H3). Mensagens de
banco, DSN e stack nunca saem do servidor.

---

## 7. Painel do Cockpit (`CockpitWorkerQueuePanel`)

- Lê o JSON tipado; em falha mostra **código + mensagem sanitizada + ref +
  “Nova tentativa”** (ou “requer ação” quando `retryable = false`).
- “Processar fila agora” mostra o resultado real: `Processados N · falhas M ·
  ok X · re-enfileirados Y · restantes Z`, a lista dos jobs que falharam (id
  curto + erro) e o que a recuperação fez (devolvidos à fila / esgotados).
- Contadores novos: **leases expirados** e **PENDING antigos** (`stalePending`).
- Respostas não-JSON (HTML de 500/504) caem em fallback por status — nunca
  quebram o painel.

---

## 8. Testes

| Arquivo | Cobertura |
|---|---|
| `apps/web/src/app/api/runtime/queue/__tests__/route.test.ts` | GET/POST sempre JSON; 401/400/500/503 tipados; retry único; SQLSTATE 42703 → `QUEUE_SCHEMA_MISMATCH`; falha de recuperação não impede o lote; resumo real |
| `apps/web/src/lib/runtime/__tests__/runtimeJobRecovery.test.ts` | lease expirado → PENDING + tentativa; teto → FAILED tipado; CAS não rouba lock renovado; PENDING esgotado → FAILED; STALE_PENDING só reportado; nunca SUCCEEDED; requeue zera tentativas |
| `apps/web/src/lib/runtime/__tests__/missionRuntimeConsistency.test.ts` | missão EXECUTING sem job ativo; job ativo consistente; lease expirado; PENDING antigo; execution terminal; execução COMPLETED com missão aberta |
| `apps/web/src/app/api/missions/[id]/recover/__tests__/route.test.ts` | 202/404/409/503 do recover; `FAILED_RETRYABLE` sem declarar conclusão |
| `apps/web/src/lib/runtime/__tests__/queueClient.test.ts` | parsing do erro no painel (JSON e HTML), resumo do lote, SQLSTATE, fallback de serialização, sem vazamento de segredo |
| `apps/web/src/lib/runtime/__tests__/processUserJobsChatBuild.test.ts` | claim compartilhado com o worker cron |

Testes de banco real (`*.pg.integration.test.ts`) continuam gated por
`RUN_PG_TESTS=1` e não rodaram nesta sessão (sem Postgres/credenciais).

---

## 9. Limitações reais

1. **Causa do 500 em produção não confirmada** (sem logs de produção nesta
   sessão). O código agora classifica a falha se ela voltar a ocorrer.
2. **Migrations são manuais** neste projeto (`0024`, `0035`). Sem elas, a fila
   responde `QUEUE_SCHEMA_MISMATCH` (não retryable) — nada é alterado no banco
   por conta própria. Verificação rápida:
   ```sql
   SELECT column_name, is_nullable
   FROM information_schema.columns
   WHERE table_name = 'runtime_jobs'
   ORDER BY ordinal_position;
   -- esperado: mission_id/execution_id is_nullable = YES (0035) e coluna kind (0024)
   SELECT indexname FROM pg_indexes WHERE tablename = 'runtime_jobs';
   -- esperado: runtime_jobs_chat_build_active_uidx (0035)
   ```
3. **Lease é renovado só pelo heartbeat do executor** (`renewRuntimeJobLease`
   a cada iteração do agente). Processos externos longos sem heartbeat podem
   ter o lease recuperado por outro worker (o job é então executado de novo —
   sem dupla conclusão, porque a conclusão exige `lock_token` + `RUNNING`).
4. **Recuperação não é um scheduler**: ela roda quando o cron ou o usuário
   chamam o endpoint. Sem chamadas, um job preso continua `RUNNING` até o
   próximo wake/cron.
5. **Orçamento de tempo** (`maxDuration = 300`, teto interno de 260 s): o lote
   para antes do limite e o que sobrou continua PENDING para a próxima passagem.
6. **`STALE_PENDING` é heurística** (15 min). Fila muito atrasada pode gerar
   falso positivo no painel; nenhuma ação automática é tomada por isso.
7. **Recuperação de missão não refaz o trabalho**: ela apenas devolve o job à
   fila. Se o mesmo nó falhar de novo, o job volta a FAILED — o teto de
   tentativas continua sendo o freio.
8. **Jobs `chat_build`** (migration 0035, sem missão/execution) não participam
   da reconciliação de missão; eles seguem o runner próprio
   (`processChatBuildJob`) e o mesmo claim/recuperação de lease.
9. **`recoverStuckRuntimeJobs` é global no cron** (até 50 jobs por passagem);
   em filas muito grandes, mais de uma passagem é necessária.

---

## 10. Checklist operacional

- [ ] Confirmar no banco que `runtime_jobs` tem `kind` e que
      `mission_id`/`execution_id` são nullable (0024 + 0035 aplicadas).
- [ ] Smoke em produção: Cockpit → “Processar fila agora” → conferir
      “Processados/falhas/restantes” (não deve exibir HTML nem mensagem genérica).
- [ ] Provocar uma missão inconsistente (cancelar o worker no meio) e usar
      “Retomar missão”; conferir 202 + job PENDING + telemetria
      `runtime.telemetry` com `status: "requeued"`.
- [ ] Conferir nos logs `[api/runtime/queue GET|POST] CODE ref=…` quando houver falha.
