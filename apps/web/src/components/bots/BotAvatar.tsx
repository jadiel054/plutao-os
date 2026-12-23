/**
 * Avatar de bot (0037): prioridade é a imagem persistida (`avatarUrl`,
 * upload do usuário), depois o robô da biblioteca local, depois emoji/iniciais.
 * O agente principal (Nix) continua usando o `NixAvatar` — nunca herda avatar
 * de bot.
 */
import { BOT_AVATAR_FALLBACK } from "@/lib/bots/constants";
import { isBotAvatarId } from "@/lib/bots/avatars";
import { RobotAvatarGlyph } from "./robotAvatars";

const TONES = [
  "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  "border-sky-500/40 bg-sky-500/10 text-sky-300",
  "border-amber-500/40 bg-amber-500/10 text-amber-300",
  "border-violet-500/40 bg-violet-500/10 text-violet-300",
  "border-rose-500/40 bg-rose-500/10 text-rose-300",
  "border-teal-500/40 bg-teal-500/10 text-teal-300",
];

export function botTone(name: string | null | undefined): string {
  const safe = typeof name === "string" ? name : "";
  let hash = 0;
  for (let i = 0; i < safe.length; i += 1) {
    hash = (hash * 31 + safe.charCodeAt(i)) >>> 0;
  }
  return TONES[hash % TONES.length];
}

export function botInitials(name: string | null | undefined): string {
  // Nome ausente nunca derruba a tela (era o crash da sala do bot).
  const words = (typeof name === "string" ? name : "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "B";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
}

export type BotAvatarState = "idle" | "working" | "waiting";

export function BotAvatar({
  name,
  avatar,
  avatarUrl,
  size = 36,
  className = "",
  state = "idle",
}: {
  name: string;
  avatar?: string | null;
  avatarUrl?: string | null;
  size?: number;
  className?: string;
  /** Estado vivo: parado acenando, trabalhando no computador, esperando você. */
  state?: BotAvatarState;
}) {
  const stateClass =
    state === "working"
      ? "plutao-avatar--working"
      : state === "waiting"
        ? "plutao-avatar--waiting"
        : "plutao-avatar-live";
  const glyph = (typeof avatar === "string" ? avatar.trim() : "") || botInitials(name) || BOT_AVATAR_FALLBACK;
  const isEmoji = Array.from(glyph).length <= 2 && /\p{Extended_Pictographic}/u.test(glyph);

  if (avatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={avatarUrl}
        alt={`Avatar de ${name}`}
        className={`${stateClass} inline-block shrink-0 object-contain ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }

  if (isBotAvatarId(glyph)) {
    return <RobotAvatarGlyph avatarId={glyph} size={size} className={`${stateClass} ${className}`} />;
  }

  return (
    <span
      aria-hidden
      className={`${stateClass} inline-flex shrink-0 items-center justify-center rounded-full font-semibold ${botTone(
        name
      )} ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: isEmoji ? Math.round(size * 0.52) : Math.round(size * 0.36),
      }}
    >
      {glyph}
    </span>
  );
}
