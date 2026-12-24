/**
 * Registro declarativo de ferramentas do agente (estudo 2026-12-15).
 *
 * Cada ferramenta é uma entrada declarativa: nome canônico
 * `categoria.acao`, descrição para o modelo, schemas, risco/permissão,
 * custo, estado, executor, evidência exigida e exemplos. O manifesto de
 * capacidades (#288) é gerado também deste registro — ferramenta nova
 * registrada aparece sozinha no manifesto e no changelog, sem ensinar o
 * agente de novo.
 *
 * Ferramenta sem executor ainda pode ser registrada como
 * `precisa-funcionalidade`/`futuro-servidor`: o agente sabe que o caminho
 * existe no desenho, declara que ainda não está ligada e oferece a
 * alternativa manual — nunca simula.
 */

/** Estado da ferramenta no sistema hoje (legenda do estudo). */
export type AgentToolState =
  /** Ligada e executável de verdade. */
  | "existe"
  /** API pública/conector/código simples, custo zero, ainda não ligada. */
  | "ligavel-zero"
  /** Desenhada, mas a funcionalidade ainda não existe. */
  | "precisa-funcionalidade"
  /** Depende de servidor persistente/device pareado. */
  | "futuro-servidor";

/** Permissão exigida para executar. */
export type AgentToolRisk =
  /** Leitura livre, com registro no tracing. */
  | "leitura"
  /** Escrita interna reversível do próprio usuário (preferências). */
  | "escrita-interna"
  /** Escrita com Write Gate (card de aprovação). */
  | "write-gate"
  /** Publicação/envio repetido sob mandato com teto. */
  | "mandato"
  /** Só o usuário decide (merge, migration, secret, pagamento…). */
  | "so-usuario";

export type AgentToolCost = "gratis" | "gratis-ou-pago" | "pago";

/** Quem executa quando a ferramenta está ligada. */
export type AgentToolExecutorKind =
  | "interno"
  | "conector"
  | "mcp"
  | "api-publica"
  | "navegador"
  | "actions"
  | "nenhum";

/**
 * Condição de ambiente para a ferramenta acender. Detectada
 * automaticamente no servidor (mesma lógica da detecção de provedor do
 * navegador/Kernel): ao migrar para VPS a condição vira verdadeira, a
 * ferramenta entra no manifesto como executável sozinha, sem ligar
 * manual e sem ensinar o agente de novo.
 */
export type AgentToolEnvironmentCondition = "servidor-persistente";

/** Ambiente detectado em runtime (flags, nunca valores de segredo). */
export type AgentToolEnvironment = {
  "servidor-persistente": boolean;
};

export type AgentToolDefinition = {
  /** Nome canônico `categoria.acao` (ex.: `system.avatar.set`). */
  name: string;
  /** Categoria do catálogo do estudo (1 = controle do próprio Plutão…). */
  category: number;
  categoryLabel: string;
  /** Descrição curta para o modelo/usuário. */
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  risk: AgentToolRisk;
  cost: AgentToolCost;
  state: AgentToolState;
  executor: AgentToolExecutorKind;
  /** Evidência exigida para afirmar a ação (trava #289). */
  evidence: string;
  examples: string[];
  /**
   * Condição de ambiente (ferramentas futuras): registrada desde já com
   * executor declarado/stub honesto; só executa quando a detecção de
   * ambiente satisfaz a condição.
   */
  environment?: AgentToolEnvironmentCondition;
};

/** Disponibilidade real da ferramenta no ambiente detectado. */
export type AgentToolAvailability =
  | { executable: true; reason: string }
  | { executable: false; reason: string };

/**
 * Ferramentas com despacho real no chat (internalTools.ts). Fonte única
 * da promessa "executo pelo chat": registrada/existe em outra superfície
 * (conector, navegador, runtime de missão, UI, gate) NÃO entra aqui.
 * Ao ligar despacho novo no chat, adicionar o nome aqui no mesmo PR.
 */
export const CHAT_EXECUTABLE_TOOL_NAMES: readonly string[] = [
  "system.avatar.list",
  "system.avatar.set",
  "system.avatar.get",
  "system.theme.list",
  "system.theme.set",
  "system.profile.get",
  "memory.save",
  "memory.search",
  "system.capabilities.manifest",
  "system.navigate",
  // Abre card de aprovação no chat; criação só após o sim (gate real).
  "system.bots.create",
];

/**
 * Estado honesto de capacidade (PR-6): separa executor real no chat de
 * existência em outra superfície, registro sem executor e indisponível.
 * "Provado" nunca é declarado daqui — prova é bateria/aparelho.
 */
export type HonestToolState =
  | "executor-chat"
  | "outra-superficie"
  | "registro-sem-executor"
  | "indisponivel";

export function resolveHonestToolState(
  tool: AgentToolDefinition,
  environment: AgentToolEnvironment
): { state: HonestToolState; reason: string } {
  if (tool.environment && !environment[tool.environment]) {
    return {
      state: "indisponivel",
      reason: `aguardando ambiente: ${tool.environment} (acende sozinha ao migrar para VPS)`,
    };
  }
  if (CHAT_EXECUTABLE_TOOL_NAMES.includes(tool.name)) {
    return { state: "executor-chat", reason: "executor real no chat, com evidência" };
  }
  if (tool.state === "existe" && tool.executor !== "nenhum") {
    return {
      state: "outra-superficie",
      reason: `existe via ${tool.executor} fora do despacho do chat — não prometer execução pelo chat`,
    };
  }
  if (tool.state === "futuro-servidor") {
    return {
      state: "indisponivel",
      reason: "ambiente presente; executor da fatia dela ainda é stub honesto declarado",
    };
  }
  return {
    state: "registro-sem-executor",
    reason: `estado: ${tool.state} (registro sem executor ligado)`,
  };
}

export function resolveAgentToolAvailability(
  tool: AgentToolDefinition,
  environment: AgentToolEnvironment
): AgentToolAvailability {
  const honest = resolveHonestToolState(tool, environment);
  return { executable: honest.state === "executor-chat", reason: honest.reason };
}

const NO_INPUT: Record<string, unknown> = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

function tool(
  partial: Omit<AgentToolDefinition, "category" | "categoryLabel" | "cost"> &
    Partial<Pick<AgentToolDefinition, "cost">>
): AgentToolDefinition {
  return {
    category: 1,
    categoryLabel: "Controle do próprio Plutão",
    cost: "gratis",
    ...partial,
  };
}

/**
 * Categoria 1 do estudo — controle do próprio Plutão (40 ferramentas).
 * Estados conferidos contra o código em 2026-12-15 (Fatia 1): as
 * ligadas têm executor real em `apps/web/src/lib/agent/tools/`.
 */
export const SYSTEM_TOOLS: AgentToolDefinition[] = [
  tool({
    name: "system.avatar.list",
    description: "Lista os avatares do agente com nome e referência",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object", properties: { avatars: { type: "array" } } },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "catálogo real lido do código",
    examples: ["quais avatares tem?", "quais avatares você tem?"],
  }),
  tool({
    name: "system.avatar.set",
    description: "Troca o avatar do agente pelo chat (nome ou descrição)",
    inputSchema: {
      type: "object",
      properties: { avatar: { type: "string", description: "nome ou descrição do avatar" } },
      required: ["avatar"],
      additionalProperties: false,
    },
    outputSchema: { type: "object", properties: { avatar: { type: "string" }, label: { type: "string" } } },
    risk: "escrita-interna",
    state: "existe",
    executor: "interno",
    evidence: "preferência agentAvatar salva no banco",
    examples: ["troque para o serafim", "troca seu avatar para Vega", "usa o avatar do robô anjo"],
  }),
  tool({
    name: "system.avatar.get",
    description: "Avatar ativo e nome do agente",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object", properties: { avatar: { type: "string" }, label: { type: "string" } } },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "preferência lida do banco",
    examples: ["qual é seu avatar?", "que avatar você está usando?"],
  }),
  tool({
    name: "system.agent.rename",
    description: "Renomeia o agente",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    outputSchema: { type: "object", properties: { name: { type: "string" } } },
    risk: "escrita-interna",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "identidade salva na tabela agents",
    examples: ["seu nome agora é Órbita"],
  }),
  tool({
    name: "system.agent.identity.get",
    description: "Lê identidade/personalidade do agente",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "identidade efetiva lida do banco",
    examples: ["quem é você?"],
  }),
  tool({
    name: "system.agent.identity.set",
    description: "Edita identidade/personalidade do agente",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    outputSchema: { type: "object" },
    risk: "escrita-interna",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "identidade salva na tabela agents",
    examples: ["seja mais direto nas respostas"],
  }),
  tool({
    name: "system.theme.list",
    description: "Lista as paletas pré-instaladas",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object", properties: { palettes: { type: "array" } } },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "catálogo de paletas lido do código",
    examples: ["quais temas tem?", "quais paletas existem?"],
  }),
  tool({
    name: "system.theme.set",
    description: "Troca a paleta de cores do sistema",
    inputSchema: {
      type: "object",
      properties: { palette: { type: "string", description: "nome ou id da paleta" } },
      required: ["palette"],
      additionalProperties: false,
    },
    outputSchema: { type: "object", properties: { palette: { type: "string" }, label: { type: "string" } } },
    risk: "escrita-interna",
    state: "existe",
    executor: "interno",
    evidence: "preferência appearance.palette salva no banco",
    examples: ["troca o tema para oceano noturno", "usa a paleta papel quente"],
  }),
  tool({
    name: "system.theme.preview",
    description: "Prévia ao vivo de paleta",
    inputSchema: { type: "object", properties: { palette: { type: "string" } }, required: ["palette"] },
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "prévia renderizada na tela",
    examples: ["mostra como fica o vinho eclipse"],
  }),
  tool({
    name: "system.profile.get",
    description: "Perfil do usuário (nome, email, foto)",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object", properties: { name: { type: ["string", "null"] }, email: { type: "string" }, hasPhoto: { type: "boolean" } } },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "registro do usuário lido do banco",
    examples: ["qual é meu perfil?", "meu nome e email cadastrados?"],
  }),
  tool({
    name: "system.profile.photo.set",
    description: "Troca a foto de perfil do usuário",
    inputSchema: { type: "object", properties: { image: { type: "string" } }, required: ["image"] },
    outputSchema: { type: "object" },
    risk: "escrita-interna",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "foto salva e avatar_url atualizado",
    examples: ["troca minha foto de perfil"],
  }),
  tool({
    name: "system.profile.name.set",
    description: "Troca o nome exibido do usuário",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    outputSchema: { type: "object" },
    risk: "escrita-interna",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "nome salvo no registro do usuário",
    examples: ["muda meu nome para Jadiel Alves"],
  }),
  tool({
    name: "system.settings.get",
    description: "Lê configurações do usuário",
    inputSchema: { type: "object", properties: { section: { type: "string" } } },
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "preferências lidas do banco",
    examples: ["como estão minhas configurações?"],
  }),
  tool({
    name: "system.settings.set",
    description: "Altera uma configuração",
    inputSchema: { type: "object", properties: { key: { type: "string" }, value: {} }, required: ["key", "value"] },
    outputSchema: { type: "object" },
    risk: "escrita-interna",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "preferência salva no banco",
    examples: ["desliga as sugestões do chat"],
  }),
  tool({
    name: "system.autonomy.get",
    description: "Nível de autonomia atual",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "autonomyMode lido das preferências",
    examples: ["qual meu nível de autonomia?"],
  }),
  tool({
    name: "system.autonomy.set",
    description: "Altera autonomia (confirmação forte)",
    inputSchema: { type: "object", properties: { level: { type: "string" } }, required: ["level"] },
    outputSchema: { type: "object" },
    risk: "so-usuario",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "autonomyMode salvo após confirmação do usuário",
    examples: ["coloca autonomia total"],
  }),
  tool({
    name: "system.effort.get",
    description: "Esforço de raciocínio atual",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "nível lido das preferências (Fatia 4 de inteligência, branch feat/inteligencia-f4-esforco)",
    examples: ["qual esforço está selecionado?"],
  }),
  tool({
    name: "system.effort.set",
    description: "Define esforço Baixo/Médio/Alto/Extra/Máx",
    inputSchema: { type: "object", properties: { level: { type: "string" } }, required: ["level"] },
    outputSchema: { type: "object" },
    risk: "escrita-interna",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "nível salvo nas preferências (Fatia 4 de inteligência, branch feat/inteligencia-f4-esforco)",
    examples: ["coloca esforço alto"],
  }),
  tool({
    name: "system.model.list",
    description: "Modelos disponíveis e custo",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "catálogo de modelos lido do código",
    examples: ["quais modelos tem?"],
  }),
  tool({
    name: "system.model.set",
    description: "Troca o modelo da conversa/bot",
    inputSchema: { type: "object", properties: { model: { type: "string" } }, required: ["model"] },
    outputSchema: { type: "object" },
    risk: "escrita-interna",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "preferredModel salvo no banco",
    examples: ["usa o modelo mais forte"],
  }),
  tool({
    name: "system.voice.list",
    description: "Vozes/packs disponíveis",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "catálogo de vozes lido do código",
    examples: ["quais vozes tem?"],
  }),
  tool({
    name: "system.voice.set",
    description: "Troca voz/velocidade/volume",
    inputSchema: { type: "object", properties: { voice: { type: "string" } }, required: ["voice"] },
    outputSchema: { type: "object" },
    risk: "escrita-interna",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "preferência de voz salva",
    examples: ["troca sua voz para a Faber"],
  }),
  tool({
    name: "system.capabilities.manifest",
    description: "Manifesto vivo de capacidades gerado do código",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object", properties: { version: { type: "string" }, entries: { type: "number" } } },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "manifesto gerado das fontes do código neste deploy",
    examples: ["o que você consegue fazer?", "quais ferramentas você tem?"],
  }),
  tool({
    name: "system.capabilities.changelog",
    description: "Novidades desde a última versão vista",
    inputSchema: { type: "object", properties: { version: { type: "string" } } },
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "diff do manifesto calculado em runtime (parcial na Fatia 1 de inteligência)",
    examples: ["o que mudou no sistema?"],
  }),
  tool({
    name: "system.tools.search",
    description: "Descobre ferramenta por intenção",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "schemas retornados do registro (Fatia 2 do estudo)",
    examples: ["tem ferramenta para clima?"],
  }),
  tool({
    name: "system.tools.describe",
    description: "Schema/risco/custo de uma ferramenta",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "entrada lida do registro (Fatia 2 do estudo)",
    examples: ["como funciona a system.avatar.set?"],
  }),
  tool({
    name: "system.health.check",
    description: "Saúde de serviços/conectores",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "status real de cada serviço",
    examples: ["está tudo funcionando?"],
  }),
  tool({
    name: "system.notifications.list",
    description: "Notificações pendentes",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "notificações lidas do banco",
    examples: ["tem notificação para mim?"],
  }),
  tool({
    name: "system.notifications.dismiss",
    description: "Dispensa notificação",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    outputSchema: { type: "object" },
    risk: "escrita-interna",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "notificação marcada como dispensada",
    examples: ["dispensa essa notificação"],
  }),
  tool({
    name: "system.approvals.list",
    description: "Aprovações pendentes",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "gates pendentes lidos do banco",
    examples: ["tem algo esperando minha aprovação?"],
  }),
  tool({
    name: "system.approvals.decide",
    description: "Aprovar/recusar (só usuário)",
    inputSchema: { type: "object", properties: { id: { type: "string" }, decision: { type: "string" } }, required: ["id", "decision"] },
    outputSchema: { type: "object" },
    risk: "so-usuario",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "decisão registrada pelo usuário no card",
    examples: ["aprova isso para mim"],
  }),
  tool({
    name: "system.bots.list",
    description: "Lista bots e estado",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "bots lidos do banco",
    examples: ["quais bots eu tenho?"],
  }),
  tool({
    name: "system.bots.create",
    description: "Cria bot com espaço/chat/memória pelo chat, com card de aprovação (cofre por bot na próxima fatia)",
    inputSchema: { type: "object", properties: { name: { type: "string" }, purpose: { type: "string" } }, required: ["name"] },
    outputSchema: { type: "object" },
    risk: "write-gate",
    state: "existe",
    executor: "interno",
    evidence: "card de aprovação aberto no chat e, após o sim do usuário, bot criado no banco com anúncio na conversa",
    examples: ["crie um bot chamado Atlas para cuidar da loja", "cria um bot de vendas"],
  }),
  tool({
    name: "system.bots.configure",
    description: "Edita bot/skills/arquivos",
    inputSchema: { type: "object", properties: { bot: { type: "string" }, config: { type: "object" } }, required: ["bot", "config"] },
    outputSchema: { type: "object" },
    risk: "write-gate",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "configuração do bot salva",
    examples: ["liga a skill de roteiros no Bot Loja"],
  }),
  tool({
    name: "system.bots.pause_resume",
    description: "Pausa/retoma bot",
    inputSchema: { type: "object", properties: { bot: { type: "string" }, action: { type: "string" } }, required: ["bot", "action"] },
    outputSchema: { type: "object" },
    risk: "write-gate",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "estado do bot atualizado",
    examples: ["pausa o Bot Loja"],
  }),
  tool({
    name: "system.missions.list",
    description: "Missões e Definition of Done",
    inputSchema: NO_INPUT,
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "missões lidas do banco",
    examples: ["quais missões estão abertas?"],
  }),
  tool({
    name: "system.missions.create",
    description: "Cria missão com DoD",
    inputSchema: { type: "object", properties: { objective: { type: "string" } }, required: ["objective"] },
    outputSchema: { type: "object" },
    risk: "write-gate",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "missão criada no banco",
    examples: ["cria uma missão para lançar o ebook"],
  }),
  tool({
    name: "system.missions.update",
    description: "Atualiza estado/evidência de missão",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    outputSchema: { type: "object" },
    risk: "write-gate",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "missão atualizada no banco",
    examples: ["marca a missão como concluída"],
  }),
  tool({
    name: "system.navigate",
    description: "Abre uma tela/aba do sistema",
    inputSchema: {
      type: "object",
      properties: { route: { type: "string", description: "rota ou nome da tela" } },
      required: ["route"],
      additionalProperties: false,
    },
    outputSchema: { type: "object", properties: { route: { type: "string" }, label: { type: "string" } } },
    risk: "leitura",
    state: "existe",
    executor: "interno",
    evidence: "rota real do navModel devolvida ao cliente para navegar",
    examples: ["abre o cockpit", "me leva para os conectores", "abre o Bot Loja"],
  }),
  tool({
    name: "system.ui.highlight",
    description: "Destaca elemento e explica",
    inputSchema: { type: "object", properties: { selector: { type: "string" } }, required: ["selector"] },
    outputSchema: { type: "object" },
    risk: "leitura",
    state: "precisa-funcionalidade",
    executor: "nenhum",
    evidence: "elemento destacado na tela",
    examples: ["onde fica o botão de aprovar?"],
  }),
];
