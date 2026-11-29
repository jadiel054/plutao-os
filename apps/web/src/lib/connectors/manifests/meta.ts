import type { ConnectorManifest } from "./types";

/**
 * META (Facebook Login + Instagram Graph API) — conector declarativo.
 *
 * Fluxo reaproveitado de `connectorOAuth.ts`:
 *   authorize (dialog/oauth) → token (oauth/access_token, form-urlencoded) → userinfo (GET /me).
 *
 * Limitações conhecidas (não escondidas na UI):
 * - O login devolve token de curta duração; a troca por token de longa duração
 *   (`fb_exchange_token`) ainda não é feita — o usuário precisa reconectar.
 * - Ferramentas de Página/Instagram só funcionam com app aprovado pela Meta,
 *   Página do Facebook e conta Instagram Business vinculada.
 * - As ferramentas estão declaradas mas NÃO executam: o registro de capacidades
 *   as marca como desabilitadas ("requer configuração") e a chamada é recusada.
 */
export const metaManifest: ConnectorManifest = {
  provider: "meta",
  displayName: "Meta (Instagram/Facebook)",
  description:
    "Páginas do Facebook e contas profissionais do Instagram via Graph API. OAuth do Meta (Facebook Login) exige app aprovado, Página e conta Instagram Business; as ferramentas ficam em modo de configuração até haver runner dedicado.",
  category: "social",
  featured: false,
  authMode: "oauth",
  baseUrl: "https://graph.facebook.com/v21.0",
  defaultServerUrl: "https://graph.facebook.com/v21.0",
  defaultScopes: [
    "public_profile",
    "pages_show_list",
    "pages_read_engagement",
    "instagram_basic",
    "instagram_manage_insights",
  ],
  headers: (token: string) => ({
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
  }),
  oauth: {
    clientIdEnv: "META_CLIENT_ID",
    clientSecretEnv: "META_CLIENT_SECRET",
    authorizeUrl: "https://www.facebook.com/v21.0/dialog/oauth",
    authorizeParams: (redirectUri, state, scopes) => ({
      client_id: process.env.META_CLIENT_ID?.trim() || "",
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes.join(","),
      state,
    }),
    tokenUrl: "https://graph.facebook.com/v21.0/oauth/access_token",
    tokenFormat: "urlencoded",
    userinfoUrl: "https://graph.facebook.com/v21.0/me?fields=id,name",
    extractUserLogin: (data: unknown) => {
      const obj = data as Record<string, unknown>;
      return String(obj.name || obj.id || "");
    },
  },
  // Alternativa sem OAuth: token de usuário/Página colado pelo operador.
  tokenConfig: {
    url: "https://developers.facebook.com/tools/explorer/",
    label: "Access Token do Meta (usuário ou Página)",
    placeholder: "EAAG...",
    helperText:
      "Gere em developers.facebook.com → Graph API Explorer (app próprio, permissões pages_show_list + instagram_basic). Tokens do Meta expiram; reconecte quando o status ficar expirado.",
    verifyUrl: "https://graph.facebook.com/v21.0/me?fields=id,name",
    extractUserLogin: (data: unknown) => {
      const obj = data as Record<string, unknown>;
      return String(obj.name || obj.id || "");
    },
  },
  capabilities: [
    {
      name: "profile_get",
      description: "Dados básicos do usuário autenticado (id e nome)",
      mode: "read",
      request: {
        method: "GET",
        path: "/me",
        query: { fields: "id,name" },
      },
      requiredArgs: [],
      intentKeywords: ["perfil meta", "perfil facebook", "meta profile", "facebook profile"],
    },
    {
      name: "pages_list",
      description: "Listar Páginas do Facebook administradas pelo usuário",
      mode: "read",
      request: {
        method: "GET",
        path: "/me/accounts",
        query: { fields: "id,name,category", limit: "{limit}" },
      },
      requiredArgs: [],
      intentKeywords: ["páginas facebook", "paginas facebook", "facebook pages", "páginas do facebook"],
    },
    {
      name: "instagram_account_get",
      description: "Obter a conta Instagram Business vinculada a uma Página",
      mode: "read",
      request: {
        method: "GET",
        path: "/{page_id}",
        query: { fields: "instagram_business_account{id,username,name}" },
      },
      requiredArgs: ["page_id"],
      intentKeywords: ["instagram da página", "instagram da pagina", "instagram business", "conta instagram"],
    },
    {
      name: "instagram_media_list",
      description: "Listar publicações recentes de uma conta Instagram Business",
      mode: "read",
      request: {
        method: "GET",
        path: "/{ig_user_id}/media",
        query: {
          fields: "id,caption,media_type,permalink,timestamp",
          limit: "{limit}",
        },
      },
      requiredArgs: ["ig_user_id"],
      intentKeywords: ["posts instagram", "publicações instagram", "publicacoes instagram", "instagram media"],
    },
  ],
};
