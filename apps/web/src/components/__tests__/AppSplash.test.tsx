// @vitest-environment jsdom
/**
 * Splash Órbita (Jadiel, 2026-12-18): cerca de 3 segundos antes da
 * home nas três superfícies, sem capturar toque e saindo rápido com
 * `prefers-reduced-motion`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render } from "@testing-library/react";

(globalThis as unknown as { React: typeof React }).React = React;

const pathnameRef = vi.hoisted(() => ({ current: "/" }));

vi.mock("next/navigation", () => ({
  usePathname: () => pathnameRef.current,
}));

import {
  APP_SPLASH_FADE_MS,
  APP_SPLASH_REDUCED_MOTION_MS,
  APP_SPLASH_VISIBLE_MS,
  AppSplash,
} from "@/components/AppSplash";
import { ORBIT_PERIOD_MS } from "@/components/OrbitLoader";

afterEach(() => {
  cleanup();
  pathnameRef.current = "/";
});

describe("AppSplash", () => {
  it("fica até a lua completar o círculo, cerca de 3 segundos no total", () => {
    expect(APP_SPLASH_VISIBLE_MS).toBe(ORBIT_PERIOD_MS);
    expect(APP_SPLASH_VISIBLE_MS + APP_SPLASH_FADE_MS).toBeGreaterThanOrEqual(2900);
    expect(APP_SPLASH_VISIBLE_MS + APP_SPLASH_FADE_MS).toBeLessThanOrEqual(3200);
  });

  it("renderiza na home com o fade após o tempo visível, sem capturar toque", () => {
    const { container } = render(<AppSplash />);
    const splash = container.querySelector(".app-splash");
    expect(splash).not.toBeNull();
    const css = Array.from(container.querySelectorAll("style"))
      .map((el) => el.textContent ?? "")
      .join("\n");
    expect(css).toContain(
      `animation:app-splash-hide ${APP_SPLASH_FADE_MS}ms ease ${APP_SPLASH_VISIBLE_MS}ms forwards`,
    );
    expect(css).toContain("pointer-events:none");
    expect(css).toContain(`animation:orbit-spin ${ORBIT_PERIOD_MS}ms linear infinite`);
  });

  it("com reduced-motion sai rápido em vez de segurar a tela", () => {
    expect(APP_SPLASH_REDUCED_MOTION_MS).toBeLessThanOrEqual(500);
    const { container } = render(<AppSplash />);
    const css = Array.from(container.querySelectorAll("style"))
      .map((el) => el.textContent ?? "")
      .join("\n");
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).toContain(`animation-delay:${APP_SPLASH_REDUCED_MOTION_MS}ms`);
  });

  it("não aparece fora da home", () => {
    pathnameRef.current = "/chat";
    const { container } = render(<AppSplash />);
    expect(container.querySelector(".app-splash")).toBeNull();
  });
});
