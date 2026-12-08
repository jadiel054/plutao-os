# M2 — Computador persistente no caminho gratuito

> M2 (painel): "Navegador, terminal e arquivos que sobrevivem entre sessões,
> para o agente operar plataformas como uma pessoa." Critério da visão (§10):
> "O bot continua logado entre sessões e conclui tarefa de 10 ou mais passos
> numa plataforma real."
>
> Decisão do Jadiel (2026-12-08): caminho **gratuito** — GitHub Actions +
> Vercel + Neon. Sem Contabo, sem serviço pago. Este documento é o desenho
> vivo do M2 nesse caminho: o que foi auditado, o que a primeira fatia
> implementa, e o que o caminho gratuito **não** faz (dito com honestidade).

## 1. Auditoria — o que sobrevive hoje (verificado no código)

| Estado | Sobrevive? | Onde / evidência |
|---|---|---|
| Missões, jobs, execuções, checkpoints | Sim | Postgres/Neon (`missions`, `mission_jobs`, `executions`, `conversation_events`). É o que permitiu o reteste do M1. |
| Arquivos/artefatos de missão | Sim | Tabela `artifacts` (migration 0003; PRs #233/#237). Download + preview provados em produção. |
| Sessões de computador (metadados, leases, quota) | Sim (plano de controle) | Tabela `computer_sessions` (migration 0040) — metadados e leases duráveis, mas sem navegador/terminal real por trás no caminho gratuito. |
| Wake (gatilho de dreno) | Sim | Vercel Queue `plutao-runtime-worker` + `publishRuntimeWorkerWake` no enqueue central (PR #236). Provado em produção 2026-12-08. |
| Perfil do navegador (cookies/login) | **Não** | `browserExecutor.ts` usa `launchPersistentContext` com `PLUTAO_BROWSER_PROFILE_DIR` — sobrevive só no mesmo disco. No Actions, o perfil fica em `$RUNNER_TEMP` (header de `browser-worker.yml`): fresco a cada execução. |
| `storageState` do Playwright | **Não existia** | Nenhum uso de `storageState` no código (grep). É a primeira fatia desta PR. |
| Sessões de terminal | **Não** | A tool `process` é por execução e confinada; na Vercel recusa sem armazenamento local. Não há shell persistente. |
| Arquivos locais no Vercel | **Não** | Efêmero por execução (`FILESYSTEM_STORAGE_TYPE=local` só num host real). Arquivos de missão sobrevivem só via tabela `artifacts`. |
| Memória em processo (`InMemoryStorage`) | **Não** | Por execução; foi a causa-raiz do 404 de exports (PR #233). |
| Agendamento de 2 min do Actions | **Não confiável** | Workflow `runtime_worker.yml` (`*/2 * * * *`): 0 execuções na janela 07:00–09:00 UTC em 2026-12-08 (verificado no GitHub). Quando dispara, funciona. **Nada pode depender dele.** |

## 2. Modelo de estado durável (o que vive onde)

Princípio: **tudo que precisa sobreviver vive no Neon** (o único armazenamento
durável do caminho gratuito). Disco de runner e memória de serverless são
tratados como rascunho.

| Estado | Onde | Formato | Quem lê/escreve |
|---|---|---|---|
| Missões/jobs/artefatos | Neon (existente) | tabelas | runtime |
| Sessão do navegador | Neon (`browser_session_states`, migration 0046) | `storageState` Playwright CIFRADO (AES-256-GCM) | só o worker (executor local) |
| Sessão de terminal (futuro) | Neon (a desenhar) | log de comandos + snapshot de cwd/env | worker |
| Arquivos do computador (futuro) | Neon `artifacts` ou tabela própria | bytes (base64 p/ binário, teto 5 MB como artifacts) | worker |
| Gatilhos/rotinas | Vercel Queue (wake) + Actions (3 rodadas/dia) | — | enqueue central + workflows |

## 3. Primeira fatia — sessão do navegador durável (esta PR)

**O que implementa:**

- Migration 0046 + tabela `browser_session_states` (`scope` PK,
  `storage_state_encrypted`, timestamps). Aplicação manual no Neon (padrão da
  casa); sem a tabela o executor segue funcionando e só registra a falha.
- `apps/web/src/lib/computer/browserSessionState.ts` — `save` / `load` /
  `clear` por escopo, validação de forma do `storageState`, teto de 512 KB,
  erros tipados (`BROWSER_STATE_*`).
- Cifragem AES-256-GCM com chave dedicada: `PLUTAO_BROWSER_STATE_SECRET`
  primeiro, fallback `CONNECTOR_TOKEN_SECRET || SESSION_SECRET || AUTH_SECRET`.
  Chave dedicada de propósito: girar o segredo do navegador não quebra os
  tokens de conectores já cifrados (e vice-versa) — por isso não se reutiliza
  `encryptToken` de `lib/connectors/crypto.ts`. **Sem chave, salvar RECUSA**
  (`BROWSER_STATE_ENCRYPTION_UNAVAILABLE`) — cookies nunca vão em texto claro
  para o banco.
- `browserExecutor.ts` — modo `session: { scope }`: carrega o estado →
  `chromium.launch` + `newContext({ storageState })` → passos → captura
  `context.storageState()` → salva. Retorna `sessionState: { restored,
  persisted, loadError?, persistError? }` — sempre visível, nunca silencioso.
  Sem `session`, o comportamento legado (perfil em disco) não muda.
- Rota do Bot Loja (`POST /api/bots/store/run`): coleta com
  `session: { scope: "store" }`; a resposta inclui `browserSession` (resumo
  agregado das 4 coletas de nicho). O artefato `store-run.json` do workflow
  passa a carregar esse campo.
- Workflow `browser-worker.yml`: `PLUTAO_BROWSER_STATE_SECRET` no env do
  servidor + check só de aviso (não falha sem ele) + header atualizado.

**O que NÃO cobre (limite honesto desta fatia):**

- `storageState` = cookies + localStorage. **Não cobre IndexedDB** nem o
  perfil inteiro do Chromium. Login que depende só de IndexedDB não sobrevive
  por este mecanismo.
- Não há re-autenticação automática: se a sessão expirou no site, o bot
  coleta páginas públicas e registra `restored: false` — não inventa login.
- Não há "continuar logado" entre rodadas do Actions sem o segredo e sem a
  migration 0046 — os dois são pré-requisitos (ver §6).

## 4. Gatilhos — trabalho contínuo sem depender do agendamento de 2 min

- **Dreno da fila de missões:** o wake via Vercel Queue (PR #236) é o
  gatilho real — o enqueue publica `mission_enqueued` e o consumer drena em
  processo. O cron do GitHub a cada 2 min (`runtime_worker.yml`) é só
  fallback e **não dispara de forma confiável**; o cron diário da Vercel
  (`0 5 * * *`) é rede de segurança. Nada no M2 depende do agendamento de
  2 min.
- **Bot Loja:** 3 rodadas/dia no `browser-worker.yml` (09h/14h/19h -03) —
  funciona ponta a ponta (run #4, 2m1s). É o relógio confiável do caminho
  gratuito: rotinas por horário usam esse workflow (ou um workflow próprio
  por rotina), nunca o de 2 min.
- **Rotinas futuras (M5):** cada rotina vira um agendamento explícito no
  Actions (ou um wake publicado por evento), com o estado da rotina no Neon.

## 5. Fora de escopo no caminho gratuito (dito com honestidade)

- **Terminal persistente entre execuções:** não existe shell sempre ligado.
  O que dá para fazer: registrar comandos + saídas no Neon e recriar o
  contexto (cwd, env) a cada execução. Um `tmux`/`screen` de verdade exige
  host persistente (fora do caminho gratuito).
- **Navegador sempre ligado / sessão de horas:** o runner morre em no
  máximo 50 min por job (teto do workflow) e o Chromium vive só durante o
  job. Sessão longa = reidratar o `storageState` a cada job, não manter o
  processo vivo.
- **Arquivos grandes / perfil completo do Chromium no Neon:** o teto
  prático é o de `artifacts` (5 MB por arquivo). Perfil de navegador inteiro
  (centenas de MB) não cabe — por isso a fatia persiste só o `storageState`.
- **Disparo a cada 2 min:** o agendamento do Actions não dispara de forma
  confiável; o caminho gratuito não promete granularidade menor que as
  rodadas agendadas que de fato disparam (3x/dia hoje) + wake por evento.
- **Isolamento por usuário na sessão do navegador:** a tabela não tem
  `user_id` porque a rota do Bot Loja não tem usuário — o isolamento é pelo
  segredo do worker, e a linha nunca é servida por rota de usuário. Sessões
  por bot (`bot:<uuid>`) usam o mesmo mecanismo quando chegarem.

## 6. Ativação (após o merge)

1. Aplicar a migration 0046 no Neon (SQL Editor, idempotente).
2. Criar o secret `PLUTAO_BROWSER_STATE_SECRET` no GitHub (Settings →
   Secrets and variables → Actions; string aleatória ≥ 16 caracteres).
3. Disparar o workflow `browser-worker` (slot `triage`) e ler o artefato
   `store-run.json`: `browserSession` deve mostrar `persisted: true` na
   primeira rodada (sem estado prévio, `restored: false`) e `restored: true`
   na segunda.
4. Sem os passos 1–2, o worker segue funcionando (coleta pública) e o
   relatório registra `persistError` — o teste de ativação é justamente
   verificar que o campo existe e muda de valor entre as rodadas.

## 7. Segurança

- Segredos nunca em texto claro fora do cofre: o estado cifrado é o único
  conteúdo da tabela; a chave vive só no GitHub secret (worker).
- A linha nunca é exposta por rota de usuário; só código do servidor no
  worker lê/escreve (a rota do Bot Loja exige `CRON_SECRET`).
- `clearBrowserSessionState` é o escape hatch para login obsoleto (não há
  rota — uso interno/futuro).
