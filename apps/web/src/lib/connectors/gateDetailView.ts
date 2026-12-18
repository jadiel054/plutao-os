/**
 * Descrição detalhada do card de aprovação (requisito do Jadiel,
 * 2026-12-13): cada ação explica o que faz, o que NÃO faz, qual
 * conta/recurso é afetado, se é reversível e quem pediu — gerado a
 * partir da capability + payload real do gate, nunca texto genérico
 * inventado. Capability desconhecida degrada para o resumo atual sem
 * fingir detalhe (`known: false`).
 *
 * Client-safe e pura: o servidor monta o detalhe a partir da linha do
 * gate (o payload bruto nunca vai ao cliente — só campos seguros
 * escolhidos aqui) e o card renderiza.
 */

export type WriteGateDetail = {
  /** true quando há descrição específica da capability. */
  known: boolean;
  /** O que a ação faz (frases curtas, uma por item). */
  does: string[];
  /** O que a ação explicitamente NÃO faz. */
  doesNot: string[];
  /** Conta/recurso afetado, quando identificável no payload/alvo. */
  account: string | null;
  /** Reversível ou não, em linguagem direta. */
  reversible: string;
  /** Quem pediu: Bot Loja (mandato), missão ou Nix no chat. */
  requestedBy: string;
};

export type WriteGateDetailInput = {
  provider: string;
  capability: string;
  target: string;
  summary: string;
  payload?: Record<string, unknown> | null;
  missionId?: string | null;
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function requestedBy(input: WriteGateDetailInput): string {
  const payload = input.payload ?? {};
  if (str(payload.botId)) {
    return payload.decidedBy === "mandate"
      ? "Bot Loja, dentro do mandato que você concedeu"
      : "Bot Loja";
  }
  if (input.missionId) return "Nix, executando uma missão";
  return "Nix, a partir do chat";
}

/** Nome canônico simples (sem importar o módulo de autonomia no cliente). */
function canonical(provider: string, capability: string): string {
  const p = provider.trim().toLowerCase();
  const cap = capability.trim();
  const raw = cap.toLowerCase().startsWith(`${p}.`) ? cap : `${p}.${cap}`;
  const aliases: Record<string, string> = {
    "github.push_files": "github.files.write",
    "github.branches_create": "github.branches.create",
    "github.prs_create": "github.prs.create",
  };
  return aliases[raw] ?? raw;
}

type DetailBuilder = (input: WriteGateDetailInput) => Omit<WriteGateDetail, "known" | "requestedBy">;

const BUILDERS: Record<string, DetailBuilder> = {
  "meta.instagram_publish_reel": (input) => {
    const payload = input.payload ?? {};
    const username = str(payload.accountUsername);
    return {
      does: [
        "Publica o vídeo aprovado como Reel na sua conta profissional do Instagram, via API oficial do Meta.",
        "A legenda vai com #publi, link de afiliado, preço datado e marcação de conteúdo gerado com ajuda de IA.",
      ],
      doesNot: [
        "Não publica nada além deste vídeo.",
        "Não mexe na sua conta do Mercado Livre nem gera link de afiliado.",
        "Não usa sua senha: o token fica cifrado no cofre do bot.",
      ],
      account: username ? `Instagram @${username.replace(/^@/, "")}` : "Sua conta profissional do Instagram",
      reversible:
        "Dá para apagar o Reel depois no Instagram, mas quem já viu, viu — trate como publicação de verdade.",
    };
  },
  "youtube.publish_short": (input) => {
    const payload = input.payload ?? {};
    const handle = str(payload.accountUsername) ?? str(payload.channelHandle);
    const publishAt = str(payload.publishAt);
    return {
      does: [
        publishAt
          ? "Envia o vídeo aprovado para o seu canal do YouTube como Short agendado (nasce privado e o YouTube publica na hora marcada)."
          : "Publica o vídeo aprovado como Short no seu canal do YouTube, via API oficial.",
        "A descrição vai com link de afiliado, #publi e marcação de IA e de promoção paga (afiliado).",
      ],
      doesNot: [
        "Não publica nada além deste vídeo.",
        "Não mexe na sua conta do Mercado Livre nem gera link de afiliado.",
        "Não usa sua senha do Google: a autorização fica cifrada no cofre do bot.",
      ],
      account: handle ? `YouTube @${handle.replace(/^@/, "")}` : "Seu canal do YouTube",
      reversible:
        "Dá para apagar ou deixar privado depois no YouTube Studio, mas quem já viu, viu — trate como publicação de verdade.",
    };
  },
  "github.files.write": (input) => {
    const payload = input.payload ?? {};
    const owner = str(payload.owner);
    const repo = str(payload.repo);
    const branch = str(payload.branch);
    const files = Array.isArray(payload.files) ? payload.files : [];
    const paths = files
      .map((file) =>
        file && typeof file === "object" ? str((file as Record<string, unknown>).path) : null
      )
      .filter((path): path is string => path !== null);
    return {
      does: [
        `Envia ${paths.length || "os"} arquivo(s) para o repositório${owner && repo ? ` ${owner}/${repo}` : ""}${branch ? `, na branch ${branch}` : ""}, em um commit.`,
        ...(paths.length ? [`Arquivos: ${paths.slice(0, 8).join(", ")}${paths.length > 8 ? ` e mais ${paths.length - 8}` : ""}.`] : []),
      ],
      doesNot: [
        "Não faz merge de nenhuma PR.",
        "Não publica deploy nem mexe em produção por si só.",
        "Não apaga arquivos que não estejam na lista.",
      ],
      account: owner && repo ? `GitHub ${owner}/${repo}` : input.target || null,
      reversible: "Reversível: o commit pode ser revertido depois no GitHub.",
    };
  },
  "github.prs.create": (input) => {
    const payload = input.payload ?? {};
    const owner = str(payload.owner);
    const repo = str(payload.repo);
    const head = str(payload.head);
    const base = str(payload.base);
    return {
      does: [
        `Abre uma pull request${owner && repo ? ` em ${owner}/${repo}` : ""}${head && base ? ` de ${head} para ${base}` : ""} para revisão.`,
      ],
      doesNot: [
        "Não faz merge: a PR fica aberta esperando sua decisão.",
        "Não altera o código da branch principal.",
      ],
      account: owner && repo ? `GitHub ${owner}/${repo}` : input.target || null,
      reversible: "Reversível: a PR pode ser fechada sem merge a qualquer momento.",
    };
  },
  "github.branches.create": (input) => {
    const payload = input.payload ?? {};
    const owner = str(payload.owner);
    const repo = str(payload.repo);
    const branch = str(payload.branch) ?? str(payload.name);
    return {
      does: [
        `Cria a branch${branch ? ` ${branch}` : ""}${owner && repo ? ` em ${owner}/${repo}` : ""} a partir do código atual.`,
      ],
      doesNot: ["Não altera a branch principal.", "Não faz merge nem deploy."],
      account: owner && repo ? `GitHub ${owner}/${repo}` : input.target || null,
      reversible: "Reversível: a branch pode ser apagada depois.",
    };
  },
  "github.repo_create": (input) => {
    const payload = input.payload ?? {};
    const name = str(payload.name);
    return {
      does: [`Cria um repositório novo no GitHub${name ? ` chamado ${name}` : ""}.`],
      doesNot: ["Não apaga nem altera repositórios existentes."],
      account: input.target || "Sua conta do GitHub",
      reversible: "Reversível: o repositório pode ser apagado depois nas configurações.",
    };
  },
  "vercel.deploy_create": (input) => ({
    does: ["Dispara um deploy na Vercel com o código atual do projeto."],
    doesNot: ["Não altera variáveis de ambiente nem domínios."],
    account: input.target || "Seu projeto na Vercel",
    reversible:
      "O deploy anterior continua acessível e dá para voltar a ele (rollback), mas o novo fica no ar até lá.",
  }),
  "supabase.sql_exec": (input) => ({
    does: ["Executa o SQL mostrado na prévia no banco do projeto Supabase."],
    doesNot: ["Não executa nada além do SQL da prévia."],
    account: input.target || "Seu projeto Supabase",
    reversible:
      "Pode NÃO ser reversível (ex.: apagar dados). Confira o SQL da prévia antes de aprovar.",
  }),
  "telegram.send_message": (input) => ({
    does: ["Envia a mensagem mostrada na prévia para o chat do Telegram configurado."],
    doesNot: ["Não envia para nenhum outro chat ou pessoa."],
    account: input.target || "Chat do Telegram configurado",
    reversible: "Mensagem enviada não volta — dá para apagar no Telegram, mas quem leu, leu.",
  }),
  "cloudflare.dns_record_create": (input) => ({
    does: ["Cria um registro DNS na sua conta Cloudflare."],
    doesNot: ["Não apaga registros existentes."],
    account: input.target || "Sua conta Cloudflare",
    reversible: "Reversível: o registro pode ser apagado depois (a propagação leva minutos).",
  }),
  "render.deploy_trigger": (input) => ({
    does: ["Dispara um deploy do serviço no Render."],
    doesNot: ["Não altera variáveis de ambiente."],
    account: input.target || "Seu serviço no Render",
    reversible: "Dá para voltar ao deploy anterior, mas o novo fica no ar até lá.",
  }),
  "render.env_set": (input) => ({
    does: ["Altera variável(is) de ambiente do serviço no Render."],
    doesNot: ["Não mostra o valor atual das variáveis."],
    account: input.target || "Seu serviço no Render",
    reversible: "Reversível salvando o valor anterior de volta; pode exigir redeploy.",
  }),
  "system.bots.create": (input) => {
    const payload = input.payload ?? {};
    const name = str(payload.name) ?? input.target;
    const purpose = str(payload.purpose);
    return {
      does: [
        `Cria o bot "${name}"${purpose ? ` com a missão de ${purpose}` : ""}, com espaço, chat e memória próprios.`,
        "Ele nasce com as ferramentas padrão e já aparece na sua lista de bots.",
      ],
      doesNot: [
        "Não cria nenhum outro bot nem altera os que já existem.",
        "Não guarda senhas nem logins: o cofre próprio dele chega numa próxima etapa.",
        "Não publica, não compra e não envia nada para fora do Plutão.",
      ],
      account: `Novo bot: ${name}`,
      reversible:
        "Dá para arquivar ou excluir o bot depois, na tela dele — nada aqui é irreversível.",
    };
  },
  "mcp.tool_call_write": (input) => {
    const payload = input.payload ?? {};
    const serverName = str(payload.serverName) ?? "servidor MCP registrado";
    const toolName = str(payload.toolName) ?? "ferramenta";
    return {
      does: [
        `Chama a ferramenta "${toolName}" do servidor MCP "${serverName}", que você registrou.`,
        "É código de terceiro: o Plutão envia os argumentos mostrados e registra o resultado.",
      ],
      doesNot: [
        "Não executa nenhuma outra ferramenta do servidor.",
        "Não envia sua credencial para outro lugar: ela vai só para esse servidor, cifrada em repouso.",
        "Não roda de novo sozinho: cada escrita pede um card novo.",
      ],
      account: input.target || serverName,
      reversible:
        "Depende da ferramenta do terceiro — trate como irreversível até provar o contrário.",
    };
  },
};

/**
 * Monta o detalhe do card. Capability conhecida → estrutura completa;
 * desconhecida → só o resumo, sem inventar faz/não-faz. Pura.
 */
export function describeWriteGate(input: WriteGateDetailInput): WriteGateDetail {
  const builder = BUILDERS[canonical(input.provider, input.capability)];
  if (!builder) {
    return {
      known: false,
      does: [input.summary],
      doesNot: [],
      account: input.target || null,
      reversible: "Não informado para esta ação — confira o resumo e a prévia antes de aprovar.",
      requestedBy: requestedBy(input),
    };
  }
  return { known: true, ...builder(input), requestedBy: requestedBy(input) };
}

/** Parser defensivo do detalhe vindo da API. Pura. */
export function parseWriteGateDetail(value: unknown): WriteGateDetail | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const strings = (entry: unknown): string[] =>
    Array.isArray(entry)
      ? entry.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
  const does = strings(raw.does);
  if (does.length === 0) return null;
  return {
    known: raw.known === true,
    does,
    doesNot: strings(raw.doesNot),
    account: typeof raw.account === "string" && raw.account ? raw.account : null,
    reversible: typeof raw.reversible === "string" ? raw.reversible : "",
    requestedBy: typeof raw.requestedBy === "string" ? raw.requestedBy : "",
  };
}

/**
 * Rótulo da barra de pendência acima do campo de mensagem. Sem
 * pendência → null (a barra some). Pura.
 */
export function pendingApprovalBarLabel(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  return count === 1
    ? "Uma tarefa precisa de análise"
    : `${Math.floor(count)} tarefas precisam de análise`;
}
