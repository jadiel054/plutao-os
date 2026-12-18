/** Plutão brand mark — identidade Órbita (planeta índigo + anel âmbar + lua),
 * escolhida pelo Jadiel em 2026-12-17 a partir das propostas de logo. */

type BrandMarkProps = {
  size?: number;
  className?: string;
  variant?: "color" | "mono";
};

export function BrandMark({ size = 28, className = "", variant = "color" }: BrandMarkProps) {
  const id = `bm-${size}-${variant}`;
  const isMono = variant === "mono";
  const ring = isMono ? "currentColor" : "#f6b73c";
  const moon = isMono ? "currentColor" : "#ffd27a";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden
    >
      <defs>
        <radialGradient id={`${id}-planet`} cx="35%" cy="30%" r="80%">
          <stop offset="0%" stopColor={isMono ? "#c7cbff" : "#c7d2fe"} />
          <stop offset="45%" stopColor={isMono ? "#818cf8" : "#6366f1"} />
          <stop offset="100%" stopColor={isMono ? "#3730a3" : "#2e2a8f"} />
        </radialGradient>
      </defs>

      {/* anel atrás do planeta */}
      <ellipse
        cx="32"
        cy="32"
        rx="27"
        ry="11"
        transform="rotate(-18 32 32)"
        fill="none"
        stroke={ring}
        strokeWidth="4"
      />
      <circle cx="32" cy="32" r="14.5" fill={`url(#${id}-planet)`} />
      <ellipse
        cx="27"
        cy="26.5"
        rx="5.5"
        ry="3.6"
        transform="rotate(-24 27 26.5)"
        fill="#ffffff"
        opacity="0.38"
      />
      {/* arco frontal do anel, na frente do planeta */}
      <path
        d="M9 43.4 A27 11 -18 0 0 57.3 27.7"
        fill="none"
        stroke={ring}
        strokeWidth="4"
        strokeLinecap="round"
      />
      {/* Caronte, a lua */}
      <circle cx="45.9" cy="18.6" r="4.1" fill={moon} stroke="#0a0f30" strokeWidth="1.6" />
    </svg>
  );
}

type BrandLockupProps = {
  className?: string;
  markSize?: number;
  showWordmark?: boolean;
  showTagline?: boolean;
  stacked?: boolean;
};

export function BrandLockup({
  className = "",
  markSize = 28,
  showWordmark = true,
  showTagline = false,
  stacked = false,
}: BrandLockupProps) {
  if (stacked) {
    return (
      <div className={`flex flex-col items-center text-center gap-4 ${className}`}>
        <div className="relative flex items-center justify-center">
          <div
            className="absolute inset-0 rounded-full opacity-40 blur-2xl"
            style={{ background: "radial-gradient(circle, rgba(246,183,60,0.25) 0%, transparent 70%)" }}
          />
          <BrandMark size={markSize} />
        </div>
        {showWordmark && (
          <div className="space-y-2">
            <div className="text-3xl sm:text-4xl font-semibold tracking-tight text-[var(--text-primary)]">
              Plut<span className="text-[var(--selo)]">ão</span>
            </div>
            {showTagline && (
              <p className="text-[11px] sm:text-xs text-[var(--text-secondary)] max-w-[300px] mx-auto leading-relaxed tracking-wide">
                Sistema Abraçado com o Esforço, Dedicação e Evolução
              </p>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <BrandMark size={markSize} />
      {showWordmark && (
        <span className="font-semibold tracking-tight text-[var(--text-primary)] leading-none">
          Plut<span className="text-[var(--selo)]">ão</span>
        </span>
      )}
    </span>
  );
}
