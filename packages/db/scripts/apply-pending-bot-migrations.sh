#!/usr/bin/env bash
# CHECAGEM SOMENTE-LEITURA das migrations de bots/computador no Neon.
#
# VERIFICADO 2026-12-06 (branch Neon test-migrations-0036-0043, cópia da
# main): as migrations 0036–0045 JÁ ESTÃO APLICADAS em produção, objeto
# por objeto. Só não existe a tabela drizzle.__drizzle_migrations, porque
# o schema foi aplicado por push/manual, sem o bookkeeping do drizzle-kit.
#
# Por isso este script NÃO aplica nada e NUNCA roda `drizzle-kit migrate`:
# rodar o migrate neste banco FALHA (erro no 0000, ADD CONSTRAINT já
# existe) e NÃO deve ser executado na main.
#
# USO (somente leitura, pelo mantenedor, nunca em CI/deploy):
#   DATABASE_URL_UNPOOLED="postgresql://...neon.tech/...?sslmode=require" \
#     bash packages/db/scripts/apply-pending-bot-migrations.sh
# Saída: 0 se todos os objetos verificados existirem, 1 se algum faltar.
# Detalhes em drizzle/PENDING_MIGRATIONS.md.
set -euo pipefail

if [ -z "${DATABASE_URL_UNPOOLED:-}" ]; then
  echo "DATABASE_URL_UNPOOLED direta é obrigatória para a checagem (nunca pooled); nenhum SQL foi executado." >&2
  exit 1
fi

if ! command -v psql >/dev/null 2>&1; then
  echo "psql não encontrado: instale o cliente PostgreSQL para rodar a checagem." >&2
  exit 1
fi

# Lista de objetos verificados (coluna "objeto" no formato tabela.coluna
# ou tabela.índice). Um por linha; o loop abaixo confere cada um com SELECT.
CHECKS=$(cat <<'EOF'
agents.kind
agents.description
agents.avatar
agents.instructions
agents.tools
agents.knowledge
agents.model
agents.avatar_url
agents.handle
agents.autonomy_level
agents.lifecycle_generation
conversations.bot_id
missions.bot_id
missions.parent_mission_id
missions.delegation_role
bot_workspace_files.__table__
bot_memories.__table__
bot_messages.__table__
bot_messages.status
bot_messages.processing_mission_id
bot_messages.processed_at
computer_sessions.__table__
computer_sessions.authorized_generation
bot_messages.bot_messages_report_mission_uidx
computer_sessions.computer_sessions_bot_live_uidx
EOF
)

MISSING=0
echo "== Checagem somente-leitura: migrations 0036–0045 (nenhuma alteração será feita) =="
while IFS= read -r check; do
  [ -z "$check" ] && continue
  table="${check%%.*}"
  rest="${check#*.}"
  if [ "$rest" = "__table__" ]; then
    count=$(psql "$DATABASE_URL_UNPOOLED" -t -A -c \
      "SELECT count(*) FROM information_schema.tables WHERE table_name = '$table';")
    kind="tabela"
  elif [ "$rest" = "bot_messages_report_mission_uidx" ] || [ "$rest" = "computer_sessions_bot_live_uidx" ]; then
    count=$(psql "$DATABASE_URL_UNPOOLED" -t -A -c \
      "SELECT count(*) FROM pg_indexes WHERE tablename = '$table' AND indexname = '$rest';")
    kind="índice"
  else
    count=$(psql "$DATABASE_URL_UNPOOLED" -t -A -c \
      "SELECT count(*) FROM information_schema.columns WHERE table_name = '$table' AND column_name = '$rest';")
    kind="coluna"
  fi
  if [ "${count:-0}" = "0" ]; then
    echo "FALTANDO: $kind $check"
    MISSING=$((MISSING + 1))
  fi
done <<EOF
$CHECKS
EOF

echo "== Aviso esperado (não é erro) =="
echo "A tabela drizzle.__drizzle_migrations NÃO existe neste banco (schema aplicado por push/manual). Não crie e não rode migrate por causa disso."

echo "== Preflight 0039 (informativo): relatórios duplicados por missão =="
DUPLICATES=$(psql "$DATABASE_URL_UNPOOLED" -t -A -c \
  "SELECT count(*) FROM (SELECT mission_id FROM bot_messages WHERE kind = 'report' AND mission_id IS NOT NULL GROUP BY mission_id HAVING count(*) > 1) d;")
echo "Missões com 2+ relatórios: ${DUPLICATES:-?} (se > 0, reconciliação é humana — ver drizzle/PENDING_MIGRATIONS.md)."

if [ "$MISSING" != "0" ]; then
  echo "RESULTADO: $MISSING objeto(s) faltando. NÃO rode drizzle-kit migrate automaticamente — avise o mantenedor (ver drizzle/PENDING_MIGRATIONS.md)." >&2
  exit 1
fi

echo "RESULTADO: todos os objetos das migrations 0036–0045 estão presentes. Nada foi aplicado nem alterado."
