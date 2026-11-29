import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/ui/cn";

/* ---------------------------------------------------------------- Button */
type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "sm" | "md";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  icon,
  className,
  children,
  disabled,
  ...props
}: ButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        "btn",
        variant === "primary" && "btn-primary",
        variant === "secondary" && "btn-secondary",
        variant === "ghost" && "btn-ghost",
        variant === "danger" && "btn-danger",
        size === "sm" && "btn-sm",
        className
      )}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? <Loader2 size={15} className="animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ Card */
export function Card({
  className,
  glow = false,
  interactive = false,
  ...props
}: HTMLAttributes<HTMLDivElement> & { glow?: boolean; interactive?: boolean }) {
  return (
    <div
      className={cn("panel", glow && "panel-glow", interactive && "panel-interactive", className)}
      {...props}
    />
  );
}

/* ----------------------------------------------------------------- Badge */
export type BadgeTone = "neutral" | "success" | "warning" | "danger" | "accent" | "info";

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: "border-white/10 bg-white/[0.04] text-[var(--v2-text-2)]",
  success: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300",
  warning: "border-amber-500/25 bg-amber-500/10 text-amber-300",
  danger: "border-rose-500/25 bg-rose-500/10 text-rose-300",
  accent: "border-[var(--selo)]/30 bg-[var(--selo)]/10 text-[var(--selo)]",
  info: "border-sky-500/25 bg-sky-500/10 text-sky-300",
};

export function Badge({
  tone = "neutral",
  dot = false,
  className,
  children,
}: {
  tone?: BadgeTone;
  dot?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={cn("badge", BADGE_TONES[tone], className)}>
      {dot ? <span className="status-dot" aria-hidden /> : null}
      {children}
    </span>
  );
}

const MISSION_TONES: Record<string, BadgeTone> = {
  COMPLETED: "success",
  PASSED: "success",
  RUNNING: "info",
  EXECUTING: "info",
  PLANNING: "accent",
  UNDERSTANDING: "accent",
  VERIFYING: "accent",
  PENDING: "neutral",
  CREATED: "neutral",
  WAITING: "warning",
  NEEDS_INPUT: "warning",
  BLOCKED: "warning",
  FAILED: "danger",
  CANCELLED: "neutral",
};

export function MissionStatusBadge({ status }: { status: string }) {
  const normalized = status?.toUpperCase() ?? "PENDING";
  const tone = MISSION_TONES[normalized] ?? "neutral";
  const live = normalized === "EXECUTING" || normalized === "RUNNING";
  return (
    <Badge tone={tone} dot>
      <span className={live ? "animate-pulse" : undefined}>{normalized.replaceAll("_", " ")}</span>
    </Badge>
  );
}

/* -------------------------------------------------------------- PageHeader */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  icon,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0 space-y-2">
        {eyebrow ? (
          <div className="flex items-center gap-2">
            {icon ? (
              <span className="flex h-6 w-6 items-center justify-center rounded-md border border-[var(--v2-line)] bg-white/[0.03] text-[var(--selo)]">
                {icon}
              </span>
            ) : null}
            <span className="eyebrow">{eyebrow}</span>
          </div>
        ) : null}
        <h1 className="headline text-[26px] leading-tight sm:text-[32px]">{title}</h1>
        {description ? (
          <p className="max-w-2xl text-[13.5px] leading-relaxed text-[var(--v2-text-2)]">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

/* ------------------------------------------------------------ SectionHeader */
export function SectionHeader({
  title,
  description,
  action,
  icon,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        {icon ? (
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--v2-line)] bg-white/[0.03] text-[var(--selo)]">
            {icon}
          </span>
        ) : null}
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--v2-text)]">{title}</h2>
          {description ? (
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--v2-text-3)]">{description}</p>
          ) : null}
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

/* --------------------------------------------------------------- StatCard */
export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = "neutral",
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  icon?: ReactNode;
  tone?: "neutral" | "accent" | "success" | "warning" | "danger";
}) {
  const toneClass =
    tone === "accent"
      ? "text-[var(--selo)]"
      : tone === "success"
        ? "text-emerald-300"
        : tone === "warning"
          ? "text-amber-300"
          : tone === "danger"
            ? "text-rose-300"
            : "text-[var(--v2-text)]";
  return (
    <div className="panel relative overflow-hidden p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] font-medium uppercase tracking-[0.14em] text-[var(--v2-text-3)]">
          {label}
        </span>
        {icon ? <span className="text-[var(--v2-text-3)]">{icon}</span> : null}
      </div>
      <p className={cn("mt-3 text-2xl font-semibold tracking-tight tabular-nums", toneClass)}>{value}</p>
      {hint ? <p className="mt-1 truncate text-[11px] text-[var(--v2-text-3)]">{hint}</p> : null}
    </div>
  );
}

/* -------------------------------------------------------------- EmptyState */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-[var(--v2-radius)] border border-dashed border-[var(--v2-line-strong)] bg-white/[0.012] px-6 py-12 text-center",
        className
      )}
    >
      {icon ? (
        <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--v2-line)] bg-white/[0.03] text-[var(--selo)]">
          {icon}
        </span>
      ) : null}
      <p className="text-sm font-semibold text-[var(--v2-text)]">{title}</p>
      {description ? (
        <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--v2-text-3)]">{description}</p>
      ) : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ Field */
export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
  htmlFor?: string;
}) {
  return (
    <div className="space-y-1.5">
      <label
        htmlFor={htmlFor}
        className="block text-[11px] font-medium uppercase tracking-[0.12em] text-[var(--v2-text-3)]"
      >
        {label}
      </label>
      {children}
      {error ? (
        <p className="text-[11px] text-rose-300" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="text-[11px] text-[var(--v2-text-3)]">{hint}</p>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------- ProgressBar */
export function ProgressBar({
  value,
  max = 100,
  className,
}: {
  value: number;
  max?: number;
  className?: string;
}) {
  const pct = max <= 0 ? 0 : Math.min(100, Math.max(0, (value / max) * 100));
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]", className)}>
      <div
        className="h-full rounded-full bg-gradient-to-r from-[var(--selo)] to-[#9dfbc6] transition-[width] duration-500"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/* --------------------------------------------------------------- Avatar */
export function Avatar({
  name,
  src,
  size = 32,
  className,
}: {
  name: string;
  src?: string | null;
  size?: number;
  className?: string;
}) {
  const initial = name?.trim()?.charAt(0)?.toUpperCase() || "P";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-gradient-to-br from-[var(--selo)]/30 to-[var(--selo)]/10 font-semibold text-[var(--selo)]",
        className
      )}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
      aria-hidden
    >
      {src ? <img src={src} alt="" className="h-full w-full object-cover" /> : initial}
    </span>
  );
}

/* --------------------------------------------------------------- Spinner */
export function Spinner({ label = "Carregando" }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs text-[var(--v2-text-3)]" role="status">
      <Loader2 size={14} className="animate-spin" aria-hidden />
      {label}
    </span>
  );
}
