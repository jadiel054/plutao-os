-- Migration 0056: foto de perfil do usuário
--
-- avatar_url: foto da conta Google/GitHub reconhecida no login social ou
-- imagem enviada pelo usuário (Vercel Blob). avatar_source guarda a origem
-- ("google" | "github" | "upload") para o login social nunca sobrescrever
-- uma foto escolhida manualmente. null = letra inicial como fallback.
--
-- Aplicar no SQL Editor do Neon (padrão da casa), POR UM
-- AGENTE/OPERADOR AUTORIZADO. Idempotente (IF NOT EXISTS). Sem as colunas,
-- a sessão cai para a leitura sem foto e o perfil responde "ainda não
-- ativado" no upload — login e identidade por nome/email seguem normais.
-- Rollback: ALTER TABLE "users" DROP COLUMN IF EXISTS "avatar_source";
--           ALTER TABLE "users" DROP COLUMN IF EXISTS "avatar_url";

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "avatar_url" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "avatar_source" text;
