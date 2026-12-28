# CURRENT_STATE.md — Plutão

**Última atualização:** 2026-12-27 — conferido contra a `main` `d1895d2`
(merge da PR #364) e o código (Frente C). A seção de 2026-12-15 abaixo é
registro da época, não estado atual.

## Estado atual (2026-12-27, main `d1895d2` / PR #364)

| Área | Status | Evidência / observação |
|------|--------|------------------------|
| Allowlist de acesso | **IMPLEMENTED** (PR #364) | Só os dois e-mails seed ou linha em `access_allowlist`; guest/cadastro fechados, card "acesso ainda não liberado", fail-closed em todos os caminhos de entrada e na leitura de sessão. **NÃO VERIFICADO no aparelho do dono.** |
| Sessão/magic hash + rate limit | **IMPLEMENTED** (PR #363) | Tokens hasheados, rate limit nos fluxos de login/código. |
| Subagentes visíveis / evidência confiável / capacidade honesta | **IMPLEMENTED** (PRs #362, #361, #360) | 320 ferramentas classificadas honestamente (11 executam no chat na recontagem registrada). **Prova no aparelho pendente.** |
| Baseline Drizzle `0000` + `0001_access_allowlist` | **RELATADO APLICADO, SEM READ-BACK** | Segundo o dono (2026-12-27, via ChatGPT), baseline+0001 foram aplicados em produção. **Nenhum read-back direto foi feito ainda** — não afirmar como verificado. Read-back somente-leitura: `npm run verify:ledger -w @plutao/db` (`packages/db/scripts/verify-migration-ledger.mjs`, transação READ ONLY, confere hash/timestamp do journal + tabelas/seed da 0001). Histórico antigo (`packages/db/drizzle/`, até 0059) segue arquivo não-executável: **nunca reconstruir/replay**. |
| Migrations reais futuras | **BLOQUEADO ATÉ READ-BACK** | `npm run migrate -w @plutao/db` continua fail-closed de propósito. Só destravar depois do read-back acima conferir e com janela nomeada pelo dono. Adoção do baseline provada em Postgres real no CI (job `integration`, `baselineAdoption.pg.integration.test.ts`: recusa vazio/divergente, adota sem replay, 0001 pelo migrator real, reruns no-op). |
| E2E autenticado | **IMPLEMENTED, NÃO EXECUTADO contra staging** | `e2e/auth-allowlist-staging.spec.ts` + `e2e/authenticated-cockpit.spec.ts`, guard fail-closed (`apps/web/src/lib/testing/stagingGuard.ts`): sem default de produção, produção recusada, sem skip silencioso. Workflow fail-closed pronto no commit local, mas bloqueado no push (GitHub App sem permissão `workflows`, 403 em 2026-12-27); com o workflow antigo os specs falham fechado. **Staging real ainda não existe** (ver bloqueio abaixo) — nenhum run verde contra staging até provisionar. |
| Staging Postgres real | **NÃO PROVISIONADO — BLOQUEIO** | Não há ambiente de staging (URL, banco Neon branch/preview, usuário de teste liberado, secrets `PLUTAO_E2E_*`) no repo/CI. Provisionar exige decisão/acesso do dono (Neon branch + Vercel preview com envs próprias, nunca cópia das de produção sem autorização nomeada). Roteiro: `docs/STAGING_E2E.md`. |
| Sessão genérica: transferência e motivo tipado (fluxo completo 2026-12-28) | **IMPLEMENTED — pendente merge/prova no aparelho** | Resíduo ocioso do próprio dono em outra conversa transfere a vaga única sozinho (fechamento atômico com guardas no store: dono, agente, canal expirado, ociosidade, sem gate de login); controle humano, espera de login, uso recente e outro usuário nunca são roubados — recusam nomeados (`SESSION_LIMIT` + `elsewhere`, sem vazar conversa alheia). Painel/card nomeiam "aberto em outra conversa" com ação confirmada "Encerrar anterior e ligar aqui"; lease não estica por heartbeat/re-attach; motivo da reserva chega tipado à tool/loop (`classifyRecovery` também no passo determinístico); modelo vazio tem retry no principal + contingência e o desfecho nomeia o erro real da ferramenta. Sem migration, política de 1 sessão genérica e sessões de bot intactas. **NÃO VERIFICADO no aparelho do dono.** |
| Seletor de idioma/overlay Shopee (fluxo completo 2026-12-28) | **IMPLEMENTED — pendente merge/prova no aparelho** | Coleta enxerga candidato de intersticial conhecido como `div` clicável sem role, antes do teto de 80 (modal em portal não cai fora); clique de dispensa com mouse real CDP no centro do nó (sintético só reserva); pós-condição obrigatória — "dispensado" só com overlay sumido no snapshot seguinte, clique sem efeito retenta uma vez e nomeia a falha no card/detalhe, overlay sem clique coletado também nomeia; re-checagem de modal tardio antes do card de login; botão flutuante do chat some durante controle humano nas três superfícies. Snapshot real da Shopee não coletado neste ambiente (sem Chrome local, download bloqueado) — correção não depende da premissa e nomeia a falha se persistir. Sem migration. **NÃO VERIFICADO no aparelho do dono.** |
| Bot leve serverless (Telegram Dictator) | **IMPLEMENTED — pendente merge/prova no aparelho** | Perfil opt-in por bot em `users.preferences.botLightProfiles[botId]` (sem migration, sem serviço novo/cobrança): execução na fila durável existente (runtime-worker Vercel/Actions + Neon, lease/gates atuais, agenda 07/13/19 intacta). Ligado, o passo do modelo impõe sem computador/processo/arquivos/exportações/conectores, só `note` já habilitada no bot, promessa de catálogo só `executor-chat` (11; capacidade honesta 11/56/238/15 intacta) e teto de passos de modelo por execução (padrão 8, máx. 12; estourou para antes de chamar o modelo). Rota `GET/PUT /api/bots/[id]/light` + seção no editor do bot. **NÃO VERIFICADO no aparelho do dono.** |

**Regra deste documento:** capacidade só é **VERIFICADA** com evidência de
uso real; código na `main` = **IMPLEMENTED**; relato sem read-back =
**RELATADO**, nunca verificado. O que não tem prova fica **NÃO
VERIFICADO**, mesmo com PR mergeada e CI verde.

---

## Registro anterior (2026-12-15, main `65ab991` / PR #292)

> **Correções a registros antigos deste documento** (o histórico abaixo é
> mantido como registro da época, não como estado atual):
> - Migrations **0042/0043**: citadas como "pendentes" nas rodadas 7–8 —
>   **já aplicadas**, verificadas objeto a objeto em produção em
>   2026-12-06. Idem **0054** (2026-12-14), **0055** (2026-12-14) e
>   **0056** (2026-12-15), aplicadas e verificadas no Neon.
> - **Ciclo A–F "fechado" (2026-09-28) × hardening H1–H9**: não é
>   divergência, é sequência — o ciclo fechou em setembro; o hardening
>   H1–H9/X1/X2 veio depois (2026-10-07) e consta na matriz abaixo.
> - **Autoevolução da Nix**: continua **NÃO VERIFICADA** (sem produtor de
>   evidência `tests/ci/build`; ver linha própria na matriz).

## Estado atual (2026-12-15)

| Área | Status | Evidência / observação |
|------|--------|------------------------|
| Bot Loja executor F1–F6 | **IMPLEMENTED** (PRs #250, #252–#256) | Fila/aprovação/links em lote, espaço do bot (Fila/Computador/Chat), vídeo template, cofre + publicação Instagram via API oficial, YouTube Shorts, livro de conversão. Coleta 3×/dia provada em produção (2026-12-12). **NÃO VERIFICADO:** teste completo F1–F6 ponta a ponta (pende de contas/tokens do dono). |
| Navegador do bot (Kernel) | **IMPLEMENTED** (PRs #258, #259) | Provedor detectado automaticamente pelo que está configurado e bem-formado no servidor; sem campo falso de chave. Roteiro: `docs/NAVEGADOR_KERNEL_ROTEIRO.md`. |
| Fundação visual/UX fatias 0–7 | **IMPLEMENTED** (PRs #260–#267) | Identidade noite índigo + âmbar, navegação + busca global, chat, espaço do bot, Cockpit, conectores honestos, MCP personalizado real com OAuth (migration 0053), Configurações/privacidade. |
| MCP personalizado | **IMPLEMENTED** (PRs #266, #268–#270, #278) | Runtime real + OAuth completo; erro nomeia a causa; card "conectado". **NÃO VERIFICADO:** registro de servidor público de teste pelo dono no aparelho; agente ainda não chama ferramentas MCP a partir do chat. |
| Home/login + código por email | **IMPLEMENTED** (PR #272, migration 0054 aplicada) | Fluxo único, Google primeiro, código de 6 dígitos (só hash, 10 min, 5 tentativas). Envio real depende de provedor de email configurado no servidor — **NÃO VERIFICADO** neste documento. |
| Trava anti-invenção | **IMPLEMENTED** (PR #273) | Inventário real de ferramentas/conectores antes de afirmar; recusa honesta sem ferramenta. |
| Voz grátis por turnos + palco Live | **IMPLEMENTED** (PRs #274–#276, #278, #284, #285) | Botão de voz no compositor, seletor de vozes limpo, palco em tela cheia com orbe por estado, mutar real. **NÃO VERIFICADO:** resposta falada no aparelho do dono após as correções (prova pendente). |
| Barra de aprovação única | **IMPLEMENTED** (PR #277) | Card detalhado só após "Analisar", um gate por vez. |
| ARTEMIS/Executores E1+E2 | **IMPLEMENTED** (PR #279) | Aba sem travar, resultado visível, health/configuração na tela, criar execução com aprovação. E3+ não implementado. |
| Conectores unificados | **IMPLEMENTED** (PR #282) | `/conectores` é a superfície única; Configurações e chat apontam para ela. |
| Bots com arquivos + skills | **IMPLEMENTED** (PR #283, migration 0055 aplicada) | Upload com extração de texto no servidor (original não guardado; PDF escaneado sem OCR), catálogo de skills em código ligável por bot. |
| Chat/perfil UX + foto de perfil | **IMPLEMENTED** (PRs #286, #290; migration 0056 aplicada) | Novo chat com saudação e ações rápidas, identidade consistente, perfil com foto do Google/GitHub ou upload (reduzida no aparelho). |
| Catálogo de 24 avatares | **IMPLEMENTED** (PR #287) | Substitui os presets; animação por estado em código; Live segue o avatar; troca pedindo no chat; reações contextuais. |
| Manifesto de capacidades | **IMPLEMENTED** (PR #288) | Gerado do código (`apps/web/src/lib/capabilities/manifest.ts`), injetado a cada turno; novidades desde a última versão vista entram no contexto. |
| Trava de evidência + tracing | **IMPLEMENTED** (PR #289) | Afirmar ação sem ferramenta executada no turno é bloqueado/corrigido (`apps/web/src/lib/chat/simulationGuard.ts`); trace do turno persistido. Guardrail por padrões pt-BR — afirmação disfarçada pode passar. |
| Registro de 320 ferramentas | **IMPLEMENTED — Fatia 1** (PR #291) | Registro declarativo em `packages/domain/src/tools/` (13 categorias, incl. 15 de futuro com servidor com condição de ambiente detectada automaticamente). Executores reais das internas (avatar/tema/perfil/navegação/memória). Demais fatias não implementadas; ferramenta sem executor é declarada honestamente. |
| Raciocínio narrado + menu | **IMPLEMENTED** (PR #292) | Pensamento exibido em narrativa natural, sem termo interno; ferramenta interna roteada antes de conector/trava; menu hambúrguer rolável até o fim no mobile. **NÃO VERIFICADO:** prova no aparelho do dono. |
| Autoevolução da Nix | **NÃO VERIFICADO** | Sem produtor de evidência `tests/ci/build`; validação fail-closed (PR #222). Não afirmar que funciona. |
| Identidade provider/model + fallback visível (Frente B) | **IMPLEMENTED — pendente merge/prova no aparelho** | Quem respondeu de fato (contingência inclusive) vai no resultado da chamada (`path.ts`), no trace persistido do turno (`trace.turn.modelIdentity`, sobrevive ao reload), na evidência/checkpoint da missão (`step.ts`) e no toast nomeando o modelo de contingência. Antes: checkpoint de missão registrava a primária configurada (`groq` fixo/modelo do bot) mesmo quando a contingência respondia, e o fallback do chat sumia no reload. |
| Agenda individual por bot 07/13/19 (Frente B) | **IMPLEMENTED — pendente merge/prova no aparelho** | `GET/PUT /api/bots/[id]/schedule`, config em `users.preferences.botSchedules[botId]` (sem migration), nasce desligada, padrão 07:00/13:00/19:00 America/Sao_Paulo, teto 3 rodadas/dia/bot (cadência reduzida/cota grátis). Materializador no runtime-worker existente cria a missão do slot com `idempotencyKey=schedule:<botId>:<data>:<HH:MM>` (dedupe atômico, sem duplicar), tolerância de 2h sem backlog, teto de criações por invocação, skips nomeados (bot arquivado/inativo, modelo não configurado). Bot Loja segue 09/14/19 próprio, intocado. |

**Regra deste documento:** capacidade só é **VERIFICADA** com evidência de
uso real; código na `main` = **IMPLEMENTED**. O que não tem prova fica
**NÃO VERIFICADO**, mesmo com PR mergeada e CI verde.

---

## Histórico (registros da época — não é o estado atual)

## Matriz

| Área | Status | Evidência / observação |
|------|--------|------------------------|
| **Hardening final de segurança, loops e identidade (H1–H9 + X1/X2)** | **IMPLEMENTED — checks locais verdes** | Write gates server-side single-use + hash + ownership; DoD sem `force=true` (teto `INCONCLUSIVE`); sanitização central; filtros Supabase estruturados; OAuth redirect fail-closed + rate limit por grant; sandbox por usuário/execução com IDs validados e symlink real; exports HTML allowlist; registry fail-closed; limite de iterações/tempo/tokens e detecção de não progresso; identidade configurável aplicada ao prompt. Prova detalhada: `docs/HARDENING_FINAL.md`. Smoke Vercel pós-deploy ainda deve ser executado. |
| Navegação e auth (email/senha) | **VERIFICADO** | Smoke produção. |
| Modo Convidado (Guest Mode) | **VERIFICADO** (2026-09-25) | Landing + `POST /api/auth/guest` + limits. Fix auto-create PR #56. Smoke AC3/AC4: pill sobrevive a refresh; LimitModal e cadastro OK. |
| BUG-03. Persistência de conversas/mensagens no servidor | **VERIFICADO** (2026-09-27) | MCP `plutao_send_message` → `list_conversations` 1→2; mesma tabela `conversations` que o drawer da UI. Migration `0016` + API REST. |
| Write gate (GitHub write) | **VERIFICADO** (2026-09-25) | Smoke: `GATE_PENDING` → aprovação humana → repo público `plutao-smoke-gate` criado com README. **Ressalva:** feedback de execução no chat ainda pendente. |
| **H1 — Write gate validado no servidor** | **IMPLEMENTED** (2026-10-07) | Bypass por `_gateApproved` eliminado. Escrita exige `_gateId` do próprio usuário, status `approved`, `payload_hash` conferido e consumo atômico de uso único (`pending → approved → executing → executed`). Migration `0020` aplicada no Neon. Testes: cloudflare/render/supabase/github. |
| **H2 — DoD sem bypass `force`** | **IMPLEMENTED** (2026-10-07) | `force` removido de `transition.ts` e ignorado na rota; novo status terminal `INCONCLUSIVE`; sem evidência o teto nunca é `COMPLETED`. Teste: `dodInconclusive.test.ts`. |
| **H3 — Sanitização central de segredos** | **IMPLEMENTED** (2026-10-07) | `lib/security/sanitize.ts` aplicado em trace do chat, evidência de missão, `audit_events`, erro para o cliente (com `ref` de correlação) e títulos de conversa. |
| **H4 — Filtros Supabase validados** | **IMPLEMENTED** (2026-10-07) | `lib/connectors/supabaseFilters.ts`: operadores em allowlist, parâmetros reservados recusados, `select` e tabela validados. |
| **H5 — Rate limit MCP em todas as tools** | **IMPLEMENTED** (2026-10-07) | `withMcpGuards` cobre as 5 tools; bloqueio auditado como `rate_limited`. |
| **H6 — Export HTML sanitizado** | **IMPLEMENTED** (2026-10-07) | Allowlist de tags/atributos em `lib/security/htmlSanitize.ts`; `<script>`, `on*` e `javascript:` neutralizados. |
| **H7 — Capabilities fail-closed** | **IMPLEMENTED** (2026-10-07) | Fallback permissivo do GitHub removido; capability ausente = negado em todos os conectores, via `capabilityBlockReason`. Testes por conector. |
| **H8 — Isolamento de sandbox por usuário** | **IMPLEMENTED** (2026-10-07) | Namespace `userId__executionId` (fim do `default` compartilhado); resolução de caminho sem mutação de env global; proteção de escape por symlink. |
| **H9 — Registro de capacidades** | **IMPLEMENTED** (2026-10-07) | `lib/capabilities/registry.ts` como fonte de verdade; `evaluateCapability`/`evaluateInternalTool` fail-closed; `assertRegistryCoverage()` contra manifestos; `docs/CAPABILITIES.md` gerado e verificado em teste de drift. |
| **X1 — Anti-loop de agente (autorizado pelo fundador)** | **IMPLEMENTED** (2026-10-07) | `MAX_TOTAL_ITERATIONS=60` acumulado no checkpoint, teto de 240 s por request, detecção de tool repetida e de output idêntico. Fecha o risco de queima de tokens entre retomadas. |
| **X2 — Identidade do agente aplicada (autorizado pelo fundador)** | **IMPLEMENTED** (2026-10-07) | Perfil de Configurações > Agente (`name`/`identity`/`personality`) era carregado e descartado no chat; o MCP usava persona hardcoded diferente. Agora `lib/agente/identity.ts` alimenta chat e MCP com a mesma identidade e os mesmos princípios operacionais. Default permanece idêntico a `NIX_IDENTITY`. |
| **Hardening de escrita no chat (Bugs 1, 2 e 3)** | **VERIFICADO** (2026-10-03) | **BUG 1:** Captura e tratamento de erros no pipeline tool -> write gate. **BUG 2:** Validação de nome do projeto Vercel. **BUG 3:** Label amigável em `/api/model/status` e Cockpit. |
| **Fix & Hardening Runtime de Missões (#109+#110+#111)** | **IMPLEMENTED** (2026-10-03) | Catch FASE 3 grava evidência `model_error`; `maxDuration = 300` no resume pós-gate; sanitização de payload no boundary de `client.ts`. **Pendente:** smoke formal em produção de missão completa. |
| **Worker durável de missões** | **IMPLEMENTED — prova local I-01 (2 nós dependentes) verde; smoke produção pendente** | Enfileira via autonomous-run; worker autenticado `POST /api/cron/runtime-worker`. **B-01 (#185):** retry sem erro SQL. **B-02 (#186):** UI sem erro cru. **B-12 (#187):** drain de continuations na mesma invocation (até 8 jobs / 260s) + wake `graph_continued` com delay 0; Vercel Queues continua opt-in (`RUNTIME_WORKER_QUEUE_ENABLED`); GitHub Actions como recovery. **I-01:** provada localmente por teste E2E com dois nós dependentes até `COMPLETED`/`SUCCEEDED` com evidência e DoD; falta o smoke formal em produção. |
| **Entrada única + grafo versionado V2 serial** | **IMPLEMENTED — intake/configuração parcialmente verificados; execução serial pendente** | Intake, replay deduplicado, conflito `409`, ownership básico verificados. Enqueue cria job; Write Gate, DoD/evidence por nó e paralelismo sem evidência completa. |
| **Preferência de modelo server-side + Resiliência a Rate Limit (#112)** | **IMPLEMENTED** (2026-10-03) | `preferredModel` em preferences; retry com backoff/`Retry-After`. Smoke produção pendente. |
| **Modelos GGUF locais no APK (vitrine + chat)** | **IMPLEMENTED — uso em device parcial** (2026-10-15, PRs #152–#155) | Download/import SAF; `LocalModelPlugin`; llama.cpp oficial (submodule); CI Android Debug verde + artifact `plutao-debug-apk` (arm64-v8a/x86_64). ChatML Qwen, stop EOG/`<|im_end|>`, maxTokens 96, `n_threads≤4`, sampler top_k/top_p/temp, throttle, cancel. **Pendente:** polimento device; preload; unload smoke. Browser não executa GGUF. |
| **Chat — timeline de cards de ferramenta + anti-missão fantasma** | **IMPLEMENTED** (2026-10-13, PRs #148–#151) | Cards de ferramenta na ordem de execução; `isExplicitMissionRequest`; strip de JSON inventado; tool-first para análise de repo GitHub. **Pendente:** smoke produção; fallback cloud em 429. |
| **Hardening de Fallback de Erro no ConnectorRuntime** | **VERIFICADO** (2026-10-03) | Catch retorna `executed: false` sem tool_start pendente. |
| **GitHub Files Write (`github.files.write`)** | **VERIFICADO** (2026-10-03) | Git Trees API; write gate; limites e path traversal. |
| **GitHub Pro (Branches, PRs, Code Search & Tree)** | **IMPLEMENTED** (2026-10-03) | Escritas sob Write Gate. Smoke branch/PR produção pendente. |
| **Exportação de arquivos (`files.export_*`)** | **VERIFICADO** (2026-10-03) | PDF/XLSX/MD/HTML no filesystem pessoal. |
| **Voz on-device (Kokoro + Piper + Supertonic)** | **VERIFICADO comportamental** (2026-09-27) | Packs e retomada; kill-tests M3/M5 pendentes. |
| **Sistema de voz da Nix (orbe, wake phrase, permissões, segundo plano)** | **IMPLEMENTED — unit VERIFICADO, device smoke pendente** (2026-12-04) | Orbe flutuante única (`NixVoiceOrb`) substitui os botões retangulares; wake phrase “Hey, Nix”/“Plutão” com reinício determinístico; máquina de estados fail-closed; permissões nativas no primeiro acesso (mic/notificações) e tela sempre por diálogo por sessão; serviço foreground Android `NixVoiceSessionService` (tipo microphone, notificação visível) via `NixVoicePlugin`; detecção central de plataforma (`lib/platform/platform.ts`) com capacidades declaradas para desktop/PWA/APK. 86 testes novos passando; smoke Android/device pendente (CI `android-debug.yml`). |
| B1. Login social (Google/GitHub) + Magic Link | **IMPLEMENTED** | Código + migrations; smoke depende de `AUTH_*` + Resend. |
| Mission Workspace + auto-plan + stop | **IMPLEMENTED / parcial VERIFICADO** | Plano, gate, CANCELLED. |
| **Autoevolução da Nix — validação de missões do ciclo** | **IMPLEMENTED fail-closed — NÃO VERIFICADO** (2026-12-05, PR #222) | `evaluateEvidence` (cycle.ts) considera TODAS as evidências brutas de `missions.evidence`; qualquer `failed`/`falhasPendentes>0` bloqueia, item sem estrutura ⇒ `unverified`, e `validated` exige ≥1 item `tests|ci|build` passed. Motivos do NÃO VERIFICADO: **(1)** ainda não há produtor de evidência `tests`/`ci`/`build` — o runtime grava `dod`/`mission-run` (`runAutonomousMissionServer.ts`), que registram mas NÃO validam, então toda missão real termina `deferred` até existir integração de CI; **(2)** o formato legado de evidência (`{id,type,status,content,…}`, ownership.ts) convive na MESMA coluna jsonb — sem o tratamento do formato legado, itens legados chegam a `evaluateEvidence` como inválidos ⇒ `unverified`. Fail-closed por design: nunca valida sem prova real. |
| Identidade do Agente (Nix) | **VERIFICADO** (2026-10-07) | `lib/agente/identity.ts` no chat e MCP. |
| Chat Núcleo + system prompt | **VERIFICADO** | Produção. |
| Chat — awareness de conectores / tools GitHub / Vercel | **VERIFICADO** | OAuth real. |
| Chat — FollowUpChips / fila / esclarecimento pré-tool | **IMPLEMENTED** | |
| Card inline Conectar/Pular | **IMPLEMENTED** | |
| Extrator de plano (anti falso-positivo) | **IMPLEMENTED** | |
| Conectores UI (Sheet + Configurações) | **IMPLEMENTED** | |
| GitHub OAuth App + callback | **VERIFICADO** | |
| Vercel conector | **VERIFICADO** | |
| Neon / Stripe / Supabase / Telegram / Cloudflare / Render | **IMPLEMENTED** (smokes variados) | Ver `docs/CAPABILITIES.md`. |
| **MCP fase 2** | **VERIFICADO** (2026-09-27) | Consent dual, audit, rate limit, persistência. |
| Model resolve / test + fallback UI | **IMPLEMENTED** | |
| Navigation `/planos` + founder pricing | **VERIFICADO** | |
| **UX de Configurações & Conectores** | **VERIFICADO** (2026-10-03) | Tabs URL/localStorage; OAuth feedback; modal desconectar. |
| Tour guiado com spotlight | **VERIFICADO** (2026-10-03) | |
| Billing Stripe (checkout/webhook) | **IMPLEMENTED** — TEST **6/6**; LIVE pendente | Migration 0012. |
| B2. Ações por conversa | **IMPLEMENTED** | |
| `/ajuda` + `/legal/*` | **IMPLEMENTED** | Bot de ajuda pendente. |
| Auditor workflow | **IMPLEMENTED** | |
| Migrations Neon produção | **IMPLEMENTED** (2026-10-07) | 0000–0020+ aplicadas. |
| Smoke M5 formal (missão + tool + evidência) | **PARCIAL** | Tools no chat OK; trilha formal a formalizar. |
| Durable execution gerenciado (Inngest etc.) | **DESIGNED** | Worker local `runtime_jobs` é o fechamento atual. |
| PWA / APK debug | **IMPLEMENTED (debug)** / lojas **PLANEJADO** | `android-debug.yml` + Capacitor; lojas após V1 web. |
| TypeScript monorepo | **ALIGNED** | |

---

## Atualização 2026-12-05 (rodada 8 — fencing atômico + vínculo reserva↔geração 0043, PR #218)

**Duas lacunas da rodada 7 fechadas e um defeito SQL latente corrigido (todos provados contra PostgreSQL real):**

1. **Fencing do fechamento não era atômico de verdade.** Causa raiz: `closeBotSessionFenced` usava `UPDATE computer_sessions ... FROM agents a WHERE ... a.lifecycle_generation = expected`. Empiricamente provado (experimento isolado + teste pg com barreira): um `UPDATE...FROM` **não bloqueia** na linha de `agents` alterada por uma transição não-commitada e **não reavalia** a linha após o commit — o fechamento prosseguia com geração STALE (janela TOCTOU entre "consultar geração" e "fechar"). Correção (`store.ts`): **CTE data-modifying** — `WITH gate AS (SELECT a.id FROM agents a WHERE ... AND a.lifecycle_generation = expected FOR UPDATE) UPDATE computer_sessions cs ... FROM gate WHERE ... AND gate.id = cs.bot_id::uuid`. O `FOR UPDATE` da CTE bloqueia na transição concorrente e o EvalPlanQual reavalia a geração com a versão mais recente: divergente → CTE vazia → 0 linhas → `fencing_refused`. Statement único em autocommit (nenhuma transação aberta durante I/O externo). Resultados distintos preservados: `closed` / `already_closed` (idempotente) / `fencing_refused`; falha de persistência PROPAGA.
2. **Reserva não estava vinculada à geração que a autorizou.** `confirmReservation` aceitava `archived=false` sozinho: uma criação iniciada na geração 10 podia ser confirmada após arquivar (11) e restaurar (12). Correção: migration **0043** (`computer_sessions.authorized_generation integer`, NULLABLE, aditiva, sem reescrita de tabela) + o gate grava `a.lifecycle_generation` **no mesmo statement** da autorização; a confirmação pós-`createSession` (e o re-attach de `ensureSession`) exige **igualdade** entre a geração armazenada e a atual — divergência ou NULL (pré-protocolo) → `RESERVATION_CANCELLED`, navegador descartado, zero escritas duráveis, nada ressuscita.
3. **Defeito SQL latente no gate (`tryReserve`).** O `RETURNING id, a.lifecycle_generation AS authorized_generation` é **inválido no PostgreSQL**: o RETURNING de `INSERT...SELECT` não referencia a tabela-fonte. Em produção (Neon) o gate lançaria erro em toda reserva de bot. Correção: `RETURNING id, authorized_generation` (a coluna-destino já contém exatamente `a.lifecycle_generation` da linha inserida) — agora executado de verdade contra PostgreSQL real pela cadeia de migrations.
4. **Higiene dos testes:** `reserveConfirmation.test.ts` — harness tipado estrito (`generation: number`) e asserção residual (`.resolves.toBeTruthy` sem invocação, id copiado de outro teste) substituída por verificação real do registro (vivo, vínculo da geração original, nenhuma escrita da recusa).

**Invariantes finais (provados em pg):** uma reserva só é confirmada na mesma geração em que foi autorizada; uma operação só fecha uma sessão se a geração esperada ainda for válida NO MOMENTO da escrita durável; uma restauração não ressuscita reservas antigas; operações antigas não fecham nem validam sessões de gerações novas (a higiene usa a geração vigente).

**Testes (PostgreSQL real, `officeMigrations.pg.integration.test.ts` — 16/16):** cadeia 0000→0043 aplica na ordem do journal com `authorized_generation` presente; **CENÁRIO A** (barreira: fechamento bloqueia na transição não-commitada; ao commitar, EvalPlanQual recusa — sessão permanece viva; positivo: fecha com geração válida, idempotente, probe distingue `already_closed`/`fencing_refused`, outros bots intocados); **CENÁRIO B** (reserva autorizada na geração 10 → arquivamento 11 com higiene → restauração 12 → confirmação recusa a reserva antiga `not-live`/`generation-mismatch`; NULL pré-0043 recusado fail-closed; resíduo fechado SOMENTE pela geração vigente; reserva nova nasce vinculada à geração 12 e é confirmada); **CENÁRIO B-barreira** (reserva bloqueada no arquivamento em andamento; após commit+restaurar, gate reavalia e recusa; a reserva seguinte já nasce com a geração nova); **CENÁRIO C** (duas instâncias intercalam reserva 20 → arquivamento 21+higiene → restauração 22 → reserva nova 22: operação antiga NÃO fecha sessão de geração nova (fence 0 linhas, sessão permanece viva), confirmação antiga recusada, confirmação nova aceita, resíduo antigo só é atuável pela geração vigente). `reserveConfirmation.test.ts` inclui o caso de igualdade de geração no `ensureSession` (re-attach entre instâncias).

**Bateria executada:** `npm test` → 1 536 passando / 54 skipped (Browserless/credenciais — não executados, não aprovados); pg local (PostgreSQL real, `localhost:55432`) → 52 passando / 1 skipped nos arquivos pg; `tsc --noEmit` apps/web e packages/db → 0 erros; `eslint` → 0 erros (warnings pré-existentes); `npm run build` → OK.

**Migrations:** **0043 (`packages/db/drizzle/0043_session_authorized_generation.sql`) NOVA — PENDENTE de aplicação no Neon pelo dono**, na ordem 0042 → 0043; aditiva (coluna NULLABLE, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`), preflight de sessões vivas documentado no header, rollback documentado (só seguro com rollback do código junto). **0042 também segue pendente; não reaplicar 0040/0041.** *(Registro da época — 0042/0043 aplicadas e verificadas depois; ver correção no topo.)*

---

## Atualização 2026-12-04 (rodada 7 — protocolo de concorrência do computador por bot, PR #218)

**Revisão da rodada 6 identificou que `EXISTS` não serializa de verdade sob READ COMMITTED.** O gate `INSERT...SELECT ... WHERE EXISTS(agents ativos)` usa snapshot: um `UPDATE agents` concorrente que comita no meio do statement não é visto, e uma reserva poderia ser autorizada com estado antigo. Protocolo 0042 implementado (3 pilares):

1. **Exclusão mútua reserva × ciclo de vida — `FOR UPDATE` (EvalPlanQual).** O `tryReserve` do bot vira `INSERT ... SELECT ... FROM agents a WHERE a.id=$9::uuid AND a.user_id=$10::uuid AND a.is_archived=false AND a.status='active' FOR UPDATE OF a RETURNING a.id`. A reserva agora BLOQUEIA no lock da linha do agent e, quando o arquivamento comita, o EvalPlanQual do PostgreSQL REAVALIA o predicado com a linha mais recente → 0 linhas → `BOT_ARCHIVED`, sem inserir. Sem transação aberta durante chamada ao provedor (o statement termina antes de `attachChannel`); funciona entre instâncias Vercel (garantia é do PostgreSQL).
2. **Geração monotônica de ciclo de vida (migration 0042).** `agents.lifecycle_generation integer NOT NULL DEFAULT 0`, incrementada `sql"${agents.lifecycleGeneration} + 1"` **no mesmo UPDATE** do commit (atômico). Alimenta: **revert CAS** (`WHERE lifecycle_generation = geração capturada` — 0 linhas = transição concorrente venceu, nunca sobrescreve), **fencing** da strict close (`botLifecycleFor` confirma geração igual à capturada antes de cada tentativa — operação antiga não fecha sessão de geração mais recente) e **idempotência** (CAS exige estado de origem; arquivar/restaurar 2× é seguro).
3. **Confirmação de reserva pós-`createSession`.** Depois de `provider.createSession()`, `confirmReservation` verifica: (a) registro vivo no store + userId; (b) `getBotLifecycle` não-nulo e não-arquivado; (c) falha de consulta → `PERSISTENCE_UNAVAILABLE` (fail-closed). Se a reserva foi cancelada durante a criação → `discardUnconfirmedSession` fecha o navegador recém-criado (best-effort) + `releaseChannel`, **zero escritas duráveis**, retorna `RESERVATION_CANCELLED`→409. Falha de limpeza física não ressuscita: nada é registrado localmente e o registro durável permanece fechado.

**Fluxo de ciclo de vida (arquivar):** commit CAS (captura geração do RETURNING) → captura `liveSessionIdForBot` DEPOIS do commit → `closeCapturedBotSessionStrict` (fencing geração+id, ownership dupla, 3 retries) → falha definitiva → **revert CAS por geração** + 503. **Restaurar:** captura PRÉ-commit → commit CAS → fenced close → falha → revert CAS para arquivado + 503. Caminho idempotente (CAS 0 linhas): higiene da geração atual, sem fechar sessão nova.

**Migration 0042 (`packages/db/drizzle/0042_bot_lifecycle_generation.sql`):** `ALTER TABLE agents ADD COLUMN IF NOT EXISTS lifecycle_generation integer NOT NULL DEFAULT 0` — aditiva, idempotente, sem locks longos, compatível com linhas antigas. **PENDENTE: aplicação no Neon pelo dono (ChatGPT). Não reaplicar 0040/0041.**

**Testes:** `officeMigrations.pg.integration.test.ts` 11/11 no PostgreSQL 17 real — gate 0042 espelhando o store + 4 cenários de exclusão mútua com **barreiras reais em 2 clients** (lock segurado + Promise.race, EvalPlanQual reavalia, ROLLBACK deixa prosseguir, corrida inversa com revert CAS stale = 0 linhas, exclusividade 0041 mantida). `reserveConfirmation.test.ts` 8/8 (barreira no provider — evidência: navegador criado sob autorização cancelada é FECHADO, `RESERVATION_CANCELLED`, nada ativo). `botSessions.test.ts` 19/19; `botIdRoute.test.ts` 27/27 (revert CAS 0 linhas, fencing geração 99, idempotência, captura pré-commit). **Bateria:** `npm test` 1 532 passando/49 skipped (Browserless/credenciais); tsc apps/web + packages/db 0 erros; lint 0 erros; build OK.

---

## Atualização 2026-12-03 (rodada 6 — fechamento durável e corrida arquivamento×reserva, PR #218)

**Dois defeitos da revisão do commit `af57265` corrigidos + mapa proativo da classe:**

1. **Falha silenciosa em `closeLocal()` (`sessionManager.ts`).** Causa raiz: `.catch(() => undefined)` inclusive em `store.close()` fazia `closeForBot()` reportar sucesso sem confirmação durável, e `closeBotComputerSessionStrict()` arquivava o bot com sessão viva. Correção: apenas o **commit durável** (`store.close`) é strict — propaga; remoção do estado local (`localSessions.delete`) acontece **depois** do commit; fechamento físico do navegador, `renew` e `releaseChannel` são best-effort **com log** (a falha física é coberta pelo TTL/lease do provedor); `closeForBot` só retorna sucesso com registro duravelmente fechado ou sem sessão viva; `closeAll` tem best-effort **explícito** (try/catch por sessão + log); heartbeats e `activeFor` registram falhas em vez de engolir.
2. **Corrida arquivamento × reserva (`bots/[id]/route.ts` × `/api/bots/[id]/computer`).** Causa raiz: consulta do bot e fechamento de sessão em TypeScript, sem garantia compartilhada no banco. Correção: gate condicional no banco — `tryReserve` do Neon vira `INSERT ... SELECT ... WHERE botId IS NULL OR EXISTS (agents ativos do usuário) RETURNING id` (0 linhas → `BOT_ARCHIVED` → 409; Memory store com guard `isBotArchived` equivalente); protocolo de ciclo de vida **commit → strict close → revert** (`archiveBotWithDurableClose`/`restoreBotWithHygiene`): arquivamento persiste, strict close encerra a sessão, falha definitiva reverte o arquivamento e responde 503; reversão que também falha é auto-curada (sweep de lease + próxima transição do bot), sem órfãos nem bloqueio permanente; restauração faz strict close **antes** do commit (nunca herda sessão antiga).
3. **Mapeamento proativo (além dos dois listados):** DELETE de sessão genérica agora sinaliza `PersistenceUnavailableError` como 503 honesto (antes 500 genérico); heartbeat do stream de tela com log no catch; interleaving arquivar×restaurar simultâneos = último commit vence (strict close antigo pode fechar sessão de bot restaurado — sem órfão, aceitável e documentado); contabilidade de unidades preservada (`store.close` contabiliza antes de propagar); falha de consulta do agente no gate **propaga** — nunca vira "arquivado" nem "reserva ok".

**Testes executados (reais, todos verdes):** `closeLocalDurability.test.ts` (7 — caminho REAL de fechamento com store injetado, não mock de `closeForBot`): store.close falha → rejeita + estado mantido + linha viva; retry converge; físico≠durável; sem sessão→false; closeAll best-effort; heartbeat; isolamento. `botIdRoute.test.ts` (22) com rastro de eventos: ordem `archive-commit→strict-close`, fail-closed com revert, recuperação de transição interrompida (1ª req esgota retries→503+revert, 2ª→200), corrida arquivar×iniciar, arquivar um bot não afeta os demais. `neonStore.test.ts` + `store.test.ts`: gate condicional (ativo ok; arquivado/outro dono/inexistente→`BOT_ARCHIVED` sem inserir; corrida janela→arquivamento→recusa; genérica não afetada). `officeMigrations.pg.integration.test.ts` (8/8 no PostgreSQL real): SQL espelhando o store com 12 placeholders distintos (cast `::uuid` só no EXISTS — `computer_sessions.bot_id/user_id` são TEXT, `agents.id/user_id` são UUID). **Bateria:** `npm test` → **1 519 passando, 46 skipped** (Browserless/credenciais externas — não aprovados, não executados); pg local (PostgreSQL 17, `localhost:55432`) → **41 passando, 1 skipped**; `tsc --noEmit` apps/web e packages/db → 0 erros; `eslint` → 0 erros (42 warnings pré-existentes); `npm run build` → OK.

**Sem migration nova nesta rodada** — o gate usa tabelas/colunas existentes (`computer_sessions`, `agents.is_archived/status`); nada a aplicar no Neon além de 0040/0041 (já aplicadas pelo dono).

---

## Atualização 2026-12-02 (Escritório Digital — computador independente por bot, migration 0041, PR #218)

**Feito (verificado por testes locais; sem aplicação no Neon):**

- **Causa estrutural resolvida no PostgreSQL:** o índice global `computer_sessions_single_live_uidx` da 0031 impedia mais de uma sessão viva em toda a instalação. A migration **0041** (aditiva, com preflight de sessões vivas, reconciliação determinística e rollback documentados no header do SQL) adiciona `computer_sessions.bot_id` (FK `agents` ON DELETE SET NULL), faz drop do índice global e cria `computer_sessions_bot_live_uidx (user_id, bot_id) WHERE closed_at IS NULL AND bot_id IS NOT NULL` + `computer_sessions_single_generic_live_uidx ((1)) WHERE closed_at IS NULL AND bot_id IS NULL` + `computer_sessions_bot_idx`. A concorrência é garantida pelo banco, entre instâncias Vercel, não por condicionais no TypeScript. `schema.ts`, journal e README do drizzle atualizados. **Não aplicada no Neon** (responsabilidade do dono do banco).
- **Control/data plane completo com botId:** `store.ts` (Memory/Neon/Resilient) e `sessionManager.ts` carregam `botId` em todo o ciclo (tryReserve, get, findLiveByConversation, **findLiveByBot**, listByUser, attachChannel, renewChannel, releaseChannel, heartbeat, ensureSession, durableView, close, sweepExpired, monthlyUnitsUsed). O Memory reproduz a semântica dos índices; o Resilient permanece fail-closed em produção (`PersistenceUnavailableError`, degradação só fora de produção). Cotas via `GREATEST` sem duplicidade (testado 5+7=12 e bloqueio com budget 12).
- **Rotas e salas:** nova `GET/POST/DELETE /api/bots/[id]/computer` (reserva atômica por usuário+bot; cria a **conversa de chat real** do bot quando não existe — decisão: nada de id de conversa sintético, porque o stream de tela valida ownership pela tabela `conversations`; SESSION_LIMIT→409, QUOTA→402, PROVIDER/PERSISTENCE→503; DELETE encerra só a sessão do bot; 404 cross-user, 409 arquivado). `POST /api/computer/[conversationId]/session` resolve o botId da conversa e bloqueia bot arquivado. O monitor `/api/bots/[id]/monitor` identifica o computador PELO BOT (`durableViewForBot` por userId+botId) e expõe as missões-filhas da missão corrente (árvore 0040). `BotMonitor.tsx` liga/desliga via `/api/bots/[id]/computer` e renderiza childMissions.
- **Hierarquia 0040 conectada ao runtime (fechamento da revisão):** `bots.children` (tool real, fail-closed: falha de consulta ≠ "sem filhas"; ownership da missão-pai validado) dá ao Nix o acompanhamento das missões-filhas com estados reais (RUNNING/COMPLETED/FAILED/CANCELLED), papéis de delegação, sinal de consolidação quando todas terminam e orientação de redistribuição com idempotencyKey NOVA; `bots.overview` dá a visão consolidada da equipe para decidir delegações; o relatório final da missão-filha registra `Missão-filha de: <pai> (papel: ...)` no corpo (rastreabilidade da árvore testada). Arquivar/restaurar bot é FAIL-CLOSED: a sessão viva é encerrada ANTES de a transição persistir (3 retries); falha definitiva do control plane RECUSA a transição (503 `COMPUTER_CONTROL_PLANE_UNAVAILABLE`) e o estado fica consistente — arquivamento nunca cria computador órfão, restauração nunca herda sessão órfã antiga (que bloquearia a reserva nova pelo índice único por usuário+bot). Isolamento preservado (`closeForBot` só toca em userId+botId); sweep por lease da 0031 segue como rede de segurança para órfãos pré-existentes.
- **Migration 0041 endurecida (ordem sem janela de concorrência):** os índices `computer_sessions_bot_idx`, `computer_sessions_single_generic_live_uidx` e `computer_sessions_bot_live_uidx` + trigger `close_bot_session_on_unlink` (fecha sessão viva antes do `bot_id` virar NULL no ON DELETE SET NULL) são criados ANTES do `DROP INDEX computer_sessions_single_live_uidx` — o gate antigo protege a transição inteira; rollback documentado remove o trigger primeiro e recria o índice global. Teste estrutural `migration0041.test.ts` (7 asserções) fixa ordem, parcialidade dos predicados, idempotência (incl. par DROP/CREATE TRIGGER) e rollback.

**Testes executados (locais, reais):** suíte completa `npm test` → **1 493 passando, 38 skipped** (os 38 são testes de integração PostgreSQL que exigem `DATABASE_URL` — não executados, não aprovados); `tsc --noEmit` apps/web e packages/db → 0 erros; `eslint` → 0 erros (42 warnings pré-existentes); `npm run build` → OK. Novos: `botSessions.test.ts` (19 — concorrência 3 bots/mesmo bot 2×/duas instâncias/expiração de lease, políticas separadas, isolamento cross-bot/cross-user, persistência, cotas, fail-closed Neon), `route.test.ts` do computer (14) e do monitor (9), `neonStore.test.ts` atualizado à semântica 0041, `migration0041.test.ts` (7 — contrato estrutural do SQL), `botsChildren.test.ts` (8 — árvore de delegação, consolidação, ownership, fail-closed), arquivamento×computador em `botIdRoute.test.ts` (3) e rastreabilidade pai↔relatório em `botInbox.test.ts`.

**Limitações reais:** migrations 0040/0041 **aplicadas no Neon pelo dono** (verificado por ele); validação real com PostgreSQL concluída (cadeia completa + semântica 0040/0041 em banco efêmero próprio — novo teste pg roda no job `integration` do CI); ainda falta o smoke funcional em produção (três bots com computadores reais simultâneos via Browserless); Browserless Free abre navegador novo na reconexão entre instâncias (limitação do provedor); unidade de cota do provedor é a unidade de billing existente; sweep/billing seguem o comportamento da 0031; UI 2D priorizada (3D/avatares móveis são etapa futura, fora do escopo).

**Validação PostgreSQL real (2026-12-03, `officeMigrations.pg.integration.test.ts`):** a cadeia completa 0000→0041 aplica em banco efêmero próprio na ordem do journal (única dependência pré-baseline documentada: `chat_messages`, vestigial, ver README do drizzle); 2 bots do mesmo usuário reservam sessões vivas simultâneas em clients separados; mesmo bot → 23505 (`computer_sessions_bot_live_uidx`) sequencial e na corrida concorrente (1 vencedor); genérica única por instalação convivendo com sessões de bot; fechar um bot não afeta o outro; DELETE do bot com sessão viva → trigger fecha como `expired` antes do SET NULL, histórico preservado, nenhuma sessão genérica fantasma; hierarquia 0040 com FK/SET NULL e consulta pela árvore funcionando. Executado localmente contra PostgreSQL 17 embarcado e incluído no job `integration` do CI (roda a cada push).

---

## Atualização 2026-11-22 (FASE 2 — fechamento: auditoria pós-prova em produção)

- **Prova I-01 em produção (Cockpit, 2026-11-22):** `executions.COMPLETED` + `runtime_jobs.SUCCEEDED` + DoD `PASSED` + 6 evidências + Write Gate aprovado e retomada pós-aprovação. [BLOQUEIO REMOVIDO DA MATRIZ.]
- **Divergência do Cockpit investigada (TASKS=0, grafo com 1 item):** causa raiz confirmada em código — (1) o intake cria **grafo unitário v2** por design (`missionObjectiveToGraphV2`, docs/MISSION_GRAPH_V2.md), então 1 item no grafo é o esperado; (2) **nenhuma parte do runtime do grafo gravava em `tasks`** (tabela só recebia criação manual) — TASKS=0 era estrutural, e as 6 evidências vinham do dispatcher de tools dentro do nó único.
- **Corrigido — projeção grafo→tasks (0030):** nova migration **aditiva** `tasks.graph_node_id` + índice único `(mission_id, graph_node_id)` (tasks manuais/NULL não são tocadas); `apps/web/src/lib/missions/graphTasks.ts` materializa uma task por nó do grafo (idempotente, best-effort, nunca bloqueia a execução) e sincroniza `RUNNING`/`COMPLETED` com o scheduler serial (`startedAt`/`completedAt` reais). O Cockpit passa a mostrar as etapas reais da missão.
- **Corrigido — hardening da tool `process`:** metacaractere `|` adicionado ao recusador de shell injection (testes: pipe recusado; parênteses aceitos para `node -e` com `shell:false`).
- **Testes novos (I-01 endurecido):** asserções de 2 nós distintos, dependência explícita (`dependsOn`), ordem serial em nível de evidência **e** de task (`node-2.startedAt >= node-1.completedAt`), evidência individual por `missionNodeId` e idempotência da materialização entre invocações do worker (`serialWorkerPipeline.test.ts` — 642 testes passando).
- **Pendente (auditoria externa separada, fora desta sessão):** verificar em Neon a linha `tasks.graph_node_id` após migration 0030 em produção; auditoria de custo/dados no banco real.

### Atualização 2026-11-22 (FASE 2 núcleo — Software Factory)

- **Tool `process` real implementada** (`apps/web/src/lib/runtime/tools/process.ts`, registrada no dispatcher, capability registry, perfil `software_engineer` e prompt do Nix): spawn **sem shell** com allowlist de binários (`node`, `npm`, `npx`, `git`, `ls`, `cat`, `echo`, `mkdir`, `touch`, `mv`, `cp`), denylist reforçada, recusa de metacaracteres de shell, timeout (default 30 s, teto 120 s) com kill de grupo POSIX (SIGTERM→SIGKILL), teto de saída de 64 KB e **ambiente limpo** no processo filho (apenas `PATH`/`HOME`/`LANG`; nenhum secret do servidor é propagado).
- **Fail-closed duplo:** a tool `process` só executa com `SOFTWARE_FACTORY_PROCESS_ENABLED=1` **e** storage backend `LocalFilesystemStorage` (flag desligada ou backend in-memory ⇒ recusa). Workspace é o mesmo diretório da tool `filesystem` (cwd relativa confinada ao workspace; escape recusado). 11 testes novos cobrindo gating, allowlist/denylist, metacaracteres, execução real, workspace compartilhado, timeout e truncamento (`tools/__tests__/process.test.ts`).
- **Limitação honesta:** confinamento é workspace + allowlist, **não isolamento de SO** — processos rodam no mesmo host que a aplicação. Em produção serverless (Vercel) o backend local + execução handicapped; para FASE 2 completa recomenda-se container/VM dedicado. Documentado em `docs/SOFTWARE_FACTORY.md`.
- **Ferramentas da Lista H9:** `docs/CAPABILITIES.md` regenerado (`npm run docs:capabilities`) com a nova tool `process`; `apps/web/sandbox/` agora no `.gitignore`.

## Atualização 2026-11-22 (smoke I-01 com Neon — AGUARDANDO APROVAÇÃO)

- **Procedimento pronto, não executado:** `docs/testes/I-01-smoke/PROCEDIMENTO.md` define preparação (branch Neon efêmera + migrations via `DATABASE_URL_UNPOOLED`), execução (runner gated `RUN_I01_SMOKE=1` + `SMOKE_DATABASE_URL` + credencial de modelo real) e evidências esperadas (relatório JSON com `runtime_jobs.SUCCEEDED`, `executions.COMPLETED`, evidência por nó em `metadata.missionNodeId`, checkpoint PASSED).
- **Runner implementado** (`apps/web/src/lib/runtime/__tests__/pg/i01SerialSmoke.pg.test.ts`): guard anti-produção recusa `SMOKE_DATABASE_URL` igual a `DATABASE_URL`; `beforeAll` valida tabelas via `to_regclass` antes de semear; cleanup é apenas `DELETE` do usuário semeado (cascade), sem DROP/TRUNCATE. Sem envs, o teste é pulado (verificado).
- Nenhuma credencial real foi usada: execução depende de aprovação explícita do dono.

### Atualização 2026-11-22 (prova local I-01)

- **I-01 em nível local: PROVADO por teste automatizado** (`apps/web/src/lib/runtime/__tests__/serialWorkerPipeline.test.ts`, bloco "I-01"): missão com dois nós **dependentes** (nó 2 `dependsOn` nó 1) atravessa o pipeline durável real (`processUserRuntimeJobs` → claim → `runAutonomousMissionServer` → `runNextMissionGraphNodeSerial` → `runAgentLoop` → tool `note` → DoD por nó → `continueRuntimeJob` → claim 2 → nó 2 → `completeExecution(COMPLETED)` → DoD global → missão `COMPLETED` → job `SUCCEEDED`), com checkpoint `missionGraphRuntime` persistido (ambos os nós `PASSED`), evidência por nó em `missions.evidence` com `metadata.missionNodeId` e ordem temporal nó 1 → nó 2 comprovada.
  - O que **não** está coberto por esta prova: banco real (usa mock fiel do Drizzle, no padrão dos demais testes) e provedor de modelo real (`chatCompletion` mockado de forma determinística; o stub determinístico da tool `note` é real). Smoke **em produção** (Neon + modelo) continua pendente.
- **Typecheck de `main` restaurado:** `autoMissionRules.test.ts` sem import dos globals do Vitest (25 erros TS) e `runtimeJobs.pg.integration.test.ts` com cast incompatível de `Pool` no `drizzle()` — ambos corrigidos; `npm run typecheck` volta a sair 0.
- **Próximo (I-01 produção):** smoke em produção de missão multi-nó até `executions.COMPLETED` e `runtime_jobs.SUCCEEDED` com evidência e DoD reais. Ops: considerar `RUNTIME_WORKER_QUEUE_ENABLED=true` em Production.

## Atualização 2026-11-10

- **B-01 fechado (#185):** `retryRuntimeJob` sem SQL CASE+Date; decisão em JS; testes unitários.
- **B-02 fechado (#186):** UI de missão/conectores sem erro cru; `sanitizeErrorForClient` + detalhes colapsáveis.
- **B-12 fechado (#187):** worker drena continuations de grafo na mesma invocation (até 8 jobs / 260s); wake `graph_continued` delay 0; docs de fila vs GitHub recovery atualizadas.

## Atualização 2026-10-15 (código em `main`, docs)

- **Chat:** timeline com cards de ferramenta em ordem; anti-plano automático em queries não-missão; análise de repositório tool-first (GitHub).
- **APK / modelos locais:** GGUF on-device via llama.cpp oficial; vitrine Baixar no Plutão + Importar de Transferências; seletor Local no chat; ChatML + stop tokens + stream com throttle (PRs #152–#155). Android Debug em `main` com artifact baixável.
- **Não muda nesta data:** piloto serial de missão (execution `COMPLETED`), feedback de write-gate no chat, billing LIVE, smokes formais de worker — permanecem a prioridade de fechamento do V1 operacional.

## O que o código já faz (sem inventar)

- Botão "Explorar como convidado"; limits; persistência `conversations`/`messages`
- Estados de conector; tokens AES; tools só se conectado; write gate server-side
- Capability registry fail-closed; sandbox por usuário; sanitização central
- Chat com tools, identidade Nix, exports, MCP fase 2
- Mission workspace + worker durável enfileirado (execução serial de nó ainda não verificada ponta a ponta)
- APK Android com GGUF locais (llama.cpp), vitrine e chat local

---

## Atualização 2026-11-29 (visão integrada — PR em abertura)

Esta rodada entregou a base integrada para evolução do produto, sem merge nem deploy de produção. O worker agora possui rota de fila com respostas JSON tipadas e referências sanitizadas, import tardio do executor pesado no POST, recuperação best-effort de locks/leases expirados, reconciliação missão-fila, endpoint autenticado de retomada e painel do Cockpit com estados e resultados reais. A causa do antigo HTML 500 em `/api/runtime/queue` permanece não confirmada sem logs de produção; a hipótese técnica mais provável era falha na avaliação de módulo causada pela cadeia estática de ferramentas. O GET deixou de carregar essa cadeia pesada. As migrations de runtime existentes continuam sendo aplicação manual e precisam estar presentes no banco antes do smoke de produção.

O Chat ganhou bots independentes com hub `/bots`, editor, APIs isoladas por usuário, duplicação, favoritos, arquivamento, diagnóstico, ferramentas permitidas e vínculo persistente por conversa. A tabela `agents` recebeu campos aditivos e `conversations.bot_id`; a migration `0036_custom_bots.sql` é idempotente, mas ainda manual. A identidade principal continua separada dos bots, e personas são resolvidas na personalização.

Também foram entregues `/personalizacao`, com identidade, personas, aparência, voz, comportamento e preferências de Chat persistidas, e `/navegador`, que reutiliza sessões reais e permanece fail-closed quando o control plane/provedor não está disponível. A página não simula navegação, frames ou evidências. As preferências de saudação, sugestões e exibição estão persistidas, mas parte delas ainda depende de consumo adicional na tela do Chat.

Foi criada a experiência dedicada `/conectores`, com catálogo, busca, filtros, estados reais, permissões, expiração, conta, erros sanitizados e ações de conexão. Slack e Meta foram adicionados como manifestos declarativos; suas ferramentas permanecem bloqueadas até configuração e runner compatível. O cadastro agora oferece confirmação de senha e a recuperação usa código de e-mail com hash, expiração, uso único, rate limit e resposta genérica.

Limitações preservadas: não houve smoke autenticado em produção nem aplicação de migrations no banco compartilhado; Slack/Meta não executam ferramentas sem configuração e implementação específica; o navegador depende do provedor de computer sessions; memória de bots permanece limitada à conversa atual, sem RAG ou credenciais por bot; o browser workspace não substitui o fluxo completo de automação. A build local passou após instalar o binding nativo opcional do Tailwind para ARM; isso é uma limitação do ambiente de validação, não uma dependência adicionada ao produto. Typecheck e testes focados passaram; o lint ficou sem erros, com warnings preexistentes.

Documentação nova: `docs/WORKER_RUNTIME.md`, `docs/BOTS.md`, `docs/PERSONALIZACAO.md`, `docs/NAVEGADOR.md`, `docs/CONECTORES_VISAO.md` e `docs/AUTH_RECOVERY.md`.

---

## Atualização 2026-12-01b (integração do ciclo operacional — migration 0038, PR #217)

Fechamento das lacunas de integração identificadas na revisão da PR #217: a rede interna agora entrega e processa mensagens de verdade, a memória e o workspace estão ligados ao runtime durável e o relatório final é garantido pelo worker — sem segunda fila, sem worker paralelo, sem "entregue" quando só foi armazenado.

**Entregue (código + testes locais; migrations 0037/0038 ainda NÃO aplicadas no Neon *(registro da época — aplicadas e verificadas depois)*):**

- **Migration `0038_bot_inbox_processing.sql`** (aditiva/idempotente, aplicação manual): `bot_messages.status` (`pending|queued|processed|failed|dropped`), `processing_mission_id` (FK missions, ON DELETE SET NULL), `processed_at` e índices de inbox. `schema.ts`, journal e README do drizzle atualizados.
- **Inbox durável**: `enqueueBotInboxProcessing` transforma mensagem destinada a bot em missão durável idempotente (`inbox:<message_id>`, claim com guarda `IS NULL`), enfileira no runtime existente (`enqueueMissionExecutionJob` + wake) com profundidade anti-loop herdada; acima do limite a mensagem é `dropped` e não processada. `POST /api/bots/[id]/messages` e a tool `bots.message` devolvem o estado real de entrega (`delivery.queued/missionId/status`) — nunca "entregue" por ter apenas persistido. O worker fecha o ciclo (`settleInboxForMission`: `processed`/`failed`).
- **Consulta da rede corrigida**: `listBotNetworkMessages` moviu o filtro do bot para o SQL (`or(sender,recipient)`) com `orderBy(desc(createdAt))` adequado; falha de consulta é sinalizada (`{ok:false, code:"QUERY_FAILED"}`) e a UI distingue histórico vazio × falha de carga × carregado (badges de status por mensagem).
- **Autoria da delegação corrigida**: `delegateTaskToBot` resolve o remetente da missão de origem com ownership obrigatório (Nix→Nix; bot→bot executor); missão alheia recusa com `PARENT_MISSION_NOT_FOUND`.
- **Memória conectada ao runtime**: memórias ativas entram no contexto das missões (execução pelo ambiente, delegação Nix→bot, subdelegação bot→bot) respeitando `memoryEnabled` e orçamento (40 entradas); nova tool autorizada `bots.remember` registra fatos de trabalho (`source='mission'`) — sem dump de conversa.
- **Workspace conectado ao runtime**: tools `bots.workspace.list/read/write` dão ao bot acesso ao próprio workspace durável durante a missão (botId resolvido server-side; traversal recusado; ownership duplo); escritas viram artefatos (`source='mission'` + `mission_id`) consultados pelo relatório final.
- **Relatório final garantido pelo worker**: `persistBotMissionReport` roda no runtime worker após outcome terminal (sucesso, falha e caminho de exceção), idempotente, com estado final, resultado, evidências, artefatos, ações, erros/bloqueios e próximo passo seguro; persistido como `report` na rede com destinatário resolvido da origem real (delegação→Nix/bot; inbox→remetente; fallback usuário).
- **UI Comunicação com semântica correta**: composer é usuário→bot (remetente real é o usuário, nunca "enviar como bot"), toast distingue enfileirado × apenas registrada × descartada por anti-loop, badges de ciclo da mensagem e estado de falha de carregamento explícito.

**Fluxos verificados por testes** (banco simulado com predicados reais; 1 390 testes passando):

1. usuário→bot: mensagem persistida → missão `inbox:<id>` enfileirada + wake + memórias no contexto — verificado (`botInbox.test.ts`);
2. bot A→bot B: autoria correta do remetente + subdelegação com profundidade herdada — verificado;
3. Nix→bot: remetente Nix; missão vinculada ao bot; relatório retorna ao Nix delegante — verificado;
4. memória ativa no contexto da missão — verificado (`runtime.test.ts`);
5. `memoryEnabled=false` bloqueia leitura (contexto) e escrita (`MEMORY_DISABLED`) — verificado;
6. bot lê arquivo do workspace durante a missão — verificado (`botsWorkspaceTools.test.ts`);
7. bot cria arquivo na missão (`source='mission'`+`mission_id`) e ele permanece no workspace — verificado;
8. relatório persistido mesmo com missão FAILED (erros + próximo passo) — verificado;
9. mensagens/arquivos/missões de outro usuário ou bot inacessíveis (404/recusa, isolamento por botId+userId) — verificado;
10. allowlist (`runtimeToolsForBot` não vaza `bots.workspace.*`/`bots.remember` sem a capability), Write Gates (inalterados, cobertos pela suíte existente) e idempotência (delegação, inbox, relatório) — verificado.

**Pendências explícitas desta frente:**

- [ ] **Migrations 0037 e 0038 precisam ser revisadas e aplicadas no Neon** (URL direta, nunca pooled) — até lá o ciclo de inbox/relatório/workspace falha em produção. Nada foi aplicado pelo agente (sem acesso ao banco).
- [ ] Smoke ponta a ponta com worker real (`CRON_SECRET`) e Neon: mensagem→missão→relatório na rede. **Não executado** — depende das migrations; nenhum smoke de produção foi declarado.
- [ ] Upload de avatar depende de `BLOB_READ_WRITE_TOKEN` no ambiente (Vercel Blob).
- [ ] Integrações sociais/comerciais continuam fail-closed (Slack/Meta sem runner real).

## Atualização 2026-12-01c (confiabilidade do ciclo operacional — migration 0039, PR #217)

Fechamento dos pontos de confiabilidade da revisão do commit `702d0b2`, sem reescrever o que já funciona. Mesma branch (`vibe/bot-operadores-f12199`), mesma PR draft.

**Entregue (código + testes locais; migrations 0037/0038/0039 ainda NÃO aplicadas no Neon *(registro da época — aplicadas e verificadas depois)*):**

- **Recuperação da inbox após falha de enqueue**: novo helper `ensureInboxJob` em `lib/bots/network.ts` garante que uma mensagem reivindicada nunca fica presa — job existente é reusado (e `failed` defasado é restaurado para `queued`); sem job, a re-chamada re-enfileira de forma idempotente (`repaired: true`); falha definitiva marca a mensagem `failed` e retorna `ENQUEUE_FAILED`. Perdedor da corrida do claim relê o estado real e reconcilia a missão do vencedor; mensagem `processed`/`dropped` responde `ALREADY_PROCESSED`. Nenhuma mensagem é reportada `queued` sem job durável ou mecanismo de recuperação.
- **Relatório independente do limite de mensagens**: `sendNetworkMessage` ganhou `skipMissionLimit` (uso exclusivo do relatório do worker); uma missão que já consumiu o teto de 30 mensagens de comunicação ainda persiste seu relatório final garantido.
- **Deduplicação forte do relatório (0039)**: migration aditiva `0039_bot_report_unique.sql` com índice único parcial `bot_messages_report_mission_uidx (mission_id) WHERE kind='report' AND mission_id IS NOT NULL`; `schema.ts`, journal (idx 34) e README do drizzle atualizados. O worker trata a violação de unicidade como sucesso idempotente (`ALREADY_REPORTED`) após reconsultar o relatório vencedor.
- **Resolução de remetente fail-closed**: `resolveSender` agora discrimina `nix_caller` (sem `executionId`, contexto legítimo do Nix), `nix_execution` (missão válida sem bot), `bot` (missão de bot) e falhas — `SENDER_EXECUTION_NOT_FOUND` (execução inexistente ou de outro usuário) e `SENDER_LOOKUP_FAILED` (falha de consulta) retornam erro explícito e **nenhuma mensagem é enviada**; nunca mais uma execução desconhecida vira mensagem do Nix. Atualizadas as 4 call sites (`bots.status`, `bots.message`, `bots.delegate`, workspace/memória via `requireMissionBot`).

**Fluxos revalidados por testes** (1 405 testes passando; typecheck/lint/build limpos):

1. claim da inbox + falha de enqueue → `ENQUEUE_FAILED` e mensagem `failed` (nunca `queued` sem job) — verificado (`botInbox.test.ts`);
2. recuperação posterior → re-enfileiramento idempotente (`repaired: true`) e status restaurado — verificado;
3. mensagem com job existente deduplicada sem novo enqueue — verificado;
4. relatório final persistido mesmo com a missão no teto de 30 mensagens — verificado;
5. relatório idempotente sob duas tentativas concorrentes (índice único simulado; um persiste, o outro `ALREADY_REPORTED`) — verificado;
6. falha de resolução de remetente não se transforma em Nix (execução inválida, execução alheia e falha de consulta sem envio) — verificado (`botsSenderResolution.test.ts`).

**Pendências explícitas desta frente:**

- [ ] **Migrations 0037, 0038 e 0039 precisam ser revisadas e aplicadas no Neon** (URL direta, nunca pooled), nesta ordem. Nada foi aplicado pelo agente (sem acesso ao banco).
- [ ] Smoke ponta a ponta com worker real (`CRON_SECRET`) e Neon — **não executado**; depende das migrations.

---

## Atualização 2026-12-01d (auditoria de encerramento da PR #217)

Auditoria técnica de toda a implementação (migrations 0037–0039, APIs, runtime, worker, UI e contratos), seguindo o fluxo da ação até a persistência/processamento/resultado/exibição. Defeitos encontrados e corrigidos nesta rodada:

1. **Consulta do estado da missão no fechamento do inbox podia ocultar falha**: `ensureInboxJob` agora distingue missão não terminal (reconciliação pendente → permanece `queued`) de falha de consulta (propagada → `ENQUEUE_FAILED`, nada é alterado — sem `failed` falso e sem re-enfileiramento cego).
2. **Corrida de reparo podia marcar `failed` indevidamente**: quando o enqueue falha porque outra chamada venceu a corrida (`runtime_jobs.execution_id` UNIQUE), a re-verificação reusa o job do vencedor e restaura o ciclo — nunca `failed` com job válido existente.
3. **Truncamento por campo do relatório**: `summarizeEvidence`/`summarizeError`/`summarizeDecision` não truncavam campos individuais — uma evidência gigante consumia todo o orçamento do corpo (6 000 chars) e engolia as seções seguintes (erros/próximo passo). Agora cada campo é truncado antes do cap global; todas as seções essenciais preservadas.
4. **Job `SUCCEEDED` com mensagem defasada** não fechava o ciclo pela máquina de estados — agora `COMPLETED`→`processed`, `FAILED`/`CANCELLED`/`INCONCLUSIVE`→`failed`, não terminal→permanece `queued` (nunca `processed` adiantado); job `FAILED`/`CANCELLED` é re-enfileirado com tentativas frescas.

**Validação completa desta rodada:** 1 417 testes passando, 38 skipped (integração PostgreSQL que exige `DATABASE_URL` — não disponível no ambiente; exatamente o que não foi validado: `localMessages.pg.integration.test.ts` e `runtimeJobs.pg.integration.test.ts`); typecheck `apps/web` + `packages/db` limpos; lint 0 erros (39 warnings preexistentes na `main`); build Next.js OK.

**Fluxos novos verificados por testes** (`botInbox.test.ts`, 38 testes): job `RUNNING`/`WAITING_APPROVAL` reusado; job `SUCCEEDED` + missão `COMPLETED`/`FAILED`/não terminal fecha o ciclo corretamente; job `FAILED`/`CANCELLED` re-enfileirado; falha de consulta do job sinalizada sem tocar no estado; corrida de reparo reusa o vencedor; `dropped` nunca reaberto; relatório truncado por campo com todas as seções; `PERSIST_FAILED` em falha temporária de banco com retry recuperando; relatório de missão `CANCELLED`/`INCONCLUSIVE` com estado real.

**Pendências explícitas desta frente:**

- [ ] **Migrations 0037, 0038 e 0039 precisam ser revisadas e aplicadas no Neon** (URL direta, nunca pooled), nesta ordem. Nada foi aplicado pelo agente (sem acesso ao banco).
- [ ] Smoke ponta a ponta com worker real (`CRON_SECRET`) e Neon — **não executado**; depende das migrations.
- [ ] Testes de integração PostgreSQL (38 skipped) exigem `DATABASE_URL` real para execução.

---

## Atualização 2026-12-01 (bots-operadores — migration 0037, PR em abertura)

Os bots personalizados evoluíram de personas do Chat para trabalhadores digitais com ambiente operacional próprio, evoluindo (não recriando) o hub, o editor, o vínculo `conversations.bot_id`, a allowlist e o runtime durável já em produção.

**Entregue (código + testes locais, migration ainda NÃO aplicada no Neon):**

- **Migration `0037_bot_operators.sql`** (aditiva/idempotente, aplicação manual): `agents.avatar_url/handle/autonomy_level` + índice único de handle por usuário; `missions.bot_id` (FK + índice); tabelas `bot_workspace_files`, `bot_messages`, `bot_memories`. `schema.ts`, journal e tipos atualizados.
- **Workspace persistente em banco** (não no filesystem efêmero): até 200 arquivos de 200 KB por bot, caminhos validados fail-closed, rotas `GET/POST/DELETE /api/bots/[id]/workspace`.
- **Rede interna real e persistida** (`bot_messages`): envio com validação server-side de remetente/destinatário, recusa de destinatário arquivado, teto de 30 mensagens por missão; Nix⇄bot e bot⇄bot com trilha completa (sender/recipient/kind/missionId).
- **Delegação durável Nix→bot→bot**: missão criada com `botId` do executor e perfil do bot congelado no contexto (modelo/instruções/ferramentas preservados mesmo com edição durante a missão), enfileirada no runtime existente, idempotente por `bot:<botId>:<chave>`; guardas anti-loop (profundidade máxima 2 via marcador no contexto) e teto por missão.
- **Tools `bots.search/status/message/delegate`** no dispatcher/registry/mission prompt, executáveis pelo Nix no chat e sujeitas à allowlist do bot (`network`); runner de chat executa delegação por linguagem natural sem simular nada.
- **Avatares persistentes**: biblioteca local de 14 robôs (7 femininos/7 masculinos) em SVG paramétrico; upload da galeria (PNG/JPEG/WebP por magic bytes, ≤2 MB) para o Vercel Blob com remoção do anterior; exibição no hub, ambiente, chat e tarefas; Nix mantém identidade própria.
- **UI integrada**: `/bots/[id]` agora abre o Ambiente do bot (Visão geral, Chat, Tarefas, Workspace, Memória, Comunicação, Integrações, Atividade) pelo mesmo `botId`, com estados reais (ocupado/disponível, missões, último relatório, erros de integração), além da aba Personalização com o editor existente. Hub mostra handle e status operacional (`?withStatus=1`).
- **Status operacional derivado só de dados persistidos** (`lib/bots/status.ts`); bot arquivado bloqueia execução/escrita em todas as rotas novas (409) e a delegação (`BOT_NOT_FOUND`).
- **Isolamento**: todas as rotas novas exigem sessão, ownership por `userId` e `botId` validado server-side; recurso de terceiro responde 404.

**Testes:** 1 357 testes passando (antes: 1 315). Novos: `avatars`, `handle`, `workspaceFiles`, `network` (guardas de envio/delegação/idempotência/profundidade), `botsToolRunner`, `workspaceRoute` (404/409/traversal). Typecheck `apps/web` + `packages/db` limpos; lint 0 erros (39 warnings preexistentes); build Next.js passou.

**Pendências explícitas desta frente:**

- [ ] **Migration 0037 precisa ser revisada e aplicada no Neon** (URL direta, nunca pooled) — até lá, as rotas de workspace/mensagens/memórias/tarefas/avatar falham em produção. Nada foi aplicado pelo agente (sem acesso ao banco).
- [ ] Smoke autenticado em produção dos 14 fluxos do ambiente do bot (criação com avatar, upload persistente, workspace, histórico isolado, tarefa real no runtime, delegação com resultado, mensagens bot↔bot, status/relatórios no Nix, bloqueio de tools não permitidas, Write Gates, bots arquivados, isolamento entre usuários, erros de integração reais).
- [ ] Upload de avatar depende de `BLOB_READ_WRITE_TOKEN` no ambiente (Vercel Blob); sem o token a rota falha explicitamente.
- [x] Memória durável (`bot_memories`) injetada no contexto das missões e gravável por `bots.remember` — ver 2026-12-01b.
- [ ] Integrações sociais/comerciais continuam fail-closed: Slack/Meta têm manifestos mas sem runner real; a aba Integrações mostra o estado verdadeiro em vez de simular operação.

**Frentes pendentes fora desta PR (permanecem registradas, sem mistura):** wake word "Hey, Nix" acessível em todas as páginas; Software Factory ponta a ponta (isolamento do `process`); Browser Engine/computador virtual com evidências; smoke em produção do runtime durável (I-01); conectores operacionais reais (Slack/Meta/sociais); central de notificações + tarefas agendadas; experiência desktop premium; polimento de modelos locais Android (preload/unload em device); privacidade/consentimento/licenças/resposta a incidentes.

---

## Checklist operacional (produção)

- [ ] Smoke Vercel pós-hardening H1–H9
- [ ] `MODEL_PROVIDER` / `MODEL_API_KEY` / chaves por provedor; opcional `MODEL_NAME`, `MODEL_BASE_URL`
- [ ] Vercel env Stripe LIVE (após ativação): secrets + price IDs
- [ ] Stripe Dashboard LIVE: Products founder + webhook
- [ ] Smoke modelos: chat default + teste em Configurações → Modelos
- [ ] Smoke conectores: revalidar após deploys
- [ ] Smoke GitHub Pro: branch → arquivos → PR → CI em repo de teste
- [ ] Smoke B2: pin + `/share/[token]`
- [x] Smoke guest AC3/AC4 — 2026-09-25
- [x] Smoke billing AC1–AC6 em **TEST** — 2026-09-25
- [ ] Smoke billing em **LIVE**
- [x] Smoke write gate — 2026-09-25; feedback no chat pendente
- [x] Smoke voz comportamental — 2026-09-27; kill-test M3/M5 pendentes
- [x] Smoke MCP fase 2 — 2026-09-27
- [ ] **I-01 Smoke runtime serial (produção):** missão multi-nó → job SUCCEEDED + execution COMPLETED
- [x] **I-01 prova local:** teste E2E de dois nós dependentes (pipeline durável completo, evidência por nó, DoD) — 2026-11-22

### Produto (próximo ciclo — ordem de prioridade)

1. **I-01 Runtime serial verificado** em produção
2. Feedback de write-gate no chat (I-02)
3. Smoke worker + missão formal documentado
4. Billing LIVE (se for lançar); smokes GitHub Pro / conectores pendentes
5. Polimento GGUF local (preload, calor, unload) — **fila depois**
6. Fallback de modelo cloud em 429 — fila depois
7. Wave C / Browser Capability — **só após V1 fechado**
8. Central de ajuda: FAQ + bot
9. Neon conector smoke; seletor AUTO só com rota + chave

### Explicitamente fora do V1

- Adapter de execução gerenciado (Inngest etc.); o worker local de `runtime_jobs` faz parte do fechamento atual
- Publicação do APK em lojas de app (o APK debug já existe no CI)
- Modelo próprio treinado
- Wave C completa (Linear, Notion, Sentry, …)
- Browser Capability / Tool Broker / engines de permissão e evidência como módulos independentes

---

## Env de referência (produção)

```
APP_URL=https://plutao-os.vercel.app
SESSION_SECRET=
CONNECTOR_TOKEN_SECRET=
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
MODEL_PROVIDER=<provedor-configurado>
MODEL_API_KEY=
MODEL_NAME=<modelo-configurado>
MODEL_BASE_URL=<endpoint-configurado>
GROQ_API_KEY=
OPENAI_API_KEY=
GEMINI_API_KEY=
OPENROUTER_API_KEY=
AUTH_GOOGLE_CLIENT_ID=
AUTH_GOOGLE_CLIENT_SECRET=
AUTH_GITHUB_CLIENT_ID=
AUTH_GITHUB_CLIENT_SECRET=
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PRICE_FOUNDER19=price_...
STRIPE_PRICE_FOUNDER29=price_...
STRIPE_PRICE_FOUNDER39=price_...
MCP_TOKEN_SECRET=
PLUTAO_MCP_API_KEY=
PLUTAO_MCP_USER_ID=
DATABASE_URL=
CRON_SECRET=
RUNTIME_WORKER_QUEUE_ENABLED=
```

Guia conectores: **`docs/CONECTORES_M5.md`**. MCP: **`docs/MCP_SERVER.md`**.
