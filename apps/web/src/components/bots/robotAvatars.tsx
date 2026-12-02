/**
 * Biblioteca visual local de avatares de robôs do Plutão (0037).
 *
 * 14 robôs (7 apresentação feminina, 7 masculina), desenhados em SVG puro —
 * sem dependência externa e sem imagens em base64 no perfil. Cada robô tem
 * silhueta própria (formato de cabeça, visor, antena e orelhas) e cor de visor
 * da própria paleta do Plutão.
 */
import { BOT_AVATAR_LIBRARY, type BotAvatarPresentation } from "@/lib/bots/avatars";

type RobotVariant = {
  /** Formato da cabeça. */
  head: "round" | "square" | "rounded" | "hex";
  /** Estilo do visor. */
  visor: "band" | "twin" | "round" | "visor-curve";
  /** Acessórios superiores. */
  top: "antenna" | "bow" | "twin-antenna" | "cap" | "bun" | "crown" | "fin";
  /** Orelhas laterais. */
  ears: "bud" | "bolt" | "disc";
};

const VARIANTS: Record<string, RobotVariant> = {
  aurora: { head: "round", visor: "visor-curve", top: "bow", ears: "disc" },
  nova: { head: "round", visor: "twin", top: "antenna", ears: "bud" },
  lumi: { head: "square", visor: "band", top: "bun", ears: "bolt" },
  vela: { head: "rounded", visor: "round", top: "twin-antenna", ears: "disc" },
  iris: { head: "round", visor: "band", top: "crown", ears: "bud" },
  cyra: { head: "hex", visor: "twin", top: "fin", ears: "bolt" },
  juno: { head: "rounded", visor: "visor-curve", top: "bun", ears: "disc" },
  atlas: { head: "square", visor: "band", top: "cap", ears: "bolt" },
  orion: { head: "hex", visor: "visor-curve", top: "antenna", ears: "disc" },
  dex: { head: "round", visor: "round", top: "cap", ears: "bud" },
  kilo: { head: "square", visor: "twin", top: "fin", ears: "bolt" },
  ruido: { head: "hex", visor: "band", top: "antenna", ears: "disc" },
  titan: { head: "square", visor: "visor-curve", top: "crown", ears: "bolt" },
  zephyr: { head: "rounded", visor: "round", top: "twin-antenna", ears: "bud" },
};

function headPath(variant: RobotVariant): string {
  switch (variant.head) {
    case "square":
      return "M12 10h24a4 4 0 0 1 4 4v14a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4V14a4 4 0 0 1 4-4Z";
    case "rounded":
      return "M14 9h20a6 6 0 0 1 6 6v16a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6V15a6 6 0 0 1 6-6Z";
    case "hex":
      return "M24 8l13 7.5v17L24 40 11 32.5v-17L24 8Z";
    default:
      return "M24 8c9.4 0 17 7 17 16.5S33.4 41 24 41 7 34 7 24.5 14.6 8 24 8Z";
  }
}

function visorNodes(variant: RobotVariant, accent: string): string {
  switch (variant.visor) {
    case "twin":
      return `<rect x="14" y="20" width="7" height="5" rx="2.5" fill="${accent}"/><rect x="27" y="20" width="7" height="5" rx="2.5" fill="${accent}"/>`;
    case "round":
      return `<circle cx="19" cy="22.5" r="3.4" fill="${accent}"/><circle cx="29" cy="22.5" r="3.4" fill="${accent}"/>`;
    case "visor-curve":
      return `<path d="M12 19h24a12 12 0 0 1-24 0Z" fill="${accent}" opacity="0.9"/><circle cx="19" cy="21.5" r="2" fill="#0b1120"/><circle cx="29" cy="21.5" r="2" fill="#0b1120"/>`;
    default:
      return `<rect x="12" y="19" width="24" height="7" rx="3.5" fill="${accent}"/><circle cx="19" cy="22.5" r="2" fill="#0b1120"/><circle cx="29" cy="22.5" r="2" fill="#0b1120"/>`;
  }
}

function topNodes(variant: RobotVariant, accent: string): string {
  switch (variant.top) {
    case "bow":
      return `<path d="M24 8c-3-3-8-3-8 1s5 4 8 1c3 3 8 3 8-1s-5-4-8-1Z" fill="${accent}"/>`;
    case "bun":
      return `<circle cx="24" cy="6.5" r="3.4" fill="${accent}"/>`;
    case "twin-antenna":
      return `<line x1="17" y1="10" x2="14" y2="4" stroke="${accent}" stroke-width="2"/><circle cx="14" cy="4" r="2.2" fill="${accent}"/><line x1="31" y1="10" x2="34" y2="4" stroke="${accent}" stroke-width="2"/><circle cx="34" cy="4" r="2.2" fill="${accent}"/>`;
    case "cap":
      return `<path d="M11 14c2-5 24-5 26 0l-2 2H13l-2-2Z" fill="${accent}"/>`;
    case "crown":
      return `<path d="M16 10l3-5 5 4 5-4 3 5-2 2H18l-2-2Z" fill="${accent}"/>`;
    case "fin":
      return `<path d="M26 8c6-1 10 2 11 6l-6-1-5-5Z" fill="${accent}"/>`;
    default:
      return `<line x1="24" y1="9" x2="24" y2="3.5" stroke="${accent}" stroke-width="2"/><circle cx="24" cy="3.5" r="2.4" fill="${accent}"/>`;
  }
}

function earNodes(variant: RobotVariant, accent: string): string {
  switch (variant.ears) {
    case "bolt":
      return `<rect x="2.5" y="20" width="5" height="9" rx="2" fill="${accent}"/><rect x="40.5" y="20" width="5" height="9" rx="2" fill="${accent}"/>`;
    case "disc":
      return `<circle cx="5" cy="24.5" r="3.4" fill="${accent}"/><circle cx="43" cy="24.5" r="3.4" fill="${accent}"/>`;
    default:
      return `<rect x="4" y="21" width="4.5" height="7" rx="2" fill="${accent}" opacity="0.85"/><rect x="39.5" y="21" width="4.5" height="7" rx="2" fill="${accent}" opacity="0.85"/>`;
  }
}

export function RobotAvatarGlyph({
  avatarId,
  size = 40,
  className = "",
}: {
  avatarId: string;
  size?: number;
  className?: string;
}) {
  const entry = BOT_AVATAR_LIBRARY.find((item) => item.id === avatarId);
  const accent = entry?.accent ?? "#7dd3fc";
  const variant = VARIANTS[avatarId] ?? VARIANTS.nova!;
  return (
    <svg
      viewBox="0 0 48 48"
      width={size}
      height={size}
      role="img"
      aria-label={`Avatar ${entry?.label ?? avatarId}`}
      className={className}
    >
      <rect x="1" y="1" width="46" height="46" rx="12" fill="#0b1120" stroke={accent} strokeOpacity="0.5" />
      {topNodes(variant, accent)}
      <path d={headPath(variant)} fill="#1e293b" stroke="#475569" strokeWidth="1.4" />
      {earNodes(variant, accent)}
      {visorNodes(variant, accent)}
      <rect x="17" y="32" width="14" height="2.6" rx="1.3" fill="#334155" />
    </svg>
  );
}

export function botAvatarPresentation(avatarId: string): BotAvatarPresentation | null {
  return BOT_AVATAR_LIBRARY.find((item) => item.id === avatarId)?.presentation ?? null;
}

/** Seletor da biblioteca: grade dos 14 robôs + rótulo de apresentação. */
export function BotAvatarLibraryGrid({
  value,
  onSelect,
  disabled = false,
}: {
  value: string | null;
  onSelect: (avatarId: string | null) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-7 gap-1.5 sm:grid-cols-14" role="listbox" aria-label="Biblioteca de avatares">
        {BOT_AVATAR_LIBRARY.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="option"
            aria-selected={value === entry.id}
            disabled={disabled}
            onClick={() => onSelect(value === entry.id ? null : entry.id)}
            title={`${entry.label} (${entry.presentation})`}
            className={`rounded-lg border p-1 transition-transform hover:scale-105 disabled:opacity-40 ${
              value === entry.id ? "border-[var(--selo)] bg-[var(--selo)]/10" : "border-transparent"
            }`}
          >
            <RobotAvatarGlyph avatarId={entry.id} size={34} className="w-full h-auto" />
          </button>
        ))}
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onSelect(null)}
        className="text-[10px] text-[var(--text-muted)] underline underline-offset-2 disabled:opacity-40 cursor-pointer"
      >
        Limpar avatar da biblioteca
      </button>
    </div>
  );
}
