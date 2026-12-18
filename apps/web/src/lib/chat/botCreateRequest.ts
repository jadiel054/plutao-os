/**
 * Pedido de criação de bot no chat (F3 do teste de fogo):
 * "crie um bot chamado Atlas para cuidar da loja".
 *
 * Puro e determinístico, no padrão do comando de avatar: só reconhece
 * pedido explícito de criar bot. Negação ("não crie...") nunca dispara,
 * pergunta de como fazer ("como crio um bot?") não é pedido, e pedido
 * sem nome devolve `missing-name` para a conversa pedir o nome — nunca
 * inventa um nome nem confirma criação que não aconteceu.
 *
 * O parser só extrai nome/propósito crus; sanitização e limites são os
 * de sempre (validateBotCreate, via botCreateBodyFromRequest), para o
 * card mostrar exatamente o bot que nasceria com a aprovação.
 */

export const BOT_CREATE_GATE_PROVIDER = "system";
export const BOT_CREATE_GATE_CAPABILITY = "bots.create";
/** TTL do card: 1h, igual ao plano de criação — dá para ler com calma. */
export const BOT_CREATE_GATE_TTL_MS = 60 * 60 * 1000;

export type BotCreateRequest =
  | { kind: "create"; name: string; purpose: string | null }
  | { kind: "missing-name"; purpose: string | null };

/** Payload persistido no gate: o que o humano vê é o que executa. */
export type BotCreateGatePayload = {
  name: string;
  purpose: string | null;
  conversationId: string | null;
};

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Verbo de criar + "bot", com artigo opcional:
 * "cria um bot", "crie bot", "quero criar um novo bot", "pode criar pra
 * mim um bot". Os guardas de letra evitam "botão" e "criatividade".
 */
const CREATE_BOT_RE =
  /(?<![\p{L}])(?:cria|crie|criar)(?![\p{L}])(?:\s+(?:pra|para)\s+mim)?\s+(?:(?:um|uma|o|a|outro|outra|mais\s+um|mais\s+uma)\s+)?(?:(?:novo|nova)\s+)?bot(?![\p{L}])/iu;

/** Negação explícita antes do verbo, na mesma frase: nunca dispara. */
const NEGATION_RE =
  /\b(nao|nunca|jamais|sem)\b[^.?!]{0,40}\b(cria|crie|criar)\b/;

/** "como crio/criar um bot?" é pergunta de como fazer, não pedido. */
const HOW_TO_RE = /\bcomo\b[^.?!]{0,30}\b(cria|crie|criar|crio|faco|faz)\b/;

const NAME_STOPWORDS = new Set([
  "novo",
  "nova",
  "outro",
  "outra",
  "mais",
  "um",
  "uma",
  "legal",
  "bom",
  "boa",
  "pra",
  "para",
  "de",
  "do",
  "da",
]);

function cleanFragment(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:—–-]+/, "")
    .replace(/[\s.!?…]+$/, "")
    .trim();
}

function cleanPurpose(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const purpose = cleanFragment(raw)
    .replace(/\s+por\s+favor$/i, "")
    .trim();
  return purpose.length >= 2 ? purpose : null;
}

function cleanName(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const name = cleanFragment(raw)
    .replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, "")
    .trim();
  if (name.length < 2) return null;
  if (NAME_STOPWORDS.has(normalize(name))) return null;
  return name;
}

/**
 * Separa "X para Y" / "X pra Y" / "X, que Y": nome antes, propósito
 * depois. Sem separador, tudo é nome (o card mostra e o humano decide).
 */
function splitNameAndPurpose(rest: string): { name: string | null; purpose: string | null } {
  const match = rest.match(/^(.+?)(?:,?\s+(?:para|pra|que)\s+)(.+)$/iu);
  if (match) {
    return { name: cleanName(match[1]), purpose: cleanPurpose(match[2]) };
  }
  return { name: cleanName(rest), purpose: null };
}

export function parseBotCreateRequest(message: string): BotCreateRequest | null {
  if (typeof message !== "string" || !message.trim() || message.length > 600) return null;

  const normalized = normalize(message);
  if (NEGATION_RE.test(normalized)) return null;
  if (HOW_TO_RE.test(normalized)) return null;

  const match = CREATE_BOT_RE.exec(message);
  if (!match) return null;

  // O que vem depois da palavra "bot", até o fim da frase.
  const afterBot = message.slice(match.index + match[0].length);
  const rest = cleanFragment(afterBot.split(/[.!?\n]/)[0] ?? "");
  if (!rest) return { kind: "missing-name", purpose: null };

  // Nome entre aspas: 'bot "Atlas" para cuidar da loja'.
  const quoted = rest.match(/^["'“‘«]([^"'”’»]{2,80})["'”’»]\s*(?:,?\s*(?:para|pra)\s+(.+))?$/iu);
  if (quoted) {
    const name = cleanName(quoted[1]);
    if (name) return { kind: "create", name, purpose: cleanPurpose(quoted[2]) };
    return { kind: "missing-name", purpose: cleanPurpose(quoted[2]) };
  }

  // "chamado X", "chamada X", "de nome X", "com o nome X".
  const called = rest.match(
    /^(?:chamad[oa]|de\s+nome|com\s+(?:o\s+)?nome(?:\s+de)?)\s+(.+)$/iu
  );
  if (called) {
    const { name, purpose } = splitNameAndPurpose(called[1]);
    if (name) return { kind: "create", name, purpose };
    return { kind: "missing-name", purpose };
  }

  // "para Y" / "pra Y" / "que Y" direto: propósito sem nome.
  const purposeOnly = rest.match(/^(?:para|pra|que)\s+(.+)$/iu);
  if (purposeOnly) {
    return { kind: "missing-name", purpose: cleanPurpose(purposeOnly[1]) };
  }

  // "de Y" ("bot de vendas"): propósito sem nome, não um nome inventado.
  const ofPurpose = rest.match(/^de\s+(.+)$/iu);
  if (ofPurpose) {
    // "bot de vendas para a loja": propósito é a frase inteira.
    return { kind: "missing-name", purpose: cleanPurpose(ofPurpose[1]) };
  }

  // Nome direto: "bot Atlas", "bot Atlas para cuidar da loja".
  const { name, purpose } = splitNameAndPurpose(rest);
  if (name) return { kind: "create", name, purpose };
  return { kind: "missing-name", purpose };
}

/**
 * Corpo de criação derivado do pedido: descrição e instruções nascem do
 * propósito declarado. Passa por validateBotCreate em createBotForUser,
 * que sanitiza e aplica os limites existentes.
 */
export function botCreateBodyFromRequest(request: {
  name: string;
  purpose: string | null;
}): Record<string, unknown> {
  const purpose = request.purpose?.trim() ? request.purpose.trim() : null;
  return {
    name: request.name,
    description: purpose,
    instructions: purpose
      ? `Você é ${request.name}, um bot do Plutão. Sua missão, definida na criação: ${purpose}. Trabalhe nesse objetivo, peça aprovação antes de qualquer escrita externa e relate o que fez com evidência — nunca invente resultado.`
      : null,
    welcomeMessage: purpose
      ? `Oi! Sou ${request.name}. Nasci para: ${purpose}. Por onde começamos?`
      : null,
  };
}

/** Resumo do card: linguagem direta, sem termo interno. */
export function botCreateGateSummary(request: {
  name: string;
  purpose: string | null;
}): string {
  const base = `Criar o bot "${request.name}"`;
  return request.purpose ? `${base} para ${request.purpose}`.slice(0, 200) : base;
}

/** Prévia do card: o que nasce com a aprovação — e o que ainda não nasce. */
export function botCreateGatePreview(request: {
  name: string;
  purpose: string | null;
}): string {
  return [
    `Bot: ${request.name}`,
    request.purpose ? `Missão: ${request.purpose}` : "Missão: a definir na conversa com ele",
    "",
    "Ao aprovar, ele nasce com espaço próprio, chat, memória e as ferramentas padrão.",
    "O cofre próprio dele (para guardar logins) chega numa próxima etapa — por enquanto ele não guarda senhas.",
    "Nada é criado antes da sua aprovação, e dá para arquivar o bot depois se não servir.",
  ].join("\n");
}

/** Resposta do chat ao abrir o card: nunca afirma bot criado. */
export function botCreatePendingReply(request: {
  name: string;
  purpose: string | null;
}): string {
  const purpose = request.purpose ? `, com a missão de ${request.purpose}` : "";
  return [
    `Preparei a criação do bot **${request.name}**${purpose} e abri o card de aprovação aqui na conversa.`,
    "",
    "Ainda não existe bot novo nenhum: ele só nasce, com espaço, chat e memória próprios, se você aprovar no card. Se o nome ou a missão não estiverem certos, recuse no card e me peça do jeito certo.",
  ].join("\n");
}

/** Já há card igual aguardando: não duplica, aponta o que existe. */
export function botCreateDuplicateReply(request: { name: string }): string {
  return `Já existe um card aguardando sua aprovação para criar o bot **${request.name}** — não abri outro igual. Aprove ou recuse naquele card; enquanto ele estiver pendente, nenhum bot novo nasce.`;
}

/** Pedido sem nome: pergunta, sem criar e sem inventar nome. */
export function botCreateMissingNameReply(purpose: string | null): string {
  const purposeLine = purpose
    ? ` Entendi a missão (${purpose}), só falta o nome.`
    : "";
  return `Consigo criar esse bot para você — só preciso do nome dele.${purposeLine} Me diz assim: "crie um bot chamado Atlas${purpose ? ` para ${purpose}` : " para cuidar da loja"}". Aí eu abro o card de aprovação e ele só nasce com o seu sim.`;
}

/** Lê o payload persistido do gate de forma defensiva. */
export function parseBotCreateGatePayload(payload: unknown): BotCreateGatePayload | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (name.length < 2) return null;
  return {
    name,
    purpose:
      typeof record.purpose === "string" && record.purpose.trim()
        ? record.purpose.trim()
        : null,
    conversationId:
      typeof record.conversationId === "string" && record.conversationId.trim()
        ? record.conversationId.trim()
        : null,
  };
}
