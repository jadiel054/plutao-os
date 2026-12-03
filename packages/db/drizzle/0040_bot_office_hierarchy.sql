-- 0040 — Escritório Digital: hierarquia e coordenação de missões delegadas.
--
-- Fundação da coordenação da equipe (frente "Escritório Digital"):
--   - `missions.parent_mission_id`: missão de origem de uma delegação
--     (Nix→bot ou bot→bot). Permite ao Nix (e ao Escritório) consultar a
--     árvore de delegação de um objetivo, identificar o responsável principal
--     e detectar submissões órfãs/bloqueadas. FK na própria tabela com
--     ON DELETE SET NULL (a missão pai pode ser removida sem quebrar filhas).
--   - `missions.delegation_role`: responsabilidade definida pelo coordenador
--     no momento da delegação (ex.: "estrutura técnica", "identidade visual").
--     Texto livre curto (<= 120 chars, validado no servidor) — não é enum
--     de propósito: cada usuário nomeia papéis livremente.
--
-- Aditiva e idempotente. Não altera tabelas nem migrations anteriores.
-- Aplicação manual no Neon (URL direta, nunca pooled).
-- Ordem: 0037 → 0038 → 0039 → 0040.

ALTER TABLE "missions"
  ADD COLUMN IF NOT EXISTS "parent_mission_id" uuid REFERENCES "missions"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "missions"
  ADD COLUMN IF NOT EXISTS "delegation_role" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "missions_parent_mission_idx" ON "missions" ("parent_mission_id");
--> statement-breakpoint
-- Índice composto para a supervisão do escritório: submissões vivas de uma
-- missão-pai, por usuário (ownership sempre no filtro).
CREATE INDEX IF NOT EXISTS "missions_parent_user_idx" ON "missions" ("parent_mission_id", "user_id");
