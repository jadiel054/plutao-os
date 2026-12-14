-- Migration 0054: email_codes — código por e-mail (nova home/login)
--
-- Confirmar e-mail ao criar conta, entrar sem senha e recuperar conta
-- com código de 6 dígitos enviado por e-mail (custo zero, mesma infra
-- transacional do magic link). Só o hash do código é persistido.
--
-- Aplicar no SQL Editor do Neon (padrão da casa), POR UM
-- AGENTE/OPERADOR AUTORIZADO. Idempotente (IF NOT EXISTS). Sem a
-- tabela, as rotas de código respondem "ainda não ativado" e o
-- cadastro volta ao comportamento anterior (sessão imediata) — nada
-- quebra para quem já usa Google/GitHub/senha/magic link/convidado.
-- Rollback: DROP TABLE IF EXISTS email_codes;

CREATE TABLE IF NOT EXISTS "email_codes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "email" text NOT NULL,
  "purpose" text NOT NULL,
  "code_hash" text NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "request_ip_hash" text,
  "expires_at" timestamptz NOT NULL,
  "used_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "email_codes_email_purpose_idx"
  ON "email_codes" ("email", "purpose");

CREATE INDEX IF NOT EXISTS "email_codes_created_idx"
  ON "email_codes" ("created_at");
