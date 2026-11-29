# Plutão OS v2 — Plano de evolução da experiência

**Branch:** `feat/os-v2-experience` (empilhada sobre o PR #214 / `feat/plutao-vision`).
**Base:** PR #214 — evolução operacional (bots, personalização, navegador, conectores, auth).
**Referência:** `Plutao_OS_Briefing_Integral_Manus.pdf` e mensagem final do ChatGPT (visão de produto, bots independentes, missão-evidência, produto inteiro).

## Direção

Elevar o Plutão de um conjunto de páginas para um **produto de sistema operacional pessoal**: shell persistente, hierarquia editorial, navegação por ícones, cards com profundidade, estados reais, mobile nativo e Android com identidade própria.

## Progresso

- [x] Tokens v2 "Orbital" em `globals.css` (superfícies, botões, chips, sidebar, tab bar, motion, light theme).
- [x] Primitivos `components/ui` (Button, Card, Badge, MissionStatusBadge, PageHeader, SectionHeader, StatCard, EmptyState, Field, ProgressBar, Avatar, Spinner).
- [x] Navegação central com Lucide em `lib/navigation.ts`.
- [x] Sidebar desktop colapsável, Command Palette ⌘K, tab bar mobile + drawer "Mais", Header/UserMenu v2.
- [x] Landing page de produto, AuthShell + login/cadastro/recuperação/redefinição.
- [x] Hub de bots, cockpit, conectores, personalização, modelos, executores (artemis), navegador, configurações, planos, detalhe de missão e editor de bot.
- [x] Android: MainActivity nativa (barras do sistema, deep links `plutao://app/...`), atalhos de launcher (Chat/Cockpit/Bots), splash 1,1 s, tela offline premium, `adjustResize`, strings/ícones vetoriais.
- [x] Ponte `NativeShell` no app web: status bar, botão voltar com histórico e deep links.
- [x] Build de produção verde. Correções necessárias: dependências `@capacitor/local-notifications` e `onnxruntime-web`; helpers exportados por rotas (movidos para libs); tipagem Next 15 de `params`; wrapper do Vercel Queue.
- [x] Chat Build: bot que conduz o build agora viaja no payload/gate (`botId`), identidade e allowlist acompanham o job durável; `dispatchChatBuildTool` aplica `TOOL_NOT_AUTHORIZED_FOR_BOT`.
- [x] Ajuda, Download e documentos legais em `DocShell` v2; CTA de APK com ícone e estados de download.
- [x] Correção da tab bar no desktop, fade acima da tab bar e ação de voz no drawer mobile.
- [x] Screenshots em `docs/screenshots/` (landing, auth, chat, cockpit desktop/mobile, bots, configurações, navegador, planos, personalização, ajuda e download), com onboarding dispensado.
- [x] `tsc` sem erros, ESLint sem erros (34 avisos preexistentes), `next build` verde e suíte completa verde (186 arquivos, 1300 testes).
- [x] `docs/CURRENT_STATE.md`, `docs/DESIGN_SYSTEM.md` e `apps/android/README.md` atualizados.

## Pendências

- [ ] Auditoria C (HMAC/pepper obrigatório e transação atômica da recuperação de senha) — validar env de produção antes.
- [ ] Smoke em device Android e em produção (exigem autorização e ambiente).
- [ ] Commit, push e PR empilhado no #214 (sem merge/deploy).

## Critérios de aceite

- Todas as páginas alcançáveis pela sidebar, tab bar, drawer mobile e palette.
- Nenhum emoji como ícone de interface.
- Mobile sem overflow, com safe areas e tab bar fixa.
- `npx tsc --noEmit`, ESLint e `next build` verdes; suíte completa verde.
- Nada de merge/deploy sem autorização.
