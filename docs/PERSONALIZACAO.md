# PERSONALIZACAO.md — área própria de Personalização

Documento da frente `feat/vision-personalization`. Descreve o modelo de dados,
as APIs, os estados da UI e as limitações reais da área `/personalizacao`.

Regra central: **nada é duplicado**. Aparência/fonte, perfil do agente, voz e
autonomia continuam sendo os mesmos componentes de Configurações; a área nova
apenas os reúne com personas, identidade efetiva e preferências de Chat.

---

## 1. Superfície

| Rota | Arquivo | Função |
|---|---|---|
| `/personalizacao` | `apps/web/src/app/(app)/personalizacao/page.tsx` | Página com abas `aparencia`, `identidade`, `personas`, `voz`, `comportamento`, `chat` |

A navegação (Header/MobileNav) **não** foi alterada por esta frente: a
integração do link será feita pela frente principal.

Componentes (`apps/web/src/components/personalization/`):

| Componente | Reaproveita | Persiste em |
|---|---|---|
| `AppearancePersonalization` | `SettingsAppearanceSection` (escala de fonte) | `appearance` (fontScale/theme/accent) + `localStorage` via `lib/appearance` |
| `IdentityPersonalization` | `SettingsProfileSection` | `agents` (PUT `/api/agent`) + `agentAvatar` nas preferências |
| `PersonasSection` | — | `personas` + `activePersonaId` |
| `BehaviorPersonalization` | `SettingsAutonomySection` | `autonomyMode`; lê Write Gates reais em `/api/gates` |
| `ChatPreferencesSection` | — | `chat` (greeting/suggestions/display) |
| Voz (aba) | `SettingsVoiceSection` (sem alteração) | `voice` |
| `PersonaAvatar` | — | só presets locais |

---

## 2. Modelo de preferências (por usuário)

Gravado em `users.preferences` (jsonb) e validado por
`apps/web/src/lib/preferences/personalization.ts` (módulo puro, usado no
servidor **e** no cliente).

```ts
type Preferences = {
  voice?: {...};               // já existia
  notifications?: {...};       // já existia
  model?: { autoFallback?: boolean }; // já existia
  appearance?: {
    fontScale?: "small" | "default" | "large" | "xlarge";
    theme?: "dark" | "light" | "system";          // novo
    accent?: "turquesa" | "azul" | "violeta" | "ambar" | "rosa" | "verde"; // novo (allowlist)
  };
  autonomyMode?: "standard" | "elevated" | "full"; // já existia
  onboarding_seen?: boolean;
  personas?: AgentPersona[];   // novo — até 12
  activePersonaId?: string | null; // novo — precisa existir em `personas`
  agentAvatar?: PersonaAvatarId | null; // novo — preset allowlist
  chat?: {                     // novo
    greeting: string | null;
    suggestions: string[];     // até 4, 80 chars cada
    display: { showTimestamps: boolean; showSuggestions: boolean; compactMessages: boolean };
  };
};

type AgentPersona = {
  id: string;            // slug [a-z0-9_-]{1,64}
  name: string;          // ≤ 60
  identity: string;      // ≤ 240 (vazio = usa a do perfil base)
  personality: string | null; // ≤ 800
  avatar: PersonaAvatarId;
  createdAt: number | null;
};
```

### Regras de sanitização (servidor)

- Texto livre: remove C0/C1, zero-width e BOM; `trim`; colapsa espaços
  (multilinha preserva no máximo 12 linhas); trunca no limite do campo.
- `personas`: precisa ser lista; > 12 → **400**; entradas inválidas são
  descartadas; ids são normalizados para minúsculo e duplicados mantêm o
  primeiro.
- `activePersonaId`: aceita `null` (limpar) ou slug; se não existir na lista
  **final** do merge → **400**. Ao trocar a lista sem informar a ativa, a
  ativa só é mantida se ainda existir; senão vira `null`.
- `appearance.theme/accent/fontScale`: allowlist. Hex livre, `url(...)` ou
  qualquer valor arbitrário → **400** (evita injeção de CSS).
- `chat`: no máximo 4 sugestões (senão 400), sugestões vazias/duplicadas são
  removidas, `display` mescla com os defaults.
- `agentAvatar`: só presets (`nix`, `orbita`, `chama`, `lumen`, `floresta`,
  `mono`). Nunca URL externa.

### Merge não destrutivo

`mergePreferencePatch(current, patch)` garante que um PATCH parcial **nunca**
apaga outras preferências:

- `voice`, `notifications`, `appearance`, `model` e `chat` mesclam por chave;
- `chat.display` mescla por campo;
- `personas` é substituição atômica da lista (contrato explícito);
- chaves desconhecidas de outras frentes são preservadas.

---

## 3. APIs

### `GET /api/user/preferences`

Retorna `{ preferences, preferredModel }` **normalizados na leitura**
(`normalizeStoredPreferences`): dados antigos/corrompidos não quebram a UI,
personas inválidas são filtradas, `activePersonaId` órfão vira `null` e chaves
de outras frentes permanecem intactas.

### `PATCH /api/user/preferences`

Aceita (todos opcionais):

```json
{
  "voice": {...},
  "notifications": {...},
  "appearance": { "theme": "light", "accent": "violeta", "fontScale": "large" },
  "model": {...},
  "autonomyMode": "elevated",
  "onboarding_seen": true,
  "personas": [ ... ],
  "activePersonaId": "trabalho",
  "agentAvatar": "lumen",
  "chat": { "greeting": "...", "suggestions": ["..."], "display": { "compactMessages": true } },
  "preferredModel": "groq/gpt-oss-120b"
}
```

Erros: `400` para payload inválido/limite excedido/persona ativa inexistente;
`401` sem sessão; `500` para falha de banco.

### `GET /api/agent`

Retorna:

```json
{
  "agent": { "name": "...", "identity": "...", "personality": "..." },   // perfil BASE (agents)
  "effective": { "name": "...", "identity": "...", "personality": "...", "personaId": "trabalho|null", "avatar": "orbita|null" }
}
```

`effective` é a identidade com a persona ativa aplicada. A aba Identidade edita
o perfil **base**; a persona ativa é editada na aba Personas.

### `PUT /api/agent`

Sanitiza `name` (≤ 60, obrigatório se enviado), `identity` (≤ 240) e
`personality` (≤ 800). `null`/ausente = não mexe; string vazia/espaços = limpa.

---

## 4. Identidade efetiva e Chat

`loadEffectiveAgentIdentity(userId)` (`apps/web/src/lib/agente/identity.ts`)
resolve: perfil base (`agents`) + persona ativa (`users.preferences`).

- A persona sobrepõe **apenas** os campos que define; campo vazio continua
  vindo do perfil base.
- Sem persona válida o resultado é idêntico ao `loadAgentIdentity` (zero
  regressão de prompt; o perfil default continua gerando exatamente
  `NIX_IDENTITY`).

**Mudança mínima no Chat** (`apps/web/src/app/api/chat/route.ts`): a chamada
`loadAgentIdentity(user.id)` virou `loadEffectiveAgentIdentity(user.id)` e o
import correspondente. Nada mais no arquivo mudou — em particular, o parsing do
body e qualquer `botId` de outras frentes não foram tocados.

**UI**: `/chat` usa `d.effective ?? d.agent` (2 linhas) para exibir nome e
identidade efetivos no `WelcomeHero` e nos textos de "trabalhando…". A aba
Identidade de `/personalizacao` mostra a prévia da identidade efetiva.

---

## 5. Estados da UI

| Estado | Comportamento |
|---|---|
| Carregando | texto "Carregando personalização…" (sem skeleton falso) |
| Sem sessão | redirect para `/login` |
| Sem preferências gravadas | defaults (`theme: dark`, `fontScale: default`, `personas: []`, `chat` padrão) |
| Falha de leitura | toast de erro; aba continua editável (salvar mostra o erro do servidor) |
| Persona ativa | badge "ATIVA", prévia na Identidade e nome efetivo no Chat |
| Lista cheia (12 personas) | botão "Nova persona" desabilitado |
| Write Gates | lista real de pendências (`/api/gates`) ou "não foi possível consultar" |

Tema/acento/fonte são aplicados imediatamente (`writeAppearancePrefs`) e também
gravados no servidor; um PATCH que falhe mostra o erro e não finge sucesso.

---

## 6. Limitações conhecidas

1. **Preferências de Chat** (`greeting`, `suggestions`, `display`) são
   persistidas e expostas via API, com prévia na aba Chat. A aplicação visual
   dentro da tela do Chat (substituir a saudação padrão e os chips) fica como
   integração pendente da frente de Chat — não foi simulada.
   A própria aba Chat declara isso na tela (“a aplicação na tela inicial do Chat
   é integração pendente — esta área não simula o efeito”) e rotula a prévia
   como “somente nesta tela”.
2. **Missões/MCP** continuam usando `loadAgentIdentity` (perfil base); a persona
   ativa vale para o Chat. Estender para o runtime é decisão separada.
3. **Concorrência**: personas são gravadas como substituição atômica da lista;
   duas abas editando ao mesmo tempo podem sobrescrever uma à outra (sem lock
   otimista).
4. **Avatar**: apenas presets locais; upload de imagem não existe.
5. **Idioma/densidade**: continuam apenas no `localStorage` (comportamento
   anterior de Configurações), não no jsonb do usuário.
