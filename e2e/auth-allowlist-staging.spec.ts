import { expect, test } from "@playwright/test";
import { requireStagingE2EEnv } from "../apps/web/src/lib/testing/stagingGuard";

/**
 * E2E autenticado de staging — allowlist (Frente C).
 *
 * Fail-closed: sem E2E_BASE_URL/E2E_EMAIL/E2E_PASSWORD, ou com alvo de
 * produção, o spec FALHA nomeando o problema (nada de skip verde).
 * Alvo remoto exige PLUTAO_E2E_STAGING_CONFIRM=staging-nao-producao.
 *
 * Pré-requisito de staging (provisionamento, fora deste spec): ambiente
 * com banco próprio (migrations 0000+0001 aplicadas pelo migrator real),
 * usuário de teste liberado na allowlist e senha só em secret do CI.
 *
 * Efeitos colaterais em staging: 1 linha em access_requests (e-mail
 * descartável @example.invalid) e 1 sessão criada/destruída no logout.
 */

const ACCESS_NOT_ALLOWED_TEXT =
  "Seu acesso ainda não foi liberado. Você será notificado por e-mail quando liberarmos.";

// Fail-closed já na carga: sem ambiente de staging (ou com produção)
// o run falha nomeando o problema, antes de abrir navegador.
const stagingEnv = requireStagingE2EEnv();

test.describe.configure({ mode: "serial" });

test("sem liberação: guest e cadastro recusados, sem sessão, card visível", async ({
  page,
  request,
}) => {
  const guest = await request.post("/api/auth/guest");
  expect(guest.status()).toBe(403);
  expect((await guest.json()).code).toBe("ACCESS_NOT_ALLOWED");
  expect(guest.headers()["set-cookie"] ?? "").not.toContain("plutao_session");

  const outsider = `e2e-fora-${Date.now()}@example.invalid`;
  const register = await request.post("/api/auth/register", {
    data: {
      email: outsider,
      password: "senha-descartavel-e2e-123",
      termsAccepted: true,
    },
  });
  expect(register.status()).toBe(403);
  expect((await register.json()).code).toBe("ACCESS_NOT_ALLOWED");
  expect(register.headers()["set-cookie"] ?? "").not.toContain("plutao_session");

  const me = await request.get("/api/auth/me");
  expect(me.status()).toBe(401);

  await page.goto("/register");
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText("Criar conta")).toHaveCount(0);

  await page.goto("/login?error=AccessNotAllowed");
  await expect(page.getByText(ACCESS_NOT_ALLOWED_TEXT)).toBeVisible({
    timeout: 15_000,
  });
});

test("liberado: login entra, sessão persiste no reload, logout encerra", async ({
  page,
}) => {
  const { email, password } = stagingEnv;

  await page.goto("/login");
  await expect(page.locator("#auth-email")).toBeVisible({ timeout: 15_000 });
  await page.locator("#auth-email").fill(email);
  await page.locator("#auth-password").fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/(chat|cockpit)/, { timeout: 20_000 });

  const me = await page.request.get("/api/auth/me");
  expect(me.status()).toBe(200);
  const body = await me.json();
  expect(String(body.user?.email ?? "").toLowerCase()).toBe(email.toLowerCase());

  await page.reload();
  const meAfterReload = await page.request.get("/api/auth/me");
  expect(meAfterReload.status()).toBe(200);

  const logout = await page.request.post("/api/auth/logout");
  expect(logout.status()).toBe(200);
  const meAfterLogout = await page.request.get("/api/auth/me");
  expect(meAfterLogout.status()).toBe(401);
});
