-- Migration 0050: store_videos — vídeos gerados da fila do Bot Loja (F3)
--
-- Problema: a F1 deixou a fila de execução pronta (aprovado + link de
-- afiliado = pronto para anunciar) e a F2 o espaço do bot, mas o vídeo
-- ainda era manual. A F3 gera o MP4 9:16 no runner (ffmpeg + TTS
-- offline, motor template no formato visual "provador"; modelo gerada
-- animada é encaixe futuro — sem API generativa gratuita contínua
-- viável hoje) e hospeda o arquivo em URL pública (GitHub Releases).
--
-- Decisão: uma linha por produto/rodada em `store_videos`, com snapshot
-- do anúncio (título, foto, vendedor, preço/desconto/parcelas, roteiro,
-- legenda, link, etiqueta) e o estado do ciclo
-- pending → rendering → generated → approved | rejected (failed guarda
-- o erro e pode ser pedido de novo). Evidência do render: engine, voz,
-- tempo, duração, tamanho, URL pública. NUNCA guardar MP4 no Neon.
--
-- Aplicar no SQL Editor do Neon (padrão da casa), POR UM
-- AGENTE/OPERADOR AUTORIZADO. Idempotente (IF NOT EXISTS). Sem a
-- tabela, o painel mostra "ainda não ativado" e nada quebra.
-- Rollback: DROP TABLE IF EXISTS store_videos;

CREATE TABLE IF NOT EXISTS "store_videos" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL REFERENCES "store_runs"("id") ON DELETE CASCADE,
  "item_key" text NOT NULL,
  "slot" text NOT NULL,
  "product_title" text NOT NULL,
  "product_url" text,
  "image_url" text,
  "affiliate_link" text NOT NULL,
  "tag" text DEFAULT '' NOT NULL,
  "seller_name" text,
  "price_cents" integer NOT NULL,
  "previous_price_cents" integer,
  "discount_percent" integer,
  "installments" jsonb,
  "script" text DEFAULT '' NOT NULL,
  "caption" text,
  "state" text DEFAULT 'pending' NOT NULL,
  "engine" text,
  "voice" text,
  "video_url" text,
  "render_ms" integer,
  "duration_sec" integer,
  "size_bytes" bigint,
  "error" text,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "store_videos_run_item_uidx"
  ON "store_videos" ("run_id", "item_key");

CREATE INDEX IF NOT EXISTS "store_videos_state_created_at_idx"
  ON "store_videos" ("state", "created_at");

CREATE INDEX IF NOT EXISTS "store_videos_created_at_idx"
  ON "store_videos" ("created_at" DESC);
