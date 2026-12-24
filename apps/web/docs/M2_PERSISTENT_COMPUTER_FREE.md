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
| Sessões de terminal | **Sim (contexto)** | Segunda fatia: cwd + env + histórico no Neon (`terminal_sessions`, migration 0047, cifrado). Não há shell persistente — cada comando ainda é um processo novo; o que sobrevive é o CONTEXTO, recriado a cada execução. |
| Visibilidade das sessões no Cockpit | **Sim** | Terceira fatia: painel "Sessões do computador" — metadados por escopo (último save, tamanho do estado cifrado), sem decifrar. Mostra se a persistência está ativa e se o bot continua logado, sem expor cookies/env/saídas. |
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
| Sessão de terminal (futuro) | Neon (`terminal_sessions`, migration 0047) | log de comandos + snapshot de cwd/env, CIFRADO | worker (tool `process`, segunda fatia) |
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

## 3b. Segunda fatia — sessão de terminal durável (esta PR)

**O que implementa:**

- Migration 0047 + tabela `terminal_sessions` (`scope` PK,
  `state_encrypted`, timestamps). Aplicação manual no Neon (padrão da casa);
  sem a tabela a tool `process` segue funcionando e só registra a falha.
- `apps/web/src/lib/computer/terminalSessionState.ts` — `save` / `load` /
  `clear` por escopo, validação de forma (cwd relativo à sandbox, sem `..`;
  env só com chaves `^[A-Z_][A-Z0-9_]*$`), tetos (50 entradas de histórico,
  4 KB de saída por entrada, 256 KB por estado, 64 vars de env), erros
  tipados (`TERMINAL_STATE_*`).
- Cifragem AES-256-GCM com chave `PLUTAO_TERMINAL_STATE_SECRET` (dedicada),
  com fallback para `PLUTAO_BROWSER_STATE_SECRET` e a cadeia de segredos de
  conectores — quem já criou o segredo do navegador (ativação da #238) já
  tem persistência de terminal sem criar outro segredo; um segredo dedicado
  continua disponível para girar a chave do terminal sem tocar na do
  navegador. **Sem chave, salvar RECUSA**
  (`TERMINAL_STATE_ENCRYPTION_UNAVAILABLE`) — a saída de um comando pode
  conter segredos e nunca vai em texto claro para o banco.
- `process.ts` — modo `session: { scope }` no input da tool: carrega o
  estado → cwd efetivo = `cwd` da chamada, ou o salvo na sessão → env
  efetivo = env salvo + `env` da chamada → executa → anexa o comando ao
  histórico (cmd, args, exit code, saída truncada) → persiste o estado
  (cwd efetivo + env + histórico). Retorna `terminalSession: { restored,
  persisted, loadError?, persistError? }` — sempre visível. Falha ao
  carregar ou persistir NÃO invalida o comando. Sem `session`, o
  comportamento legado não muda. `env` sem `session` é recusado na
  validação. O env da sessão é definido PELO AGENTE, nunca por segredos do
  servidor (o filho nasce com env limpo + env da sessão).
- Workflow `browser-worker.yml`: a tool `process` permanece desabilitada.
  A persistência do contexto de terminal está preparada, mas não habilita a
  execução de código. Allowlist e `shell:false` não isolam código do runner e
  seus segredos; só reativar após provisionar executor descartável isolado.

**O que NÃO cobre (limite honesto desta fatia):**

- Não há shell persistente: cada comando ainda é um processo novo (o runner
  morre em ≤50 min/job). O que sobrevive é o CONTEXTO (cwd + env +
  histórico), recriado a cada execução — não um `tmux`/`screen` de verdade.
- Não há `cd` (shell não é invocado): o cwd muda pelo campo `cwd` da tool,
  e é esse valor que persiste.
- O histórico é resumo (últimos 50 comandos, 4 KB de saída cada), não log
  completo — saída longa é truncada ao salvar.

## 3c. Terceira fatia — sessões do computador no Cockpit (esta PR)

**O que implementa:**

- `apps/web/src/lib/computer/computerSessionHealth.ts` — `getComputerSessionHealth()`:
  lê SÓ METADADOS das duas tabelas (`scope`, `updated_at`, `octet_length` do
  blob cifrado). O estado NUNCA é decifrado aqui — o servidor do Cockpit
  (Vercel) nem tem a chave (ela vive só no GitHub secret do worker), e o
  blob cifrado nunca sai do banco para o cliente. Tabela ausente (42P01)
  NÃO é erro: é o estado `tableExists: false` — é justamente o que o painel
  precisa mostrar para a ativação (§6). Outro erro de banco vira
  `readError: true` (o painel mostra "erro ao ler", nunca um estado
  inventado). Linhas malformadas são ignoradas.
- `apps/web/src/lib/computer/computerSessionHealthView.ts` — módulo seguro
  para o cliente (mesmo split de `queueClient.ts` / `runtimeJobHealth.ts`):
  tipos + `deriveComputerSessionKindStatus()` (`active` / `empty` /
  `inactive` / `error`, função pura) + `describeComputerSessionKind()` (linha
  em pt-BR) + parse/erro tipado da resposta.
- `GET /api/computer/sessions` — somente leitura, só o usuário autenticado
  (`requireUser`, como `/api/runtime/queue`); toda saída é JSON tipado
  (`code`/`message`/`retryable`/`reference`); 401 sem login (o painel some,
  sem erro visível).
- `CockpitComputerSessionsPanel` — painel no layout do Cockpit, abaixo do
  painel da fila, atualizando a cada 30s: por tipo (Navegador / Terminal),
  estado (Ativa / Sem sessões / Inativa / Erro ao ler), linha em pt-BR e, por
  escopo, último save e tamanho do estado cifrado.
- Sem migration nova, sem segredo novo, sem mudança no workflow.

**O que NÃO cobre (limite honesto desta fatia):**

- O painel mostra o ÚLTIMO SAVE por escopo, não o detalhe
  restored/persisted de cada rodada — esse detalhe continua no
  `store-run.json` da rodada (a rota do Bot Loja já devolve `browserSession`).
  Registrar o último restore exigiria nova tabela/migration e escrita no
  caminho quente do executor — fora desta fatia.
- O painel nunca afirma "segredo configurado": o segredo vive só no worker
  (GitHub Actions) e o servidor do Cockpit não tem como saber se ele existe.
  O que o painel afirma é o que o banco prova: tabela existe, há sessão
  salva, último save há X.
- Nenhum cookie, variável de env, comando ou saída aparece no painel — por
  construção (o servidor não decifra), não por filtro.

## 3d. Diagnóstico da coleta zerada do Bot Loja (runs #7/#8)

**O que aconteceu ao vivo (2026-12-09):** com a flag
`PLUTAO_STORE_PRECONDITIONS_OK=true` (ML-only, Shopee pendente), as runs
#7 e #8 do `browser-worker` (slot triage) terminaram Success, loja HTTP
200 e `browserSession: { restored: true, persisted: true }` — a sessão
persistente funciona — mas `collected: 0` nas duas, sem produtos
rankeados. Antes desta fatia, a coleta engolia qualquer erro em silêncio
(`catch { return []; }`): o relatório não dizia se a página veio vazia,
se o ML mostrou o muro de verificação ou se o navegador nem subiu.

**Hipótese a provar com evidência (não assumir):** o Mercado Livre exibe
o muro de verificação de segurança (reCAPTCHA) antes dos resultados para
navegador headless com IP de datacenter do GitHub, e a coleta extrai o
texto dessa página — sem nenhum preço. Testes no navegador comum
mostraram que as duas formas de URL de busca retornam centenas de
resultados com preços, então o formato da URL não é o problema. A API
pública de busca do ML (`api.mercadolibre.com/sites/MLB/search`) devolveu
403 a partir da VM — não se sabe se funciona a partir do runner.

**O que esta fatia implementa:**

- `storeCollectDiagnostics.ts` — `buildCollectDiagnostic()` (função
  pura, testada): 1 diagnóstico por nicho com título da página, tamanho
  do texto extraído, nº de preços encontrados, se parece muro de
  verificação/captcha (heurística por marcadores) e o erro real quando
  houver. Só metadados — nunca o conteúdo do texto, cookies ou segredos.
  A emissão é best-effort e isolada: nunca quebra a rodada.
- Rota do Bot Loja (`POST /api/bots/store/run`): a resposta passa a
  incluir `collectDiagnostics` (1 por nicho) ao lado de `browserSession`.
- Workflow `browser-worker.yml`: passo "Test Mercado Livre public API
  (diagnostic)" — faz `curl` na API pública a partir do runner e salva
  HTTP status + primeiros 500 bytes em
  `browser-worker-out/ml-api-test.json` (vai para o artefato). O passo
  tem `if: always()` e nunca falha a run: 403 ou erro de rede só é
  registrado.

**Verificação ao vivo:** disparar o `browser-worker` (slot triage) e ler
o artefato: `store-run.json` deve trazer `collectDiagnostics` (título,
`textLength`, `priceMatches`, `looksLikeVerification`, `error` por
nicho) e `ml-api-test.json` deve trazer o `httpStatus` da API a partir do
runner.

**Ressalvas (o que NÃO foi provado):**

- O muro de verificação continua hipótese até a rodada com diagnóstico
  mostrar `looksLikeVerification: true` com título de verificação.
- A API pública pode dar 403 também no runner — o teste só registra o
  fato, e esta fatia NÃO implementa fallback para a API.
- `browserSession` agrega as 4 coletas de nicho: na run #7,
  `restored: true` já apareceu na primeira rodada destravada, porque os
  nichos seguintes restauram o que o primeiro salvou dentro da mesma
  rodada. O campo prova que salvar/restaurar funciona, não separa
  restore dentro da rodada de restore entre rodadas.

**Identificação da página de 243 caracteres (run #10, fatia seguinte):**

- **O que foi instrumentado agora:** `buildCollectDiagnostic()` passa
  a incluir `textSample` — amostra do texto do body da página pública
  de busca, com whitespace normalizado (quebras/espaços múltiplos
  colapsados, trim) e truncada a 500 caracteres — SOMENTE quando a
  navegação extraiu texto não-vazio; nos caminhos de erro e com o
  navegador desabilitado o campo fica ausente. A heurística
  `looksLikeVerification` não mudou: continua usando a amostra de 2000
  caracteres. Sem cookies, sem headers de auth, sem conteúdo de páginas
  logadas: a coleta só visita a busca pública.
- **Como verificar ao vivo:** disparar o `browser-worker` (slot
  triage) e ler `textSample` por nicho em `store-run.json` (no artefato
  da run). A amostra deve dizer o que é a página mínima de 243
  caracteres que as runs #7/#8/#10 viram em todos os nichos.
- **Ressalvas:** a amostra pode revelar muro com outras palavras
  (sem os marcadores da heurística), página de erro genérica ou
  conteúdo inesperado — não assuma a causa antes da rodada. Se a
  amostra não bastar para identificar a página, o screenshot do
  navegador fica como opção de fatia seguinte.

**Endurecimento do navegador + URL final no diagnóstico (run #11, fatia seguinte):**

- **Evidência da run #11 (2026-12-09, após a PR #242):** o `textSample`
  idêntico nos 4 nichos é o texto estático da parede de verificação de
  risco do ML ("Mercado Libre - Donde comprar y vender de todo Hubo un
  error accediendo a esta pagina... Ir a la página principal"). Teste
  com curl revelou o mecanismo: o edge do ML detecta o tráfego de bot e
  responde **302** para
  `https://www.mercadolivre.com.br/captcha/wall/web-risk-verification?go_url=...&tid=...`
  com header `x-is-search-bot: true`. NÃO é captcha visível: é uma
  parede que roda JS e, se o navegador parecer humano o bastante,
  redireciona de volta para o `go_url`. Por isso
  `looksLikeVerification` era `false` (o texto estático não contém os
  marcadores da heurística) e a parede não era detectável — o
  diagnóstico não registrava a URL final após o navigate.
- **O que esta fatia muda (sem novas dependências):**
  - `browserExecutor.ts` — contexto com opções "human-like" exportadas
    (`HUMAN_LIKE_CONTEXT_OPTIONS`): userAgent de Chrome 131 em Linux
    (o runner é Ubuntu), viewport 1280x720, locale `pt-BR`, timezone
    `America/Sao_Paulo`, header `Accept-Language: pt-BR,pt;q=0.9` —
    nos dois modos (sessão Neon e perfil em disco). Após o navigate,
    espera best-effort de até 15s por `networkidle` (nunca falha o
    passo): se a parede de JS passar e redirecionar de volta ao
    `go_url`, a coleta pega os resultados; se não passar, a rodada
    segue normalmente.
  - `storeCollectDiagnostics.ts` — o diagnóstico ganha `finalUrl`
    (URL após o navigate, truncada a 200) e `blockedByWall` (true
    quando a URL final contém `/captcha/` ou `web-risk-verification`,
    via helper puro `isBlockedByWallUrl`). A API pública do ML segue
    descartada como fallback (403 por IP/reputação, não por header).
- **Como verificar ao vivo:** disparar o `browser-worker` (slot
  triage) e ler `finalUrl` / `blockedByWall` / `textSample` por nicho
  em `store-run.json` (no artefato da run). Se `blockedByWall: true`,
  a parede barrou a coleta; se `finalUrl` for a URL de busca e
  `textSample` trouxer resultados com preços, o endurecimento
  funcionou.
- **Ressalva honesta:** se o edge continuar barrando por IP de
  datacenter do GitHub, o endurecimento de fingerprint não basta. Os
  próximos caminhos são a coleta com a sessão logada (depende do
  Jadiel semear o login no perfil/sessão) ou a API oficial do ML com
  OAuth (depende de decisão dele) — sem prometer resultado nesta
  fatia.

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
  O que a segunda fatia faz: registrar comandos + saídas no Neon e recriar
  o contexto (cwd, env) a cada execução. Um `tmux`/`screen` de verdade exige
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

### Primeira fatia — sessão do navegador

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

### Segunda fatia — sessão de terminal

1. Aplicar a migration 0047 no Neon (SQL Editor, idempotente).
2. Nenhum segredo novo é obrigatório: `PLUTAO_TERMINAL_STATE_SECRET` é
   opcional — sem ele, a chave é o segredo do navegador (passo 2 da
   primeira fatia). Criar um segredo dedicado só se quiser girar a chave
   do terminal sem tocar na do navegador.
3. Teste ao vivo: uma missão que usa a tool `process` com
   `session: { scope: "store" }` — primeiro comando com `cwd: "sub"`
   (ex.: `node --version`), segundo comando sem `cwd` (ex.:
   `node -e console.log(process.cwd())`). O segundo deve rodar dentro de
   `sub` e o retorno deve trazer `terminalSession.restored: true` no
   segundo e `persisted: true` nos dois. O teste roda no worker do Actions
   (a tool recusa na Vercel serverless, sem armazenamento local); a missão
   pode ser drenada pelo próprio `browser-worker`.
4. Sem o passo 1, a tool segue funcionando (cada comando com cwd explícito)
   e apenas registra `persistError`.

### Terceira fatia — visibilidade no Cockpit

1. Nenhum passo de ativação: o painel lê o que já existe no Neon e mostra
   o estado de cada tipo — "Inativa — migration 0046/0047 não aplicada" até
   os passos acima serem feitos, "Sem sessões" com a tabela pronta, "Ativa"
   com a primeira sessão salva. É o jeito de conferir a ativação das duas
   primeiras fatias sem abrir o `store-run.json`.
2. Verificação ao vivo: com as migrations aplicadas e uma rodada do
   Bot Loja (ou um comando `process` com session) executada, o painel do
   Cockpit deve mostrar o escopo `store` com o último save recente.

## 7. Segurança

- Segredos nunca em texto claro fora do cofre: o estado cifrado é o único
  conteúdo da tabela; a chave vive só no GitHub secret (worker).
- A linha nunca é exposta por rota de usuário; só código do servidor no
  worker lê/escreve (a rota do Bot Loja exige `CRON_SECRET`).
- `clearBrowserSessionState` é o escape hatch para login obsoleto (não há
  rota — uso interno/futuro).
