-- Migration 0047: terminal_sessions — estado durável da sessão de terminal (M2, caminho gratuito)
--
-- Problema (auditado no doc M2_PERSISTENT_COMPUTER_FREE.md §1): a tool
-- `process` executa comandos reais, mas ESQUECE tudo entre execuções — o cwd
-- volta para a raiz do workspace, não há histórico de comandos nem variáveis
-- de ambiente da sessão. Cada execução do GitHub Actions (ou do serverless)
-- nasce com terminal FRESCO. Uma tarefa de vários passos (ex.: criar pasta,
-- rodar build dentro dela, checar a saída do passo anterior) não tem
-- continuidade.
--
-- Decisão: persistir o estado da sessão de terminal no Neon, CIFRADO com
-- AES-256-GCM — mesmo mecanismo da migration 0046 (ver
-- `apps/web/src/lib/computer/terminalSessionState.ts`): cwd relativo à
-- sandbox + env da sessão (só variáveis definidas pelo agente) + histórico
-- dos últimos comandos (cmd, args, exit code, saída truncada). Sem chave, a
-- persistência é RECUSADA (fail-closed, código visível) — a saída de um
-- comando pode conter segredos e NUNCA vai em texto claro para o banco.
--
-- Chave: PLUTAO_TERMINAL_STATE_SECRET (dedicada), com fallback para
-- PLUTAO_BROWSER_STATE_SECRET e a cadeia de segredos de conectores — quem já
-- criou o segredo do navegador (ativação da #238) já tem persistência de
-- terminal sem criar outro segredo; um segredo dedicado continua disponível
-- para girar a chave do terminal sem tocar na do navegador.
--
-- Escopo: `scope` é a chave lógica do dono do estado — `store` (Bot Loja) na
-- segunda fatia; `bot:<uuid>` quando sessões de bot usarem o mesmo mecanismo;
-- `mission:<uuid>` quando uma missão precisar de terminal próprio. A linha
-- NUNCA é servida por rota de usuário: só código do servidor (tool `process`,
-- no worker) lê/escreve.
--
-- Aplicar no SQL Editor do Neon (padrão da casa — não migrate automático em
-- prod), POR UM AGENTE/OPERADOR AUTORIZADO. A aplicação é idempotente
-- (IF NOT EXISTS). Sem a tabela, a tool `process` segue funcionando (cada
-- comando com cwd explícito) e apenas registra que a persistência falhou — o
-- worker NÃO quebra por falta da migration.
-- Rollback: DROP TABLE IF EXISTS terminal_sessions; (o terminal apenas perde
-- o cwd/histórico salvos e volta a começar na raiz do workspace).

CREATE TABLE IF NOT EXISTS "terminal_sessions" (
  "scope" text PRIMARY KEY,
  "state_encrypted" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
