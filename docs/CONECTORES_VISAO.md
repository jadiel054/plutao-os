# Conectores — visão de produto e catálogo

Este documento descreve a experiência dedicada de Conectores (`/conectores`), o estado real
exibido para cada provedor, os requisitos de credenciais e o que **não** funciona ainda.

Escopo desta frente: página `/conectores`, extensão sanitizada da listagem, manifestos
declarativos de **Slack** e **Meta (Instagram/Facebook)** e testes. O fluxo OAuth/token é o
mesmo já existente em `apps/web/src/lib/connectors/connectorOAuth.ts` e nas rotas
`/api/connectors/[provider]/*` — não há um segundo mecanismo.

## 1. Onde fica

| Peça | Caminho |
|------|---------|
| Página | `apps/web/src/app/(app)/conectores/page.tsx` |
| Experiência (busca, filtros, cards, ações) | `apps/web/src/components/connectors/ConnectorsExperience.tsx` |
| Listagem sanitizada + estados + filtros | `apps/web/src/lib/connectors/listing.ts` |
| Listagem autenticada | `apps/web/src/app/api/connectors/route.ts` (GET) |
| Manifestos | `apps/web/src/lib/connectors/manifests/*` |
| Registro de capacidades (bloqueio) | `apps/web/src/lib/capabilities/registry.ts` |

A navegação global (`Header.tsx` / `MobileNav.tsx`) é integrada pela frente principal; esta
frente não altera esses componentes. O gerenciamento legado continua em
`/configuracoes?tab=conectores`.

## 2. Catálogo

| Provedor | ID | Categoria | Autenticação | Ferramentas hoje |
|----------|----|-----------|--------------|------------------|
| GitHub | `github` | desenvolvedores | OAuth | executáveis |
| Vercel | `vercel` | desenvolvedores | OAuth (+ Access Token) | executáveis |
| Neon | `neon` | desenvolvedores | Token (API Key) | executáveis |
| Supabase | `supabase` | desenvolvedores | Token (PAT + project_url/service_role opcionais) | executáveis |
| Stripe | `stripe` | finanças | Token (Secret/Restricted Key) | executáveis (somente leitura) |
| Telegram | `telegram` | comunicacao | Token (Bot Token) | executáveis |
| Cloudflare | `cloudflare` | infra | Token (API Token) | executáveis |
| Render | `render` | desenvolvedores | Token (API Key) | executáveis |
| **Slack** | `slack` | comunicacao | OAuth (user token) | **requer configuração** |
| **Meta (Instagram/Facebook)** | `meta` | social | OAuth (Facebook Login) ou Access Token | **requer configuração** |

Provedores `runtimeOnly` (ARTEMIS, Maestro, Appium, Playwright, AndroidWorld) são internos e
**não** aparecem na página como conectores conectáveis.

### Slack — declaração

- OAuth: `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET`, callback
  `/api/connectors/slack/callback`.
- Escopos de **usuário** (`user_scope`, não `scope` de bot):
  `identity.basic`, `identity.email`, `channels:read`, `channels:history`, `chat:write`,
  `users:read`, `team:read`.
- `users.identity` (GET) é o userinfo do fluxo existente; o token salvo é o
  `authed_user.access_token` devolvido por `oauth.v2.access`.
- Ferramentas declaradas: `channels_list`, `channel_history`, `users_list` (leitura) e
  `send_message` (escrita). Todas **bloqueadas** no registro de capacidades.

### Meta — declaração

- OAuth: `META_CLIENT_ID` / `META_CLIENT_SECRET`, callback
  `/api/connectors/meta/callback`.
- Escopos: `public_profile`, `pages_show_list`, `pages_read_engagement`, `instagram_basic`,
  `instagram_manage_insights`.
- Graph API `v21.0`; userinfo `GET /me?fields=id,name`.
- Alternativa por token: Access Token de usuário/Página colado na UI (validado em `GET /me`).
- Ferramentas declaradas: `profile_get`, `pages_list`, `instagram_account_get`,
  `instagram_media_list`. Todas **bloqueadas** no registro de capacidades.

## 3. Estados exibidos

O banco guarda `disconnected | authorizing | connected | reconnecting | error`. A UI deriva
quatro estados de produto (`apps/web/src/lib/connectors/listing.ts`):

| Estado exibido | Quando |
|----------------|--------|
| **Conectado** | `connected` e token sem expiração informada, ou expirando em mais de 7 dias |
| **Atenção** | `error`, `authorizing`, `reconnecting`, ou token expirando em até 7 dias |
| **Expirado** | `connected` com `tokenExpiresAt` no passado |
| **Desconectado** | nenhuma credencial salva |

Transições continuam as mesmas de `packages/domain/src/connectors/types.ts`:

```
disconnected → authorizing → connected
connected    → reconnecting → connected | error
*            → error → authorizing | disconnected
```

A página mostra, por card: provedor, descrição, conta conectada (`@login`/label), status real,
escopos concedidos, ferramentas (com modo leitura/escrita e selo *requer configuração*),
data de conexão, expiração do token, último erro (sanitizado) e ações
conectar / reconectar / desconectar / conectar-com-token.

Filtros: busca textual (provedor, descrição, escopo, ferramenta), categoria e estado, além de
contadores clicáveis. Estados vazios: sem catálogo, sem resultado para os filtros (com
"Limpar filtros") e aviso quando nenhum conector está conectado.

## 4. Requisitos de credenciais

| Provedor | Variáveis / credencial | Observação |
|----------|------------------------|------------|
| GitHub | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | ver `docs/CONECTORES_M5.md` |
| Vercel | `VERCEL_CLIENT_ID`, `VERCEL_CLIENT_SECRET` ou Access Token | |
| Neon | API Key pessoal (`npg_...`) | |
| Supabase | PAT (`sbp_...`) + `project_url`/`service_role_key` opcionais | |
| Stripe | Secret/Restricted Key | somente leitura |
| Telegram | Bot Token do @BotFather + `chat_id` opcional | |
| Cloudflare | API Token | |
| Render | API Key (`rnd_...`) | |
| Slack | `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` + app Slack com redirect URL | user scopes |
| Meta | `META_CLIENT_ID`, `META_CLIENT_SECRET` + app Meta aprovado | Página + Instagram Business para ferramentas |

Sempre é necessário `CONNECTOR_TOKEN_SECRET` (ou `SESSION_SECRET`) para cifrar tokens. Sem essa
chave a API sinaliza `tokenEncryptionReady: false` e a página avisa.

A listagem retorna, por conector, `credentialRequirements` e `oauthConfigured`, então a UI
nunca promete OAuth que não está configurado no ambiente.

## 5. Segurança da listagem

- `GET /api/connectors` é autenticado (`getSessionUser`); sem sessão → 401.
- Cada conector passa por `sanitizeConnectorListing`: allowlist de campos (`id`, `provider`,
  `status`, conta, escopos, datas, erro), descarte de tokens/`oauthState`/campos desconhecidos,
  normalização de status inválido para `error` e `lastError` passando pelo sanitizador central.
- `toPublic` (service) também sanitiza `lastError` e expõe apenas `tokenExpiresAt` (nunca o token).
- O status de cada capability vem de `evaluateCapability` (fail-closed): o que não pode
  executar aparece como *requer configuração*.
- A página nunca recebe nem renderiza credenciais; o formulário de token só envia, nunca lê de volta.

## 6. OAuth/token reaproveitado

- Iniciar: `POST /api/connectors/{provider}/authorize` → `authorizeUrl` (usa `beginOAuth` +
  `buildAuthorizeUrl`).
- Callback: `GET /api/connectors/{provider}/callback` → valida `state`, troca o código, busca
  userinfo, grava token cifrado e redireciona para `/conectores?connector_ok=...` (ou
  `connector_error=...`, já sanitizado). Quando o provedor devolve `expires_in`, a expiração é
  gravada em `tokenExpiresAt`.
- Token: `POST /api/connectors/{provider}/connect-token` (valida via `verifyToken`).
- Desconectar: `POST /api/connectors/{provider}/disconnect` (apaga tokens, mantém o registro).

## 7. Limitações conhecidas

1. **Slack e Meta não executam ferramentas.** As capabilities estão declaradas, mas
   desabilitadas no registro (`enabled: false`). Qualquer chamada é recusada com mensagem
   explícita; não há resultados simulados.
2. **Slack** exige app Slack próprio com redirect URL e *Sign in with Slack* habilitado para
   `identity.basic`. Não há suporte a bot token por enquanto (a verificação `auth.test` é
   POST-only e o fluxo atual de verificação é GET).
3. **Meta** devolve token de curta duração; a troca por token de longa duração
   (`fb_exchange_token`) ainda não é feita, então pode ser necessário reconectar. As
   ferramentas de Página/Instagram exigem app aprovado, Página e conta Instagram Business.
4. **Expiração** só aparece quando o provedor informa `expires_in` (ex.: Meta) ou quando um
   token com validade for gravado; Slack não expira e aparece como "não informada".
5. **Planos**: o limite de conectores ativos continua sendo aplicado no `authorize`
   (`connectorsMax`). Desconectar libera vaga; reconectar pode esbarrar no limite.
6. **Migration**: não há migration nova — `connectors.provider` é texto. A tabela continua
   exigindo a migration 0004; sem ela a API responde 503 com mensagem clara.

## 8. Testes

```bash
npx vitest run apps/web/src/lib/connectors/__tests__/slackMetaManifests.test.ts
npx vitest run apps/web/src/lib/connectors/__tests__/listing.test.ts
npx vitest run apps/web/src/lib/capabilities apps/web/src/lib/connectors
```

Os testes não fazem OAuth real: validam manifestos (endpoints, envs, escopos, capabilities),
montagem de URL de autorização, extração de login/token com payloads fixos, bloqueio no
registro de capacidades, sanitização da listagem (sem vazar tokens, erro redigido, limites de
tamanho) e derivação/filtros de estado.
