# Migrations pendentes no Neon — bots / computador (aplicação MANUAL)

> **NÃO aplicado automaticamente por esta PR.** O banco Neon só é tocado pelo
> mantenedor (Jadiel), com a URL direta (nunca pooled), após confirmar.
> O script `../scripts/apply-pending-bot-migrations.sh` executa o preflight
> e o `drizzle-kit migrate`; ele NÃO roda sozinho em CI nem em deploy.

## Como saber o que falta

O journal do drizzle (`meta/_journal.json`) já contém as migrations 0036–0045
— isso só diz que elas fazem parte da cadeia, **não** que o Neon as aplicou.
O estado aplicado vive na tabela `drizzle.__drizzle_migrations` do próprio
Neon. Para conferir (sem aplicar nada):

```sql
SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at;
```

As 8 abaixo precisam estar nessa lista. Se alguma faltar, aplique na ordem
do journal — **não dá para pular**: 0040/0041 ficam entre 0039 e 0042 na
cadeia, e o `drizzle-kit migrate` aplica em ordem.

**Gap do journal (não é desta PR, mas afeta o migrate):** os arquivos
`0029_executions_user_fk.sql` e `0034_local_messages_idempotency.sql`
existem no disco e **não estão no journal** (o índice salta 0028→0030 e
0033→0036). O `drizzle-kit migrate` em ordem de journal vai ignorá-los.
Se as FKs/índices deles forem necessárias, é uma decisão separada (adicionar
ao journal ou aplicar os dois arquivos manualmente) — não misturar com esta
aplicação.

## O que cada uma faz (todas aditivas e idempotentes)

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0036 | `0036_custom_bots.sql` | `agents` ganha `kind/description/avatar/instructions/tools/knowledge/model`; `conversations.bot_id` (nullable, ON DELETE SET NULL). Base dos bots personalizados. |
| 0037 | `0037_bot_operators.sql` | Bots como trabalhadores: `agents.avatar_url/handle/autonomy_level`, `missions.bot_id`, `bot_workspace_files`, `bot_messages`, `bot_memories`. |
| 0038 | `0038_bot_inbox_processing.sql` | Inbox processável: `bot_messages.status/processing_mission_id/processed_at` (+ FK para `missions`). |
| 0039 | `0039_bot_report_unique.sql` | Índice único parcial: no máximo 1 relatório final por missão (`bot_messages` kind='report'). **Preflight obrigatório abaixo.** |
| 0040 | `0040_bot_office_hierarchy.sql` | Escritório Digital: `missions.parent_mission_id` (delegação Nix→bot) e `missions.delegation_role`. |
| 0041 | `0041_bot_computer_sessions.sql` | Computador independente por bot: no máximo 1 sessão viva por `(user_id, bot_id)`; sessão genérica continua 1 por instalação. |
| 0042 | `0042_bot_lifecycle_generation.sql` | `agents.lifecycle_generation` (contador monotônico; fencing/CAS de arquivar/restaurar). |
| 0043 | `0043_session_authorized_generation.sql` | `computer_sessions.authorized_generation`: a reserva só confirma se a geração atual é a que a autorizou. |

## Preflight obrigatório — 0039 (antes de aplicar)

Dados reais podem já conter 2+ relatórios para a mesma missão (criados antes
do índice existir). Nesse caso o `CREATE UNIQUE INDEX` falha — sem perder
dados, mas a migration trava. Rode antes:

```sql
SELECT mission_id, count(*)
FROM bot_messages
WHERE kind = 'report' AND mission_id IS NOT NULL
GROUP BY mission_id HAVING count(*) > 1;
```

Se retornar linhas, a reconciliação é decisão HUMANA (o script NUNCA apaga):
preservar o relatório mais antigo (menor `created_at`, desempate por menor
`id`) e revisar manualmente os duplicados antes de removê-los ou
reclassificá-los. Só aplique a 0039 depois de resolver.

## Preflight 0041/0043 — sessões vivas de bot (aviso, não trava)

```sql
SELECT count(*) FROM computer_sessions
WHERE bot_id IS NOT NULL AND closed_at IS NULL;
```

Sessões de bot vivas antes da 0043 serão recusadas na próxima confirmação
(`RESERVATION_CANCELLED`, navegador descartado) e re-reservadas. É o
comportamento esperado do fencing — só anote o número antes de aplicar,
para não confundir com erro.

## Como aplicar (manual, pelo mantenedor)

```bash
# 1. URL direta do Neon (nunca a pooled), sem commitar em lugar nenhum:
export DATABASE_URL_UNPOOLED="postgresql://...neon.tech/...?sslmode=require"

# 2. Preflight + migrate (o script aborta se o preflight da 0039 falhar):
bash packages/db/scripts/apply-pending-bot-migrations.sh

# Ou direto, sem o script:
cd packages/db && npm run migrate
```

## Verificação após aplicar

```sql
-- As 8 precisam aparecer:
SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at;
-- Estruturas que o Bot Loja / bots usam:
SELECT column_name FROM information_schema.columns
WHERE table_name = 'agents' AND column_name IN ('kind','handle','autonomy_level','lifecycle_generation');
SELECT indexname FROM pg_indexes WHERE tablename IN ('bot_messages','computer_sessions');
```
