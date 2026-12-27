import { expect, test } from "@playwright/test";
import { requireStagingE2EEnv } from "../apps/web/src/lib/testing/stagingGuard";

/**
 * Smoke autenticado do Cockpit em STAGING (Frente C).
 *
 * Reescrito em 2026-12-27: a versão anterior apontava para produção por
 * padrão no workflow, pulava em silêncio sem credencial e usava
 * seletores que não existem mais (#login-email / "Entrar com e-mail" /
 * formulário de missão do Cockpit). Agora: fail-closed sem ambiente de
 * staging, produção recusada pelo guard, seletores atuais da tela de
 * login (#auth-email/#auth-password, botão "Entrar").
 */

const stagingEnv = requireStagingE2EEnv();

test("usuário liberado entra e abre o Cockpit em staging", async ({ page }) => {
  const { email, password } = stagingEnv;

  await page.goto("/login?next=/cockpit");
  await expect(page.locator("#auth-email")).toBeVisible({ timeout: 15_000 });
  await page.locator("#auth-email").fill(email);
  await page.locator("#auth-password").fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();

  await expect(page).toHaveURL(/\/cockpit/, { timeout: 20_000 });
  await expect(
    page.getByRole("heading", { name: "Cockpit de Operações" }),
  ).toBeVisible({ timeout: 20_000 });

  const me = await page.request.get("/api/auth/me");
  expect(me.status()).toBe(200);

  await page.request.post("/api/auth/logout");
});
