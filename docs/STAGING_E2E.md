# Staging + E2E autenticado — Plutão (Frente C, 2026-12-27)

## O que existe hoje (verificado no código, main `d1895d2`)

- Guard fail-closed: `apps/web/src/lib/testing/stagingGuard.ts`
  (+ testes). Sem alvo = erro; host de produção = recusado; alvo
  remoto exige `PLUTAO_E2E_STAGING_CONFIRM=staging-nao-producao`;
  banco remoto exige a mesma confirmação, recusa URL pooled e recusa
  host+banco iguais aos de uma URL de produção informada.
- Specs: `e2e/auth-allowlist-staging.spec.ts` (guest/cadastro
  recusados sem sessão, card de acesso, login liberado, sessão no
  reload, logout) e `e2e/authenticated-cockpit.spec.ts` (login →
  Cockpit). Sem ambiente, **falham nomeando o que falta** — sem skip
  silencioso.
- Workflow: a versão fail-closed de
  `.github/workflows/e2e_authenticated.yml` (`base_url` obrigatória
  **sem default**, confirmação explícita, secrets obrigatórios) está
  no commit local desta fatia, mas **não subiu**: o GitHub App da
  integração não tem permissão `workflows` (403 verificado em
  2026-12-27, push e update isolado). Com o workflow antigo + specs
  novos, o run falha fechado (default de produção recusado pelo
  guard; staging sem confirmação também) — seguro, porém inutilizável
  até alguém com permissão `workflows` aplicar esse arquivo.
- Migrations reais sem reconstruir histórico: baseline
  `packages/db/drizzle-baseline/0000_plutao_baseline.sql` +
  `0001_access_allowlist.sql` pelo migrator real do Drizzle (provado
  em Postgres 17 no CI, job `integration`). O histórico
  `packages/db/drizzle/` (até 0059) é arquivo não-executável.
- Read-back somente-leitura do ledger:
  `npm run verify:ledger -w @plutao/db` com `VERIFY_DATABASE_URL` ou
  `DATABASE_URL_UNPOOLED` (direta, nunca pooled) no ambiente do
  operador. Transação READ ONLY; confere hash/timestamp de cada
  entrada do journal contra `drizzle.__drizzle_migrations`, tabelas
  `access_allowlist`/`access_requests` e seed não-vazia. Exit 0/2/1.

## O que NÃO existe — bloqueio preciso (provisionamento)

Staging real **não está provisionado** e não pode ser criado só com
código. Falta, nesta ordem:

1. **Banco de staging**: branch Neon separada (ou Postgres próprio),
   com `0000`+`0001` aplicados pelo migrator real
   (`drizzle-kit migrate --config=packages/db/drizzle.baseline.config.ts`
   com a URL direta de staging no ambiente — nunca a de produção) e
   read-back verde (`verify:ledger` contra staging).
2. **App de staging**: deploy preview (Vercel) apontando para o banco
   de staging, com envs próprias de preview. Copiar envs de produção
   para preview exige autorização nomeada do dono — não fazer por
   padrão. Sem auth de preview configurada, o login do E2E falha por
   ambiente, não por credencial.
3. **Usuário de teste liberado**: conta em staging cujo e-mail esteja
   na allowlist de staging (seed ou linha em `access_allowlist`), com
   senha conhecida só como secret.
4. **Secrets no GitHub**: `PLUTAO_E2E_EMAIL` e `PLUTAO_E2E_PASSWORD`
   (valores nunca em chat, arquivo ou PR).

Com 1–4 prontos, rodar o workflow `Authenticated Staging E2E` com a
URL de staging e `confirm_staging=staging-nao-producao`. Só um run
verde desse workflow fecha "E2E autenticado em staging" — e ainda não
é prova no aparelho do dono (app/APK, navegador mobile e desktop
seguem separados).

## Produção: baseline relatado, read-back pendente

Segundo o dono (2026-12-27, via ChatGPT), `0000`+`0001` foram
aplicados em produção. **Sem read-back direto, isso é relato, não
verificação.** Quem tiver a URL direta de produção no ambiente roda
`verify:ledger` (somente leitura) e registra a saída JSON (tags,
contagens, problemas — sem dado de usuário) em `docs/CURRENT_STATE.md`.
Até lá, `npm run migrate -w @plutao/db` segue bloqueado de propósito
e nenhuma migration nova entra sem o dono nomear.
