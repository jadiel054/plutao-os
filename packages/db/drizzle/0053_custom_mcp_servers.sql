-- Migration 0053: custom_mcp_servers — MCP personalizado de verdade (fatia 6)
--
-- Problema: o botão "Registrar Servidor MCP Personalizado" só mostrava
-- um toast e limpava o formulário (auditoria 2026-12-13). O "Tabsus"
-- (mcp.csx.app) registrado pelo Jadiel em 2026-12-12 não estava salvo
-- em lugar nenhum e não havia cliente MCP no repo — só o Plutão como
-- servidor.
--
-- Decisão: uma linha por servidor MCP registrado pelo usuário (nome,
-- URL https validada contra SSRF, transporte detectado, credencial
-- opcional cifrada AES-256-GCM no padrão do cofre, estado do último
-- teste e ferramentas reais listadas). Servidor MCP é código de
-- terceiro: escrita só com Write Gate humano, descrição de ferramenta
-- é conteúdo não confiável.
--
-- Aplicar no SQL Editor do Neon (padrão da casa), POR UM
-- AGENTE/OPERADOR AUTORIZADO. Idempotente (IF NOT EXISTS). Sem a
-- tabela, a seção de servidores MCP mostra "ainda não ativado" e nada
-- quebra.
-- Rollback: DROP TABLE IF EXISTS custom_mcp_servers;

CREATE TABLE IF NOT EXISTS "custom_mcp_servers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "url" text NOT NULL,
  "transport" text DEFAULT 'unknown' NOT NULL,
  "secret_encrypted" text,
  -- OAuth de cliente MCP (extensão da fatia 6, decisão 2026-12-13):
  -- descoberta PRM/AS, DCR/CIMD/client_id manual, PKCE + state (hash),
  -- access/refresh cifrados AES-256-GCM, renovação e revogação.
  "oauth_issuer" text,
  "oauth_authorization_endpoint" text,
  "oauth_token_endpoint" text,
  "oauth_revocation_endpoint" text,
  "oauth_registration_endpoint" text,
  "oauth_resource" text,
  "oauth_scope" text,
  "oauth_client_id" text,
  "oauth_client_secret_encrypted" text,
  "oauth_token_auth_method" text,
  "oauth_access_token_encrypted" text,
  "oauth_refresh_token_encrypted" text,
  "oauth_token_expires_at" timestamptz,
  "oauth_pending_state_hash" text,
  "oauth_code_verifier_encrypted" text,
  "oauth_pending_expires_at" timestamptz,
  "state" text DEFAULT 'untested' NOT NULL,
  "tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "last_error" text,
  "last_tested_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "custom_mcp_servers_user_idx"
  ON "custom_mcp_servers" ("user_id");

CREATE UNIQUE INDEX IF NOT EXISTS "custom_mcp_servers_user_url_uidx"
  ON "custom_mcp_servers" ("user_id", "url");

-- Idempotência se a tabela já existir de uma aplicação parcial anterior
-- (sem as colunas OAuth): completa sem apagar dados.
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_issuer" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_authorization_endpoint" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_token_endpoint" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_revocation_endpoint" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_registration_endpoint" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_resource" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_scope" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_client_id" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_client_secret_encrypted" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_token_auth_method" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_access_token_encrypted" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_refresh_token_encrypted" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_token_expires_at" timestamptz;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_pending_state_hash" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_code_verifier_encrypted" text;
ALTER TABLE "custom_mcp_servers" ADD COLUMN IF NOT EXISTS "oauth_pending_expires_at" timestamptz;
