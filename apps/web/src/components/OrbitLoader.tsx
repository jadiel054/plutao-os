"use client";

/**
 * Carregamento da identidade Órbita: a lua âmbar orbita o símbolo
 * enquanto o sistema prepara a tela (escolha do Jadiel, 2026-12-17).
 * CSS puro, leve para celular fraco; `prefers-reduced-motion` para a
 * órbita e deixa só o símbolo com o texto.
 */
import { BrandMark } from "./BrandMark";

/** Um círculo completo da lua; o splash fica até fechar a volta. */
export const ORBIT_PERIOD_MS = 2600;

export function OrbitLoader({
  size = 96,
  label = "Preparando…",
}: {
  size?: number;
  label?: string;
}) {
  return (
    <div
      role="status"
      aria-label={label}
      className="flex flex-col items-center justify-center gap-4"
    >
      <div className="orbit-loader" style={{ width: size, height: size }}>
        <span className="orbit-loader-ring" aria-hidden />
        <BrandMark size={Math.round(size * 0.64)} />
        <span className="orbit-loader-moon" aria-hidden>
          <i />
        </span>
      </div>
      <p className="text-sm font-semibold text-[var(--text-secondary)]">{label}</p>
      <style>{`
        .orbit-loader{position:relative;display:flex;align-items:center;justify-content:center}
        .orbit-loader-ring{position:absolute;inset:0;border-radius:50%;border:1px dashed rgba(165,180,252,.4)}
        .orbit-loader-moon{position:absolute;inset:0;animation:orbit-spin ${ORBIT_PERIOD_MS}ms linear infinite}
        .orbit-loader-moon i{position:absolute;top:-5px;left:50%;width:11px;height:11px;margin-left:-5.5px;border-radius:50%;background:#f6b73c;box-shadow:0 0 10px rgba(246,183,60,.8)}
        @keyframes orbit-spin{to{transform:rotate(360deg)}}
        @media (prefers-reduced-motion: reduce){.orbit-loader-moon{animation:none}}
      `}</style>
    </div>
  );
}
