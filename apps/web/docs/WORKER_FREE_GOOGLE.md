# Worker do Plutão no free — Vercel + Neon + Google Cloud (e2-micro)

> Status: código desta PR + passos manuais abaixo. Nada aqui provisiona
> infra sozinho; o Jadiel (mantenedor) executa os passos manuais.

## O problema que isto resolve

O worker que drena a fila de jobs duráveis (`runtime_jobs`) dependia SÓ do
cron externo do GitHub Actions (a cada 2 min). Se o Actions parasse, nada
saía de PENDING sozinho. E o navegador não executava de verdade em produção
(`BROWSER_BACKEND_NOT_CONFIGURED`).

## 1. Dreno da fila — o que mudou no código

| Camada | Antes | Depois (esta PR) |
|---|---|---|
| Vercel cron | só `/api/cron/cleanup-write-gates` (03:00) | + `/api/cron/runtime-worker` às **05:00 UTC, 1x/dia** — rede de segurança diária |
| GitHub Actions | `*/2 * * * *` → `POST /api/cron/runtime-worker` | continua sendo o driver principal (2 min) |
| Vercel Queue | `publishRuntimeWorkerWake` desabilitado por padrão | continua opt-in: `RUNTIME_WORKER_QUEUE_ENABLED=true` em produção dispara o wake no enqueue |
| Processo manual | "Processar fila agora" não reconciliava | `processUserJobs` agora roda `reconcileRuntimeJobStates` + `recoverStuckRuntimeJobs` antes do dreno |

**Atenção — limite do plano Hobby da Vercel (verificado 2026-12-06):**
no Hobby, cada cron roda **no máximo 1x por dia**, e uma expressão mais
frequente **falha o deploy** (`Hobby accounts are limited to daily cron
jobs`). Por isso o cron do runtime-worker é `0 5 * * *` e NÃO `*/5 * * * *`.
Se o projeto for Pro, `*/5 * * * *` é permitido — mas no Hobby, não use.
(O novo "Vercel Schedules", em beta, permite 15 min no Hobby; é configurado
no dashboard, não no `vercel.json`.)

## 2. Worker no e2-micro (Google Cloud Always Free) — desenho

O e2-micro (us-east1, 1 GB RAM) roda **1 navegador por vez**. Ele não
substitui o Vercel; ele é o lugar onde o navegador real vive.

```
Cloud Scheduler (America/Sao_Paulo) ──► HTTP POST (Bearer CRON_SECRET)
  09:00, 14:00, 19:00 ──► /api/bots/store/run   (Bot Loja, 1 rodada)
  a cada 5 min      ──► /api/cron/runtime-worker (dreno da fila, se o
                                                     Actions falhar)

Alternativa com fila (quando quiser desacoplar):
  Cloud Scheduler ──► Pub/Sub (tópico plutao-runtime-worker, 10 GiB/mês free)
                    ──► Cloud Run Job (2M req/mês free) ──► POST nas rotas acima
```

### Provisionar (manual, ~30 min, custo R$ 0 no Always Free)

1. Google Cloud: criar projeto, ativar billing (trial US$ 300/90 dias para
   novos clientes; o Always Free não cobra, mas o projeto precisa existir).
2. Criar a VM: `e2-micro`, região `us-east1`, Ubuntu 24.04, disco 30 GB,
   IP externo (cerca de US$ 3,65/mês — o único custo fora do free).
3. Na VM:
   ```bash
   sudo apt update && sudo apt install -y chromium-browser nodejs npm
   # ou: npx playwright install chromium  (baixa o Chromium do Playwright)
   git clone https://github.com/jadiel054/plutao-os.git
   cd plutao-os && npm install
   ```
4. Rodar o app (ou só o worker) com as variáveis da seção 3:
   ```bash
   PLUTAO_BROWSER_LOCAL=true \
   PLAYWRIGHT_CHROMIUM_PATH=/usr/bin/chromium-browser \
   PLUTAO_BROWSER_PROFILE_DIR=/home/$USER/.plutao/browser-profile \
   npm run start # ou o comando de worker que o mantenedor definir
   ```
5. Cloud Scheduler (console ou `gcloud`): 3 jobs — 09:00, 14:00 e 19:00,
   timezone `America/Sao_Paulo`, alvo HTTP POST na URL do worker
   (`/api/bots/store/run`), header `Authorization: Bearer <CRON_SECRET>`,
   corpo `{ "slot": "triage" | "ranking" | "closing" }`.
   + 1 job a cada 5 min para `/api/cron/runtime-worker` (dreno de reserva).
6. Artefatos: Cloud Storage bucket (5 GB free) para screenshots/relatórios;
   segredos no Secret Manager (6 versões free); análise no BigQuery
   (1 TiB de consultas/mês free). Firestore/Auth/Hosting no Firebase Spark
   (R$ 0, sem cartão) como apoio, se precisar.

## 3. Variáveis de ambiente — as 4 do Groq + as do worker

Nunca no chat, nunca no código. Só no Vercel (produção) e no worker.

| Variável | Valor | Onde |
|---|---|---|
| `GROQ_API_KEY` | `gsk-...` (a chave Groq que já existe) | Vercel + worker |
| `MODEL_PROVIDER` | `openai` | Vercel + worker |
| `MODEL_BASE_URL` | `https://api.groq.com/openai/v1` | Vercel + worker |
| `MODEL_NAME` | `llama-3.3-70b-versatile` | Vercel + worker |
| `CRON_SECRET` | segredo já usado pelo Actions | Vercel + Scheduler |
| `RUNTIME_WORKER_QUEUE_ENABLED` | `true` (opt-in do wake no enqueue) | Vercel (produção) |
| `PLUTAO_BROWSER_LOCAL` | `true` | só no worker (e2-micro) |
| `PLAYWRIGHT_CHROMIUM_PATH` | ex.: `/usr/bin/chromium-browser` | só no worker |
| `PLUTAO_BROWSER_PROFILE_DIR` | ex.: `/home/$USER/.plutao/browser-profile` | só no worker |
| `PLUTAO_STORE_PRECONDITIONS_OK` | `true` (só após cumprir as 4 pré-condições do Bot Loja) | só no worker |
| `PLUTAO_BROWSER_STATE_SECRET` | string aleatória ≥ 16 caracteres (qualquer gerador; nunca no chat/código) | só no worker (GitHub secret) |
| `PLUTAO_TERMINAL_STATE_SECRET` | opcional — string aleatória ≥ 16 caracteres; sem ele, usa o segredo do navegador (fallback) | só no worker (GitHub secret) |
| `SOFTWARE_FACTORY_PROCESS_ENABLED` | não definido (execução desabilitada) | intencional até existir executor isolado |

**Sessão do navegador (M2, primeira fatia):** o `storageState` do Playwright
(cookies + localStorage do Bot Loja) persiste no Neon, cifrado com
`PLUTAO_BROWSER_STATE_SECRET` — ver `apps/web/docs/M2_PERSISTENT_COMPUTER_FREE.md`.
Sem o segredo o worker NÃO falha: a coleta segue em páginas públicas e o
relatório da rodada registra `browserSession.persistError =
BROWSER_STATE_ENCRYPTION_UNAVAILABLE`. Sem a migration 0046 aplicada, idem
(a persistência falha e é registrada). Para ativar de verdade: (1) aplicar a
migration 0046 no Neon; (2) criar o secret `PLUTAO_BROWSER_STATE_SECRET` no
GitHub (Settings → Secrets and variables → Actions).

**Sessão de terminal (M2, segunda fatia):** o contexto do terminal (cwd +
env + histórico dos últimos comandos) persiste no Neon, cifrado —
`PLUTAO_TERMINAL_STATE_SECRET`, com fallback para o segredo do navegador
(quem já criou o da #238 não precisa criar outro). A persistência do contexto
de terminal existe, mas a tool `process` fica desabilitada no worker enquanto
não houver isolamento de sistema operacional; não executar código do agente
no processo que contém segredos. Sem a migration
0047 aplicada, cada comando nasce na raiz do workspace e a sessão só
registra a falha (`terminalSession.persistError`). Para ativar: aplicar a
migration 0047 no Neon (o segredo já existe se a #238 foi ativada).

**Visibilidade das sessões no Cockpit (M2, terceira fatia):** o painel
"Sessões do computador" mostra, por escopo, se o login do navegador e o
contexto do terminal estão salvos no Neon (último save e tamanho do estado
cifrado) — só metadados, sem decifrar, sem expor cookies/env/saídas. Tabela
ausente aparece como "Inativa — migration 0046/0047 não aplicada", então o
painel também serve para conferir a ativação das duas primeiras fatias sem
abrir o `store-run.json`. Nenhuma mudança no worker: o painel lê o Neon
direto (`GET /api/computer/sessions`, só o usuário autenticado).

Modelos por etapa (o código já resolve via `groq/...`, não por variável):
triagem `llama-3.1-8b-instant`; ranking/roteiros `llama-3.3-70b-versatile`;
reserva `deepseek-r1-distill-llama-70b` ou `gpt-oss-120b`.

**Fallback Groq (corrigido nesta PR):** o fallback usa SÓ `GROQ_API_KEY`.
`MODEL_API_KEY` é a chave do provedor principal global — que pode ser a
Apinex ou outro gateway — e nunca é tentada contra `api.groq.com`.

## 6. Worker no GitHub Actions (substituto gratuito da VM)

> Status 2026-12-06: o trial do Google Cloud ficou bloqueado (sem cartão de
> crédito; Pix exigia pré-pagamento de R$ 200). O workflow
> `.github/workflows/browser-worker.yml` replica o desenho da VM o mais
> perto possível, sem custo: o repo é público, então os minutos de Linux
> do Actions são gratuitos.
>
> Cada execução (09h/14h/19h America/Sao_Paulo = 12:00/17:00/22:00 UTC, +
> `workflow_dispatch`): checkout, Node 24, `npm ci`, Chromium do Playwright,
> `next build`, `next start -p 3000` com `PLUTAO_BROWSER_LOCAL=true`,
> health, dreno da fila (localhost) e rodada do Bot Loja (localhost).
>
> Diferenças deliberadas vs VM: sem processo sempre ligado; perfil de
> navegador fresco a cada execução (sem login persistido); nada persiste
> entre execuções; máx. 50 min por execução; agendamentos podem atrasar
> minutos (o slot tolera +1h). O dreno da fila a cada 2 min continua no
> `runtime_worker.yml` (Vercel).
>
> Segredos (Actions → Secrets): `DATABASE_URL`, `GROQ_API_KEY`,
> `CRON_SECRET` (já existe). Variável (Actions → Variables):
> `PLUTAO_STORE_PRECONDITIONS_OK=true` só após as 4 pré-condições da
> seção 4 — sem ela a rodada recusa com 412 e o workflow registra "gated".
> Artefatos de cada execução (7 dias): `server.log`, `health.json`,
> `queue-drain.json`, `store-run.json`. A rota v1 não salva screenshots em
> disco, então não há imagens no artefato — só o texto coletado no relatório.

## 4. Checklist manual antes da primeira rodada do Bot Loja

1. Pausar/excluir o produto teste no ML (não vender como loja).
2. Confirmar elegibilidade de Afiliados ML + conta de Afiliado Shopee criada.
3. Confirmar `GROQ_API_KEY` ativa (sem exibir o valor).
4. Aplicar as migrations 0036–0043 no Neon (ver
   `packages/db/drizzle/PENDING_MIGRATIONS.md` — script incluído, preflight
   da 0039 obrigatório).
5. Subir e2-micro + Scheduler 09h/14h/19h.
6. Rodar Shopee Afiliados primeiro; rodar 7 dias e medir.

## 5. Visão Grok (nesta PR)

`VISION_CAPABLE_PROVIDERS` agora inclui `"xai"`: o Grok 4.6 recebe
`image_url` no formato OpenAI-compatible quando há screenshots/artifacts.
Groq `llama-3.3-70b-versatile` continua texto-only (triagem); visão só nos
passos que precisam.
