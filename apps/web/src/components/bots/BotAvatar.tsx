/**
 * Avatar de bot: emoji/iniciais definidas pelo usuário com cor determinística.
 * O agente principal (Nix) continua usando o `NixAvatar` — este componente é
 * só para bots personalizados.
 */
import { BOT_AVATAR_FALLBACK } from "@/lib/bots/constants";

const TONES = [
  "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  "border-sky-500/40 bg-sky-500/10 text-sky-300",
  "border-amber-500/40 bg-amber-500/10 text-amber-300",
  "border-violet-500/40 bg-violet-500/10 text-violet-300",
  "border-rose-500/40 bg-rose-500/10 text-rose-300",
  "border-teal-500/40 bg-teal-500/10 text-teal-300",
];

export function botTone(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return TONES[hash % TONES.length];
}

export function botInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "B";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
}

export function BotAvatar({
  name,
  avatar,
  size = 36,
  className = "",
}: {
  name: string;
  avatar?: string | null;
  size?: number;
  className?: string;
}) {
  const glyph = avatar?.trim() || botInitials(name) || BOT_AVATAR_FALLBACK;
  const isEmoji = Array.from(glyph).length <= 2 && /\p{Extended_Pictographic}/u.test(glyph);
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-xl border font-semibold ${botTone(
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
