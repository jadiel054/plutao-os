/**
 * HUMANIZADOR CENTRAL DE ATIVIDADE (Fatia D / R8+R9) — um lugar só.
 *
 * Bateria completa da Fatia C: termos internos e JSON cru vazavam na
 * Atividade/quadro/timeline (waiting_human, checkpoint, human_control,
 * sandbox, "estado: erro", domínio .internal, browser_navigate,
 * payload JSON), porque cada tela sanitizava por conta própria — ou
 * não sanitizava. Toda projeção de atividade passa por aqui:
 * mensagens antigas, eventos, timeline, Execução, quadro e cards.
 * Payload bruto nunca é renderizado; detalhe expansível também é
 * humanizado (o cru fica no servidor/log).
 */
import { shortenUrlsInText, shortUrlForDisplay } from "./shortUrl";

const STATUS_TOKEN =
  /ACTION_OK|WAITING_HUMAN_(LOGIN|CHALLENGE|CONFIRMATION)|WAITING_LOGIN|MANUAL_LOGIN|GATE_PENDING|SESSION_(UNAVAILABLE|NOT_FOUND|CLOSED|EXPIRED)/;

/**
 * Chaves de dump interno de tela/tool (snapshot cru): title/text/
 * elements/href/screenshot/name/value nunca são conteúdo da tela —
 * são a leitura interna que o modelo ecoou (bateria #349, ML).
 */
const INTERNAL_JSON_KEY_PATTERN =
  /"(?:status|pageUrl|pageTitle|snapshot|snapshotText|elements|href|screenshot|title|text|name|value|label|role|index|inputType|placeholder|tool|capability|provider|gateId|runId|conversationId|botId|epoch|model|modelId|providerId|orgId)"\s*:/;

/** Nome humano de ferramenta/capacidade — nunca o identificador cru. */
const TOOL_LABELS: Record<string, string> = {
  browser_navigate: "abrir página",
  browser_click: "clicar na página",
  browser_type: "digitar na página",
  browser_snapshot: "ler a tela",
  browser_screenshot: "capturar a tela",
  browser_scroll: "rolar a página",
  browser_wait: "aguardar a página",
  browser_back: "voltar a página",
  browser_forward: "avançar a página",
  browser_reload: "recarregar a página",
  browser_evaluate: "inspecionar a página",
  browser_step: "passo no navegador",
  computer: "navegador",
  navigate: "abrir página",
  click: "clicar na página",
  type: "digitar na página",
  snapshot: "ler a tela",
  screenshot: "capturar a tela",
  scroll: "rolar a página",
};

export function humanizeToolName(raw: string | null | undefined): string {
  if (!raw) return "ação";
  const key = raw.trim().toLowerCase();
  if (TOOL_LABELS[key]) return TOOL_LABELS[key];
  // Identificador com underscore/ponto nunca vai cru: vira palavras.
  if (/^[a-z0-9]+([_.-][a-z0-9]+)+$/.test(key)) {
    return key.replace(/[_.-]+/g, " ");
  }
  return raw.trim();
}

/** Rótulo humano de estado interno (run/sessão/evento/missão). */
const STATE_LABELS: Record<string, string> = {
  waiting_human: "aguardando você",
  waiting_user: "aguardando você",
  waiting_approval: "aguardando sua aprovação",
  human_control: "sob seu controle",
  takeover: "sob seu controle",
  working: "trabalhando",
  running: "trabalhando",
  executing: "trabalhando",
  in_progress: "trabalhando",
  initializing: "inicializando",
  creating: "abrindo o navegador",
  reconnecting: "reconectando",
  ready: "conectado",
  completed: "concluído",
  complete: "concluído",
  done: "concluído",
  failed: "falhou",
  error: "falha",
  idle: "pronto para trabalhar",
  offline: "desligado",
  closed: "desligado",
  expired: "sessão encerrada",
  stopped: "parado",
  superseded: "substituída por um pedido novo",
  queued: "na fila",
  cancelled: "cancelado",
  canceled: "cancelado",
  resolved: "resolvido",
  pending: "pendente",
  available: "disponível",
  busy: "ocupado",
  standard: "padrão",
  supervised: "supervisionada",
  autonomous: "ampla",
  elevated: "elevada",
  full: "total",
  checkpoint: "ponto de retomada",
  checkpoints: "pontos de retomada",
  cofre: "conta guardada",
  allowlist: "lista de permitidos",
  sandbox: "ambiente isolado",
  write_gate: "confirmação antes de gravar",
  gate_pending: "aguardando sua aprovação",
  waiting_login: "esperando seu login",
  manual_login: "login manual",
  snapshot: "leitura da tela",
  screenshot: "captura da tela",
  fallback: "contingência",
  streaming: "transmissão",
  computer: "navegador",
  blocked: "bloqueado",
  verifying: "verificando resultado",
  planning: "planejando",
  understanding: "entendendo o pedido",
  correcting: "corrigindo",
  inconclusive: "inconclusivo",
  created: "criado",
  archived: "arquivado",
  draft: "rascunho",
  active: "ativo",
};

export function humanizeStateLabel(raw: string | null | undefined): string {
  if (!raw) return "";
  const key = raw.trim().toLowerCase();
  return STATE_LABELS[key] ?? humanizeToolName(raw);
}

function humanizeParsed(parsed: Record<string, unknown>): string | null {
  const status = typeof parsed.status === "string" ? parsed.status : "";
  const pageUrl = typeof parsed.pageUrl === "string" ? parsed.pageUrl : null;
  const pageTitle = typeof parsed.pageTitle === "string" ? parsed.pageTitle : null;
  const url = typeof parsed.url === "string" ? parsed.url : null;
  const action = typeof parsed.action === "string" ? parsed.action : null;
  if (status === "ACTION_OK" || (action && (url || pageUrl))) {
    const target = pageUrl ?? url;
    const where =
      pageTitle && target
        ? `${pageTitle} (${shortUrlForDisplay(target)})`
        : (pageTitle ?? (target ? shortUrlForDisplay(target) : null));
    if (where && (!action || /navigate|open|abrir/i.test(action))) {
      return `Abri ${where}. Veja na aba Computador.`;
    }
    const verb = action ? humanizeToolName(action) : "ação";
    return where
      ? `Concluí: ${verb} em ${where}. Veja na aba Computador.`
      : "Concluí a ação no meu computador. Veja na aba Computador.";
  }
  if (status === "WAITING_HUMAN_LOGIN") {
    return "Parei numa tela de login. Me diga o método pelo card seguro aqui na conversa que eu continuo.";
  }
  if (status || pageUrl || url) {
    return "Registrei o resultado da ação. Veja os detalhes na aba Execução.";
  }
  // Payload interno (chaves de tool/run/gate): nunca cru na tela.
  // JSON legítimo do conteúdo (exemplo de código) é preservado.
  const internalKeys = new Set([
    "tool", "capability", "provider", "input", "output", "summaryInput",
    "summaryOutput", "fullInput", "fullOutput", "checkpoint", "gate",
    "gateId", "runId", "conversationId", "botId", "epoch", "seq",
    "intervention", "observation", "detail", "error", "ok",
    // Dump de provedor/modelo nunca é conteúdo da tela.
    "model", "org", "organization", "modelId", "orgId", "providerId",
    // Dump de leitura de tela (snapshot cru ecoado pelo modelo):
    // elements/href/screenshot são internos por si; title/text/name/
    // value só em combinação de elemento/página (abaixo), para não
    // apagar exemplo de código legítimo com uma chave comum.
    "elements", "href", "screenshot", "snapshot", "snapshotText",
    "page", "inputType", "placeholder",
  ]);
  const keys = Object.keys(parsed);
  const has = (key: string) => keys.includes(key);
  const screenDump =
    has("elements") ||
    has("screenshot") ||
    has("snapshot") ||
    has("snapshotText") ||
    (has("title") && (has("text") || has("url"))) ||
    (has("name") && has("value")) ||
    (has("label") && (has("href") || has("role") || has("index"))) ||
    (has("index") && has("role")) ||
    (has("text") && has("elements"));
  if (screenDump) {
    const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
    return title
      ? `Li a tela “${title.slice(0, 80)}” no navegador. Veja na aba Computador.`
      : "Li a tela no navegador. Veja na aba Computador.";
  }
  if (keys.some((k) => internalKeys.has(k))) {
    return "Registrei o resultado da ação. Veja os detalhes na aba Execução.";
  }
  return null;
}

/** Array de elementos/dump interno (não é exemplo de código). */
function humanizeParsedArray(parsed: unknown[]): string | null {
  const objects = parsed.filter(
    (item): item is Record<string, unknown> =>
      Boolean(item) && typeof item === "object" && !Array.isArray(item)
  );
  if (objects.length === 0) return null;
  for (const item of objects) {
    const humanized = humanizeParsed(item);
    if (humanized) return humanized;
  }
  return null;
}

/** Remove/humaniza JSON embutido (objeto/array, inclusive truncado) com cara de tool/tela. */
export function scrubEmbeddedJson(text: string): string {
  let out = text;
  for (let guard = 0; guard < 8; guard++) {
    const brace = out.indexOf("{");
    const bracket = out.indexOf("[");
    const starts = [brace, bracket].filter((i) => i >= 0);
    if (starts.length === 0) break;
    const start = Math.min(...starts);
    // Pilha de fechamentos esperados, ciente de string/escape: array de
    // elementos vira uma unidade só (sem sobrar "[ ]" na tela).
    const stack: string[] = [];
    let end = -1;
    let inString = false;
    let escaped = false;
    for (let i = start; i < out.length; i++) {
      const ch = out[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") escaped = true;
      else if (ch === '"') inString = !inString;
      else if (!inString && (ch === "{" || ch === "[")) {
        stack.push(ch === "{" ? "}" : "]");
      } else if (!inString && (ch === "}" || ch === "]")) {
        if (stack[stack.length - 1] !== ch) break;
        stack.pop();
        if (stack.length === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) {
      // Snapshot truncado (corte no meio do JSON, sem fechamento):
      // com chave interna, o resto inteiro é dump — nunca vai cru.
      const rest = out.slice(start);
      if (STATUS_TOKEN.test(rest) || INTERNAL_JSON_KEY_PATTERN.test(rest)) {
        const title = rest.match(/"title"\s*:\s*"([^"]{1,80})"/)?.[1]?.trim();
        const replacement = /"(?:elements|snapshot|snapshotText|screenshot|href)"/.test(rest)
          ? title
            ? `Li a tela “${title}” no navegador. Veja na aba Computador.`
            : "Li a tela no navegador. Veja na aba Computador."
          : "Registrei o resultado da ação. Veja os detalhes na aba Execução.";
        return `${out.slice(0, start)}${replacement}`;
      }
      break;
    }
    const chunk = out.slice(start, end + 1);
    let replacement: string | null = null;
    try {
      const parsed = JSON.parse(chunk) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        replacement = humanizeParsed(parsed as Record<string, unknown>);
      } else if (Array.isArray(parsed)) {
        replacement = humanizeParsedArray(parsed);
      }
    } catch {
      replacement =
        STATUS_TOKEN.test(chunk) || INTERNAL_JSON_KEY_PATTERN.test(chunk)
          ? "Registrei o resultado da ação. Veja os detalhes na aba Execução."
          : null;
    }
    if (replacement === null) {
      const rest = scrubEmbeddedJson(out.slice(end + 1));
      return out.slice(0, end + 1) + rest;
    }
    out = `${out.slice(0, start)}${replacement}${out.slice(end + 1)}`;
  }
  return out;
}

/**
 * Termos internos → português simples, em qualquer texto de exibição.
 * Ordem importa: frases inteiras antes dos tokens soltos.
 */
const TERM_REPLACEMENTS: Array<[RegExp, string | ((match: string, ...groups: string[]) => string)]> = [
  // Host pelado de plataforma nomeada nunca vai cru (dashboard.*.kiwify.*).
  [/\b(em|no|na|de|da|do|para|pra)\s+dashboard\.(?:[a-z0-9-]+\.)*kiwify\.(?:com\.br|com)\b/gi, "na Kiwify"],
  [/\bdashboard\.(?:[a-z0-9-]+\.)*kiwify\.(?:com\.br|com)\b/gi, "Kiwify"],
  [/\bcomputador do bot\b/gi, "navegador"],
  // "Conectores indisponíveis" é afirmação falsa quando há conector
  // ligado: na tela vira o que de fato se sabe (não confirmado aqui).
  [/\bconectores indisponíveis\b/gi, "conexões não confirmadas aqui"],
  [/\bconector indisponível\b/gi, "conexão não confirmada aqui"],
  // Bateria E: termos internos que vazavam em cards/timeline/histórico.
  [/\bfontes da ferramenta\b/gi, "fontes consultadas"],
  [/\bfonte da ferramenta\b/gi, "fonte consultada"],
  [/\boperações de escrita\b/gi, "ações que alteram dados"],
  [/\boperação de escrita\b/gi, "ação que altera dados"],
  [/\bescritas externas\b/gi, "alterações externas"],
  [/\bescrita externa\b/gi, "alteração externa"],
  [/\bferramentas disponíveis\b/gi, "recursos que posso usar"],
  [/\bferramenta disponível\b/gi, "recurso que posso usar"],
  [/\besforço de raciocínio\b/gi, "tempo de pensamento"],
  // Nível de esforço é configuração do usuário: não se narra na tela
  // (nem como "pensamento equilibrado/rápido/aprofundado").
  [/\b(vou|indo|trabalhando|respondendo) no esforço (médio|medio|baixo|alto|máximo|maximo|máx|max)\b[,]?/gi, ""],
  [/\besforço (médio|medio|baixo|alto|máximo|maximo|máx|max)\b/gi, ""],
  [/\bo modelo não respondeu\b/gi, "não consegui concluir este passo"],
  [/\bmodelo não respondeu\b/gi, "não consegui concluir este passo"],
  [/\bfalha na chamada ao modelo\b/gi, "não consegui concluir este passo"],
  [/\bo servidor não confirmou\b/gi, "não consegui confirmar"],
  [/\bservidor não confirmou\b/gi, "não foi confirmado"],
  [/\ballowlist de terminal\b/gi, "comandos permitidos no terminal"],
  [/\ballowlist do bot\b/gi, "recursos permitidos do bot"],
  [/\bna allowlist\b/gi, "entre os permitidos"],
  [/\bda allowlist\b/gi, "dos permitidos"],
  [/\ballowlist auto-aprovada\b/gi, "permissões pré-aprovadas"],
  [/\ballowlist\b/gi, "lista de permitidos"],
  [/\bguardad[oa]s? no cofre\b/gi, "guardado com segurança"],
  [/\bguardar no cofre\b/gi, "guardar com segurança"],
  [/\bsalvar no cofre\b/gi, "salvar com segurança"],
  [/\bsalvo no cofre\b/gi, "salvo com segurança"],
  [/\bcofre de qual bot\b/gi, "conta de qual bot"],
  [/\bbot do cofre\b/gi, "bot da conta guardada"],
  [/\bcofre do bot\b/gi, "contas guardadas do bot"],
  [/\bcofre de ([A-ZÀ-Ö][\wÀ-ö-]*)/g, "contas guardadas de $1"],
  [/\bno cofre\b/gi, "com segurança"],
  [/\bdo cofre\b/gi, "da conta guardada"],
  [/\bcofre\b/gi, "conta guardada"],
  [/\bcheckpoints\b/gi, "pontos de retomada"],
  [/orçamento de passos\/tempo/gi, "limite desta rodada"],
  [/Bloqueio de Orçamento de Passos/gi, "Limite desta rodada"],
  [/agente executando/gi, "trabalhando"],
  [/\bcheckpointAt\b/g, "ponto de retomada"],
  [/\bruntime durável\b/gi, "execução salva"],
  [/\bruntime\b/gi, "execução"],
  [/\bcomputador:\s*waiting_human\s*[—-]\s*/gi, "Aguardando você: "],
  [/\bcomputador:\s*human_control\s*[—-]\s*/gi, "Sob seu controle: "],
  [/\bcomputador:\s*(working|idle|error|completed|initializing)\s*[—-]\s*/gi, ""],
  [/\bestado:\s*erro\b/gi, "computador com falha"],
  [/\bestado:\s*([a-z_]+)\b/gi, (_m: string, s: string) => humanizeStateLabel(s)],
  [/\bWAITING_HUMAN_(LOGIN|CHALLENGE|CONFIRMATION)\b/g, "aguardando você"],
  [/\bSESSION_(UNAVAILABLE|NOT_FOUND|CLOSED|EXPIRED)\b/g, "a sessão do navegador caiu"],
  [/\bACTION_OK\b/g, "ação concluída"],
  [/\bwaiting_human\b/gi, "aguardando você"],
  [/\bhuman_control\b/gi, "sob seu controle"],
  [/\bwaiting_user\b/gi, "aguardando você"],
  [/\bwaiting_approval\b/gi, "aguardando sua aprovação"],
  [/\bsem bot da conversa\b/gi, "escolha no card qual bot guarda o login"],
  [/\bcheckpoint\b/gi, "ponto de retomada"],
  // Confirmação antes de gravar (nunca "Write Gate" na tela).
  [/\bwrite[ _-]?gates\b/gi, "confirmações antes de gravar"],
  [/\bwrite[ _-]?gate\b/gi, "confirmação antes de gravar"],
  [/\bterminal sandbox\b/gi, "terminal isolado"],
  [/\bsandbox isolado\b/gi, "ambiente isolado"],
  [/\bsandbox\b/gi, "ambiente isolado"],
  // Autonomia crua em texto ("Autonomia: standard").
  [/\bautonomia:\s*standard\b/gi, "Autonomia padrão"],
  [/\bautonomia:\s*supervised\b/gi, "Autonomia supervisionada"],
  [/\bautonomia:\s*autonomous\b/gi, "Autonomia ampla"],
  [/\bstandard\b/gi, "padrão"],
  // Ferramenta solta em inglês vira Computador (capitalização da frase
  // é do chamador; aqui o termo nunca fica "computer" cru).
  [/(?<![\w./-])computer(?![\w/-]|\.[a-z])/gi, "computador"],
  [/\bbrowser_(navigate|click|type|snapshot|screenshot|scroll|wait|back|forward|reload|evaluate|step)\b/gi,
    (_m: string, verb: string) => humanizeToolName(`browser_${verb.toLowerCase()}`)],
  // Host interno do bot nunca aparece: é o computador dele, não um site.
  [/\b[a-z0-9-]+\.plutao\.internal\b/gi, "navegador"],
  [/\b[a-z0-9-]+\.internal\b/gi, "navegador"],
  // Restos #349 (ML/JSON/provedor): estados/ids internos soltos.
  [/\bWAITING_LOGIN\b/g, "esperando seu login"],
  [/\bMANUAL_LOGIN\b/g, "login manual"],
  [/\bGATE_PENDING\b/g, "aguardando sua aprovação"],
  [/\bwaiting_login\b/gi, "esperando seu login"],
  [/\bmanual_login\b/gi, "login manual"],
  [/\bgate_pending\b/gi, "aguardando sua aprovação"],
  [/\bwaiting_human_login\b/gi, "esperando seu login"],
  // Ids internos com valor: somem inteiros (nunca o valor cru na tela).
  [/\b(?:runId|gateId|conversationId|botId|messageId|modelId|providerId|orgId|run_id|gate_id)\s*[:=]\s*[^\s,;]+/g, ""],
  [/\b(?:runId|gateId|conversationId|botId|messageId|modelId|providerId|orgId)\s+[A-Za-z0-9][\w-]{3,}/g, ""],
  [/\b(?:runId|gateId)\b/g, "tarefa"],
  [/\bepoch\s*[:=]?\s*\d+\b/gi, ""],
  [/\bepoch\b/gi, ""],
  [/\bsnapshotText\b/g, "leitura da tela"],
  [/\bsnapshot da tela\b/gi, "leitura da tela"],
  [/\bsnapshot\b/gi, "leitura da tela"],
  [/\bscreenshot\b/gi, "captura da tela"],
  [/\bhref\s*=\s*[^\s)]+/gi, ""],
  [/\bhref\b/gi, "link"],
  [/\bdata:image\/[a-z+]+;base64,[A-Za-z0-9+/=]+/gi, "captura da tela"],
  [/\b(?:usedFallback|modelFallback|fallbackAttempted)\b/g, "contingência"],
  [/\bfallback de modelo\b/gi, "contingência de modelo"],
  [/\brota de fallback\b/gi, "rota de contingência"],
  [/\bfallback\b/gi, "contingência"],
  [/\b(?:durante o|no|em) streaming\b/gi, "respondendo"],
  [/\bstreaming\b/gi, "transmissão"],
  // Id de modelo/provedor solto nunca narra a tela: vira "modelo
  // escolhido" (sem duplicar quando já vem precedido de "modelo").
  [/\bmodelo\s+(?:[a-z]+\/)?(?:gpt-oss-\d+b|gpt-[a-z0-9]+(?:[.-][a-z0-9]+)*|grok-[a-z0-9]+(?:[.-][a-z0-9]+)*|gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*|claude-[a-z0-9]+(?:[.-][a-z0-9]+)*|llama-[a-z0-9]+(?:[.-][a-z0-9]+)*|deepseek-[a-z0-9]+(?:[.-][a-z0-9]+)*)\b/gi, "modelo escolhido"],
  [/\b(?:openai|groq|anthropic|xai|google)\/(?:gpt-oss-\d+b|gpt-[a-z0-9]+(?:[.-][a-z0-9]+)*|grok-[a-z0-9]+(?:[.-][a-z0-9]+)*|gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*|claude-[a-z0-9]+(?:[.-][a-z0-9]+)*)\b/gi, "modelo escolhido"],
  [/\b(?:gpt-oss-\d+b|gpt-[a-z0-9]+(?:[.-][a-z0-9]+)*|grok-[a-z0-9]+(?:[.-][a-z0-9]+)*|gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*|claude-[a-z0-9]+(?:[.-][a-z0-9]+)*|llama-[a-z0-9]+(?:[.-][a-z0-9]+)*|deepseek-[a-z0-9]+(?:[.-][a-z0-9]+)*)\b/gi, "modelo escolhido"],
  [/\bgate mantido\b/gi, "login ainda aguardando você"],
  [/\bgate\b/gi, "espera de login"],
  [/\bsuperseded\b/gi, "substituída por um pedido novo"],
  [/\brun_superseded\b/gi, "tarefa substituída por um pedido novo"],
];

export function humanizeActivityText(
  raw: string | null | undefined,
  opts: { maxLength?: number } = {}
): string {
  if (!raw) return "";
  let out = scrubEmbeddedJson(String(raw)).replace(/```[a-zA-Z0-9_-]*\n?/g, "");
  const hadEffortNarration = /\besforço (médio|medio|baixo|alto|máximo|maximo|máx|max)\b/i.test(out);
  for (const [pattern, replacement] of TERM_REPLACEMENTS) {
    out = out.replace(pattern, replacement as never);
  }
  out = shortenUrlsInText(out);
  if (hadEffortNarration) {
    // Resíduo da frase de configuração removida (vírgula órfã etc.).
    out = out.replace(/^[\s,;:—-]+/, "").replace(/\s+([,;:])\s*([.!?])/g, "$2");
  }
  out = out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
  if (opts.maxLength && out.length > opts.maxLength) {
    out = `${out.slice(0, Math.max(1, opts.maxLength - 1))}…`;
  }
  return out;
}

/** Preview de evento da conversa, pronto para qualquer tela. */
export function humanizeEventPreview(
  preview: string | null | undefined,
  opts: { maxLength?: number } = {}
): string {
  return humanizeActivityText(preview, opts);
}

/** Plataformas com nome masculino para a preposição do login. */
const MASCULINE_PLATFORMS = new Set(["Mercado Livre", "Mercado Pago", "TikTok Shop"]);

/** "da Kiwify" / "do Mercado Livre" — nome da plataforma, com preposição. */
export function loginPlatformPhrase(label: string | null | undefined): string {
  if (!label) return "";
  return MASCULINE_PLATFORMS.has(label) ? ` do ${label}` : ` da ${label}`;
}

/** "na Kiwify" / "no Mercado Livre". */
export function loginPlatformLocative(label: string | null | undefined): string {
  if (!label) return "";
  return MASCULINE_PLATFORMS.has(label) ? `no ${label}` : `na ${label}`;
}

/** Só a preposição: "da" (Kiwify) / "do" (Mercado Livre). */
export function loginPlatformPreposition(label: string | null | undefined): string {
  return label && MASCULINE_PLATFORMS.has(label) ? "do" : "da";
}
