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
 */
import { usePathname } from "next/navigation";
import { OrbitLoader } from "./OrbitLoader";

export function AppSplash() {
  const pathname = usePathname();
  if (pathname !== "/") return null;
  return (
    <div className="app-splash" aria-hidden>
      <OrbitLoader size={120} label="Plutão" />
      <style>{`
        .app-splash{position:fixed;inset:0;z-index:90;display:flex;align-items:center;justify-content:center;background:radial-gradient(ellipse at center,#111736 0%,#070B18 100%);pointer-events:none;animation:app-splash-hide .45s ease 1.1s forwards}
        @keyframes app-splash-hide{to{opacity:0;visibility:hidden}}
        @media (prefers-reduced-motion: reduce){.app-splash{animation-delay:.3s}}
      `}</style>
    </div>
  );
}
