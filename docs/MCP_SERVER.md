# Plutão MCP Server — OAuth 2.1 / Streamable HTTP

O Plutão oferece um servidor MCP HTTP protegido. As tools de leitura exigem `mcp:read`; criação de missão e envio de mensagem exigem `mcp:write`, concedido separadamente na tela OAuth e desmarcado por padrão. Grants anteriores permanecem somente leitura. Nenhum token de GitHub, Vercel, Neon ou outro conector é retornado.

| Papel | URL |
|---|---|
| Resource server | `https://plutao-os.vercel.app/api/mcp` |
| Protected Resource Metadata (RFC 9728) | `/.well-known/oauth-protected-resource` |
| Authorization Server Metadata (RFC 8414) | `/.well-known/oauth-authorization-server` |
| Authorization / consent | `/api/oauth/authorize` → `/oauth/consent` |
| Token / revoke | `/api/oauth/token` · `/api/oauth/revoke` |
| Dynamic Client Registration (compatibilidade) | `/api/oauth/register` |

## Compatibilidade e descoberta

- O AS anuncia suporte a **Client ID Metadata Documents (CIMD)**. Clientes modernos devem preferir CIMD; o Plutão recupera o documento por HTTPS sem seguir redirects, com timeout e limite de tamanho.
- A resolução CIMD bloqueia host local/privado, valida DNS e fixa um endereço público para a conexão HTTPS; aceita apenas documento JSON público, `client_id` correspondente exatamente, cliente público (`token_endpoint_auth_method=none`) e `response_types=[code]`.
- Callback HTTPS CIMD deve ser da **mesma origin** do documento client_id, ou estar na allowlist exata do servidor. O authorize request precisa repetir exatamente um `redirect_uri` declarado no documento.
- DCR (RFC 7591) continua disponível para clientes que não suportem CIMD. HTTPS em DCR e clientes legados é fail-closed e requer allowlist global **exata**. Erros retornam `error=invalid_redirect_uri`, uma razão estável e `invalid_uri`; a URI é percent-encoded também em `error_description`. A resposta JSON faz o escape apropriado; o valor não é escrito em logs.
- Redirects HTTP são aceitos somente para `localhost`, `127.0.0.1` e `[::1]`, com porta variável conforme RFC 8252. Wildcards, HTTP remoto, fragmentos e userinfo são recusados. URIs repetidas idênticas no DCR são deduplicadas antes da validação.
- `resource` é o URI canônico do servidor MCP, informado em authorization e token requests e verificado antes de emitir/aceitar tokens. PKCE S256 é obrigatório. O callback inclui `iss` (RFC 9207).

## Vercel: configuração operacional

```bash
APP_URL=https://plutao-os.vercel.app

# HMAC de authorization codes/access tokens (>=16 caracteres)
MCP_TOKEN_SECRET=   # openssl rand -hex 32
# Fallback legado: CONNECTOR_TOKEN_SECRET ou SESSION_SECRET

# Opcional — break-glass, somente Bearer no header e escopo fixo mcp:read
PLUTAO_MCP_API_KEY=
PLUTAO_MCP_USER_ID=

# Opcional — callbacks HTTPS de DCR e clientes legados que não usem CIMD.
# Lista separada por vírgula de URIs COMPLETAS, exatamente como declaradas.
# Inclua path e query quando existirem. Nunca use curingas.
MCP_OAUTH_REDIRECT_ALLOWLIST=https://cliente.example/oauth/callback?client=plutao
```

Após alteração de env, faça redeploy. **Nunca** passe Bearer/access/refresh tokens em query string ou URL. Antes de implantar esta versão, aplique a migration aditiva `0028_mcp_write_consent.sql` usando a URL direta Neon; não aplique migrations em produção sem aprovação explícita do responsável. Ela adiciona `write_consented_at` e mantém os grants legados read-only.

## Fluxo MCP OAuth

1. Cliente inicia `POST /api/mcp` sem token e recebe `401` com `WWW-Authenticate`, `resource_metadata` e os scopes suportados `mcp:read mcp:write`.
2. Cliente descobre PRM/AS metadata. O metadata AS informa CIMD, DCR compatível, `mcp:read`, `mcp:write` opcional e suporte a `iss`.
3. Cliente registra/resolve identidade via CIMD ou usa DCR. Deve enviar `resource=https://plutao-os.vercel.app/api/mcp`, `response_type=code`, `code_challenge_method=S256`, challenge, client_id e redirect_uri exata.
4. Usuário faz login e vê o nome/identidade do cliente. `mcp:read` é a base; se o cliente pedir `mcp:write`, a caixa adicional aparece desmarcada. Marcar concede escrita para este grant; deixar desmarcada ou negar não concede escrita.
5. O callback recebe `code`, `state` e `iss`. O cliente troca o código em `/api/oauth/token` com `client_id`, `redirect_uri`, `code_verifier` e `resource`.
6. Chamadas MCP usam `Authorization: Bearer <access_token>` no header. Token tem audiência fixa no endpoint MCP. Access token expira em ~1h; refresh token, quando elegível, é opaco e rotacionado.

## Erros DCR de callback

Exemplo ilustrativo:

```json
{
  "error": "invalid_redirect_uri",
  "error_description": "redirect_uri recusada (https_uri_not_allowlisted): https%3A%2F%2Fcliente.example%2Fcallback",
  "reason": "https_uri_not_allowlisted",
  "invalid_uri": "https://cliente.example/callback"
}
```

Use o valor `invalid_uri` exato na allowlist — ou configure o cliente para CIMD com callback same-origin. As razões incluem `malformed_uri`, `wildcard_not_allowed`, `userinfo_not_allowed`, `fragment_not_allowed`, `http_non_loopback`, `unsupported_scheme`, `https_uri_not_allowlisted` e `not_registered_for_client`.

## Operação e verificação

```bash
curl -sS -X POST "$APP_URL/api/mcp" \
  -H "Authorization: Bearer $PLUTAO_MCP_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

CORS permite origem cruzada sem cookies, incluindo `Authorization`, `MCP-Protocol-Version` e `Last-Event-ID`; `OPTIONS` responde ao preflight. Tokens são aceitos somente no header Bearer.

### Tools disponíveis

| Tool | Conteúdo |
|---|---|
| `plutao_system_status` | Status resumido, modelo mascarado e capacidades read-only |
| `plutao_list_connectors` | Estado/capabilities, sem tokens |
| `plutao_list_conversations` | Conversas do usuário autenticado |
| `plutao_get_mission` | Detalhes de uma missão pertencente ao usuário autenticado |
| `plutao_create_mission` | Cria missão idempotente em estado `CREATED`; não inicia execução |
| `plutao_send_message` | Envia texto ao modelo configurado e persiste a conversa; não executa ferramentas de conectores |

Todas passam por rate limit de 30 chamadas/minuto por grant e trilha de auditoria. As operações write requerem OAuth com `mcp:write`; antes de executar, precisam registrar o início na auditoria, caso contrário falham sem executar. A chave operacional `PLUTAO_MCP_API_KEY` permanece somente leitura. A permissão MCP não habilita escrita arbitrária em GitHub/Vercel/outros conectores: essas ações continuam nos fluxos com os gates de aprovação já existentes.

## Arquivos principais

- `apps/web/src/lib/mcp/tokens.ts` — tokens/códigos, scope e validação de callback
- `apps/web/src/lib/mcp/clientRegistration.ts` — DCR e allowlist de grant
- `apps/web/src/lib/mcp/clientMetadata.ts` — CIMD, validação SSRF e callbacks
- `apps/web/src/lib/mcp/auth.ts` — autenticação Bearer e verificação de scope + grant consentido
- `apps/web/src/lib/mcp/tools.ts` — tools, rate limit, auditoria e scope write
- `apps/web/src/lib/mcp/grants.ts` — grants e códigos single-use no banco
- `packages/db/drizzle/0028_mcp_write_consent.sql` — marca persistida de consentimento por grant
- `apps/web/src/app/api/mcp/route.ts` — MCP Streamable HTTP + CORS
- `apps/web/src/app/api/oauth/*` — registro, autorização, token e revogação
- `apps/web/src/app/oauth/consent/page.tsx` — consentimento explícito

## Modo híbrido (auth dupla) — diagnóstico 2026-12-13

O servidor MCP aceita **dois caminhos de autenticação no mesmo endpoint**
(`apps/web/src/lib/mcp/auth.ts`), e os dois funcionam de verdade:

1. **OAuth 2.1** (caminho principal): descoberta RFC 9728/8414, CIMD ou
   DCR, PKCE S256, consentimento com `mcp:write` desmarcado por padrão,
   access token de 1h com audiência fixa, refresh opaco rotacionado e
   revogação. Escrita exige token **e** grant com consentimento.
2. **Chave operacional** `PLUTAO_MCP_API_KEY` + `PLUTAO_MCP_USER_ID`
   (break-glass): só no header Bearer, escopo fixo `mcp:read`, nunca
   escrita, nunca em query string. Sem as duas variáveis, o caminho
   simplesmente não existe (401 honesto com descoberta OAuth).

Transporte é Streamable HTTP (`mcp-handler`); SSE legado é caminho do
**cliente** MCP do Plutão ao falar com terceiros, não deste servidor.

## Plutão como cliente MCP com OAuth (fatia 6)

Servidor MCP personalizado que exige autenticação na plataforma:
botão **"Autorizar com a plataforma"** no card do servidor. O Plutão
descobre o authorization server (401 + `resource_metadata` → PRM →
metadata RFC 8414/OIDC), identifica-se por client_id manual, CIMD
(`/.well-known/oauth-client.json`, callback same-origin
`/api/mcp-servers/oauth/callback`) ou registro dinâmico RFC 7591,
manda o usuário consentir na plataforma (PKCE S256 + state) e guarda
access/refresh cifrados (AES-256-GCM). Token vencido renova sozinho
com rotação; refresh recusado vira "precisa autorizar de novo", nunca
chamada sem autenticação fingindo sucesso. **Desconectar OAuth**
revoga na plataforma (RFC 7009, best-effort) e apaga os tokens locais.
Escrita de ferramenta de terceiro continua sempre com card humano.
