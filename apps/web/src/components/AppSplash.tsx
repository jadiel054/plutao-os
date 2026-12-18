"use client";

/**
 * Splash de abertura (Jadiel, 2026-12-17): substitui a tela escura antes
 * da home pela lua âmbar orbitando o símbolo Órbita, nas três superfícies
 * (app/APK, navegador mobile e desktop — mesma abertura, sem hover/toque).
 *
 * Vem no primeiro HTML (sem esperar JS para aparecer), some sozinho por
 * CSS mesmo se o JS falhar, não captura toque e não segura a abertura:
 * a home monta atrás e o véu só faz fade. Celular fraco: só transform e
 * opacity, nenhum blur.
 *
 * Duração (Jadiel, 2026-12-18): cerca de 3 segundos, ou até a lua
 * completar o círculo — o que fechar a volta — antes da home. O tempo
 * visível é exatamente um período orbital (2,6s) + 0,45s de fade.
 * Com `prefers-reduced-motion`, sai rápido (0,3s) em vez de segurar
 * a tela.
 */
import { usePathname } from "next/navigation";
import { ORBIT_PERIOD_MS, OrbitLoader } from "./OrbitLoader";

/** Visível por um círculo completo da lua; fade fecha em ~3s. */
export const APP_SPLASH_VISIBLE_MS = ORBIT_PERIOD_MS;
export const APP_SPLASH_FADE_MS = 450;
export const APP_SPLASH_REDUCED_MOTION_MS = 300;

export function AppSplash() {
  const pathname = usePathname();
  if (pathname !== "/") return null;
  return (
    <div className="app-splash" aria-hidden>
      <OrbitLoader size={120} label="Plutão" />
      <style>{`
        .app-splash{position:fixed;inset:0;z-index:90;display:flex;align-items:center;justify-content:center;background:radial-gradient(ellipse at center,#111736 0%,#070B18 100%);pointer-events:none;animation:app-splash-hide ${APP_SPLASH_FADE_MS}ms ease ${APP_SPLASH_VISIBLE_MS}ms forwards}
        @keyframes app-splash-hide{to{opacity:0;visibility:hidden}}
        @media (prefers-reduced-motion: reduce){.app-splash{animation-delay:${APP_SPLASH_REDUCED_MOTION_MS}ms}}
      `}</style>
    </div>
  );
}
