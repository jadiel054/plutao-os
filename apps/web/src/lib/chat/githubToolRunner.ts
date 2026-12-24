import { runGithub } from "@/lib/runtime/tools/github";
import { getDb } from "@/lib/db";
import { missions } from "@plutao/db";
import { eq, and } from "drizzle-orm";
import { parseEvidence, type EvidenceItem } from "@/lib/missions/ownership";
import { classifyToolEvidence } from "@/lib/missions/evidenceTrust";
import { sanitizeText } from "@/lib/security/sanitize";

export type ToolCallTrace = {
  id: string;
  provider: "github";
  capability: string;
  input: Record<string, unknown> | string;
  output: string;
  status: "ok" | "error";
  durationMs: number;
  timestamp: string;
};

export type GitHubToolExecutionResult = {
  executed: boolean;
  missingArgs?: boolean;
  capability?: string;
  trace?: ToolCallTrace;
  contextText?: string;
  suggestedFollowUps?: Array<{ id: string; label: string; prompt: string }>;
};

export const GITHUB_REQUIRED_ARGS: Record<string, string[]> = {
  repos_list: [],
  repo_get: ["owner", "repo"],
  issues_list: ["owner", "repo"],
  issues_get: ["owner", "repo", "number"],
  pulls_list: ["owner", "repo"],
  "github.prs.list": ["owner", "repo"],
  prs_list: ["owner", "repo"],
  actions_list: ["owner", "repo"],
  repo_create: ["name"],
  push_files: ["owner", "repo", "files"],
  "github.files.write": ["owner", "repo", "files"],
  "github.branches.list": ["owner", "repo"],
  branches_list: ["owner", "repo"],
  "github.branches.create": ["owner", "repo", "branch"],
  branches_create: ["owner", "repo", "branch"],
  "github.prs.create": ["owner", "repo", "title", "head", "base"],
  prs_create: ["owner", "repo", "title", "head", "base"],
  "github.prs.get": ["owner", "repo", "number"],
  prs_get: ["owner", "repo", "number"],
  "github.code.search": ["owner", "repo", "query"],
  code_search: ["owner", "repo", "query"],
  "github.tree": ["owner", "repo"],
  tree: ["owner", "repo"],
};

export type GitHubToolPlan = {
  action: string;
  owner?: string;
  repo?: string;
  issueNumber?: number;
  name?: string;
  private?: boolean;
  description?: string;
  files?: Array<{ path: string; content: string }>;
  message?: string;
  branch?: string;
  from_branch?: string;
  title?: string;
  body?: string;
  head?: string;
  base?: string;
  query?: string;
  tree_sha?: string;
};

function extractRepoNameCandidate(text: string): string | undefined {
  const EXCLUDED = new Set([
    "github", "repo", "repos", "reposit", "repositorio", "repositório",
    "publico", "público", "privado", "private", "com", "um", "uma", "no", "na",
    "nos", "nas", "do", "da", "dos", "das", "para", "por", "em", "de", "o", "a",
    "os", "as", "meu", "minha", "meus", "minhas", "seu", "sua", "seus", "suas",
    "nosso", "nossa", "nossos", "nossas",
    "projeto", "projetos", "crescimento", "analise", "análise",
    "expansao", "expansão", "ideia", "ideias", "auditoria", "overview", "me",
    "fala", "sobre", "como", "expandir", "melhorar", "evoluir"
  ]);

  const patterns = [
    /(?:chamado|nome|named?)\s+["']?([a-zA-Z0-9_.-]+)["']?/i,
    /(?:criar|create|preciso|quero)\s+(?:de\s+)?(?:um\s+)?(?:reposit[oó]rio|repo)\s+(?:p[uú]blico\s+|privado\s+)?(?:chamado\s+)?["']?([a-zA-Z0-9_.-]+)["']?/i,
    /(?:ideias?\s+(?:de\s+)?crescimento|an[aá]lise|analisa|analisar|expans[aã]o|expandir|auditoria|auditar|overview|resumo|status|detalhes?|sobre|fala\s+sobre|me\s+fala\s+sobre)\s+(?:(?:para|do|da|de|o|a|os|as|sobre|no|na|nos|nas|projeto|repo|reposit[oó]rio)\s+)*["']?([a-zA-Z0-9_.-]+)["']?/i,
    /(?:para|do|da|de|sobre|no|na)\s+(?:(?:o|a|os|as|repo|reposit[oó]rio|projeto)\s+)*["']?([a-zA-Z0-9_.-]+)["']?/i,
    /(?:reposit[oó]rio|repo|projeto)\s+(?:p[uú]blico\s+|privado\s+)?(?:no\s+github\s+)?(?:chamado\s+)?["']?([a-zA-Z0-9_.-]+)["']?/i,
    /(?:para|do|da|de|sobre)\s+["']?([a-zA-Z0-9_.-]+)["']?(?:\s+no\s+github)?/i,
  ];

  for (const re of patterns) {
    const m = text.match(re);
    if (m?.[1] && m[1].length >= 2) {
      const candidate = m[1].toLowerCase().replace(/[.,!?:;]$/, "");
      if (!EXCLUDED.has(candidate)) {
        return m[1].replace(/[.,!?:;]$/, "");
      }
    }
  }
  return undefined;
}

function extractReadmeContent(text: string): string | null {
  const quoted = text.match(/README\.md[^"'\n]{0,80}["']([^"']{3,2000})["']/i);
  if (quoted?.[1]) return quoted[1].trim();
  const dizendo = text.match(/(?:dizendo|texto|conte[uú]do|com o texto)\s+["']?([^"'\n.]{8,500})/i);
  if (dizendo?.[1]) return dizendo[1].trim();
  if (/readme/i.test(text) && /plut[aã]o/i.test(text)) {
    const m = text.match(/dizendo\s+que\s+(.{8,400})/i);
    if (m?.[1]) return m[1].replace(/[.\s]+$/, "").trim();
  }
  return null;
}

export function detectGitHubToolAction(text: string, defaultOwner?: string | null): GitHubToolPlan | null {
  const t = text.toLowerCase();

  const fullRepoMatch = text.match(/\b([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)\b/);

  const isGithubIntent =
    t.includes("github") ||
    t.includes("repo") ||
    t.includes("reposit") ||
    t.includes("issue") ||
    t.includes("pull") ||
    t.includes("pr ") ||
    t.includes("prs") ||
    t.includes("readme") ||
    t.includes("commit") ||
    t.includes("push") ||
    t.includes("branch") ||
    t.includes("código") ||
    t.includes("codigo") ||
    t.includes("árvore") ||
    t.includes("arvore") ||
    /\b(action|workflow|pipeline|tree|search)\b/.test(t) ||
    Boolean(fullRepoMatch) ||
    /\b(crescimento|expans[aã]o|expandir|analis|an[aá]lise|auditoria|overview)\b/.test(t);

  if (!isGithubIntent) {
    return null;
  }

  let action: string | null = null;
  let owner: string | undefined = defaultOwner ?? undefined;
  let repo: string | undefined = undefined;
  let issueNumber: number | undefined = undefined;
  let name: string | undefined = undefined;
  let isPrivate: boolean | undefined = undefined;
  let description: string | undefined = undefined;
  let files: Array<{ path: string; content: string }> | undefined = undefined;
  let commitMessage: string | undefined = undefined;
  let branch: string | undefined = undefined;
  let from_branch: string | undefined = undefined;
  let title: string | undefined = undefined;
  let body: string | undefined = undefined;
  let head: string | undefined = undefined;
  let base: string | undefined = undefined;
  let query: string | undefined = undefined;
  const tree_sha: string | undefined = undefined;

  if (fullRepoMatch) {
    owner = fullRepoMatch[1];
    repo = fullRepoMatch[2];
  }

  const named = extractRepoNameCandidate(text);
  if (!repo && named) {
    repo = named;
  }

  const wantsAnalysis =
    /\b(analis|an[aá]lise|crescimento|expans[aã]o|expandir|ideias?|sugest[oõ]es|auditoria|overview|resumo|status|detalhe|detalhes|sobre|info|informa[çc][oõ]es)\b/.test(t) ||
    /fala\s+sobre/i.test(t) ||
    /como\s+(melhorar|evoluir|expandir)/i.test(t);

  const listOnly =
    /\b(listar|liste|mostrar|mostre|quais\s+(s[aã]o\s+)?(os\s+)?(meus\s+)?repos|meus\s+reposit)/.test(t);

  const wantsCreateRepo =
    !listOnly &&
    /\b(reposit[oó]rio|repo)\b/.test(t) &&
    (/\b(criar|create|novo|gerar|gere|montar|monte|provisionar)\b/.test(t) ||
      /\b(preciso|quero|necessito)\b/.test(t) ||
      (/\bchamado\b/.test(t) && /\b(p[uú]blic|public|privado|private)\b/.test(t)) ||
      (/\breadme\b/.test(t) && /\bchamado\b/.test(t)));

  const wantsPush =
    !wantsCreateRepo &&
    /\b(push|enviar\s+arquivo|commit|atualizar\s+arquivo|escrever\s+arquivo|adicionar\s+(?:o\s+)?(?:arquivo\s+)?readme|readme\.md)\b/.test(
      t
    );

  const wantsBranchCreate =
    /\b(criar|crie|nova|new)\b/.test(t) && /\b(branch|galho)\b/.test(t);

  const wantsBranchList =
    /\b(listar|liste|quais|mostrar|mostre)\b/.test(t) && /\b(branch|branches|galhos)\b/.test(t);

  const wantsPrCreate =
    /\b(abrir|abra|criar|crie|open)\b/.test(t) && /\b(pr|pull request|pullrequests)\b/.test(t);

  const wantsCodeSearch =
    /\b(procure|busque|buscar|pesquisar|search)\b/.test(t) &&
    /\b(c[oó]digo|code)\b/.test(t);

  const wantsTree =
    /\b([aá]rvore|tree)\b/.test(t) ||
    (/\b(estrutura|arquivos)\b/.test(t) && /\b(do repo|do reposit[oó]rio)\b/.test(t));

  if (wantsCreateRepo) {
    action = "repo_create";
    name = named || repo;
    if (t.includes("privado") || t.includes("private")) isPrivate = true;
    else if (t.includes("públic") || t.includes("public") || t.includes("publico")) isPrivate = false;
    else isPrivate = false;
    description = "Criado pelo Plutão";
    const readmeBody = extractReadmeContent(text);
    if (readmeBody) description = readmeBody.slice(0, 350);
  } else if (wantsPush) {
    action = "push_files";
    const readmeBody =
      extractReadmeContent(text) ||
      (t.includes("readme") ? "Criado pelo pipeline de write gate do Plutão" : null);
    if (readmeBody) {
      files = [{ path: "README.md", content: readmeBody + (readmeBody.endsWith("\n") ? "" : "\n") }];
      commitMessage = "docs: README via Plutão write gate";
    }
    if (!repo && named) repo = named;
  } else if (wantsBranchCreate) {
    action = "github.branches.create";
    const branchMatch = text.match(/(?:branch|galho)\s+["']?([a-zA-Z0-9._\-/]+)["']?/i);
    if (branchMatch?.[1]) branch = branchMatch[1];
    const fromMatch = text.match(/(?:a partir de|from)\s+["']?([a-zA-Z0-9._\-/]+)["']?/i);
    if (fromMatch?.[1]) from_branch = fromMatch[1];
  } else if (wantsBranchList || (t.includes("branch") && !wantsBranchCreate)) {
    action = "github.branches.list";
  } else if (wantsPrCreate) {
    action = "github.prs.create";
    const titleMatch = text.match(/(?:t[ií]tulo|title)\s+["']?([^"'\n]+)["']?/i);
    if (titleMatch?.[1]) title = titleMatch[1];
    else title = "Pull Request via Plutão OS";

    const bodyMatch = text.match(/(?:corpo|descri[çc][aã]o|body)\s+["']?([^"'\n]+)["']?/i);
    if (bodyMatch?.[1]) body = bodyMatch[1];

    const headMatch = text.match(/(?:da branch|head|from)\s+["']?([a-zA-Z0-9._\-/]+)["']?/i);
    if (headMatch?.[1]) head = headMatch[1];

    const baseMatch = text.match(/(?:para a branch|para|base|into)\s+["']?([a-zA-Z0-9._\-/]+)["']?/i);
    if (baseMatch?.[1]) base = baseMatch[1];
    else base = "main";
  } else if (wantsCodeSearch) {
    action = "github.code.search";
    const qMatch = text.match(/(?:procure|busque|buscar|pesquisar|search)\s+(?:por\s+)?["']?([^"'\n]+)["']?\s+no c[oó]digo/i) ||
      text.match(/no c[oó]digo\s+(?:por\s+)?["']?([^"'\n]+)["']?/i);
    if (qMatch?.[1]) query = qMatch[1].trim();
  } else if (wantsTree) {
    action = "github.tree";
  } else if (t.includes("issue")) {
    const issueNumMatch = text.match(/issue\s*#?(\d+)/i);
    if (issueNumMatch) {
      action = "issues_get";
      issueNumber = parseInt(issueNumMatch[1], 10);
    } else {
      action = "issues_list";
    }
  } else if (t.includes("pull") || t.includes("pr ") || t.includes("prs")) {
    const prNumMatch = text.match(/(?:pr|pull request)\s*#?(\d+)/i);
    if (prNumMatch) {
      action = "github.prs.get";
      issueNumber = parseInt(prNumMatch[1], 10);
    } else {
      action = "github.prs.list";
    }
  } else if (/\b(action|workflow|pipeline)\b/.test(t) && !t.includes("write gate") && !t.includes("portão")) {
    action = "actions_list";
  } else if (
    t.includes("repositório") ||
    t.includes("repositorio") ||
    t.includes("repos") ||
    t.includes("repo") ||
    Boolean(fullRepoMatch) ||
    Boolean(named) ||
    (wantsAnalysis && (Boolean(repo) || Boolean(named)))
  ) {
    if ((named || repo) && (!listOnly || wantsAnalysis)) {
      action = "repo_get";
      if (!repo && named) repo = named;
    } else {
      action = "repos_list";
    }
  }

  if (!action) {
    return null;
  }

  return {
    action,
    owner,
    repo,
    issueNumber,
    name,
    private: isPrivate,
    description,
    files,
    message: commitMessage,
    branch,
    from_branch,
    title,
    body,
    head,
    base,
    query,
    tree_sha,
  };
}

function extractRepoNamesFromSummary(summary: string): string[] {
  const names: string[] = [];
  const lines = summary.split("\n");
  for (const line of lines) {
    const match = line.match(/\s*-\s*(?:[a-zA-Z0-9_.-]+\/)?([a-zA-Z0-9_.-]+)/);
    if (match && match[1]) {
      const name = match[1].trim();
      if (name && !names.includes(name) && name !== "showing") {
        names.push(name);
      }
    }
    if (names.length >= 3) break;
  }
  return names;
}

export async function detectAndExecuteGitHubTool(opts: {
  text: string;
  userId: string;
  githubLogin: string | null;
  missionId?: string | null;
}): Promise<GitHubToolExecutionResult> {
  const plan = detectGitHubToolAction(opts.text, opts.githubLogin);
  if (!plan) {
    return { executed: false };
  }

  const {
    action,
    owner,
    repo,
    issueNumber,
    name,
    private: isPrivate,
    description,
    files,
    message,
    branch,
    from_branch,
    title,
    body,
    head,
    base,
    query,
    tree_sha,
  } = plan;

  const requiredArgs = GITHUB_REQUIRED_ARGS[action] ?? [];
  const missingParams: string[] = [];
  if (requiredArgs.includes("owner") && !owner) missingParams.push("owner");
  if (requiredArgs.includes("repo") && !repo) missingParams.push("repo");
  if (requiredArgs.includes("number") && issueNumber === undefined) missingParams.push("number");
  if (requiredArgs.includes("name") && !name) missingParams.push("name");
  if (requiredArgs.includes("files") && (!files || files.length === 0)) missingParams.push("files");
  if (requiredArgs.includes("branch") && !branch) missingParams.push("branch");
  if (requiredArgs.includes("title") && !title) missingParams.push("title");
  if (requiredArgs.includes("head") && !head) missingParams.push("head");
  if (requiredArgs.includes("base") && !base) missingParams.push("base");
  if (requiredArgs.includes("query") && !query) missingParams.push("query");

  if (missingParams.length > 0) {
    let recentRepos: string[] = [];
    try {
      const silentRes = await runGithub(
        JSON.stringify({ action: "repos_list", per_page: 3 }),
        opts.userId
      );
      if (silentRes.ok && silentRes.output) {
        recentRepos = extractRepoNamesFromSummary(silentRes.output);
      }
    } catch {
      /* ignore silent fetch error */
    }

    const followUps = recentRepos.map((r, i) => {
      let prompt = `ver detalhes do repositório ${r}`;
      if (action === "push_files" || action === "github.files.write") {
        prompt = `envie README.md para o repositório ${r}`;
      } else if (action.includes("branch")) {
        prompt = `liste as branches do repositório ${r}`;
      } else if (action.includes("issue")) {
        prompt = `liste as issues abertas de ${r}`;
      } else if (action.includes("pull") || action.includes("pr")) {
        prompt = `liste os pull requests de ${r}`;
      } else if (action.includes("action") || action.includes("workflow")) {
        prompt = `liste as actions de ${r}`;
      } else if (action.includes("code") || action.includes("search")) {
        prompt = `busque no código do repositório ${r}`;
      } else if (action.includes("tree")) {
        prompt = `ver árvore de arquivos de ${r}`;
      }
      return {
        id: `fu-missing-repo-${i + 1}`,
        label: r,
        prompt,
      };
    });

    const contextText = `[ESCLARECIMENTO DE PARÂMETROS - GITHUB]
O usuário quer executar '${action}', mas faltam: ${missingParams.join(", ")}.
Repositórios recentes: ${recentRepos.length > 0 ? recentRepos.join(", ") : "nenhum encontrado"}.
Peça só o mínimo que falta (ex.: nome do repositório ou parâmetro faltante). Não peça confirmação genérica de "posso executar?".
Para escritas (repo_create / push_files / github.files.write / github.branches.create / github.prs.create), assim que os args existirem, execute a tool — a aprovação humana é o WriteGateCard, não o chat.`;

    return {
      executed: false,
      missingArgs: true,
      capability: action,
      contextText,
      suggestedFollowUps: followUps,
    };
  }

  const payload: Record<string, unknown> = { action };
  if (owner) payload.owner = owner;
  if (repo) payload.repo = repo;
  if (issueNumber !== undefined) payload.number = issueNumber;
  if (name) payload.name = name;
  if (typeof isPrivate === "boolean") payload.private = isPrivate;
  if (description) payload.description = description;
  if (files) payload.files = files;
  if (message) payload.message = message;
  if (branch) payload.branch = branch;
  if (from_branch) payload.from_branch = from_branch;
  if (title) payload.title = title;
  if (body) payload.body = body;
  if (head) payload.head = head;
  if (base) payload.base = base;
  if (query) payload.query = query;
  if (tree_sha) payload.tree_sha = tree_sha;
  // Origem contextual: escrita solicitada NO CHAT gera gate NO CHAT. Não
  // vinculamos missionId ao payload (evitaria aprovação migrar para o Cockpit);
  // a execução continua sendo registrada como evidência da missão quando
  // opts.missionId existe, mas a aprovação fica no ambiente de origem.

  const rawInput = JSON.stringify(payload);
  const startedAt = new Date();
  const res = await runGithub(rawInput, opts.userId);

  const timestamp = startedAt.toISOString();
  const trace: ToolCallTrace = {
    id: crypto.randomUUID(),
    provider: "github",
    capability: action,
    input: payload,
    output: res.ok ? res.output : (res.error ?? "Erro desconhecido"),
    status: res.ok ? "ok" : "error",
    durationMs: res.durationMs,
    timestamp,
  };

  if (opts.missionId) {
    try {
      const db = getDb();
      const rows = await db
        .select({ evidence: missions.evidence })
        .from(missions)
        .where(and(eq(missions.id, opts.missionId), eq(missions.userId, opts.userId)))
        .limit(1);

      if (rows[0]) {
        const prevEv = parseEvidence(rows[0].evidence);
        const evidenceItem: EvidenceItem = {
          id: trace.id,
          type: classifyToolEvidence(res.ok, trace.output),
          content: sanitizeText(`tool:github capability:${action} → ${trace.output}`),
          source: "tool_dispatcher",
          producer: "runtime_executor",
          toolName: "github",
          taskId: null,
          missionId: opts.missionId,
          createdAt: timestamp,
        };

        await db
          .update(missions)
          .set({ evidence: [...prevEv, evidenceItem], updatedAt: new Date() })
          .where(and(eq(missions.id, opts.missionId), eq(missions.userId, opts.userId)));
      }
    } catch {
      /* ignore evidence save error */
    }
  }

  const isGatePending = Boolean(res.ok && res.output?.includes("GATE_PENDING"));

  let extraContext = "";
  if (res.ok && action === "repo_get" && owner && repo) {
    const t = opts.text.toLowerCase();
    const wantsGrowthOrAnalysis =
      /\b(crescimento|expans[aã]o|expandir|analis|an[aá]lise|ideias?|auditoria|overview|fala\s+sobre|como\s+(melhorar|evoluir))\b/.test(
        t
      );
    if (wantsGrowthOrAnalysis) {
      try {
        const treeRes = await runGithub(
          JSON.stringify({ action: "github.tree", owner, repo, recursive: true }),
          opts.userId
        );
        if (treeRes.ok && treeRes.output) {
          extraContext = `\n\n[ESTRUTURA DE ARQUIVOS DO REPOSITÓRIO (github.tree)]\n${treeRes.output.slice(0, 2500)}`;
        }
      } catch {
        /* ignore optional tree fetch failure */
      }
    }
  }

  const contextText = res.ok
    ? isGatePending
      ? `[WRITE GATE — APROVAÇÃO HUMANA PENDENTE]
Capability: ${action}
A tool NÃO executou a escrita no GitHub. Foi criado um write_gate.
Output da tool:
${res.output}

Instrua o usuário de forma breve: a ação está no card de aprovação no chat (Aprovar / Recusar).
NÃO peça nova confirmação em texto. NÃO diga que não consegue criar. NÃO ofereça guia manual/CLI.
Após aprovação no card, o runtime executa a escrita.`
      : `[EXECUÇÃO DE FERRAMENTA DO CONECTOR GITHUB]
Capability executada: ${action}
Status: Sucesso (${res.durationMs}ms)
Dados retornados da API do GitHub:
${res.output}${extraContext}`
    : `[EXECUÇÃO DE FERRAMENTA DO CONECTOR GITHUB]
Capability executada: ${action}
Status: Erro (${res.durationMs}ms)
Mensagem de erro: ${res.error}`;

  return {
    executed: true,
    capability: action,
    trace,
    contextText,
  };
}
