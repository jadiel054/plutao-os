/**
 * Executores das ferramentas internas do sistema (Fatia 1 do estudo de
 * ferramentas, 2026-12-15) — categoria 1 do registro declarativo em
 * `packages/domain/src/tools/`.
 *
 * Antes desta fatia, "troque para o serafim" (sem a palavra "avatar")
 * caía no modelo, que consultava o manifesto e declarava não ter
 * ferramenta — honesto, mas inútil. Agora o pedido é reconhecido de
 * forma determinística, a ferramenta real executa no servidor
 * (preferência salva no banco = evidência) e a confirmação só sai
 * depois da execução, sob a trava anti-simulação (#289).
 *
 * Ferramenta registrada sem executor (ex.: esforço, Fatia 4 de
 * inteligência) responde declarando o estado real do registro e a
 * alternativa manual — nunca simula.
 */
import { getAgentTool } from "@plutao/domain";
import {
  buildAvatarOptionsReply,
  detectAvatarRequestWithoutChoice,
  parseAvatarCommand,
} from "@/lib/chat/avatarCommand";
import { SEARCHABLE_PAGES } from "@/lib/navigation/navModel";
import { PALETTES, type PaletteId } from "@/lib/preferences/palettes";
import {
  DEFAULT_PERSONA_AVATAR,
  PERSONA_AVATARS,
  PERSONA_AVATAR_IDS,
  resolvePersonaAvatarId,
  type PersonaAvatarId,
  type PreferencePatch,
} from "@/lib/preferences/personalization";

export type InternalToolUiEffect =
  | { type: "avatar"; avatar: PersonaAvatarId }
  | { type: "palette"; palette: PaletteId }
  | { type: "navigate"; route: string };

export type InternalToolResult = {
  /** Nome canônico da ferramenta executada (ou declarada indisponível). */
  tool: string;
  /** Resposta pronta, construída a partir da evidência. */
  reply: string;
  /** Rótulo de evidência para a trava anti-simulação/trace. */
  evidence: string;
  uiEffect?: InternalToolUiEffect;
};

export type InternalToolDeps = {
  /** Preferências atuais do usuário (JSON do banco). */
  preferences: Record<string, unknown>;
  /** Persiste patch de preferências; erro vira resposta honesta. */
  patchPreferences: (
    patch: PreferencePatch
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  profile: { name: string | null; email: string; hasPhoto: boolean };
  agentName: string;
  /** Resumo do manifesto para system.capabilities.manifest. */
  manifestSummary: string;
};

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function currentAvatar(prefs: Record<string, unknown>): PersonaAvatarId {
  const personas = Array.isArray(prefs.personas) ? prefs.personas : [];
  const activeId = typeof prefs.activePersonaId === "string" ? prefs.activePersonaId : null;
  const active = personas.find(
    (p): p is Record<string, unknown> =>
      typeof p === "object" && p !== null && (p as Record<string, unknown>).id === activeId
  );
  return (
    resolvePersonaAvatarId(active?.avatar) ??
    resolvePersonaAvatarId(prefs.agentAvatar) ??
    DEFAULT_PERSONA_AVATAR
  );
}

/**
 * "troque para o serafim" / "muda pra raposa" / "quero o robô anjo":
 * verbo de troca + nome/descrição de avatar, mesmo sem a palavra
 * "avatar". Só mensagens curtas e com alvo inequívoco do catálogo.
 */
const SWITCH_VERB_RE =
  /\b(troca|trocar|troque|muda|mudar|mude|altera|alterar|altere|usa|usar|use|coloca|colocar|coloque|poe|ponha|define|definir|defina|quero|queria|escolhe|escolher|escolha)\b/;

export function parseAvatarSwitchWithoutWord(message: string): PersonaAvatarId | null {
  if (typeof message !== "string" || !message.trim() || message.length > 120) return null;
  const text = normalize(message);
  if (!SWITCH_VERB_RE.test(text)) return null;
  // Nome exato primeiro (mais específico vence: "orbe ambar" antes de "orbe").
  const byLabel = [...PERSONA_AVATAR_IDS].sort(
    (a, b) => PERSONA_AVATARS[b].label.length - PERSONA_AVATARS[a].label.length
  );
  for (const id of byLabel) {
    const label = normalize(PERSONA_AVATARS[id].label);
    if (new RegExp(`\\b${label}\\b`).test(text)) return id;
  }
  for (const id of PERSONA_AVATAR_IDS) {
    const words = normalize(PERSONA_AVATARS[id].description)
      .split(" ")
      .filter((w) => w.length > 2 && !["com", "de", "do", "da"].includes(w));
    const hits = words.filter((w) => new RegExp(`\\b${w}\\b`).test(text)).length;
    if (hits >= 2) return id;
  }
  return null;
}

function parsePaletteCommand(message: string): PaletteId | null {
  if (message.length > 160) return null;
  const text = normalize(message);
  if (!/\b(tema|paleta|cor|cores)\b/.test(text) && !SWITCH_VERB_RE.test(text)) return null;
  const byLabel = [...PALETTES].sort((a, b) => b.label.length - a.label.length);
  for (const palette of byLabel) {
    if (new RegExp(`\\b${normalize(palette.label)}\\b`).test(text)) return palette.id;
    if (text.includes(palette.id)) return palette.id;
  }
  return null;
}

function parseNavigateCommand(message: string): { route: string; label: string } | null {
  if (message.length > 160) return null;
  const text = normalize(message);
  if (!/\b(abre|abrir|abra|leva|levar|vai|ir|mostra|mostrar|entra|entrar)\b/.test(text)) {
    return null;
  }
  const pages = [...SEARCHABLE_PAGES].sort((a, b) => b.label.length - a.label.length);
  for (const page of pages) {
    if (page.href === "/chat") continue;
    const label = normalize(page.label);
    if (label.length >= 4 && new RegExp(`\\b${label}\\b`).test(text)) {
      return { route: page.href, label: page.label };
    }
  }
  return null;
}

/** Declaração honesta de ferramenta registrada mas ainda não ligada. */
function unavailableReply(toolName: string, manualAlternative: string): InternalToolResult {
  const tool = getAgentTool(toolName);
  return {
    tool: toolName,
    reply:
      `Essa eu ainda não consigo executar pelo chat: a ferramenta \`${toolName}\` ` +
      `está registrada no meu catálogo, mas o estado dela hoje é "${tool?.state ?? "precisa-funcionalidade"}" — ` +
      `não vou fingir que fiz. ${manualAlternative}`,
    evidence: `registro ${toolName} estado=${tool?.state ?? "desconhecido"} (sem executor)`,
  };
}

/**
 * Tenta executar uma ferramenta interna para esta mensagem.
 * `null` = nenhuma intenção interna reconhecida; segue o fluxo normal
 * (modelo + manifesto + trava anti-simulação).
 */
export async function runInternalToolTurn(
  message: string,
  deps: InternalToolDeps
): Promise<InternalToolResult | null> {
  const text = normalize(message ?? "");
  if (!text || text.length > 300) return null;

  // system.avatar.set — com ou sem a palavra "avatar".
  const avatarTarget = parseAvatarCommand(message) ?? parseAvatarSwitchWithoutWord(message);
  if (avatarTarget) {
    const preset = PERSONA_AVATARS[avatarTarget];
    const patch: PreferencePatch = { agentAvatar: avatarTarget };
    const personas = Array.isArray(deps.preferences.personas)
      ? (deps.preferences.personas as Array<Record<string, unknown>>)
      : [];
    const activeId =
      typeof deps.preferences.activePersonaId === "string"
        ? deps.preferences.activePersonaId
        : null;
    if (activeId && personas.some((p) => p.id === activeId)) {
      // Persona ativa prevalece na identidade: troca o avatar dela também.
      patch.personas = personas.map((p) =>
        p.id === activeId ? { ...p, avatar: avatarTarget } : p
      ) as PreferencePatch["personas"];
    }
    const saved = await deps.patchPreferences(patch);
    if (!saved.ok) {
      return {
        tool: "system.avatar.set",
        reply: `Tentei trocar meu avatar para **${preset.label}**, mas não consegui salvar: ${saved.error}. Nada foi alterado.`,
        evidence: `system.avatar.set falhou ao salvar (${saved.error})`,
      };
    }
    return {
      tool: "system.avatar.set",
      reply: `Pronto! Agora meu avatar é **${preset.label}** — ${preset.description}. Ele fica assim no chat e no Live até você trocar de novo.`,
      evidence: `system.avatar.set executada: agentAvatar=${avatarTarget} salvo nas preferências`,
      uiEffect: { type: "avatar", avatar: avatarTarget },
    };
  }

  // system.avatar.list — pedido sem escolha ou "quais avatares tem?".
  if (detectAvatarRequestWithoutChoice(message)) {
    return {
      tool: "system.avatar.list",
      reply: buildAvatarOptionsReply(PERSONA_AVATARS[currentAvatar(deps.preferences)].label),
      evidence: `system.avatar.list executada: catálogo de ${PERSONA_AVATAR_IDS.length} avatares lido do código`,
    };
  }

  // system.avatar.get
  if (/\b(qual|que)\b[^.?!]{0,30}\b(seu|teu)\b[^.?!]{0,20}\bavatar\b/.test(text)) {
    const current = currentAvatar(deps.preferences);
    const preset = PERSONA_AVATARS[current];
    return {
      tool: "system.avatar.get",
      reply: `Meu avatar atual é **${preset.label}** — ${preset.description}. Para trocar, é só pedir: "troque para o serafim", por exemplo.`,
      evidence: `system.avatar.get executada: avatar ativo=${current}`,
    };
  }

  // system.theme.set / list
  const paletteTarget = parsePaletteCommand(message);
  if (paletteTarget && /\b(tema|paleta)\b/.test(text)) {
    const palette = PALETTES.find((p) => p.id === paletteTarget)!;
    const saved = await deps.patchPreferences({ appearance: { palette: paletteTarget } });
    if (!saved.ok) {
      return {
        tool: "system.theme.set",
        reply: `Tentei trocar a paleta para **${palette.label}**, mas não consegui salvar: ${saved.error}. Nada foi alterado.`,
        evidence: `system.theme.set falhou ao salvar (${saved.error})`,
      };
    }
    return {
      tool: "system.theme.set",
      reply: `Pronto! Paleta **${palette.label}** aplicada — ${palette.description}.`,
      evidence: `system.theme.set executada: appearance.palette=${paletteTarget} salvo nas preferências`,
      uiEffect: { type: "palette", palette: paletteTarget },
    };
  }
  if (/\b(quais|que)\b[^.?!]{0,30}\b(temas|paletas|cores)\b/.test(text)) {
    const list = PALETTES.map((p) => `- **${p.label}** — ${p.description}`).join("\n");
    return {
      tool: "system.theme.list",
      reply: `São ${PALETTES.length} paletas pré-instaladas:\n${list}\n\nPara aplicar, peça "troca o tema para oceano noturno", por exemplo.`,
      evidence: `system.theme.list executada: ${PALETTES.length} paletas lidas do código`,
    };
  }

  // system.profile.get
  if (
    /\b(meu perfil|meus dados|nome e email|email cadastrado|qual meu nome|qual e meu email)\b/.test(
      text
    )
  ) {
    const { name, email, hasPhoto } = deps.profile;
    return {
      tool: "system.profile.get",
      reply:
        `Seu perfil cadastrado: **${name?.trim() || "(sem nome exibido)"}** · ${email} · ` +
        `${hasPhoto ? "com foto de perfil" : "sem foto de perfil (letra inicial como fallback)"}. ` +
        "Para editar, use Configurações → Perfil.",
      evidence: "system.profile.get executada: registro do usuário lido do banco",
    };
  }

  // system.effort.get/set — registrada, executor é a Fatia 4 de
  // inteligência (branch feat/inteligencia-f4-esforco). Declara honesto.
  if (/\b(esforco|raciocinio)\b/.test(text) && /\b(baixo|medio|alto|extra|max|nivel|coloca|troca|muda|define|qual)\b/.test(text)) {
    return unavailableReply(
      SWITCH_VERB_RE.test(text) ? "system.effort.set" : "system.effort.get",
      "O seletor de esforço (Baixo/Médio/Alto/Extra/Máx) está preparado e entra na próxima fatia; por enquanto o nível é o padrão do sistema."
    );
  }

  // system.capabilities.manifest
  if (
    /\b(o que voce (consegue|pode|sabe) fazer|quais ferramentas|suas ferramentas|o que voce faz)\b/.test(
      text
    )
  ) {
    return {
      tool: "system.capabilities.manifest",
      reply: deps.manifestSummary,
      evidence: "system.capabilities.manifest executada: manifesto gerado do código",
    };
  }

  // system.navigate
  const nav = parseNavigateCommand(message);
  if (nav) {
    return {
      tool: "system.navigate",
      reply: `Abrindo **${nav.label}** (${nav.route}) para você.`,
      evidence: `system.navigate executada: rota ${nav.route} do navModel devolvida ao cliente`,
      uiEffect: { type: "navigate", route: nav.route },
    };
  }

  return null;
}
