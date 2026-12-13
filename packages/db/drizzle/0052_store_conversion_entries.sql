-- Migration 0052: store_conversion_entries — livro de conversão (F6)
--
-- Problema: o ciclo do executor fecha na publicação (F4/F5), mas sem
-- registro de conversão o ranking otimiza no escuro: o score não tem
-- comissão real nem venda, e a regra "7 dias sem venda sai" nunca teve
-- dado (daysWithoutSale sempre ausente). O ML não tem API/webhook de
-- afiliado — cliques/pedidos/comissão por etiqueta só existem no
-- painel Afiliados e Criadores → Métricas.
--
-- Decisão: uma linha por lançamento manual do Jadiel (1x/semana):
-- etiqueta da rodada (plutao-AAAAMMDD-slot, F1), canal de divulgação,
-- período lido no painel e os 4 números (cliques, pedidos, comissão em
-- centavos, período). Único por (etiqueta, canal, período): lançar de
-- novo corrige a linha, não duplica. Sem lançamento, o ranking se
-- comporta como hoje — ausência de registro nunca é venda zero.
--
-- Aplicar no SQL Editor do Neon (padrão da casa), POR UM
-- AGENTE/OPERADOR AUTORIZADO. Idempotente (IF NOT EXISTS). Sem a
-- tabela, a aba Conversão mostra "ainda não ativado" e nada quebra.
-- Rollback: DROP TABLE IF EXISTS store_conversion_entries;

CREATE TABLE IF NOT EXISTS "store_conversion_entries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tag" text NOT NULL,
  "channel" text DEFAULT 'geral' NOT NULL,
  "period_start" text NOT NULL,
  "period_end" text NOT NULL,
  "clicks" integer DEFAULT 0 NOT NULL,
  "orders" integer DEFAULT 0 NOT NULL,
  "commission_cents" integer DEFAULT 0 NOT NULL,
  "note" text,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "store_conversion_entries_tag_channel_period_uidx"
  ON "store_conversion_entries" ("tag", "channel", "period_start", "period_end");

CREATE INDEX IF NOT EXISTS "store_conversion_entries_tag_idx"
  ON "store_conversion_entries" ("tag");

CREATE INDEX IF NOT EXISTS "store_conversion_entries_period_end_idx"
  ON "store_conversion_entries" ("period_end" DESC);
