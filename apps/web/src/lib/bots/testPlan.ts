/**
 * Diagnóstico de configuração de um bot — SEM executar ferramentas.
 *
 * O "teste" do bot é um dry-run: valida identidade, instruções, ferramentas,
 * conhecimento, modelo, memória e abertura, e devolve um plano de teste
 * sugerido que o usuário pode rodar manualmente no Chat. Nada é enviado ao
 * modelo e nenhuma tool (arquivos, terminal, conectores) é acionada.
 */
import { BOT_LIMITS, botToolLabel, normalizeBotToolIds } from "./constants";
import { isKnownCloudModelId } from "./validation";
import { parseBotKnowledge, type BotRecord } from "./context";

export type BotCheckStatus = "ok" | "warn" | "error";

export type BotCheck = {
  id: string;
  label: string;
  status: BotCheckStatus;
  detail: string;
};

export type BotTestDiagnosis = {
  botId: string;
  botName: string;
  ok: boolean;
  checks: BotCheck[];
  plan: string[];
  warnings: string[];
  /** Garantia explícita: o teste é somente leitura. */
  executedTools: false;
  testedAt: string;
};

const MIN_USEFUL_INSTRUCTIONS = 40;

export function diagnoseBot(
  bot: BotRecord,
  opts: { modelConfigured?: boolean; testedAt?: string } = {}
): BotTestDiagnosis {
  const checks: BotCheck[] = [];
  const tools = normalizeBotToolIds(bot.tools);
  const knowledge = parseBotKnowledge(bot.knowledge);

  checks.push({
    id: "identity",
    label: "Identidade",
    status: bot.name.trim().length >= 2 ? "ok" : "error",
    detail:
      bot.name.trim().length >= 2
        ? `Nome "${bot.name}" e avatar ${bot.avatar ? `"${bot.avatar}"` : "padrão"} prontos para o cabeçalho do Chat.`
        : "Nome precisa ter pelo menos 2 caracteres.",
  });

  checks.push({
    id: "purpose",
    label: "Propósito",
    status: bot.description?.trim() ? "ok" : "warn",
    detail: bot.description?.trim()
      ? "Descrição preenchida — o hub e o seletor do Chat explicam o papel do bot."
      : "Sem descrição: o bot aparece no hub apenas com o nome.",
  });

  const instructions = bot.instructions?.trim() ?? "";
  checks.push({
    id: "instructions",
    label: "Instruções",
    status: instructions.length >= MIN_USEFUL_INSTRUCTIONS ? "ok" : "warn",
    detail:
      instructions.length >= MIN_USEFUL_INSTRUCTIONS
        ? `${instructions.length} caracteres de instruções serão injetados no system prompt.`
        : instructions.length > 0
          ? `Instruções curtas (${instructions.length} caracteres): descreva objetivo, tom e limites com pelo menos ${MIN_USEFUL_INSTRUCTIONS} caracteres.`
          : "Sem instruções: o bot responde com o comportamento padrão do runtime.",
  });

  const highRisk = tools.filter((id) => id === "process");
  checks.push({
    id: "tools",
    label: "Ferramentas",
    status: tools.length === 0 ? "warn" : "ok",
    detail:
      tools.length === 0
        ? "Nenhuma ferramenta habilitada — o bot só conversa."
        : `Habilitadas: ${tools.map((id) => botToolLabel(id)).join(", ")}.`,
  });
  if (highRisk.length > 0) {
    checks.push({
      id: "tools-risk",
      label: "Ferramenta de risco",
      status: "warn",
      detail:
        "Terminal isolado habilitado: continua dependente da configuração do servidor e da área isolada; use apenas se o bot realmente precisar.",
    });
  }

  const knowledgeChars = knowledge.reduce((sum, entry) => sum + entry.content.length, 0);
  checks.push({
    id: "knowledge",
    label: "Conhecimento",
    status: knowledge.length > 0 ? "ok" : "warn",
    detail:
      knowledge.length > 0
        ? `${knowledge.length} entrada(s), ${knowledgeChars} caracteres no total.`
        : "Base de conhecimento vazia — o bot depende só das instruções.",
  });

  const promptBudget = instructions.length + knowledgeChars;
  if (promptBudget > BOT_LIMITS.chatContextChars) {
    checks.push({
      id: "context-budget",
      label: "Orçamento de contexto",
      status: "warn",
      detail: `Instruções + conhecimento somam ${promptBudget} caracteres; o Chat injeta até ${BOT_LIMITS.chatContextChars} e trunca o excedente.`,
    });
  }

  if (!bot.model) {
    checks.push({
      id: "model",
      label: "Modelo",
      status: "ok",
      detail: "Usando o modelo padrão da conta (preferência do usuário ou AUTO cloud).",
    });
  } else if (!isKnownCloudModelId(bot.model)) {
    checks.push({
      id: "model",
      label: "Modelo",
      status: "error",
      detail: `Modelo "${bot.model}" não está no catálogo de nuvem.`,
    });
  } else if (opts.modelConfigured === false) {
    checks.push({
      id: "model",
      label: "Modelo",
      status: "warn",
      detail: `"${bot.model}" está no catálogo, mas não há chave/rota configurada no ambiente — o Chat cai no modelo padrão.`,
    });
  } else {
    checks.push({
      id: "model",
      label: "Modelo",
      status: "ok",
      detail: `Modelo "${bot.model}" configurado para este bot.`,
    });
  }

  checks.push({
    id: "memory",
    label: "Memória",
    status: "ok",
    detail: bot.memoryEnabled
      ? "Memória de conversa ativada: o bot usa os últimos turnos desta conversa."
      : "Memória de conversa desativada: cada resposta considera só a mensagem atual.",
  });

  checks.push({
    id: "welcome",
    label: "Abertura",
    status: bot.welcomeMessage?.trim() ? "ok" : "warn",
    detail: bot.welcomeMessage?.trim()
      ? "Mensagem de abertura definida para novas conversas."
      : "Sem mensagem de abertura — a tela inicial usa a saudação padrão.",
  });

  checks.push({
    id: "status",
    label: "Status",
    status: bot.isArchived || bot.status === "archived" ? "error" : bot.status === "draft" ? "warn" : "ok",
    detail:
      bot.isArchived || bot.status === "archived"
        ? "Bot arquivado: restaure antes de usar no Chat."
        : bot.status === "draft"
          ? "Bot em rascunho: funciona no Chat, mas ainda não foi publicado no hub."
          : "Bot ativo e disponível no seletor do Chat.",
  });

  const errors = checks.filter((check) => check.status === "error");
  const warnings = checks.filter((check) => check.status === "warn").map((check) => check.detail);

  const plan = [
    `1. Abra uma conversa nova com "${bot.name}" pelo seletor de bot do Chat.`,
    "2. Peça uma tarefa curta e representativa do propósito do bot e confira se o tom e o escopo batem com as instruções.",
    knowledge.length > 0
      ? "3. Faça uma pergunta cuja resposta só exista na base de conhecimento e verifique se o bot cita o título correto."
      : "3. Faça uma pergunta fora do escopo e confira se o bot recusa com clareza em vez de inventar.",
    tools.length > 0
      ? `4. Exercite uma ferramenta habilitada (${tools.map((id) => botToolLabel(id)).join(", ")}) e confirme que os cards de ação aparecem no Chat.`
      : "4. Peça algo que exigiria uma ferramenta desabilitada e confirme que o bot explica a limitação sem simular execução.",
    bot.memoryEnabled
      ? "5. Continue a mesma conversa e verifique se o bot retoma o contexto anterior."
      : "5. Continue a mesma conversa e confirme que o bot trata cada mensagem isoladamente.",
  ];

  return {
    botId: bot.id,
    botName: bot.name,
    ok: errors.length === 0,
    checks,
    plan,
    warnings,
    executedTools: false,
    testedAt: opts.testedAt ?? new Date().toISOString(),
  };
}
