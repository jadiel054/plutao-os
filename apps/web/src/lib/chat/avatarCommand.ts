/**
 * Troca de avatar pedindo no chat: "troca seu avatar para Vega",
 * "muda o avatar pra raposa", "usa o avatar do robô anjo".
 *
 * Puro e determinístico: só reconhece pedido explícito de troca com um
 * avatar do catálogo (nome ou descrição).
 *
 * Correção 2026-12-15: "Troquei meu avatar" (sem nome) caía no modelo,
 * que SIMULAVA ("Entendido, avatar atualizado") sem trocar nada. Pedido
 * de troca sem escolha identificável agora é detectado à parte
 * (`detectAvatarRequestWithoutChoice`) e respondido com o catálogo real
 * + pergunta — nunca com confirmação fingida.
 */
import {
  PERSONA_AVATARS,
  PERSONA_AVATAR_IDS,
  type PersonaAvatarId,
} from "@/lib/preferences/personalization";

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Verbos de troca + a palavra "avatar" — os dois são obrigatórios. */
const COMMAND_RE =
  /\b(troca|trocar|troque|muda|mudar|mude|altera|alterar|altere|usa|usar|use|coloca|colocar|coloque|poe|ponha|por|define|definir|defina|escolhe|escolher|escolha|quero)\b[^.?!]{0,40}\bavatar\b|\bavatar\b[^.?!]{0,20}\b(para|pra|pro)\b/;

export function parseAvatarCommand(message: string): PersonaAvatarId | null {
  if (typeof message !== "string" || !message.trim() || message.length > 200) return null;
  const text = normalize(message);
  if (!COMMAND_RE.test(text)) return null;

  // Nome exato primeiro (mais específico vence: "orbe ambar" antes de "orbe").
  const byLabel = [...PERSONA_AVATAR_IDS].sort(
    (a, b) => PERSONA_AVATARS[b].label.length - PERSONA_AVATARS[a].label.length
  );
  for (const id of byLabel) {
    const label = normalize(PERSONA_AVATARS[id].label);
    if (new RegExp(`\\b${label}\\b`).test(text)) return id;
  }
  // Depois a descrição ("robô anjo", "garota cacheada", "máscara neon").
  for (const id of PERSONA_AVATAR_IDS) {
    const words = normalize(PERSONA_AVATARS[id].description)
      .split(" ")
      .filter((w) => w.length > 2 && !["com", "de", "do", "da"].includes(w));
    const hits = words.filter((w) => new RegExp(`\\b${w}\\b`).test(text)).length;
    if (hits >= 2) return id;
  }
  return null;
}

/**
 * Pedido/pergunta sobre avatar SEM escolha identificável: "troquei meu
 * avatar", "troca seu avatar", "quero outro avatar", "quais avatares
 * você tem?". Só vale quando `parseAvatarCommand` não achou um avatar —
 * com nome/descrição, a troca real acontece e isto nem é consultado.
 */
const AVATAR_REQUEST_RE =
  /\b(troca|trocar|troque|troquei|muda|mudar|mude|mudei|altera|alterar|altere|quero|queria|coloca|colocar|coloque|usa|usar|use|define|definir|defina|escolhe|escolher|escolha)\b[^.?!]{0,40}\bavatar\b|\bavatar\b[^.?!]{0,30}\b(novo|outro|diferente)\b|\bquais?\b[^.?!]{0,30}\bavatares?\b|\bavatares?\b[^.?!]{0,30}\b(disponiveis|tem|existem|opcoes)\b/;

export function detectAvatarRequestWithoutChoice(message: string): boolean {
  if (typeof message !== "string" || !message.trim() || message.length > 300) return false;
  if (parseAvatarCommand(message)) return false;
  return AVATAR_REQUEST_RE.test(normalize(message));
}

/**
 * Resposta determinística com o catálogo real agrupado. Usuário novo não
 * sabe os nomes: apresentar as opções e perguntar é o comportamento
 * certo; confirmar troca sem escolha é simulação proibida.
 */
export function buildAvatarOptionsReply(currentLabel?: string | null): string {
  const categories = new Map<string, string[]>();
  for (const id of PERSONA_AVATAR_IDS) {
    const preset = PERSONA_AVATARS[id];
    const list = categories.get(preset.category) ?? [];
    list.push(`**${preset.label}** (${preset.description})`);
    categories.set(preset.category, list);
  }
  const catalog = [...categories.entries()]
    .map(([category, items]) => `- **${category}:** ${items.join(", ")}`)
    .join("\n");
  const current = currentLabel ? ` Hoje meu avatar é **${currentLabel}**.` : "";
  return [
    `Ainda não troquei nada — para trocar de verdade preciso saber qual você quer.${current}`,
    "",
    `São ${PERSONA_AVATAR_IDS.length} avatares disponíveis:`,
    catalog,
    "",
    "Me diz o nome ou a descrição (ex.: \"troca seu avatar para Vega\" ou \"usa o avatar do robô anjo\"), ou escolha na tela Personalização → Identidade. Aí eu troco na hora e fica valendo no chat e no Live.",
  ].join("\n");
}
