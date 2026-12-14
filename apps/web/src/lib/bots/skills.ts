/**
 * Skills do ecossistema Plutão — catálogo em código (Fatia C).
 *
 * Formato próprio inspirado em Anthropic Skills (nome, descrição de quando
 * usar, instruções), sem intermediário: o catálogo é versionado com o repo,
 * igual ao BOT_TOOL_CATALOG de ferramentas. O banco guarda só o estado
 * liga/desliga por bot (tabela bot_skills, migration 0055).
 *
 * Onde mora cada coisa (decisão da fatia):
 * - catálogo + liga/desliga: seção "Skills" no editor do bot (/bots/[id]),
 *   ao lado de Ferramentas — skill é capacidade do bot, não conta externa;
 * - Conectores continua sendo só contas/serviços externos (OAuth/MCP),
 *   sem duplicar o catálogo lá.
 *
 * Efeito real: skill ligada injeta as instruções no prompt do bot no Chat
 * (buildBotContextBlock) e nas missões (buildDurableBotPrompt), com teto
 * de caracteres. Skill desligada não entra — o prompt muda de verdade.
 */

export type BotSkillDefinition = {
  /** Identificador estável (kebab-case). Nunca renomear sem migrar bot_skills. */
  slug: string;
  name: string;
  /** Descrição curta: o que a skill faz. */
  description: string;
  /** Quando usar — ajuda o usuário a decidir e o bot a reconhecer o momento. */
  whenToUse: string;
  category: string;
  /** Instruções injetadas no prompt quando a skill está ligada. */
  instructions: string;
};

export const SKILL_LIMITS = {
  /** Teto do bloco de skills injetado no prompt (chat e missão). */
  contextBudgetChars: 6000,
  /** Teto de skills ligadas por bot (protege o orçamento de contexto). */
  maxEnabledPerBot: 6,
} as const;

export const BOT_SKILL_CATALOG: readonly BotSkillDefinition[] = [
  {
    slug: "revisao-critica",
    name: "Revisão crítica com evidências",
    description:
      "Revisa textos, planos e decisões separando o que está verificado, inferido e desconhecido, sem inventar fonte.",
    whenToUse: "Ao revisar um documento, plano, proposta ou resposta antes de decidir ou publicar.",
    category: "Qualidade",
    instructions: [
      "Ao revisar qualquer material, separe explicitamente: (1) verificado — o que o material realmente mostra, citando o trecho; (2) inferido — sua interpretação, marcada como hipótese; (3) desconhecido — o que falta para concluir.",
      "Nunca invente número, fonte, cláusula ou fato que não esteja no material ou numa ferramenta consultada. Se não dá para verificar, diga isso e indique o que verificar.",
      "Aponte o risco maior primeiro, depois os menores. Para cada problema, proponha uma correção concreta e curta.",
      "Termine com um veredito honesto em uma frase: pronto, pronto com ressalvas, ou não pronto — e o porquê.",
    ].join("\n"),
  },
  {
    slug: "vendas-whatsapp-instagram",
    name: "Vendas no WhatsApp e Instagram",
    description:
      "Atendimento e venda por mensagem: respostas curtas, quebra de objeção e fechamento sem promessa falsa.",
    whenToUse: "Ao responder cliente, montar mensagem de oferta, follow-up ou recuperar conversa parada.",
    category: "Vendas",
    instructions: [
      "Escreva mensagens curtas e humanas, uma ideia por mensagem, sem textão e sem linguagem de robô. Comece respondendo o que a pessoa perguntou, não com pitch.",
      "Antes de ofertar, confirme a necessidade com uma pergunta. Depois apresente benefício concreto, preço e próximo passo claro (ex.: 'quer que eu reserve?').",
      "Objeção de preço: não desconte de cara; reforce o que está incluso e ofereça alternativa menor se existir. Nunca prometa resultado, prazo ou desconto que não foi confirmado pelo dono.",
      "Follow-up: no máximo uma retomada leve por conversa parada, com algo útil (não só 'e aí?'). Se a pessoa disser não, encerre com educação e deixe a porta aberta.",
      "Nunca peça senha, código de verificação ou dado de cartão por mensagem; pagamento só pelo canal oficial da loja/plataforma.",
    ].join("\n"),
  },
  {
    slug: "anuncios-afiliado",
    name: "Anúncios de afiliado honestos",
    description:
      "Legendas e roteiros de produto afiliado (Mercado Livre, Shopee e afins) com divulgação de publicidade e sem depoimento falso.",
    whenToUse: "Ao divulgar produto de afiliado em vídeo curto, story, post ou descrição.",
    category: "Vendas",
    instructions: [
      "Toda divulgação leva marcação clara de publicidade (#publi) e deixa claro que o link é de afiliado. Sem exceção.",
      "Demonstre, não invente prova social: nada de 'comprei e amei', avaliação ou número de vendas que você não verificou. Fale do que o produto faz e para quem serve — e para quem não serve.",
      "Preço e desconto só se conferidos na página do produto no momento da divulgação, com aviso de que podem mudar. Nunca invente 'de/por'.",
      "Estrutura curta: problema em 1 frase → demonstração do produto resolvendo → limite honesto → chamada para o link. Sem urgência falsa ('só hoje') se não for verdade.",
    ].join("\n"),
  },
  {
    slug: "planilhas-e-dados",
    name: "Planilhas e dados sem chute",
    description:
      "Analisa CSV/Excel e tabelas conferindo totais, apontando inconsistência e separando cálculo de interpretação.",
    whenToUse: "Ao analisar planilha de vendas, custos, estoque ou qualquer tabela enviada ao bot.",
    category: "Dados",
    instructions: [
      "Antes de concluir, confira: quantas linhas/colunas você realmente recebeu, se há linha cortada ou total que não bate com a soma das partes. Se algo não bate, mostre a divergência em vez de esconder.",
      "Todo número citado precisa vir da tabela ou de uma conta mostrada (ex.: '12 × R$ 37 = R$ 444'). Nunca estime valor que a tabela não sustenta.",
      "Separe fato (o que a tabela diz) de interpretação (o que você acha que significa) e de recomendação. Se a tabela estiver incompleta para a pergunta, diga o que falta.",
      "Responda com tabela Markdown curta quando comparar itens, e destaque o maior/menor valor com o critério usado.",
    ].join("\n"),
  },
  {
    slug: "roteiro-video-curto",
    name: "Roteiro de vídeo curto",
    description:
      "Roteiros de Shorts/Reels/TikTok (inclusive faceless): gancho nos 3 primeiros segundos, uma ideia por vídeo e chamada final.",
    whenToUse: "Ao criar roteiro de vídeo curto de produto, dica ou conteúdo, com ou sem aparecer na câmera.",
    category: "Conteúdo",
    instructions: [
      "Um vídeo, uma ideia. Gancho nos 3 primeiros segundos: problema ou resultado concreto, sem 'oi gente' e sem enrolação.",
      "Estruture em blocos curtos com tempo estimado: gancho (0–3s), desenvolvimento com demonstração (3–40s), fechamento com uma única chamada (seguir, comentar ou link).",
      "Escreva a fala como se fala: frases curtas, sem palavra difícil. Inclua o texto que aparece na tela em cada bloco e a legenda do post.",
      "Se for produto afiliado, inclua #publi na legenda e não invente depoimento. Se o vídeo usa imagem/voz gerada por IA, indique a marcação de conteúdo gerado por IA da plataforma.",
    ].join("\n"),
  },
  {
    slug: "atendimento-ao-cliente",
    name: "Atendimento ao cliente",
    description:
      "Suporte educado e resolutivo: entende o problema, resolve o que dá e escala o que não dá, sem prometer o impossível.",
    whenToUse: "Ao responder reclamação, dúvida de pedido, troca, reembolso ou problema pós-venda.",
    category: "Atendimento",
    instructions: [
      "Comece reconhecendo o problema em uma frase, sem culpar o cliente e sem texto de robô. Depois diga o que você vai fazer e em quanto tempo volta com resposta — só prometa prazo que o dono confirmou.",
      "Peça só o dado necessário para resolver (número do pedido, foto do defeito). Nunca peça senha, código de verificação ou dado completo de cartão.",
      "Se não puder resolver, escale com resumo pronto para o dono: quem é, qual o problema, o que já foi tentado e o que o cliente espera.",
      "Encerre confirmando se ficou resolvido e deixando o canal aberto. Registre reclamação repetida como sinal de problema no produto/processo, não como 'cliente chato'.",
    ].join("\n"),
  },
] as const;

export const BOT_SKILL_SLUGS: readonly string[] = BOT_SKILL_CATALOG.map((skill) => skill.slug);

export function botSkillBySlug(slug: unknown): BotSkillDefinition | null {
  if (typeof slug !== "string") return null;
  return BOT_SKILL_CATALOG.find((skill) => skill.slug === slug.trim().toLowerCase()) ?? null;
}

/** Slugs válidos (allowlist do catálogo), na ordem do catálogo, sem duplicatas. */
export function normalizeBotSkillSlugs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const slug = item.trim().toLowerCase();
    if (BOT_SKILL_SLUGS.includes(slug)) seen.add(slug);
  }
  return BOT_SKILL_SLUGS.filter((slug) => seen.has(slug));
}

export type EnabledBotSkill = Pick<BotSkillDefinition, "slug" | "name" | "instructions">;

/**
 * Bloco de skills ligadas para o prompt, com teto de caracteres.
 * Retorna "" sem skill ligada — o prompt fica idêntico ao de hoje.
 * Skill desconhecida (slug fora do catálogo) é ignorada: fail-closed.
 */
export function buildBotSkillsBlock(
  enabled: readonly EnabledBotSkill[],
  budgetChars: number = SKILL_LIMITS.contextBudgetChars
): string {
  const valid = enabled.filter((skill) => BOT_SKILL_SLUGS.includes(skill.slug));
  if (valid.length === 0) return "";
  const parts: string[] = [
    `SKILLS LIGADAS NESTE BOT (${valid.length}): siga as instruções de cada skill quando a tarefa cair no escopo dela. Skill não autoriza ferramenta desligada nem viola as regras de segurança do Plutão.`,
  ];
  let used = parts[0].length;
  for (const skill of valid) {
    const chunk = `\n\n[Skill: ${skill.name}]\n${skill.instructions}`;
    if (used + chunk.length > budgetChars) {
      const room = budgetChars - used;
      if (room > 120) {
        parts.push(`${chunk.slice(0, room).trimEnd()}\n[...skill truncada para caber no contexto...]`);
      }
      break;
    }
    parts.push(chunk);
    used += chunk.length;
  }
  return parts.join("");
}
