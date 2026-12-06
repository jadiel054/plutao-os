#!/usr/bin/env bash
# Aplica manualmente as migrations pendentes de bots/computador no Neon.
# USO (pelo mantenedor, nunca em CI/deploy):
#   DATABASE_URL_UNPOOLED="postgresql://...neon.tech/...?sslmode=require" \
#     bash packages/db/scripts/apply-pending-bot-migrations.sh
#
# O script NÃO inventa credencial: sem DATABASE_URL_UNPOOLED ele aborta.
# Ordem: drizzle-kit migrate aplica 0036→0043 (e 0044/0045, se pendentes) na
# ordem do journal. Preflight da 0039 (relatórios duplicados) roda antes;
# se houver duplicados, aborta SEM aplicar nada — reconciliação é humana.
set -euo pipefail

if [ -z "${DATABASE_URL_UNPOOLED:-}" ]; then
  echo "DATABASE_URL_UNPOOLED direta é obrigatória para migrations (nunca pooled); nenhum SQL foi executado." >&2
  exit 1
fi

# psql é necessário só para o preflight; o migrate em si é drizzle-kit.
if ! command -v psql >/dev/null 2>&1; then
  echo "psql não encontrado: instale o cliente PostgreSQL para rodar o preflight da 0039." >&2
  exit 1
fi

echo "== Preflight 0039: relatórios duplicados por missão (deve retornar 0 linhas) =="
DUPLICATES=$(psql "$DATABASE_URL_UNPOOLED" -t -A -c \
  "SELECT count(*) FROM (SELECT mission_id FROM bot_messages WHERE kind = 'report' AND mission_id IS NOT NULL GROUP BY mission_id HAVING count(*) > 1) d;")
if [ "${DUPLICATES:-0}" != "0" ]; then
  echo "ABORTADO: há ${DUPLICATES} missão(ões) com 2+ relatórios. Resolva manualmente (ver drizzle/PENDING_MIGRATIONS.md) antes de aplicar." >&2
  exit 1
fi
echo "Preflight OK: nenhum duplicado."

echo "== Preflight 0041/0043: sessões vivas de bot (só aviso) =="
LIVE_SESSIONS=$(psql "$DATABASE_URL_UNPOOLED" -t -A -c \
  "SELECT count(*) FROM computer_sessions WHERE bot_id IS NOT NULL AND closed_at IS NULL;" 2>/dev/null || echo "?")
echo "Sessões de bot vivas: ${LIVE_SESSIONS} (serão recusadas na próxima confirmação e re-reservadas — comportamento esperado do fencing, ver PENDING_MIGRATIONS.md)."

echo "== drizzle-kit migrate (ordem do journal: 0036→0043) =="
cd "$(dirname "$0")/.."
npm run migrate

echo "== Verificação =="
psql "$DATABASE_URL_UNPOOLED" -c \
  "SELECT column_name FROM information_schema.columns WHERE table_name = 'agents' AND column_name IN ('kind','handle','autonomy_level','lifecycle_generation') ORDER BY 1;"
echo "Concluído. Confira a lista completa em drizzle/PENDING_MIGRATIONS.md."
