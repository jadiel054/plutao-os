# NAVEGADOR.md — workspace do Navegador (Chromium remoto)

Documento da frente `feat/vision-personalization`. Descreve `/navegador`, o
estado bloqueado quando o provedor não está configurado, as APIs reutilizadas e
as limitações reais.

Regra central: **nada é simulado**. Sem provedor configurado a página mostra o
que falta e não abre nada; com provedor configurado, tudo o que aparece vem de
uma sessão real do control plane (`computer_sessions`) e do screencast CDP.

---

## 1. O que é

`/navegador` (`apps/web/src/app/(app)/navegador/page.tsx`) é o workspace do
Computador do Plutão para uso direto pelo usuário:

- lista de sessões (vivas e histórico recente);
- criação de sessão com URL inicial;
- status real, cota mensal e plano de persistência;
- tela ao vivo e captura de evidência por frame;
- ações: abrir, pausar o agente (assumir controle), devolver ao agente e
  encerrar.

Componentes:

| Arquivo | Papel |
|---|---|
| `apps/web/src/components/computer/BrowserSessionWorkspace.tsx` | tela ao vivo (SSE), navegação, evidências, controle e encerramento |
| `apps/web/src/lib/computer/workspace.ts` | helpers puros: status do provedor, separação live/histórico, rótulos |
| `apps/web/src/app/api/computer/workspace/route.ts` | estado do workspace (provedor, persistência, cota, sessões) |

O `RealComputerView` do Chat foi mantido como está — o workspace tem seu próprio
componente porque expõe barra de URL e captura de evidência, que o card do Chat
não oferece.

---

## 2. Modelo de sessão (existente, reutilizado)

A sessão é do **Computador do Plutão** e pertence a uma **conversa** — é o
contrato das APIs já existentes (`/api/computer/[conversationId]/…`). O
workspace respeita isso: ao abrir, o usuário escolhe uma conversa existente ou
deixa o padrão **“Nova conversa ‘Navegador’”**, criada via `POST /api/conversations`.

| Conceito | Onde vive | Observação |
|---|---|---|
| Metadados da sessão (status, controller, lease, cota, canal) | tabela `computer_sessions` via `SessionStore` | fonte durável entre instâncias |
| Canal vivo do Chromium (CDP/screencast) | instância que abriu a sessão | outra instância só assume quando o lease expira |
| Tela e input | proxy autenticado do Plutão | token/endpoint do provedor nunca chegam ao browser |
| Evidência | frames do screencast | em memória nesta tela (ver limitações) |

---

## 3. APIs

### Novo: `GET /api/computer/workspace`

```json
{
  "provider": {
    "kind": "browserless | self-hosted",
    "configured": true,
    "missingEnvNames": ["BROWSERLESS_API_TOKEN"],
    "message": "…",
    "limits": { "maxSessionMs": 120000, "maxConcurrentSessions": 1, "monthlyBudgetUnits": 1000, "notes": ["…"] }
  },
  "persist": { "mode": "neon | memory", "degraded": false },
  "quota": { "unitsUsed": 12, "unitsBudget": 1000 },
  "live": [ { "id", "conversationId", "status", "provider", "controller", "createdAt", "leaseExpiresAt", "unitsUsed", "closedAt" } ],
  "recent": [ … ],
  "persistence": { "available": false, "message": "…" }
}
```

- Nunca devolve token, endpoint do provedor nem dono de canal.
- `configured` vem do provedor real (`provider.isConfigured()`), não de um
  palpite; `missingEnvNames` lista **apenas nomes** de variáveis ausentes.
- `503` + `persistence.available=false` quando o control plane durável não está
  disponível (tabela ausente ou banco inacessível) — em produção nenhuma sessão
  real é aberta nesse estado.

Para isso, `SessionStore` ganhou `listByUser(userId, limit)` (memória, Neon e
wrapper resiliente) e `ComputerSessionManager.listUserSessions(userId, limit)`.

### Reutilizadas (sem mudança de contrato)

| Rota | Uso no workspace |
|---|---|
| `POST /api/conversations` | cria a conversa “Navegador” quando nenhuma é escolhida |
| `POST /api/computer/:conversationId/session` | abre/reserva a sessão (gate de 1 por instalação + cota) |
| `GET /api/computer/:conversationId/session` | status, controller, lease, units, canal |
| `DELETE /api/computer/:conversationId/session` | encerra a sessão |
| `POST /api/computer/:conversationId` `{action:"takeover"|"release"}` | pausa o agente / devolve o controle |
| `POST /api/computer/:conversationId/session/input` | navegação (`kind:"navigate"`) com guard de URL |
| `GET /api/computer/:conversationId/screen/stream` | frames de screencast (SSE) |

Fluxo de **Abrir**:

1. cria a conversa (se necessário);
2. `POST …/session` (recusa honesta se o provedor não estiver configurado);
3. `POST …/` `takeover` — controle humano = agente pausado;
4. `POST …/session/input` `{kind:"navigate", url}` quando há URL inicial **e o
   takeover foi confirmado** — sem controle humano confirmado nada é enviado e
   o aviso diz que a URL inicial foi ignorada.

Cada passo reporta o erro real recebido; nenhum é pulado silenciosamente.

---

## 4. Estados da página

| Estado | O que a tela mostra |
|---|---|
| Provedor **não configurado** | painel “Navegador bloqueado”: provedor ativo, **nomes** das variáveis que faltam, limites e a frase “Nenhuma sessão foi aberta e nada aqui é simulado.” Nenhum botão de abrir. |
| Estado do workspace **ilegível** (rede/erro na API) | mesmo painel bloqueado, mas com “Não foi possível consultar o estado do navegador — nada foi aberto.”: a página não afirma que o provedor está sem configuração quando não conseguiu consultá-lo. |
| Control plane indisponível (`503`) | mesmo painel bloqueado com a mensagem de persistência; lista de sessões vazia |
| Operacional, sem sessão | formulário de abertura (conversa + URL inicial) e cota |
| Sessão `creating`/`ready`/`reconnecting` | workspace com tela ao vivo, barra de URL, “Pausar agente e assumir”, “Devolver ao agente”, “Encerrar sessão”, “Capturar evidência” |
| Sessão `ready` sem frame ainda | “Sessão pronta — aguardando o primeiro frame do navegador…” (não confunde com “sem sessão”) |
| Canal em outra instância | aviso “aguarde o lease expirar (≈30s)” e sem tela até assumir |
| Control plane degradado (memória) | aviso de garantias reduzidas |
| Sessão encerrada/expirada | aparece no histórico recente com status real |

“Capturar evidência” só funciona com um frame recebido: sem frame, mostra
“Nenhum frame recebido ainda — sem evidência para capturar”.

---

## 5. Segurança

- Toda rota exige sessão e ownership da conversa; segredos ficam no servidor.
- Navegação passa por `assertPublicHttpUrl` no **servidor** (e o mesmo guard é
  usado no cliente para feedback imediato): só `http/https` público; loopback,
  rede privada, link-local/metadata e esquemas perigosos são bloqueados.
- Input humano exige controle humano confirmado no plano durável (CAS), com
  lock de ação renovável e fencing token.
- Controle agente × humano é exclusivo; a devolução é recusada com ação em voo.

---

## 6. Limitações conhecidas

1. **Plano Free do Browserless**: sessão de ~2 min, 1 navegador por vez e cota
   mensal (~8h). Reconectar abre um navegador **novo** — o estado do navegador
   não é preservado (o que sobrevive é o sandbox da conversa).
2. **Evidências** ficam em memória nesta tela (máximo 3 frames por sessão) e
   somem ao recarregar; não há upload para storage nesta frente.
3. **Pausar** significa “assumir o controle humano” (o agente deixa de agir),
   não congelar o Chromium.
4. **Sessão por conversa**: não há sessões “soltas” — o contrato do control
   plane é por `conversationId`.
5. **Instâncias**: uma sessão aberta em outra instância só aparece como tela
   quando o lease do canal expirar.
6. **`docs/BROWSER_CAPABILITY.md`** descreve a política/contrato da Browser
   Capability (de 17/09, quando não havia backend). O backend real hoje é
   `apps/web/src/lib/computer/*` (Browserless/self-hosted); este documento é a
   referência para o workspace operacional.

---

## 7. Testes

`apps/web/src/lib/computer/__tests__/workspace.test.ts` cobre o contrato desta
frente sem rede:

- provedor sem token/endpoint → bloqueado, com o nome da variável que falta e
  sem vazar valores;
- `reserve` recusa com `PROVIDER_UNCONFIGURED` e não cria sessão;
- listagem por usuário isola sessões, separa vivas do histórico e não expõe
  canal;
- `ComputerSessionManager.listUserSessions` devolve o resumo durável usado pela
  rota.
