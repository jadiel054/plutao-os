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
| `GET /api/bots?withStatus=1` | Variante da listagem com `operationalStatus` por bot (disponível/ocupado, contagens de missões e último relatório), derivado exclusivamente de dados persistidos. |
| `GET/POST/DELETE /api/bots/[id]/workspace` | Workspace persistente do bot (`bot_workspace_files`, até 200 arquivos de 200 KB, caminhos relativos validados). `GET ?path=` lê o arquivo completo; `POST` grava (409 se arquivado); `DELETE ?path=` remove. 404 para bot de outro usuário. |
| `GET/POST /api/bots/[id]/messages` | Histórico de comunicação interna do bot (`bot_messages`). `POST` grava mensagem do usuário para o bot (409 se arquivado); `GET ?markRead=1` marca leitura. |
| `GET/POST/PATCH/DELETE /api/bots/[id]/memories` | Memória durável do bot (`bot_memories`): cria (confirmada/inferida), lista (`?all=1` inclui superadas), supera (`PATCH {id}`) e remove. |
| `GET /api/bots/[id]/tasks` | Tarefas do bot: missões vinculadas (`missions.bot_id`) + itens da missão mais recente + status operacional. |
| `POST/DELETE /api/bots/[id]/avatar` | Upload/remoção de imagem de avatar. Multipart, PNG/JPEG/WebP por magic bytes, até 2 MB (`413`/`415`); grava em Vercel Blob (`bot-avatars/<userId>/`) e atualiza `agents.avatar_url`; remove o blob anterior. 404 para bot de outro usuário. |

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
| `network` | Rede interna (bots.search/status/message/delegate) | médio | não |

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
- `BotAvatar` — prioridade imagem enviada > avatar da biblioteca > emoji/iniciais com cor determinística; o Nix continua com `NixAvatar`.
- `BotEnvironment` (`/bots/[id]`, aba Ambiente) — painéis integrados descritos acima, desktop e mobile.

## Ambiente operacional e rede interna (0037)

Cada bot é um trabalhador digital com ambiente próprio, não apenas uma persona do Chat. A migration `0037_bot_operators.sql` (aditiva/idempotente, **aplicação manual no Neon**) adiciona:

- `agents.avatar_url`, `agents.handle` (endereço interno `<slug>.plutao.internal`, único por usuário via `agents_user_handle_uidx`) e `agents.autonomy_level` (default `standard`);
- `missions.bot_id` (FK `agents.id` ON DELETE SET NULL + índice) — toda missão delegada fica vinculada ao bot executor;
- `bot_workspace_files` — arquivos persistentes por bot (único `(bot_id, path)`, `source` user/bot/mission), armazenados no Postgres, não no filesystem efêmero;
- `bot_messages` — comunicação interna real (remetente/destinatário kind+id+label, kind `message|delegation|status|report|approval_request|handoff`, vínculo opcional de missão/tarefa, `read_at`);
- `bot_memories` — memória durável por bot (`kind` confirmed|inferred, `status` active|superseded, `source`), isolada por bot e controlável pelo usuário.

A migration complementar `0038_bot_inbox_processing.sql` (aditiva/idempotente, **aplicação manual no Neon**) fecha o ciclo de entrega da rede:

- `bot_messages.status` (`pending|queued|processed|failed|dropped`, default `pending`), `bot_messages.processing_mission_id` (FK `missions` ON DELETE SET NULL) e `bot_messages.processed_at`;
- índices `bot_messages_processing_mission_idx` e `bot_messages_inbox_idx (recipient_kind, recipient_id, status)` para o scan do inbox.

A migration complementar `0039_bot_report_unique.sql` (aditiva/idempotente, **aplicação manual no Neon**) garante a deduplicação forte do relatório:

- índice único parcial `bot_messages_report_mission_uidx` em `bot_messages (mission_id) WHERE kind = 'report' AND mission_id IS NOT NULL` — o **banco** assegura no máximo um relatório por missão, mesmo sob dois workers concorrentes.

### Rede interna e coordenação do Nix

- **Envio de mensagens** (`sendNetworkMessage`): valida corpo, remetente e destinatário **server-side** (bots precisam existir na conta do usuário); destinatário arquivado recusa (`RECIPIENT_ARCHIVED`); teto de 30 mensagens por missão.
- **Delegação** (`delegateTaskToBot`): cria missão durável com `botId` do executor, contexto serializado com o **perfil do bot no momento da delegação** (modelo/instruções/ferramentas preservados mesmo se o perfil for editado durante a missão), enfileira no runtime existente (`enqueueMissionExecutionJob` + wake do worker) e registra mensagem de `delegation`.
- **Idempotência:** chave `bot:<botId>:<chave>` no índice único de missões; requisição repetida devolve a missão existente sem re-enfileirar nem duplicar mensagens.
- **Anti-loop:** profundidade de delegação em cadeia transportada por marcador `<plutao-delegation:v1>{"depth":N}` no contexto da missão; acima de `maxDelegationDepth = 2` a subdelegação é recusada (`DEPTH_LIMIT_REACHED`).
- **Tools do Nix no chat:** `bots.search` (diretório), `bots.status` (status operacional persistido), `bots.message` (mensagem interna), `bots.delegate` (delegação real), `bots.overview` (visão consolidada da equipe para decidir delegações) e `bots.children` (árvore de missões-filhas com estados reais, papéis, sinal de consolidação quando todas terminam e orientação de redistribuição com idempotencyKey NOVA), registradas no capability registry (fail-closed) e sujeitas à allowlist do bot via `TOOL_MAP.network`. No Chat conectado, o runner de bots só executa quando a allowlist do bot inclui `network` (Nix sem allowlist mantém acesso irrestrito histórico). `bots.children` fail-closed: falha de consulta é `LOOKUP_FAILED`/`CHILDREN_FAILED` — nunca "sem filhas"; a missão informada precisa pertencer ao usuário (`MISSION_NOT_FOUND` para missão alheia, e a árvore não é consultada).
- **Rastreabilidade da árvore (0040):** cada delegação com `parentMissionId` grava `parent_mission_id` e `delegation_role` na missão-filha; o relatório final da filha registra `Missão-filha de: <pai> (papel: ...)` no corpo, e o destinatário é sempre o delegante real (Nix ou bot da missão de origem) — o coordenador consolida quando `bots.children` reporta todas as filhas terminais.
- **Arquivamento encerra o computador (protocolo commit → strict close → revert):** arquivar/excluir (lógico) um bot segue o ciclo `archiveBotWithDurableClose`: persiste o arquivamento, chama `closeBotComputerSessionStrict(userId, botId)` (3 retries com backoff) e **reverte o arquivamento** em falha definitiva, com `ComputerControlPlaneUnavailable` → 503. A falha durável de `store.close()` **propaga** pelo `closeForBot` (sem `.catch(() => undefined)`), então o arquivamento nunca é concluído com sessão viva. A corrida arquivamento × reserva é serializada **no banco**: o `tryReserve` do Neon usa `INSERT ... SELECT ... WHERE EXISTS (agents ativos do usuário)` — nenhuma nova sessão pode ser criada enquanto o bot está arquivado (`BOT_ARCHIVED` → 409). Restaurar (`restoreBotWithHygiene`) faz strict close **antes** do commit da restauração, então o bot nunca herda sessão antiga. Transição interrompida (revert que também falha) é auto-curada: o sweep de lease fecha a sessão viva e a próxima transição do bot (arquivar/restaurar) é rejeitada até o estado convergir, sem bloqueio permanente.
- **Bots não se autoelevam:** os runners resolvem o remetente a partir da execução/missão persistida; nenhuma tool aceita identidade do cliente, e a allowlist do bot destino continua valendo para a missão delegada.
- **Autoria da delegação:** o remetente é resolvido da missão de origem (`loadOwnedParentMission`, ownership obrigatório) — missão do Nix → Nix; missão de um bot → o bot executor. Missão inexistente ou de outro usuário recusa com `PARENT_MISSION_NOT_FOUND`.

### Entrega real de mensagens (inbox durável, 0038)

Persistir uma mensagem **não** é entregá-la. Toda mensagem destinada a um bot passa por `enqueueBotInboxProcessing`:

1. item de inbox idempotente: `processing_mission_id` reivindicado com guarda `IS NULL` (uma missão por mensagem, compare-and-swap);
2. missão durável do próprio runtime (`enqueueMissionExecutionJob` + wake do worker) com chave de idempotência `inbox:<message_id>`, contexto contendo a mensagem, o perfil do bot e as memórias ativas;
3. profundidade anti-loop herdada da missão de origem (bot→bot) — acima do limite a mensagem é marcada `dropped` e NÃO é processada;
4. ao terminar a missão, o worker fecha o ciclo (`settleInboxForMission`): `processed` em sucesso, `failed` em falha.

**Reconciliação da inbox (nenhuma mensagem fica presa).** O helper `ensureInboxJob` garante que uma mensagem reivindicada sempre tenha job durável ou estado honesto:

- mensagem reivindicada **com job existente** (`runtime_jobs`) → o job é reusado; se o `status` ficou `failed` por falha transitória anterior, o ciclo real é restaurado para `queued`;
- job em estado **vivo** (`PENDING`/`RUNNING`/`WAITING_APPROVAL`) → reuso sem novo enqueue;
- job **`SUCCEEDED`** → o ciclo da mensagem é fechado pelo estado REAL da missão: `COMPLETED` → `processed`; `FAILED`/`CANCELLED`/`INCONCLUSIVE` → `failed`; missão ainda não terminal (reconciliação do runtime pendente) → permanece `queued` (nunca `processed` adiantado);
- job **`FAILED`/`CANCELLED`** → re-enfileiramento idempotente com tentativas frescas (o runtime reenfileira jobs não vivos) — recuperação real, sem segunda fila;
- reivindicada **sem job** (enqueue falhou após o claim) → re-enfileiramento idempotente na re-chamada (`repaired: true`) e status restaurado;
- **falha de consulta ao banco é SINALIZADA** (`loadMissionJob` propaga; `ensureInboxJob` retorna `ENQUEUE_FAILED` sem tocar em nada) — falha transitória NUNCA é interpretada como "não existe job", o que dispararia reparo indevido ou `failed` falso;
- **corrida de reparo**: duas chamadas simultâneas competem pelo insert (`runtime_jobs.execution_id` UNIQUE); o perdedor re-verifica, reusa o job do vencedor e NUNCA marca a mensagem como `failed`;
- **falha definitiva** no enqueue → mensagem marcada `failed` e erro explícito (`ENQUEUE_FAILED`) retornado — nada é reportado como `queued` sem job durável;
- mensagem já `processed`/`dropped` → `ALREADY_PROCESSED` (nunca volta como `queued`); perdedor da corrida do claim relê o estado real e reconcilia a missão do vencedor.

A API `POST /api/bots/[id]/messages` devolve `delivery: {queued, missionId, status}` — a UI nunca afirma "entregue" quando a mensagem só foi armazenada. `bots.message` do runtime usa o mesmo mecanismo: destinatário bot → "registrada e enfileirada como missão X"; destinatário nix/usuário → "registrada".

### Relatório final operacional garantido pelo worker

`lib/bots/report.ts` (`persistBotMissionReport`) é invocado pelo runtime worker após o outcome terminal (sucesso OU falha, inclusive no caminho de exceção), com base no estado REAL persistido:

- estado final (`missions.status` + status da execução), resultado, evidências (`missions.evidence`), artefatos do workspace com `mission_id` da missão, ações/decisões e passos concluídos, erros/bloqueios (`missions.errors`) e próximo passo seguro (passos pendentes);
- persistido na rede interna como `bot_messages.kind='report'`, **idempotente** (um relatório por missão) e à prova de falha (erro de relatório nunca derruba o worker);
- **independente do limite de mensagens**: o relatório usa `skipMissionLimit` — a política do relatório garantido é separada do teto de 30 mensagens de comunicação por missão (uma missão no limite ainda persiste seu relatório);
- **truncamento por campo**: evidências/erros/decisões são truncados individualmente por seção antes do cap global do corpo (`MAX_REPORT_CHARS`) — evidência gigante não engole as seções seguintes (erros/próximo passo) nem estoura a coluna;
- **deduplicação forte**: além do pre-check, o índice único parcial (0039) rejeita o segundo insert sob concorrência; a violação é tratada como sucesso idempotente (`ALREADY_REPORTED`) após reconsultar o relatório vencedor;
- destinatário resolvido da origem real: delegação → remetente dela (Nix ou bot); mensagem de inbox → remetente; fallback usuário. Nix consulta via `bots.status`/rede.

### Resolução de remetente fail-closed

`resolveSender` (tools do runtime) distingue quatro casos e **nunca** transforma execução desconhecida em mensagem do Nix:

- contexto legítimo **sem `executionId`** → `nix_caller` (o chamador é realmente o Nix, fora de missão);
- execução válida de missão **sem bot** → `nix_execution` (Nix em missão própria, com `missionId` vinculado);
- execução válida de missão **de bot** → remetente bot (id + nome do diretório);
- `executionId` **inexistente ou de outro usuário** → `SENDER_EXECUTION_NOT_FOUND`; **falha de consulta** → `SENDER_LOOKUP_FAILED`. Nos dois casos a tool falha com erro explícito e **nenhuma mensagem é enviada**.

### Memória e workspace conectados ao runtime

- **Memória:** `recallBotMemories` é injetada no contexto das missões (execução pelo ambiente, delegação Nix→bot, subdelegação bot→bot), respeitando `memoryEnabled` e orçamento (40 memórias / 2 000 caracteres cada). A tool autorizada `bots.remember` permite ao bot registrar fatos úteis de trabalho (`source='mission'`) durante missões — nunca dump de conversa; `memoryEnabled=false` bloqueia leitura e escrita.
- **Workspace:** as tools `bots.workspace.list/read/write` dão ao bot acesso ao PRÓPRIO workspace durável durante a missão (botId resolvido server-side da execução; sanitização de caminho real contra traversal; ownership `bot_id + user_id`). Escritas durante missão são persistidas com `source='mission'` + `mission_id` e aparecem como artefatos no relatório final — nada de filesystem efêmero como armazenamento permanente.

### Avatares

- Biblioteca local de **14 avatares de robôs** (`lib/bots/avatars.ts`, 7 femininos + 7 masculinos) renderizada por SVG paramétrico (`components/bots/robotAvatars.tsx`); seleção persistida em `agents.avatar`.
- Upload da galeria do dispositivo via `/api/bots/[id]/avatar`: PNG/JPEG/WebP validado por magic bytes, até 2 MB, guardado no Vercel Blob (nunca base64 no perfil); remoção apaga o blob e limpa a coluna.
- Prioridade de exibição em `BotAvatar`: imagem enviada > avatar da biblioteca > emoji/iniciais. O Nix mantém identidade visual própria (`NixAvatar`).
- Visível no hub, editor, cabeçalho do ambiente, seletor do Chat e tarefas.

### Computador independente por bot (0041)

Cada bot tem seu **próprio computador persistente**, identificado por `computer_sessions.bot_id` (FK `agents`, `ON DELETE SET NULL`). A exclusividade vive no **PostgreSQL**, não em condicionais no TypeScript:

- `computer_sessions_bot_live_uidx (user_id, bot_id) WHERE closed_at IS NULL AND bot_id IS NOT NULL` — no máximo **uma sessão viva por usuário+bot**; bots diferentes do mesmo usuário (e instâncias Vercel diferentes) reservam em paralelo;
- `computer_sessions_single_generic_uidx ((1)) WHERE closed_at IS NULL AND bot_id IS NULL` — sessões genéricas do Navegador mantêm a política da 0031 (1 viva por instalação), separada da equipe;
- `computer_sessions_bot_idx (bot_id, user_id)` para consultas por bot.

O `store.ts` (Memory/Neon/Resilient) reproduz exatamente essa semântica, e `sessionManager` ganhou `localForBot`, `durableViewForBot` e `closeForBot` — o `botId` acompanha todo o ciclo (reserva, canal, heartbeat, cota GREATEST sem duplicidade, fechamento, sweep). Fechar o computador de um bot não afeta os outros. A 0041 é **aditiva** com preflight de sessões vivas e rollback documentado no header do SQL; **aplicada no Neon pelo dono do banco** (2026-12-03, confirmado).

**Gate condicional de reserva (corrida arquivamento × reserva, decidida no banco).** O `tryReserve` do Neon é um `INSERT INTO computer_sessions (...) SELECT ... WHERE botId IS NULL OR EXISTS (SELECT 1 FROM agents a WHERE a.id = botId AND a.user_id = userId AND a.is_archived = false AND a.status = 'active') RETURNING id`: se o bot não existe, não é do usuário ou está arquivado, **zero linhas** — nenhuma sessão é criada e o resultado é `BOT_ARCHIVED` (409 nas rotas: "Bot arquivado: o computador permanece desligado até a restauração."). O check `isArchived` em TypeScript é apenas UX; a garantia de exclusão mútua vive no banco e vale entre instâncias Vercel simultâneas. O Memory store reproduz a semântica com o guard injetável `isBotArchived`. Falha de consulta do agente **propaga** (fail-closed) — nunca é interpretada como "bot arquivado" nem como "reserva ok".

### Protocolo de concorrência do ciclo de vida (0042 — rodada 7)

O gate por `EXISTS` da rodada 6 **não serializava de verdade** sob READ COMMITTED: um `UPDATE agents` concorrente que comitasse no meio do statement não era visto (o `WHERE` avalia o snapshot do statement). A rodada 7 substitui a exclusão mútua por um protocolo de três peças, todas no PostgreSQL e entre instâncias Vercel (sem mutex em JavaScript, sem transação aberta durante chamada ao provedor de navegador):

1. **Gate com lock de linha + reavaliação.** O gate de bot virou `INSERT INTO computer_sessions (...) SELECT ..., a.id, ... FROM agents a WHERE a.id = $bot::uuid AND a.user_id = $user::uuid AND a.is_archived = false AND a.status = 'active' FOR UPDATE OF a RETURNING id`. A reserva **bloqueia** no lock de linha do arquivamento/restauração (e vice-versa); ao adquirir o lock, o PostgreSQL **reavalia a linha mais recente** (EvalPlanQual) — nenhuma reserva é autorizada com leitura antiga do estado do bot. Statement único em autocommit: o lock só vive o tempo do INSERT. O caminho genérico (botId NULL) continua `INSERT ... VALUES` com a política da 0041.
2. **Geração monotônica de ciclo de vida (`agents.lifecycle_generation`, migration 0042).** Cada transição concluída (arquivar/restaurar/reverter) incrementa a geração **no mesmo UPDATE do commit**. Ela alimenta três usos: **revert CAS** (a reversão só aplica `WHERE lifecycle_generation = capturado`; 0 linhas = uma transição concorrente legítima venceu e não é sobrescrita), **fencing do strict close** (uma operação antiga só fecha sessões que ELA capturou por id e somente enquanto a geração não mudou — uma operação antiga **nunca** fecha o computador de um bot recém-restaurado) e **idempotência** (o commit CAS exige o estado de origem; 0 linas = caminho idempotente com higiene da geração atual).
3. **Confirmação de reserva pós-`createSession`.** A criação física do navegador é lenta; o arquivamento pode fechar o registro durável enquanto ela está em voo. Antes de declarar sucesso, `reserve()`/`ensureSession()` chamam `confirmReservation`: registro ainda vivo + `getBotLifecycle` (lido do banco) ainda autorizado; falha de consulta → `PERSISTENCE_UNAVAILABLE` (fail-closed). Reserva inválida → `discardUnconfirmedSession` fecha o navegador recém-criado (best-effort físico, idempotente) e **nunca escreve no control plane** — nada ressuscita uma reserva duravelmente encerrada.
4. **Revalidação pós-registro local (rodada 9).** A confirmação é uma leitura pontual: entre ela e o
   `localSessions.set` o arquivamento pode comitar e o strict close fechar o registro (a captura do arquivador
   não vê uma entrada local que ainda não existia — reproduzido com barreira determinística). Depois de
   registrar, `reserve()`/`ensureSession()` revalidam o registro (`store.get`: vivo e do dono); fechado → unset
   local + discard + `RESERVATION_CANCELLED`/`null`; falha de consulta → fail-closed. A ordem garante:
   fechamento que comita antes da revalidação é recusado; o que comitar depois encontra a entrada já registrada
   e a encerra (fenced close fecha também o navegador local). No caminho LOCAL do `ensureSession`, heartbeat
   falho é fail-closed (a sessão não é reanexada sem confirmação durável; converge no próximo acesso) e sessão
   cujo registro o heartbeat acabou de fechar NÃO é devolvida como ativa.

Sequência de estados (reserva × arquivamento):

```text
RESERVA:  tryReserve (gate FOR UPDATE) ──0 linhas──▶ BOT_ARCHIVED (409)
              │ 1 linha                              ▲
              ▼                                      │ EvalPlanQual reavalia
         attachChannel                     arquivamento comitou durante o lock
              ▼
   provider.createSession  ◀── arquivamento pode comitar AQUI (janela)
              ▼
   confirmReservation ──registro fechado──▶ RESERVATION_CANCELLED + discard (navegador fechado)
              │ ok                       ──bot arquivado──▶ BOT_ARCHIVED + discard
              │                          ──falha de consulta──▶ PERSISTENCE_UNAVAILABLE + discard
              ▼
      localSessions.set (sessão ativa)
              ▼
   revalidação pós-registro (store.get: registro AINDA vivo e do dono?)
              ├──fechado durante a janela──▶ RESERVATION_CANCELLED + unset + discard
              ├──falha de consulta──▶ RESERVATION_CANCELLED + unset + discard (fail-closed)
              ▼ ok
        sessão ativa retornada

ARQUIVAR: commit CAS (+1 geração) ──0 linhas──▶ idempotente: extraPatch + higiene da geração atual
              │ 1 linha (generation G capturada)
              ▼
   captura liveSessionIdForBot (pós-commit: conjunto completo, inclui janela)
              ▼
   strict close COM FENCING (geração + id, 3 retries)
              ├──geração mudou──▶ ABORTA sem fechar (transição concorrente é dona da higiene)
              └──falha definitiva──▶ REVERT CAS (WHERE generation = G) + 503
                                       └─0 linhas──▶ transição concorrente preservada (log)

RESTAURAR: captura do órfão ANTES do commit (reservas pós-commit são legítimas e NUNCA
           fechadas) → commit CAS → strict close com fencing → falha → REVERT CAS
           (bot volta a arquivado) + 503.
```

Recuperação de transição interrompida é determinística: o sweep por lease encerra sessões vivas remanescentes e a **próxima** transição do bot (arquivar idempotente com higiene, ou restaurar com higiene prévia) reconverge o estado; o revert CAS nunca sobrescreve uma transição legítima concorrente. Entradas mapeadas: `RESERVATION_CANCELLED` → 409 nas rotas de computador e na sessão de conversa.

| Método e rota | Comportamento |
|---|---|
| `GET /api/bots/[id]/computer` | View **durável** da sessão do bot (`durableViewForBot` por userId+botId), chat do bot e `streamUrl` real (só com sessão viva e conversa real). 404 para bot de outro usuário. |
| `POST /api/bots/[id]/computer` | Reserva **atômica por usuário+bot**; cria a conversa de chat REAL do bot se ainda não existir (a sessão é sempre vinculada a uma conversa do dono — o stream de tela valida ownership pela tabela `conversations`; nunca id sintético). `SESSION_LIMIT`→409 ("Este bot já tem uma sessão ativa"), `QUOTA_EXHAUSTED`→402, `PROVIDER_UNCONFIGURED`/`PERSISTENCE_UNAVAILABLE`/`PROVIDER_UNAVAILABLE`→503 (fail-closed: nenhum navegador sem control plane durável). Bot arquivado→409. |
| `DELETE /api/bots/[id]/computer` | Encerra **APENAS** a sessão deste bot (por userId+botId); nenhuma outra sessão (de outro bot ou genérica) é afetada. Sem sessão ativa→404. |

A rota `POST /api/computer/[conversationId]/session` resolve o `botId` a partir da conversa, bloqueia bot arquivado e reserva com `botId`. O monitor `GET /api/bots/[id]/monitor` identifica o computador **pelo bot** (nunca pela "conversa mais recente") e devolve também as missões-filhas da missão corrente (árvore 0040). Na sala (`/escritorio/[id]`), os controles de ligar/desligar do computador chamam `/api/bots/[id]/computer`.

### Ambiente do bot (UI)

`/bots/[id]` abre o **Ambiente do bot** (`BotEnvironment`) com navegação integrada pelo mesmo `botId`: Visão geral, Chat (conversas do bot), Tarefas (missões + itens com estados reais do runtime durável), Workspace (arquivos persistentes com preview/exclusão confirmada), Memória (confirmada/inferida com supersession), Comunicação (rede interna com histórico real), Integrações (cruzamento allowlist × estado real dos conectores, com `lastError`) e Atividade (timeline mesclada). A aba **Personalização** mantém o editor existente, agora com grade de avatares, upload e remoção de imagem. Ações têm estados de carregamento/erro/sucesso, proteção contra clique duplicado e confirmação para exclusões.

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
| `lib/bots/__tests__/avatars.test.ts` | catálogo 14/7+7, ids únicos, normalização fail-closed |
| `lib/bots/__tests__/handle.test.ts` | slug estável, domínio interno, unicidade com sufixo, validação confinada |
| `lib/bots/__tests__/workspaceFiles.test.ts` | sanitização de caminho (traversal/absoluto/`.`/`..` recusados) e limites |
| `lib/bots/__tests__/network.test.ts` | guardas de envio (corpo/remetente/destinatário/arquivado/teto por missão), guardas de delegação (objetivo, bot ativo, profundidade), idempotência e persistência |
| `lib/chat/__tests__/botsToolRunner.test.ts` | detecção de intenção, delegação real com bot do diretório, recusa sem args e sem bots ativos |
| `app/api/bots/[id]/workspace/__tests__/workspaceRoute.test.ts` | 404 para outro dono, 409 arquivado, traversal recusado, gravação/remoção isolada |
| `lib/bots/__tests__/botInbox.test.ts` | fluxos integrados: inbox durável idempotente (usuário→bot vira missão `inbox:<id>` enfileirada + wake), anti-loop (drop na profundidade máxima), ciclo processed/failed, autoria de delegação (Nix→bot e bot A→bot B; missão alheia recusada), consulta da rede sinalizando `QUERY_FAILED` (nunca vira lista vazia), relatório do worker em sucesso E falha com idempotência e destinatário correto, isolamento cross-user; **recuperação da inbox**: enqueue falhando após o claim marca `failed` e NUNCA reporta `queued`, re-chamada repara (`repaired`), job existente é reusado sem re-enfileirar, `failed` defasado com job vivo é restaurado, mensagem processada nunca volta a `queued`, job `SUCCEEDED` fecha o ciclo pelo estado real da missão (processed/failed/queued-não-terminal), job `FAILED`/`CANCELLED` é re-enfileirado, falha de consulta do job é sinalizada sem tocar no estado, corrida de reparo reusa o job do vencedor, `dropped` nunca é reaberto; **relatório**: persiste com a missão no teto de 30 mensagens, é idempotente sob duas tentativas concorrentes (índice único 0039 simulado), campos gigantes são truncados por seção com todas as seções preservadas, falha temporária de banco sinaliza `PERSIST_FAILED` e o retry recupera, `CANCELLED`/`INCONCLUSIVE` geram relatório com estado real, rastreabilidade 0040: relatório da missão-filha registra `Missão-filha de: <pai> (papel: ...)` com destinatário = delegante real |
| `lib/runtime/tools/__tests__/botsSenderResolution.test.ts` | resolução de remetente fail-closed: executionId inexistente e execução de outro usuário → `SENDER_EXECUTION_NOT_FOUND` sem envio; falha de consulta → `SENDER_LOOKUP_FAILED` sem envio (nunca vira Nix); sem `executionId` → `nix_caller`; missão sem bot → `nix_execution` com `missionId`; missão de bot → remetente bot do diretório; `bots.status`/workspace falham fechados com execução inválida |
| `lib/runtime/tools/__tests__/botsWorkspaceTools.test.ts` | workspace durante a missão (leitura, escrita com `source='mission'`+`mission_id`, traversal recusado, isolamento por bot/usuário, `NO_MISSION_BOT`) e `bots.remember` (registro autorizado, `MEMORY_DISABLED`, conteúdo vazio recusado) |
| `lib/runtime/tools/__tests__/botsChildren.test.ts` | hierarquia 0040: Nix consulta a árvore com estados reais das filhas; com filha em execução NÃO consolida; todas terminais → consolidação sinalizada + falhas marcadas para redistribuição (idempotencyKey NOVA); sem filhas → orienta `bots.delegate`; ownership (missão alheia → `MISSION_NOT_FOUND` sem consultar a árvore); falha de consulta → `LOOKUP_FAILED` (fail-closed); sem missão no contexto → `NO_MISSION`; execução de bot usa a missão da execução como pai; execução inválida → recusa antes de qualquer consulta |
| `lib/bots/__tests__/runtime.test.ts` (novos blocos) | memórias ativas no contexto quando `memoryEnabled=true`; `memoryEnabled=false` exclui; orçamento (corte em 40); allowlist mapeia `bots.workspace.*`/`bots.remember` e não vaza para bots sem a capability |
| `lib/computer/__tests__/botSessions.test.ts` | 0041 ponta a ponta (store+manager): 3 bots reservam simultâneos; mesmo bot 2× tem exatamente 1 vencedor (sequencial e concorrente); duas instâncias no mesmo store; usuários distintos com mesmo bot id; expiração de lease→sweep→nova reserva; política genérica separada (bot não bloqueia genérica e vice-versa); fechar um bot não encerra outros; `closeForBot` cross-user=false; `durableViewForBot` cross-user=offline; `findLiveByBot` filtrado; controle humano por sessão; sobrevive a "reinício"; cota GREATEST sem duplicidade (5+7=12) e `QUOTA_EXHAUSTED`; fail-closed `PersistenceUnavailableError` em produção; Neon simulado: INSERT persiste `bot_id`, 2ª do mesmo bot→23505→`SESSION_LIMIT`, genérica única, `findLiveByBot` propaga falha, Resilient fail-closed |
| `lib/computer/__tests__/neonStore.test.ts` | control plane Neon com semântica 0041+0042: INSERT grava `bot_id`, conflito por escopo (bot vs genérico), `findLiveByBot`; **gate de reserva com `FOR UPDATE` (0042 — rodada 7)**: `INSERT ... SELECT ... FROM agents a WHERE ... FOR UPDATE OF a RETURNING a.id` — bot ativo do usuário reserva, bot arquivado/outro dono/inexistente → 0 linhas → `BOT_ARCHIVED` sem inserir, corrida (janela viva + arquivamento persistido → reserva seguinte recusada), respostas genéricas não afetadas; `getBotLifecycle` (SELECT `is_archived, status, lifecycle_generation`) propaga falha de consulta (fail-closed) e 0040 normaliza `isBotArchived` legado para geração 0 |
| `lib/computer/__tests__/reserveConfirmation.test.ts` | **confirmação de reserva pós-`createSession` (0042 — rodada 7)** com barreira controlada no provider: arquivamento persistido enquanto `createSession()` aguarda → navegador recém-criado é FECHADO, `reserve()` retorna `RESERVATION_CANCELLED` e não fica nada ativo (zero escritas duráveis); commit CAS mas registro vivo → `BOT_ARCHIVED`; falha de store durante a confirmação → `PERSISTENCE_UNAVAILABLE` sem declarar sucesso; happy path confirmado; `ensureSession` cancelado → `null`; falha física no descarte não ressuscita a reserva (registro permanece fechado); fallback legado `isBotArchived` sem `getBotLifecycle`; bot fantasma (registro/agent ausente) recusado |
| `lib/computer/__tests__/activationInvalidation.test.ts` | **janela de ativação local pós-confirmação (rodada 9)** com barreiras determinísticas: leitura de lifecycle em voo (stale) retida em barreira enquanto o arquivamento comita e o strict close fecha o registro → `reserve()` e `ensureSession` (re-attach) RECUSAM a ativação local (`RESERVATION_CANCELLED`/`null`, navegador descartado, registro permanece encerrado); `ensureSession` local não reanexa sessão cujo registro foi fechado pelo ciclo de vida (heartbeat encerra o navegador) e falha de heartbeat é fail-closed com convergência; **fencing do MemorySessionStore**: guard síncrona decide e escreve na mesma seção (nenhum microtask entre gate e close), guard assíncrona com fechamento concorrente durante a leitura → `already_closed`, geração divergente durante a leitura → `fencing_refused` com a sessão permanecendo viva, leitura STALE (guard captura a geração antes de suspender, o bot avana e a consulta só depois devolve o valor antigo) → o valor pré-yield NUNCA decide: re-leitura pós-await decide (fail-safe, sessão permanece viva) |
| `app/api/bots/[id]/computer/__tests__/route.test.ts` | rota do computador: 401/404 (nunca 403), arquivado→409 sem reservar, reserva com botId + criação/reuso da conversa real, `SESSION_LIMIT`→409 contextual, `QUOTA_EXHAUSTED`→402, persistência indisponível→503 sem abrir navegador, DELETE encerra só a sessão do bot e 404 sem sessão |
| `app/api/bots/[id]/monitor/__tests__/route.test.ts` | monitor da sala: sessão consultada sempre por (userId, botId), computador pelo bot com `streamUrl` pela conversa da sessão, offline sem tela falsa, `sessionError` explícito sem derrubar o monitor, missão corrente + childMissions (0040), missões de outro bot não aparecem, falha de banco→503 `MONITOR_FAILED` |
| `app/api/bots/[id]/__tests__/botIdRoute.test.ts` (bloco 0042) | ciclo de vida do bot FAIL-CLOSED com protocolo **commit CAS → captura → strict close com fencing → revert CAS por geração** (rastro de eventos `set:archived`/`set:active`/`capture`/`strict-close`/`archive-revert`): arquivar (DELETE ou PATCH) persiste com compare-and-swap e incrementa `lifecycle_generation`, captura a sessão viva DEPOIS do commit e encerra com fence de geração (uma operação antiga NÃO fecha sessão de geração mais recente — provado por fencing); falha do control plane (mesmo após 3 retries) reverte o arquivamento CAS pela geração capturada (0 linhas se transição concorrente venceu — nome/estado concorrente preservado) e responde 503 `COMPUTER_CONTROL_PLANE_UNAVAILABLE`; falha transitória é recuperada pelos retries; **idempotência**: arquivar/restaurar 2× é seguro (CAS exige estado de origem); **corrida arquivar × iniciar sessão** serializada pelo gate `FOR UPDATE` do banco (`BOT_ARCHIVED`→409, `RESERVATION_CANCELLED`→409); **arquivar um bot não afeta os computadores dos demais**; restaurar captura a sessão PRÉ-commit e nunca herda sessão antiga; restauração com falha de captura → 503 sem commit; bot de outro usuário → 404 e NUNCA encerra sessão alheia |
| `lib/computer/__tests__/closeLocalDurability.test.ts` | caminho REAL de fechamento local com store injetado (não mock de `closeForBot`): `store.close()` falhando → `closeForBot` rejeita, estado local mantido e linha viva no store; retry converge (idempotência); fechamento físico do navegador falhando ≠ insucesso durável (registro fechado no store manda); sem sessão viva → `false` (não erro); `closeAll` best-effort explícito (uma sessão falhando não impede as demais); heartbeat com registro não-vivo e store falho propaga e depois converge; isolamento entre bots (falha de um não contamina o outro) |
| `packages/db/drizzle/__tests__/migration0041.test.ts` | contrato estrutural do SQL: `bot_id` é a primeira operação (FK ON DELETE SET NULL); índices novos criados ANTES do drop do índice global (sem janela de concorrência); predicados parciais mutuamente exclusivos; trigger `close_bot_session_on_unlink` fecha sessão viva antes do NULL e existe antes do drop; idempotência de todos os statements (incl. par DROP/CREATE TRIGGER); rollback remove trigger primeiro e recria o gate da 0031; preflight documentado |
| `lib/computer/__tests__/store.test.ts` | Memory store: guard `isBotArchived` no `tryReserve` — bot arquivado → `BOT_ARCHIVED` sem inserir, bot ativo → reserva ok, sem guard → `SESSION_LIMIT` na 2ª reserva (semântica inalterada), guard não afeta reserva genérica |
| `lib/runtime/__tests__/pg/officeMigrations.pg.integration.test.ts` (PostgreSQL REAL, job `integration` do CI) | aplica a cadeia COMPLETA 0000→0042 em banco efêmero próprio, na ordem do journal, e valida no PostgreSQL: estrutura final (colunas, índices parciais únicos, trigger/função, índice global removido, `agents.lifecycle_generation` da 0042); 2 bots do mesmo usuário reservam sessões simultâneas em clients separados; mesmo bot → 23505 sequencial E na corrida (exatamente 1 vencedor); genérica única por instalação e convivendo com sessão de bot; fechar um bot não afeta o outro; DELETE do bot com sessão viva → trigger fecha como `expired` antes do SET NULL, histórico preservado, sem sessão genérica fantasma; hierarquia 0040 (FK `parent_mission_id`, `ON DELETE SET NULL` preserva a filha, consulta pela árvore); **gate FOR UPDATE + exclusão mútua com barreiras reais em 2 clients (0042 — rodada 7)**: SQL espelhando EXATAMENTE o `tryReserve` do store (10 params; cast `::uuid` só no gate) — (1) transação A segura o lock do arquivamento → reserva do bot BLOQUEIA (verificado por Promise.race de 500ms) → COMMIT → EvalPlanQual reavalia a linha mais recente → 0 linhas sem inserir → restaurar com CAS por geração reautoriza; (2) ROLLBACK da transição → a reserva bloqueada prossegue e insere; (3) corrida inversa (reserva vence a janela → arquivamento comita → novas reservas devolvem 0 linhas → sessão da janela é capturável pela strict close → revert CAS com geração stale aplica 0 linhas); (4) exclusividade 0041 mantida (2 reservas concorrentes do mesmo bot → 1 vencedor via 23505) |
## Limitações reais

- **Migration manual.** A 0036 não roda no deploy; enquanto não for aplicada no Neon, as rotas falham ao ler colunas novas. O código é compatível com linhas antigas (`kind='primary'` pelo default), mas não há rollback automatizado.
- **Sem RAG.** O conhecimento é injetado por truncagem simples (orçamento de 6 000 caracteres), sem embeddings nem busca semântica; entradas além do orçamento ficam de fora silenciosamente no prompt (o diagnóstico avisa quando o total estoura).
- **Migration manual.** A 0037 também é aditiva/idempotente e de aplicação manual; enquanto não for aplicada no Neon, as rotas de workspace/mensagens/memórias/tarefas/avatar falham ao ler as tabelas novas.
- **Memória funcional entre sessões, com orçamento simples.** `recallBotMemories` é injetada no contexto das missões e `bots.remember` registra fatos de trabalho; não há embeddings nem busca semântica — o recall é por recência dentro do orçamento (40 entradas).
- **Workspace é texto.** `bot_workspace_files` guarda conteúdo textual (200 KB por arquivo, 200 arquivos), acessível durante missões via `bots.workspace.*`; não há execução de código sobre esses arquivos no sandbox.
- **Migration manual.** A 0038 também é aditiva/idempotente e de aplicação manual; enquanto não for aplicada no Neon, o ciclo de inbox/relatório falha ao ler as colunas novas (`status`, `processing_mission_id`, `processed_at`) e as mensagens continuam sendo apenas persistidas.
- **Fechamento físico do navegador é best-effort controlado.** Em `closeLocal`, apenas o commit durável no control plane (`store.close`) é strict; o fechamento físico do navegador remoto, `renew` e `releaseChannel` são best-effort com log — a falha física é coberta pelo TTL/lease do provedor, que expira a sessão sem intervenção. Falha de control plane, por outro lado, propaga e bloqueia arquivamento/restauração (503).
- **Transição interrompida extrema.** Se o revert do arquivamento também falhar (janela minúscula de dupla falha de banco), o bot pode ficar com `is_archived` inconsistente com o estado de sessão; a recuperação é determinística: o sweep de lease fecha sessões vivas restantes e a próxima transição do bot (arquivar ou restaurar via UI) reconverge o estado — sem bloqueio permanente e sem sessão órfã.
- **Smoke em produção não foi executado.** Os fluxos de inbox/relatório/workspace foram verificados por testes com banco simulado e predicados reais; a validação ponta a ponta com Neon + worker real (`CRON_SECRET`) depende da aplicação das migrations e não foi rodada.
- **Arquivos enviados por upload:** avatares vão para o Vercel Blob (requer `BLOB_READ_WRITE_TOKEN` em produção); em ambiente sem o token o upload responde erro em vez de simular sucesso.
- **Um bot por conversa.** Não é possível trocar o bot no meio de um histórico: o Chat abre uma conversa nova. A conversa nunca é reatribuída automaticamente.
- **Sem credenciais próprias.** Bots usam os conectores OAuth da **conta** do usuário; não há token por bot. Um bot com `github` habilitado age com as credenciais do dono, sob os mesmos gates.
- **Sem cotas próprias.** O consumo continua contando na cota do plano do usuário; o modelo do bot respeita o tier liberado.
- **Sem publicação/compartilhamento.** Bots são privados ao dono; não há galeria pública, marketplace nem bot de organização. O máximo é `draft` (não publicado no hub) e arquivado.
- **Ferramentas locais não são isoladas por bot.** A allowlist cobre conectores, export e o fluxo de criação; `note`/`process` dependem das flags globais do runtime e não ganham sandbox exclusivo do bot.
- **Arquivar não apaga.** Não há exclusão física pela API; para remover de vez é necessário limpar no banco (o que devolve as conversas ao Nix via `ON DELETE SET NULL`).
- **Diagnóstico é estático.** `/test` não exercita modelo, conector nem ferramenta — o plano devolvido precisa ser executado manualmente no Chat.
- **Sem telemetria por bot.** Não existe métrica de uso/custo por bot; a observação é por conversa e pelo histórico do runtime.
