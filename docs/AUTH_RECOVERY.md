# Recuperação de senha por código de e-mail

> Escopo: cadastro com confirmação de senha e redefinição de senha via código numérico de 6 dígitos.
> Fora do escopo: verificação de e-mail no cadastro, MFA, troca de senha autenticada e recuperação por link mágico (já existente).

## Visão geral

O fluxo substitui o link de recuperação (que não existia para senha) por um código curto enviado por e-mail:

1. O usuário informa o e-mail em `/recuperar-senha`.
2. `POST /api/auth/password/request` gera um código de 6 dígitos, guarda apenas o hash SHA-256 em `password_reset_tokens.token`, invalida códigos pendentes anteriores e envia o código por e-mail.
3. O usuário informa e-mail, código, nova senha e confirmação em `/redefinir-senha`.
4. `POST /api/auth/password/reset` valida o código (não usado e não expirado), marca `usedAt`, grava o novo `passwordHash`, invalida os demais códigos pendentes e encerra todas as sessões do usuário.
5. O usuário é direcionado ao login; nenhuma sessão é criada automaticamente.

## Cadastro com confirmação de senha

- O formulário `/register` passou a exigir o campo **Confirmar senha**, com validação de igualdade no cliente (`aria-invalid`, `aria-describedby` e mensagem com `role="alert"`).
- `POST /api/auth/register` valida `confirmPassword` **quando o campo é enviado**. Clientes antigos que não enviam o campo continuam funcionando; o formulário novo sempre envia.
- A ordem das validações é: termos aceitos → formato de e-mail → senha mínima (8) → igualdade das senhas → existência do e-mail.

## Contrato das APIs

### `POST /api/auth/password/request`

Corpo:

```json
{ "email": "usuario@exemplo.com" }
```

Respostas:

| Cenário | Status | Corpo |
|---|---|---|
| E-mail válido (existente ou não) | `200` | `{ "message": "Se os dados estiverem corretos, enviaremos um código de verificação. Verifique sua caixa de entrada e a pasta de spam." }` |
| Formato de e-mail inválido | `400` | `{ "error": "E-mail inválido." }` |
| Rate limit excedido | `429` + `Retry-After` | `{ "error": "Muitas tentativas em pouco tempo. Aguarde alguns minutos antes de tentar novamente.", "message": "<mesma mensagem genérica>" }` |
| Falha interna (banco, provedor) | `200` | Mesma mensagem genérica; detalhe fica apenas em log sanitizado |

A resposta de sucesso é **idêntica** para e-mail cadastrado, não cadastrado ou com falha de envio. Não há `devCode`, `token` nem qualquer campo que permita descobrir a existência da conta.

### `POST /api/auth/password/reset`

Corpo:

```json
{
  "email": "usuario@exemplo.com",
  "code": "123456",
  "password": "nova-senha-forte",
  "confirmPassword": "nova-senha-forte"
}
```

Respostas:

| Cenário | Status | Corpo |
|---|---|---|
| Código válido | `200` | `{ "message": "Senha redefinida com sucesso. Entre com a nova senha." }` |
| Código inválido, expirado ou já usado | `400` | `{ "error": "Código inválido ou expirado. Solicite um novo código.", "reason": "invalid_code" }` |
| Senha curta | `400` | `{ "error": "A nova senha deve ter no mínimo 8 caracteres.", "reason": "weak_password" }` |
| Senhas divergentes | `400` | `{ "error": "As senhas não conferem.", "reason": "password_mismatch" }` |
| Rate limit de confirmação | `429` + `Retry-After` | `{ "error": "Muitas tentativas em pouco tempo. Aguarde alguns minutos antes de tentar novamente." }` |
| Falha interna | `500` | `{ "error": "Não foi possível redefinir a senha agora. Tente novamente." }` |

Código inválido, expirado e já usado compartilham a mesma mensagem e o mesmo status para não diferenciar o motivo. O campo `reason` é constante entre contas existentes e inexistentes.

## Modelo de dados

A tabela já existia na baseline (`packages/db/drizzle/0000_baseline.sql`) e não requer migration nova:

```sql
password_reset_tokens (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  token text not null unique,        -- SHA-256 hex, nunca o código em claro
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
)
```

O rate limit persistente reutiliza `rate_limit_buckets` (migration `0022_persistent_guards`), a mesma tabela usada pelo MCP:

```sql
rate_limit_buckets (key text primary key, window_started_at timestamptz, hits int, updated_at timestamptz)
```

Chaves usadas (sempre com SHA-256 do e-mail/IP, nunca em claro):

- `password-reset:request:email:<hash>` — 3 solicitações / 15 min
- `password-reset:request:cooldown:<hash>` — 1 solicitação / 60 s (cooldown de reenvio)
- `password-reset:request:ip:<hash>` — 10 solicitações / 15 min
- `password-reset:confirm:email:<hash>` — 10 tentativas / 15 min
- `password-reset:confirm:ip:<hash>` — 30 tentativas / 15 min

Cada incremento é atômico (`INSERT ... ON CONFLICT DO UPDATE`), então o limite vale entre instâncias serverless. O cooldown de 60 s também é aplicado no servidor; o botão "Reenviar código" da UI apenas espelha esse intervalo.

## Segurança

- **Código**: 6 dígitos gerados com `crypto.randomInt` (CSPRNG, sem viés de módulo).
- **Armazenamento**: somente `SHA-256(email_normalizado + ":" + código + ":" + AUTH_RESET_PEPPER)`. O e-mail no digest impede reutilizar o mesmo código em outra conta; o pepper é um segredo opcional de servidor.
- **Expiração**: 15 minutos, verificada na consulta (`expires_at > now()`).
- **Uso único**: `used_at` é marcado com `UPDATE ... WHERE used_at IS NULL RETURNING id`; em corrida, apenas uma requisição consome o código. A redefinição falha com a mensagem genérica se o código já tiver sido consumido.
- **Invalidação em cascata**: emitir um novo código marca todos os pendentes do usuário como usados; após uma redefinição bem-sucedida, os demais pendentes também são invalidados.
- **Sessões**: todas as linhas de `sessions` do usuário são apagadas após a troca de senha. Cookies antigos passam a não resolver usuário.
- **Resposta genérica**: solicitação sempre retorna a mesma mensagem para e-mail existente/inexistente e em falha de provedor. A rota não diferencia "enviado" de "não enviado".
- **Logs**: nenhuma senha, código ou hash é registrado. Erros de e-mail e de banco são logados apenas com mensagem fixa e, no máximo, o nome da exceção. O corpo de resposta do Resend não é ecoado.
- **Rate limit**: por e-mail e por IP na solicitação e na confirmação, com `Retry-After` na resposta 429.
- **Timing**: e-mails inexistentes geram um código descartável para reduzir a diferença de tempo, mas não há garantia criptográfica de tempo constante (ver Limitações).

## Provedor de e-mail

O helper compartilhado é `apps/web/src/lib/email.ts`:

- Com `RESEND_API_KEY` definida, envia via API do Resend (`no-reply@plutao.ai`).
- Sem a chave, retorna `{ delivered: false, reason: "not_configured" }` e registra um erro sanitizado. O código **não** aparece na resposta, em log ou em arquivo.
- Falha de rede ou recusa do provedor também retorna `delivered: false` sem vazar detalhes; a rota de solicitação continua respondendo `200` genérico.

Diferente do magic link, **não existe fallback de desenvolvimento** que devolva o código na resposta ou em log, porque o requisito proíbe expor o código. Para testar localmente sem Resend:

1. Configure `RESEND_API_KEY` em um ambiente de teste, ou
2. Injete um `PasswordResetMailer` falso em testes Vitest (padrão usado em `apps/web/src/lib/auth/__tests__/passwordReset.test.ts`).

## Variáveis de ambiente

| Variável | Obrigatória | Descrição |
|---|---|---|
| `RESEND_API_KEY` | Sim, para envio real | Chave da API do Resend. Sem ela, nenhum e-mail sai. |
| `AUTH_RESET_PEPPER` | Recomendada | Segredo adicional no hash do código. Trocar o valor invalida códigos pendentes. |
| `APP_URL` | Já usada pelo app | Não é necessária para o código (não há link), mas segue o padrão dos demais fluxos. |

## Páginas

- `/recuperar-senha`: formulário de e-mail, estado de envio, mensagem genérica de sucesso, erro acessível (`role="alert"`), botão de reenvio com contagem regressiva de 60 s e link "Já tenho o código" com o e-mail pré-preenchido.
- `/redefinir-senha?email=...`: e-mail, código (6 dígitos, `inputMode="numeric"`, `autoComplete="one-time-code"`), nova senha e confirmação. Validação local com `aria-invalid`/`aria-describedby`, estados de carregamento, erro e sucesso; o sucesso informa que as sessões anteriores foram encerradas.
- `/login`: link "Esqueci minha senha" abaixo do campo de senha.

## Testes

```bash
npx vitest run apps/web/src/lib/auth/__tests__/passwordReset.test.ts \
  apps/web/src/app/api/auth/password apps/web/src/app/api/auth/register
```

Cobertura adicionada:

| Arquivo | Casos |
|---|---|
| `apps/web/src/lib/auth/__tests__/passwordReset.test.ts` | hash persistido (não o código), expiração de 15 min, invalidação de códigos anteriores, resposta genérica para e-mail inexistente, cooldown, rate limit por e-mail/IP, falha de provedor sem vazar erro, código expirado, código já usado, código inválido, senhas divergentes/curtas, uso único, rate limit de confirmação |
| `apps/web/src/app/api/auth/password/__tests__/passwordRoutes.test.ts` | respostas idênticas para e-mail existente/inexistente, normalização, 400 de formato, 429 + `Retry-After`, erro interno sanitizado, sucesso e erros da redefinição, confirmação ausente |
| `apps/web/src/app/api/auth/register/__tests__/registerRoute.test.ts` | divergência rejeitada antes do banco, confirmação igual, compatibilidade sem `confirmPassword`, senha mínima |

## Limitações conhecidas

- **Sem verificação de e-mail no cadastro**: o cadastro continua aceitando qualquer e-mail; a recuperação só funciona para quem tem acesso à caixa.
- **Rate limit depende do banco**: se `rate_limit_buckets` estiver indisponível, a solicitação cai na resposta genérica e nenhum e-mail é enviado (falha fechada do ponto de vista de abuso, mas sem feedback ao usuário). Não há fallback em memória em produção.
- **Hash de 6 dígitos**: SHA-256 é rápido; um vazamento da tabela permitiria força bruta offline de 1 milhão de combinações. A mitigação é o TTL curto, o uso único e o `AUTH_RESET_PEPPER`. Para endurecimento futuro, considerar HMAC com chave gerenciada ou Argon2.
- **Timing não é constante**: e-mails inexistentes não persistem nada, então há diferença mensurável de latência. Não é possível explorar por conteúdo, mas um atacante sofisticado pode inferir existência pelo tempo. A resposta pública permanece genérica.
- **Sem CAPTCHA/prova de trabalho**: o rate limit é a única barreira contra enumeração em massa; IPs distribuídos podem contornar o limite por IP.
- **Sem auditoria dedicada**: redefinições não gravam `audit_events`; a observabilidade depende dos logs sanitizados da aplicação.
- **Sessões**: a invalidação remove todas as sessões do usuário, incluindo o dispositivo que iniciou a recuperação (que já não estava autenticado).
- **Rate limit em testes**: os testes unitários usam `FixedWindowRateLimiter` em memória; a implementação `PostgresFixedWindowRateLimiter` é exercitada apenas em ambiente com banco.

## Checklist manual

1. Cadastro com senhas diferentes → erro acessível, sem chamada à API.
2. Cadastro com senhas iguais → conta criada e sessão iniciada.
3. `/recuperar-senha` com e-mail existente → mensagem genérica; e-mail recebido com código de 6 dígitos.
4. Repetir imediatamente → botão bloqueado por 60 s; API responde 429 se forçada.
5. `/recuperar-senha` com e-mail inexistente → mesma mensagem e mesmo status.
6. Código correto → senha trocada, sessões antigas derrubadas, login com a nova senha funciona.
7. Reutilizar o mesmo código → "Código inválido ou expirado".
8. Aguardar 15 min e usar o código → mesma mensagem.
9. Sem `RESEND_API_KEY` → resposta genérica, nenhum código na resposta/log.
