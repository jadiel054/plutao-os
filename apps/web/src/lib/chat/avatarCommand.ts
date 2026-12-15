/**
 * Troca de avatar pedindo no chat: "troca seu avatar para Vega",
 * "muda o avatar pra raposa", "usa o avatar do robô anjo".
 *
 * Puro e determinístico: só reconhece pedido explícito de troca com um
 * avatar do catálogo (nome ou descrição). Sem match → `null` e a mensagem
 * segue para o agente normalmente (nada é interceptado por engano).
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
  /\b(troca|trocar|muda|mudar|altera|alterar|usa|usar|coloca|colocar|poe|por|define|definir|quero)\b[^.?!]{0,40}\bavatar\b|\bavatar\b[^.?!]{0,20}\b(para|pra|pro)\b/;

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
