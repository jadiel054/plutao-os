# Bots personalizados — modelo, APIs, Chat e limitações

> Frente `feat/vision-bots`. Bots são assistentes **independentes do agente principal (Nix)**: cada um tem nome, propósito, instruções, ferramentas permitidas, base de conhecimento, modelo, memória e mensagem de abertura próprios. O Nix continua sendo o perfil `kind="primary"` de cada usuário; bots são linhas `kind="bot"` na mesma tabela `agents`.

## Modelo de dados

### `agents` (migration `0036_custom_bots`, aditiva)

| Coluna | Tipo | Uso |
|---|---|---|
| `kind` | `text NOT NULL DEFAULT 'primary'` | `primary` = perfil do Nix (no máximo um por usuário); `bot` = bot personalizado. Linhas anteriores à 0036 ficam `primary` pelo default. |
| `description` | `text` | Propósito curto exibido no hub, no seletor e no prompt. |
| `avatar` | `text` | Emoji ou iniciais (até 8 caracteres); sem avatar a UI deriva iniciais do nome. |
| `instructions` | `text` | Instruções injetadas no system prompt (prioridade alta, sem violar segurança). |
| `tools` | `jsonb NOT NULL DEFAULT '[]'` | Allowlist de ferramentas; ids fora do catálogo são descartados na leitura e recusados na escrita. |
| `knowledge` | `jsonb NOT NULL DEFAULT '[]'` | `[{ id, title, content }]`, até 20 entradas. |
| `model` | `text` | Id de modelo **de nuvem** do catálogo; `null` = modelo padrão da conta. |
| `memory_enabled` | `boolean NOT NULL DEFAULT true` | Desligado, o Chat envia ao modelo apenas a mensagem atual. |
| `welcome_message` | `text` | Referência de tom e cartão de abertura na tela inicial do bot. |
| `is_favorite` | `boolean NOT NULL DEFAULT false` | Aba "Favoritos" do hub e ordenação da lista. |
| `is_archived` | `boolean NOT NULL DEFAULT false` | Arquivamento lógico; bot arquivado não conduz novas mensagens. |
| `status` | `text NOT NULL DEFAULT 'active'` | `draft` \| `active` \| `archived`. `status` e `isArchived` são sempre gravados juntos. |

Índice `agents_user_kind_idx (user_id, kind)` para listar bots do dono sem varrer o perfil do Nix.

### `conversations.bot_id` (migration `0036_custom_bots`)

- `uuid` nullable, FK para `agents(id)` com `ON DELETE SET NULL`, índice `conversations_bot_id_idx`.
- `null` = conversa do Nix (comportamento histórico preservado).
- Apagar um bot fisicamente devolve as conversas ao Nix **sem apagar o histórico**.

A migration é **manual** (padrão do projeto: aplicar no Neon com a URL direta, nunca pooled), idempotente (`IF NOT EXISTS`) e não reescreve dados existentes. A entrada está no journal (`meta/_journal.json`) e no índice de `packages/db/drizzle/README.md`; o deploy não a executa. Confirme no banco de destino antes de habilitar a frente em produção.

O schema Drizzle (`packages/db/src/schema.ts`) é a referência de tipos; `agents.kind` é filtrado em todos os pontos que antes assumiam "um agente por usuário" (`/api/agent`, `loadAgentIdentity`).

## APIs

Todas as rotas de bots exigem **sessão autenticada** (`getSessionUser`); convidados recebem `401`. O corpo é JSON; erros de validação retornam `{ error, field }` com `400`.

| Método e rota | Comportamento |
|---|---|
| `GET /api/bots?q=&archived=all\|only\|none` | Lista **só** os bots do usuário (`kind="bot"`), ordenados por favorito e atualização. `archived=none` alimenta o seletor do Chat; `all`/`only` alimentam o hub. `q` busca em nome e descrição. |
| `POST /api/bots` | Cria bot com o `userId` da sessão e `kind="bot"`; `userId`/`kind` enviados no corpo são ignorados. Defaults: `tools=["note","filesystem","exports"]`, `memoryEnabled=true`, `status="active"`, `isFavorite=false`. Limite de 50 bots por usuário (`403`). |
| `GET /api/bots/[id]` | Devolve o bot do dono com `tools`/`knowledge` normalizados. Inclui arquivados (necessário para restaurar). |
| `PATCH /api/bots/[id]` | PATCH parcial: só os campos enviados mudam; `null`/`""` limpam campos opcionais. `{ isFavorite: true }` e `{ isArchived: true }` sozinhos são ações isoladas. `status:"archived"` grava também `isArchived=true`. |
| `DELETE /api/bots/[id]` | **Arquivamento lógico** (`isArchived=true`, `status="archived"`). Não existe exclusão física pela API; o histórico continua intacto. |
| `POST /api/bots/[id]/duplicate` | Copia a configuração (instruções, ferramentas, conhecimento, modelo, memória, abertura) para um novo bot ativo, sem favorito/arquivo. Nome padrão `"<nome> (cópia)"`. Respeita o limite de 50. |
| `POST /api/bots/[id]/test` | **Dry-run**: valida a configuração e devolve diagnóstico + plano de teste manual (`executedTools: false`). Não chama modelo nem executa ferramenta. |

Validação (`lib/bots/validation.ts`), sem Zod (padrão das rotas do app):

- nome 2–60 caracteres (espaços colapsados); descrição 280; avatar 8; instruções 8 000; abertura 500;
- `tools` precisa ser lista; qualquer id fora de `BOT_TOOL_CATALOG` é recusado (`fail-closed`);
- `model` só aceita ids `providerType: "cloud"` do `PRESET_MODELS`; modelos locais não servem para bots;
- conhecimento: lista de objetos, máximo 20, título 120 e conteúdo 4 000 por entrada; entradas vazias são descartadas e o `id` é preservado quando enviado;
- todo texto passa por `sanitizeTitle`/`sanitizeText` (segredos mascarados, sem quebras em campos de linha).

## Fluxo do Chat

1. **Seleção.** `BotSelector` fica acima da área de mensagens (apenas para sessão autenticada). "Nix" = `botId null`. A lista vem de `/api/bots?archived=none`; deep link `/chat?bot=<id>` pré-seleciona o bot quando ele pertence ao usuário.
2. **Troca de bot.** Com uma conversa aberta, escolher outro bot (ou Nix) **abre uma conversa nova** — o bot é persistido por conversa e não se mistura no meio de um histórico existente. Abrir um item do histórico reflete o bot daquela conversa no seletor.
3. **Criação.** O cliente envia `botId` em `POST /api/conversations` e em `POST /api/chat`. A conversa nasce com `bot_id` quando o bot é do dono; caso contrário a rota responde `404` e nada é criado.
4. **Fonte de verdade.** No servidor, `resolveConversationBot` decide o bot efetivo: se a conversa já tem `bot_id`, **ele conduz** mesmo que outro `botId` seja pedido (o cliente já abre nova conversa). Se a conversa não tem bot e um `botId` válido foi pedido, o vínculo é persistido na primeira mensagem (`UPDATE ... WHERE bot_id IS NULL`). Bot inexistente, de outro usuário ou arquivado responde `404`; conversa apontando para bot removido segue como Nix.
5. **System prompt.** Com bot ativo, `buildBotContextBlock` entra **antes** do bloco de identidade e declara que o bot é independente do Nix ("não se apresente como Nix"). O bloco contém propósito, instruções (truncadas em 6 000 caracteres com marcador explícito), ferramentas habilitadas/desabilitadas pelos rótulos humanos, estado da memória, base de conhecimento dentro do orçamento restante e a mensagem de abertura como referência de tom.
6. **Conectores.** `buildBotConnectorBlock` substitui o bloco padrão: só anuncia conectores conectados e marca os que existem na conta mas estão **desabilitados no bot** — o modelo não promete ação que o runtime vai recusar.
7. **Modelo.** O modelo do bot precede a preferência da conta, mas só é aplicado se o tier (`economy`/`premium`) estiver liberado no plano. Sem rota/chave no ambiente, o Chat registra um aviso e cai no modelo padrão em vez de quebrar.
8. **Memória.** `memoryEnabled=false` envia ao modelo somente a última mensagem (`history.slice(-1)`); ligado, até 10 turnos.
9. **Resposta.** O SSE inclui `bot` (`toBotSummary`, sem instruções nem conhecimento) para a UI exibir nome/avatar; a notificação de resposta final usa o nome do bot.
10. **Fluxo de criação (build).** O job durável de criação só é enfileirado se o bot permite `filesystem`; bots sem arquivos conversam e orientam, mas não abrem sandbox.

## Ferramentas permitidas

A allowlist é `BOT_TOOL_CATALOG` (`lib/bots/constants.ts`), única fonte válida de `agents.tools`:

| Id | Rótulo | Risco | Conector? |
|---|---|---|---|
| `note` | Notas de trabalho | baixo | não |
| `filesystem` | Arquivos do workspace | médio | não |
| `process` | Terminal sandbox | alto | não |
| `exports` | Exportação de arquivos | baixo | não |
| `github` | GitHub | médio | sim |
| `vercel` | Vercel | médio | sim |
| `supabase` | Supabase | médio | sim |
| `cloudflare` | Cloudflare | médio | sim |
| `render` | Render | médio | sim |
| `telegram` | Telegram | médio | sim |

Aplicação efetiva no runtime:

- **Conectores dedicados:** `runConnectedConnectorTools` recebe `allowedTools`; export/GitHub/Vercel/Supabase/Telegram/Cloudflare/Render só executam se o id estiver na lista. Sem bot (`null`), o comportamento histórico do Nix é preservado.
- **Runner genérico:** recebe `allowedProviders` e bloqueia provedores fora da lista **antes** de buscar token. Provedores sem id no catálogo de bots (ex.: Neon, Stripe, automação) ficam bloqueados para qualquer bot com allowlist — postura fail-closed.
- **Fluxo de criação:** só existe com `filesystem`.
- **Prompt:** as desabilitadas aparecem com a instrução de recusar com honestidade, nunca simular execução.

O que a allowlist **não** faz: ela não substitui ownership, capabilities registradas do conector, rate limits e Write Gates — essas checagens continuam sendo a autoridade final. `note` e `process` dependem das flags globais do runtime e do workspace isolado da conversa; o bot não cria um sandbox próprio nem eleva privilégio.

## Isolamento por usuário

- `loadOwnedBot(id, userId)` filtra sempre por `id + userId + kind="bot"`; nunca carrega o perfil do Nix nem bot alheio. Falha de banco retorna `null` (o Chat cai no comportamento padrão) em vez de derrubar a requisição.
- Recurso de outro usuário responde **404**, nunca 403 — não revela existência.
- A listagem `/api/conversations` faz `leftJoin` com `agents` **exigindo `agents.user_id = user.id`**: nome/avatar de bot alheio não vaza no histórico. `conversations.bot_id` também só é gravado após `loadOwnedBot`.
- O Chat busca bots só quando a sessão não é de convidado; o servidor continua sendo a autoridade (as rotas exigem sessão).
- Bot arquivado não é utilizável em novas mensagens, mas continua visível para restauração (`includeArchived` apenas nas rotas de gestão e diagnóstico).

## Interfaces

- `/bots` — hub: abas Ativos/Favoritos/Arquivados, busca por nome/descrição/ferramenta, criação rápida (`?novo=1`), favoritar, duplicar, arquivar/restaurar, abrir conversa (`/chat?bot=<id>`).
- `/bots/[id]` — editor: Identidade, Instruções, Ferramentas, Conhecimento, Modelo, Memória, Abertura e Teste (diagnóstico dry-run).
- `ChatSelector` + histórico — `BotSelector` no topo do Chat; `ChatHistoryDrawer` mostra o bot em cada item e oferece filtro "Todos / Nix / <bots>"; atalho "Bots" no menu do drawer.
- `BotAvatar` — emoji/iniciais com cor determinística; o Nix continua com `NixAvatar`.

## Testes

Focados nesta frente (sem UI completa), rodando com banco simulado e predicados reais de `eq`/`and`:

```bash
npx vitest run apps/web/src/lib/bots apps/web/src/app/api/bots \
  apps/web/src/app/api/conversations/__tests__/conversationBotBinding.test.ts \
  apps/web/src/lib/chat/__tests__/botToolAllowlist.test.ts \
  apps/web/src/lib/chat/__tests__/botGenericToolAllowlist.test.ts
```

| Arquivo | Cobre |
|---|---|
| `lib/bots/__tests__/validation.test.ts` | defaults, limites, allowlist fail-closed, modelos, conhecimento, PATCH parcial, máscara de segredo |
| `lib/bots/__tests__/context.test.ts` | filtro por dono/kind, arquivado, falha de banco, resolução conversa > pedido, composição do prompt, conectores, orçamento |
| `lib/bots/__tests__/duplicateAndDiagnosis.test.ts` | cópia da configuração e diagnóstico dry-run (`executedTools: false`) |
| `app/api/bots/__tests__/botsRoute.test.ts` | listagem isolada, filtros, criação com dono da sessão, validação, limite |
| `app/api/bots/[id]/__tests__/botIdRoute.test.ts` | 404 para outro dono/perfil principal, PATCH parcial, favorito, arquivamento |
| `app/api/conversations/__tests__/conversationBotBinding.test.ts` | vínculo na criação/edição, recusa de bot alheio/arquivado/primary, `botId: null` volta ao Nix |
| `lib/chat/__tests__/botToolAllowlist.test.ts` | tools de conector bloqueadas/liberadas e propagação ao runner genérico |
| `lib/chat/__tests__/botGenericToolAllowlist.test.ts` | bloqueio por provedor antes do token; comportamento do Nix sem allowlist |

## Limitações reais

- **Migration manual.** A 0036 não roda no deploy; enquanto não for aplicada no Neon, as rotas falham ao ler colunas novas. O código é compatível com linhas antigas (`kind='primary'` pelo default), mas não há rollback automatizado.
- **Sem RAG.** O conhecimento é injetado por truncagem simples (orçamento de 6 000 caracteres), sem embeddings nem busca semântica; entradas além do orçamento ficam de fora silenciosamente no prompt (o diagnóstico avisa quando o total estoura).
- **Sem memória entre conversas.** `memoryEnabled` controla apenas os últimos turnos da conversa atual; não existe memória de longo prazo por bot.
- **Um bot por conversa.** Não é possível trocar o bot no meio de um histórico: o Chat abre uma conversa nova. A conversa nunca é reatribuída automaticamente.
- **Sem credenciais próprias.** Bots usam os conectores OAuth da **conta** do usuário; não há token por bot. Um bot com `github` habilitado age com as credenciais do dono, sob os mesmos gates.
- **Sem cotas próprias.** O consumo continua contando na cota do plano do usuário; o modelo do bot respeita o tier liberado.
- **Sem publicação/compartilhamento.** Bots são privados ao dono; não há galeria pública, marketplace nem bot de organização. O máximo é `draft` (não publicado no hub) e arquivado.
- **Ferramentas locais não são isoladas por bot.** A allowlist cobre conectores, export e o fluxo de criação; `note`/`process` dependem das flags globais do runtime e não ganham sandbox exclusivo do bot.
- **Arquivar não apaga.** Não há exclusão física pela API; para remover de vez é necessário limpar no banco (o que devolve as conversas ao Nix via `ON DELETE SET NULL`).
- **Diagnóstico é estático.** `/test` não exercita modelo, conector nem ferramenta — o plano devolvido precisa ser executado manualmente no Chat.
- **Sem telemetria por bot.** Não existe métrica de uso/custo por bot; a observação é por conversa e pelo histórico do runtime.
