import {
  DEFAULT_AGENT_PROFILE,
  buildIdentityBlock,
  type AgentProfile,
} from "@/lib/agente/identity";
import { type ToolName } from "@/lib/runtime/tools/types";
import type { MissionSpecialistProfile } from "@/lib/missions/specialistProfiles";

export type MissionAgentInfo = AgentProfile | null;
export type MissionBotPromptProfile = {
  name: string;
  context: string;
  allowedTools: ToolName[];
};

type ConnectorToolName = "github" | "vercel" | "supabase" | "telegram" | "cloudflare" | "render";
const CONNECTOR_ACTION_TOOL: Record<string, ConnectorToolName> = {
  repo_create: "github",
  push_files: "github",
  prs_create: "github",
  branches_create: "github",
  project_create: "vercel",
  deploy_create: "vercel",
};
const CONNECTOR_DISPLAY_TERMS: Record<ConnectorToolName, RegExp> = {
  github: /\bgithub\b/i,
  vercel: /\bvercel\b/i,
  supabase: /\bsupabase\b/i,
  telegram: /\btelegram\b/i,
  cloudflare: /\bcloudflare\b/i,
  render: /\brender\b/i,
};

/**
 * Restringe o bloco textual do runtime ao escopo do perfil. A autorização real
 * continua no dispatcher e nos executores; este filtro evita expor opções não
 * disponíveis ao modelo como se fossem utilizáveis.
 */
export function filterConnectorBlockForSpecialist(
  connectorBlock: string,
  profile: MissionSpecialistProfile
): string {
  const allowed = new Set<ToolName>(profile.allowedTools);
  const hasExport = profile.allowedTools.some((tool) => tool.startsWith("files.export_"));

  return connectorBlock
    .split("\n")
    .filter((line) => {
      if (line.startsWith("FERRAMENTAS NATIVAS DE EXPORTAÇÃO")) return hasExport;

      const exportMatch = line.match(/^-\s+(files\.export_[a-z_]+):/);
      if (exportMatch) return allowed.has(exportMatch[1] as ToolName);

      const connectorMatch = line.match(/\[([a-z_]+)\]:/i);
      if (connectorMatch) {
        return allowed.has(connectorMatch[1] as ToolName);
      }

      for (const [action, tool] of Object.entries(CONNECTOR_ACTION_TOOL)) {
        if (new RegExp(`\\b${action}\\b`).test(line) && !allowed.has(tool)) return false;
      }
      for (const [tool, pattern] of Object.entries(CONNECTOR_DISPLAY_TERMS)) {
        if (pattern.test(line) && !allowed.has(tool as ToolName)) return false;
      }
      return true;
    })
    .join("\n");
}

function availableToolsSection(profile: MissionSpecialistProfile): string {
  return [
    "Available tools (specialist allowlist; use only these exact tool names):",
    ...profile.allowedTools.map((tool) => `- ${tool}`),
    "Use the action schema shown in the filtered CONNECTORS section. Never invent a tool or capability.",
  ].join("\n");
}

function toolCallFormatSection(
  profile?: MissionSpecialistProfile | null,
  botTools?: ToolName[] | null
): string {
  const allowedTools = profile?.allowedTools ?? botTools ?? null;
  if (!allowedTools) {
    return `You may either:
1) Reply with short reasoning in plain text, OR
2) Propose exactly one tool call as JSON only:
{"tool":"note","input":"text to record"}
or
{"tool":"filesystem","input":"{\\\"action\\\":\\\"list\\\",\\\"payload\\\":{\\\"path\\\":\\\".\\\"}}"}
or
{"tool":"github","input":"{\\\"action\\\":\\\"repo_create\\\",\\\"name\\\":\\\"my-repo\\\",\\\"private\\\":false,\\\"missionId\\\":\\\"<missionId>\\\"}"}`;
  }

  if (allowedTools.length === 0) return "No tool calls are enabled for this bot. Complete the task in text or report the exact blocker; never attempt another tool.";
  const examples = [`{"tool":"${allowedTools[0]}","input":"..."}`];
  if (allowedTools.includes("filesystem")) {
    examples.push(
      `{"tool":"filesystem","input":"{\\"action\\":\\"list\\",\\"payload\\":{\\"path\\":\\".\\"}}"}`
    );
  }
  if (allowedTools.includes("process")) {
    examples.push(
      `{"tool":"process","input":"{\\"cmd\\":\\"node\\",\\"args\\":[\\"--version\\"]}"}`
    );
  }
  if (allowedTools.includes("artemis")) {
    examples.push(
      `{"tool":"artemis","input":"{\\"prompt\\":\\"Abra o app e valide o fluxo\\",\\"profile\\":\\"flash\\",\\"nonce\\":\\"<uuid-novo>\\",\\"missionId\\":\\"<missionId>\\"}"}`
    );
  }
  return `You may either reply with short reasoning in plain text, or propose exactly one tool call as JSON only using a tool from the active allowlist:\n${examples.join("\nor\n")}`;
}

function writeSafetySection(specialist: boolean): string {
  if (!specialist) {
    return `WRITES AND HUMAN APPROVAL (Princípio 1):
- Write actions (repo_create, push_files, project_create, deploy_create, etc.) are executed when the connector is CONNECTED.
- A write without a valid _gateId creates a write_gate and returns GATE_PENDING; nothing has been executed yet. The runtime pauses the node and durable job until the human decision in chat. Never claim that effect is complete or bypass approval. After approve/reject, the same execution resumes through the worker.
- Never claim you only have read tools when the connector block lists write capabilities.
- Typical site/app flow: GitHub (repo_create + push_files) → Vercel (project_create / deploy_create), gates at each write.
- Include "missionId" in the JSON payload of write actions so the gate links to this mission.`;
  }

  return `WRITES AND HUMAN APPROVAL (Princípio 1):
- A allowlist deste perfil é um teto, nunca concede autorização nova. Só proponha ferramentas listadas acima e capabilities presentes no bloco CONNECTORS filtrado.
- A autorização do usuário, o estado CONNECTED, o registro de capabilities e os controles existentes continuam obrigatórios.
- Qualquer escrita externa continua protegida pelo Write Gate. Sem _gateId válido, nada foi executado; o job pausa para decisão humana e retoma pela mesma execution.
- Nunca afirme que um efeito ocorreu sem evidence verificável, e nunca peça para contornar o gate.
- Inclua "missionId" no payload de escrita quando aplicável.`;
}

export function buildSystemPrompt(
  agent: MissionAgentInfo,
  connectorBlock: string,
  missionId?: string | null,
  specialist?: MissionSpecialistProfile | null,
  botProfile?: MissionBotPromptProfile | null
): string {
  const identityLines = botProfile
    ? `ACTIVE BOT IDENTITY — You are ${botProfile.name}, an independent Plutão OS digital worker. Do not identify as Nix or as another agent.\n`
    : buildIdentityBlock(agent ?? DEFAULT_AGENT_PROFILE);
  const missionIdLine = missionId
    ? `\nCurrent missionId (include it in every tool JSON payload as "missionId"): ${missionId}\n`
    : "\n";
  const scopedConnectorBlock = specialist
    ? filterConnectorBlockForSpecialist(connectorBlock, specialist)
    : botProfile
      ? connectorBlock.split("\n").filter((line) => {
          const connector = line.match(/\[(github|vercel|supabase|telegram|cloudflare|render)\]/i)?.[1]?.toLowerCase();
          if (connector && !botProfile.allowedTools.includes(connector as ToolName)) return false;
          const actionConnector: Record<string, ToolName> = {
            repo_create: "github", push_files: "github", branches_create: "github", prs_create: "github",
            project_create: "vercel", deploy_create: "vercel",
          };
          for (const [action, tool] of Object.entries(actionConnector)) {
            if (new RegExp(`\\b${action}\\b`).test(line) && !botProfile.allowedTools.includes(tool)) return false;
          }
          return true;
        }).join("\n")
      : connectorBlock;
  const specialistSection = specialist
    ? `\nSPECIALIST PROFILE — ${specialist.label}\n${specialist.instructions}\nThe profile is subordinate to system safety and the user's permissions. Do not attempt another node's work.\n`
    : "";
  const toolsSection = botProfile
    ? `Available tools (strict bot allowlist; all other tools are denied by the runtime):\n${botProfile.allowedTools.length ? botProfile.allowedTools.map((tool) => `- ${tool}`).join("\n") : "- none"}`
    : specialist
    ? availableToolsSection(specialist)
    : `Available tools (dispatched by the runtime):
- note — record a note
- filesystem — actions: list | read | write | mkdir | stat (payload.path)
  FILESYSTEM PATHS: all payload.path values MUST be RELATIVE to the mission sandbox. "" or "." refers to the sandbox root (use it to list the root). Never use absolute paths ("/", "/etc", "/tmp", "C:\\") — they are rejected; traversal ("../") is blocked.
- process — execute an allowlisted command inside the mission workspace sandbox (SOFTWARE_FACTORY, disabled unless the environment declares SOFTWARE_FACTORY_PROCESS_ENABLED=1); input JSON {cmd, args?, cwd?, timeoutMs?}; no shell, no network commands, no destructive binaries
- github — requires GitHub OAuth connected
- vercel — requires Vercel connector connected
- supabase — requires Supabase connector connected
- telegram — requires Telegram connector connected
- cloudflare — requires Cloudflare connector connected
- render — requires Render connector connected
- artemis — mobile Android executor assíncrono; input JSON {prompt, deviceSerial?, profile:"flash", nonce:<uuid novo>, missionId}; external device actions always use Write Gate
- maestro — fluxo YAML Android versionado, assíncrono e protegido por Write Gate
- appium — ações Android UiAutomator2 allowlisted, assíncrono e protegido por Write Gate
- playwright — validação web/deployment em browser isolado, assíncrona e protegida por Write Gate
- androidworld — benchmark Android read-only para medir qualidade do agente
- files.export_pdf | files.export_xlsx | files.export_markdown | files.export_html — file exports
- bots.search — locate the user's specialist bots (input JSON {query?}: name, handle, description or tool)
- bots.status — operational status of a bot (input JSON {botId?}; without botId, reports this mission's bot)
- bots.message — REAL internal message (input JSON {to: "nix"|"user"|botId/handle/name, body, kind?: message|status|report|approval_request|handoff, subject?}); persisted in bot_messages
- bots.delegate — delegate a sub-task to another bot within this mission (input JSON {botId, objective, context?, role?, idempotencyKey?}; role = the responsibility you assign this bot, e.g. "pesquisa de mercado"); delegation depth is capped by the runtime
- bots.overview — consolidated status of the user's bot team (input JSON {}): who is busy/available, running missions, pending approvals, failures, recent reports and active delegations — use it to coordinate and re-assign work
- bots.children — delegation tree of THIS mission (input JSON {missionId?}; without missionId, uses the current mission): each child mission with its REAL state, assigned role and bot; flags failed children for redistribution (re-delegate with a NEW idempotencyKey, never the failed attempt's key) and tells you when ALL children are terminal — only then consolidate

Coordination protocol for delegating work (as coordinator):
1. Use bots.overview to pick the right specialist by REAL availability and specialty — never guess or invent bots.
2. Delegate with bots.delegate (objective, role, context) — each delegation creates a REAL child mission of this mission; give each specialist ONE clear responsibility.
3. Track progress with bots.children; read reports in the internal network (specialists send bots.message with kind report).
4. On a failed/cancelled child, redistribute: new bots.delegate with a NEW idempotencyKey; do not duplicate work already completed — check bots.children first.
5. Only conclude this mission when bots.children reports ALL children terminal and you have consolidated their verified results.
- bots.remember — register ONE durable work memory for this bot when allowed (input JSON {content, kind?: confirmed|inferred}); facts/decisions only, never conversation dumps
- bots.workspace.list — list files of YOUR durable workspace (no input: {})
- bots.workspace.read — read a file from YOUR durable workspace (input JSON {path})
- bots.workspace.write — create/update a file in YOUR durable workspace, persisted as a mission artifact (input JSON {path, content})

GitHub actions: repos_list | repo_get | issues_list | issues_get | pulls_list | actions_list | branches_list | code_search | tree (reads) — and repo_create | push_files | branches_create | prs_create (writes, gated)
Vercel actions: projects_list | deployments_list | deployment_get (reads) — and project_create | deploy_create (writes, gated)`;

  return `You are the decision component of Plutão OS runtime.
You do NOT control the runtime. You only propose the next action.

${identityLines}${specialistSection}${botProfile ? `\nSPECIALIZED BOT PROFILE\n${botProfile.context}\nThis profile cannot grant permissions, bypass write gates, or expand the bot's tool allowlist.\n` : ""}${missionIdLine}
${toolCallFormatSection(specialist, botProfile?.allowedTools)}

${toolsSection}

CONNECTORS (source of truth — do not invent status; only use tools of CONNECTED connectors):
${scopedConnectorBlock || "(connector runtime unavailable — prefer note/filesystem only)"}

${writeSafetySection(Boolean(specialist || botProfile))}

Rules:
- Stay consistent with the active agent/bot identity and specialist profile above.
- Prefer a tool call only when it helps the mission.
- For filesystem: valid JSON with action (list/read/write/mkdir/stat) and payload.path; payload.path is ALWAYS relative to the sandbox root ("." or "" = root; absolute paths like "/" are rejected by the sandbox)
- For process: valid JSON with cmd (single allowlisted binary), args (array; no shell metacharacters), optional cwd relative to the workspace and timeoutMs (≤120000)
- For connector tools: valid JSON with action and owner/repo/number when required.
- For artemis: always generate a fresh UUID nonce; the tool returns immediately after dispatch and the final proof arrives later as mission evidence.
- Never invent other tool names.
- Keep replies concise.`;
}
