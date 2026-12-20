# Migrations de bots / computador — VERIFICADO: JÁ APLICADAS EM PRODUÇÃO

> ## ⚠️ PENDENTE DE APLICAÇÃO: 0057 (Fatia A — runs/run_events/gates)
>
> `0057_runs_run_events_gates.sql` foi criada na Fatia A do plano
> `plano-arquitetura-loop-gate-card-2026-12-20` e **NÃO está aplicada**
> (registrada em 2026-12-20; nenhuma afirmação de aplicação).
> **Ordem obrigatória: aplicar a 0057 no Neon ANTES do merge/deploy do
> código da Fatia A.** O código novo falha fechado sem as tabelas
> (erro de estado lança; o loop não executa passo sem registrar run) —
> merge antes da migration quebra o loop de navegador por desenho,
> nunca em silêncio. Aplicação só com autorização explícita do Jadiel.

> **NÃO RODE `drizzle-kit migrate` NESTE BANCO.**
> Testado em 2026-12-06 no branch temporário do Neon
> `test-migrations-0036-0043` (cópia da main): as migrations 0036–0045
> **já estão aplicadas na produção**, objeto por objeto (ver tabela
> abaixo). O que **não existe** é só a tabela de bookkeeping
> `drizzle.__drizzle_migrations` — o schema foi aplicado por
> push/manual, sem passar pelo `drizzle-kit`.
>
> Consequência: rodar `drizzle-kit migrate` (o que o script antigo desta
> PR fazia) **falha nesse banco** — sai com erro no `0000`, porque o
> `ADD CONSTRAINT` já existe — e o script **não deve ser rodado na
> main**. O script `../scripts/apply-pending-bot-migrations.sh` foi
> transformado em **checagem somente-leitura**: ele verifica se os
> objetos existem e **nunca** aplica nada, nunca roda `npm run migrate`.

## O que foi verificado em produção (2026-12-06)

| # | Arquivo | Objeto conferido em produção |
|---|---------|------------------------------|
| 0036 | `0036_custom_bots.sql` | Colunas de `agents`: `kind/description/avatar/instructions/tools/knowledge/model`; `conversations.bot_id` |
| 0037 | `0037_bot_operators.sql` | `agents.avatar_url/handle/autonomy_level`, `missions.bot_id`, tabelas `bot_workspace_files`, `bot_messages`, `bot_memories` |
| 0038 | `0038_bot_inbox_processing.sql` | `bot_messages.status/processing_mission_id/processed_at` (+ FK para `missions`) |
| 0039 | `0039_bot_report_unique.sql` | Índice único parcial `bot_messages_report_mission_uidx` (no máximo 1 relatório final por missão) |
| 0040 | `0040_bot_office_hierarchy.sql` | `missions.parent_mission_id` (delegação Nix→bot) e `missions.delegation_role` |
| 0041 | `0041_bot_computer_sessions.sql` | Índice único `computer_sessions_bot_live_uidx` (no máximo 1 sessão viva por `(user_id, bot_id)`) |
| 0042 | `0042_bot_lifecycle_generation.sql` | `agents.lifecycle_generation` (contador monotônico; fencing/CAS de arquivar/restaurar) |
| 0043 | `0043_session_authorized_generation.sql` | `computer_sessions.authorized_generation` (a reserva só confirma se a geração atual é a que a autorizou) |
| 0044–0045 | — | Já existem em produção (posteriores a esta cadeia) |
| 0046 | `0046_browser_session_states.sql` | Tabela `browser_session_states` (M2, caminho gratuito: estado durável da sessão de navegador do Bot Loja, cifrado). **APLICADA em produção em 2026-12-09** (junto com a 0047). |
| 0047 | `0047_terminal_sessions.sql` | Tabela `terminal_sessions` (M2, caminho gratuito: estado durável da sessão de terminal — cwd + env + histórico de comandos, cifrado). **APLICADA em produção em 2026-12-09** (junto com a 0046). |
| 0048 | `0048_store_runs.sql` | Tabelas `store_runs` + `store_run_requests` (histórico das rodadas do Bot Loja para o painel `/bots/loja`). **APLICADA em produção** (painel ativado e provado por rodada real em 2026-12-11/12; a linha anterior deste arquivo, que dizia "não aplicada", estava desatualizada). |
| 0049 | `0049_store_activity_events.sql` | **APLICADA em produção em 2026-12-12** (autorização do Jadiel; tabela `store_activity_events` verificada vazia no Neon, feed da aba Computador ativado). |
| 0050 | `0050_store_videos.sql` | **APLICADA em produção em 2026-12-13** (autorização do Jadiel; tabela `store_videos` verificada vazia no Neon, fila de vídeos da F3 ativada). |
| 0051 | `0051_bot_vault_mandates_publications.sql` | **APLICADA em produção em 2026-12-13** (autorização do Jadiel; tabelas `bot_credentials`, `bot_mandates` e `store_publications` verificadas no Neon — cofre, mandatos e evidência de publicação Instagram/YouTube, F4/F5 do executor). |
| 0052 | `0052_store_conversion_entries.sql` | **APLICADA em produção em 2026-12-13** (autorização do Jadiel; tabela `store_conversion_entries` verificada vazia no Neon — livro de conversão da F6 ativado). |
| 0053 | `0053_custom_mcp_servers.sql` | **APLICADA em produção em 2026-12-13** (autorização do Jadiel; tabela `custom_mcp_servers` verificada no Neon, 28 colunas) — tabela `custom_mcp_servers` (servidores MCP personalizados registrados pelo usuário + colunas OAuth de cliente MCP — descoberta, DCR/CIMD, PKCE, tokens cifrados — fatia 6 da frente de UX/F7).  |

| 0054 | `0054_email_codes.sql` | **APLICADA em produção em 2026-12-14** (autorização do Jadiel; tabela `email_codes` verificada no Neon) — código de 6 dígitos por e-mail: confirmar cadastro, entrar, recuperar; só hash persistido (nova home/login, PR #272). |

| 0055 | `0055_bot_files_skills.sql` | **APLICADA em produção em 2026-12-14** (autorização do Jadiel; tabelas `bot_files`/`bot_skills` verificadas vazias no Neon) — arquivos e skills por bot (PR #283). |

| 0056 | `0056_user_avatar.sql` | **APLICADA em produção em 2026-12-15** (autorização do Jadiel; colunas `users.avatar_url`/`users.avatar_source` verificadas no Neon) — foto de perfil do Google/GitHub ou upload (PR #286). |

| 0057 | `0057_runs_run_events_gates.sql` | **PENDENTE — NÃO APLICADA** (Fatia A, 2026-12-20): tabelas `runs`/`run_events`/`gates`. Aplicar ANTES do merge/deploy da Fatia A, só com autorização do Jadiel. |

## Como conferir (somente leitura, sem aplicar nada)

```bash
# URL direta do Neon (nunca a pooled), sem commitar em lugar nenhum:
export DATABASE_URL_UNPOOLED="postgresql://...neon.tech/...?sslmode=require"
bash packages/db/scripts/apply-pending-bot-migrations.sh
```

O script só faz `SELECT`s e sai com 0 se todos os objetos acima
existirem, 1 se algum faltar. Se algum faltar, **não rode o migrate
automaticamente**: avise o mantenedor, porque o estado real do banco
divergiu do que foi verificado aqui.

Verificação manual (só leitura):

```sql
-- Estruturas que o Bot Loja / bots usam:
SELECT column_name FROM information_schema.columns
WHERE table_name = 'agents' AND column_name IN ('kind','handle','autonomy_level','lifecycle_generation');
SELECT indexname FROM pg_indexes WHERE tablename IN ('bot_messages','computer_sessions');
-- Esperado: a tabela drizzle.__drizzle_migrations NÃO existe neste banco
-- (schema aplicado por push/manual). Isso é normal aqui — não é erro.
SELECT to_regclass('drizzle.__drizzle_migrations');
```

## Gap do journal (não é desta PR, mas afeta um migrate futuro)

Os arquivos `0029_executions_user_fk.sql` e
`0034_local_messages_idempotency.sql` existem no disco e **não estão
no journal** (o índice salta 0028→0030 e 0033→0036). O
`drizzle-kit migrate` em ordem de journal vai ignorá-los. Se as
FKs/índices deles forem necessárias, é uma decisão separada (adicionar
ao journal ou aplicar os dois arquivos manualmente) — não misturar
com esta verificação. Em um banco **novo** (sem o schema aplicado por
push), o migrate precisaria ser revisitado com esse gap em mente.

## Notas históricas (preflight do script antigo — só valem para um banco novo)

Dados reais podem já conter 2+ relatórios para a mesma missão (criados
antes do índice da 0039 existir). Se um dia for preciso aplicar a 0039
em um banco novo, rode antes:

```sql
SELECT mission_id, count(*)
FROM bot_messages
WHERE kind = 'report' AND mission_id IS NOT NULL
GROUP BY mission_id HAVING count(*) > 1;
```

Se retornar linhas, a reconciliação é decisão HUMANA (nunca apagar
automaticamente): preservar o relatório mais antigo (menor
`created_at`, desempate por menor `id`) e revisar manualmente os
duplicados antes de removê-los ou reclassificá-los.

Sessões de bot vivas antes da 0043 serão recusadas na próxima
confirmação (`RESERVATION_CANCELLED`, navegador descartado) e
re-reservadas — comportamento esperado do fencing.
