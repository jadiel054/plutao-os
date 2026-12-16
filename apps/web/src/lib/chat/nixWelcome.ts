/**
 * Tela inicial do Chat — saudação e ações rápidas da Nix.
 *
 * Regras de integridade: nada é inventado. As ações rápidas derivam SOMENTE
 * do contexto real carregado na página (missões, conversas, projetos).
 * Sem contexto, oferecemos apenas ações funcionais genéricas que o agente
 * resolve com dados do servidor.
 */

export type GreetingPeriod = "madrugada" | "manha" | "tarde" | "noite";

export function greetingPeriod(hour: number): GreetingPeriod {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h < 5) return "madrugada";
  if (h < 12) return "manha";
  if (h < 18) return "tarde";
  return "noite";
}

export function greetingFor(hour: number, agentName: string): string {
  switch (greetingPeriod(hour)) {
    case "madrugada":
      return "Boa madrugada! Eu sou " + agentName + ".";
    case "manha":
      return "Bom dia! Eu sou " + agentName + ".";
    case "tarde":
      return "Boa tarde! Eu sou " + agentName + ".";
    default:
      return "Boa noite! Eu sou " + agentName + ".";
  }
}

export type QuickActionKind = "mission" | "conversation" | "project" | "tasks" | "overview" | "files" | "data" | "what";

export type QuickAction = {
  id: string;
  kind: QuickActionKind;
  label: string;
  description: string;
  prompt: string;
  missionId?: string;
  conversationId?: string;
  projectId?: string;
};

export type WelcomeMission = { id: string; objective: string; status?: string };
export type WelcomeConversation = { id: string; title: string; updatedAt?: string };
export type WelcomeProject = { id: string; name: string };

export type WelcomeContext = {
  missions: WelcomeMission[];
  conversations: WelcomeConversation[];
  projects: WelcomeProject[];
};

function truncate(value: string, max: number): string {
  const v = value.trim();
  return v.length > max ? v.slice(0, max - 1).trimEnd() + "…" : v;
}

function latestConversation(convs: WelcomeConversation[]): WelcomeConversation | null {
  if (convs.length === 0) return null;
  return [...convs].sort((a, b) => {
    const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    return tb - ta;
  })[0];
}

/**
 * Linha de continuidade: usa apenas o que o sistema realmente tem.
 * Retorna null quando não há contexto real para oferecer.
 */
export type ContinuityTarget = {
  line: string;
  conversationId?: string;
  missionId?: string;
};

/** Conversa interna do computador do bot não é "onde paramos" do usuário. */
function isSystemComputerConversation(title: string): boolean {
  return /^computador de\b/i.test(title.trim());
}

export function continuityTarget(ctx: WelcomeContext): ContinuityTarget | null {
  const conv = latestConversation(
    ctx.conversations.filter((c) => c.title && !isSystemComputerConversation(c.title))
  );
  if (conv?.title) {
    return {
      line: "Podemos retomar por onde paramos em “" + truncate(conv.title, 48) + "”.",
      conversationId: conv.id,
    };
  }
  const mission = ctx.missions[0];
  if (mission?.objective) {
    return {
      line: "A missão “" + truncate(mission.objective, 48) + "” segue aberta. Quer retomar?",
      missionId: mission.id,
    };
  }
  return null;
}

export function continuityLine(ctx: WelcomeContext): string | null {
  return continuityTarget(ctx)?.line ?? null;
}

export function buildQuickActions(ctx: WelcomeContext, max = 4): QuickAction[] {
  // Cards da referência aprovada pelo Jadiel — sempre os mesmos quatro, todos
  // funcionais (prompt real para o agente resolver com dados do servidor).
  // O contexto real entra na linha de continuidade, não em card duplicado.
  void ctx;
  const actions: QuickAction[] = [
    {
      id: "files",
      kind: "files",
      label: "Explorar arquivos",
      description: "Ver o que já existe e onde está.",
      prompt:
        "Explore meus arquivos e projetos no Plutão: liste o que existe, onde está e o que parece mais importante agora. Se não houver arquivos, diga isso claramente.",
    },
    {
      id: "tasks",
      kind: "tasks",
      label: "Ver tarefas",
      description: "Pendências, missões e bloqueios.",
      prompt:
        "Liste minhas tarefas e missões pendentes, o que está bloqueado e qual é o próximo passo mais importante.",
    },
    {
      id: "data",
      kind: "data",
      label: "Analisar dados",
      description: "Olhar números e tirar conclusão.",
      prompt:
        "Quero analisar dados. Pergunte quais dados eu quero olhar (ou use os que já estão no Plutão) e me mostre o que eles dizem, sem inventar número.",
    },
    {
      id: "what",
      kind: "what",
      label: "O que podemos fazer?",
      description: "Ideias a partir do que você já tem.",
      prompt:
        "Com base no que você sabe de mim, dos meus projetos e missões, o que podemos fazer agora? Sugira caminhos concretos e por onde começar.",
    },
  ];
  return actions.slice(0, max);
}
