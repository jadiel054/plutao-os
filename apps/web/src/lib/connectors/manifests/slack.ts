import type { ConnectorManifest } from "./types";

/**
 * SLACK — conector declarativo (OAuth oficial + escopos de usuário).
 *
 * Fluxo reaproveitado de `connectorOAuth.ts`:
 *   authorize (oauth/v2/authorize) → token (oauth.v2.access, form-urlencoded) → userinfo (users.identity, GET).
 *
 * `users.identity` é GET e responde com `user`/`team`; por isso o OAuth pede
 * `user_scope` (não `scope` de bot) — o token devolvido é o token do usuário,
 * que é exatamente o que `users.identity` e as Web API calls abaixo esperam.
 *
 * As ferramentas estão declaradas mas NÃO executam ainda: o registro de
 * capacidades as marca como desabilitadas ("requer configuração"), então
 * qualquer chamada é recusada fail-closed em vez de inventar resultado.
 */
export const slackManifest: ConnectorManifest = {
  provider: "slack",
  displayName: "Slack",
  description:
    "Canais, histórico e mensagens do workspace Slack via OAuth oficial (Sign in with Slack). Requer um app Slack próprio com as redirect URLs configuradas; as ferramentas ficam em modo de configuração até haver runner dedicado.",
  category: "comunicacao",
  featured: false,
  authMode: "oauth",
  baseUrl: "https://slack.com/api",
  defaultServerUrl: "https://slack.com/api",
  // Escopos de USUÁRIO (user_scope). `identity.basic` é necessário para users.identity.
  defaultScopes: [
    "identity.basic",
    "identity.email",
    "channels:read",
    "channels:history",
    "chat:write",
    "users:read",
    "team:read",
  ],
  headers: (token: string) => ({
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "Content-Type": "application/json; charset=utf-8",
  }),
  oauth: {
    clientIdEnv: "SLACK_CLIENT_ID",
    clientSecretEnv: "SLACK_CLIENT_SECRET",
    authorizeUrl: "https://slack.com/oauth/v2/authorize",
    authorizeParams: (redirectUri, state, scopes) => ({
      client_id: process.env.SLACK_CLIENT_ID?.trim() || "",
      redirect_uri: redirectUri,
      user_scope: scopes.join(","),
      state,
    }),
    tokenUrl: "https://slack.com/api/oauth.v2.access",
    tokenFormat: "urlencoded",
    // users.identity é GET e devolve { ok, user: { id, name }, team: { name } }.
    userinfoUrl: "https://slack.com/api/users.identity",
    // Com user_scope apenas, o token de usuário vem em authed_user.access_token.
    extractAccessToken: (data: unknown) => {
      const obj = data as Record<string, unknown>;
      const authed = (obj.authed_user ?? {}) as Record<string, unknown>;
      return String(authed.access_token || obj.access_token || "");
    },
    extractUserLogin: (data: unknown) => {
      const obj = data as Record<string, unknown>;
      const user = (obj.user ?? {}) as Record<string, unknown>;
      const team = (obj.team ?? {}) as Record<string, unknown>;
      return String(user.name || user.id || team.name || "");
    },
  },
  capabilities: [
    {
      name: "channels_list",
      description: "Listar canais públicos e privados dos quais o usuário participa",
      mode: "read",
      request: {
        method: "GET",
        path: "/conversations.list",
        query: {
          limit: "{limit}",
          types: "public_channel,private_channel",
          exclude_archived: "true",
        },
      },
      requiredArgs: [],
      intentKeywords: ["canais slack", "canais do slack", "slack channels", "listar canais"],
    },
    {
      name: "channel_history",
      description: "Ler as mensagens recentes de um canal do Slack",
      mode: "read",
      request: {
        method: "GET",
        path: "/conversations.history",
        query: { channel: "{channel}", limit: "{limit}" },
      },
      requiredArgs: ["channel"],
      intentKeywords: ["histórico slack", "historico slack", "mensagens do canal", "slack history"],
    },
    {
      name: "users_list",
      description: "Listar membros do workspace Slack",
      mode: "read",
      request: {
        method: "GET",
        path: "/users.list",
        query: { limit: "{limit}" },
      },
      requiredArgs: [],
      intentKeywords: ["membros slack", "usuários slack", "usuarios slack", "slack users"],
    },
    {
      name: "send_message",
      description: "Enviar mensagem em um canal do Slack (requer aprovação humana)",
      mode: "write",
      request: {
        method: "POST",
        path: "/chat.postMessage",
      },
      requiredArgs: ["channel", "text"],
      intentKeywords: [
        "enviar no slack",
        "mandar no slack",
        "postar no slack",
        "mensagem no slack",
        "slack send",
      ],
    },
  ],
};
