import { detectGitHubToolAction } from "@/lib/chat/githubToolRunner";
import type { ConnectorRuntimeSnapshot } from "@/lib/chat/connectorRuntime";
import {
  detectAvatarRequestWithoutChoice,
  parseAvatarCommand,
} from "@/lib/chat/avatarCommand";
import { detectSocialGreeting } from "@/lib/chat/socialGreeting";

export type ReasoningStep = {
  id: string;
  index: number;
  text: string;
};

export type BuildReasoningStepsOptions = {
  userMessage: string;
  githubConnected?: boolean;
  githubLogin?: string | null;
  snapshot?: ConnectorRuntimeSnapshot;
  artifactsCount?: number;
  hasActiveMission?: boolean;
  /** Passo real de esforço/contexto/análise prévia (lib/chat/effort.ts). */
  effortStep?: string;
  /** Versão do manifesto conferida — uso interno, nunca exibida. */
  manifestVersion?: string;
  /** Novidades desde a última conversa — narradas sem número nem hash. */
  manifestNovelties?: number;
};

/**
 * Pensamento exibido em narrativa natural (referência Kimi, 2026-12-15):
 * conta o que entendeu deste pedido e o que vai fazer, como pessoa no
 * meio do trabalho. Nada de checklist burocrático ("lendo mensagem",
 * "intenção/contexto/caminho/decisão"), hash de manifesto, contagem de
 * novidades ou nome interno de código na tela — isso fica no trace.
 */
export function buildReasoningSteps(opts: BuildReasoningStepsOptions): ReasoningStep[] {
  const steps: string[] = [];
  const rawMsg = opts.userMessage.trim();
  const artifactsCount = opts.artifactsCount ?? 0;
  const hasActiveMission = opts.hasActiveMission ?? false;

  const githubConnected = opts.snapshot ? opts.snapshot.githubConnected : (opts.githubConnected ?? false);
  const githubLogin = opts.snapshot ? opts.snapshot.githubLogin : (opts.githubLogin ?? null);
  const vercelConnected = opts.snapshot ? opts.snapshot.vercelConnected : false;

  const greeting = detectSocialGreeting(rawMsg);
  const lowerMsg = rawMsg.toLowerCase();

  // Ferramenta interna primeiro: avatar é do próprio sistema, não de
  // conector — narrar o caminho real antes de qualquer outra leitura.
  if (parseAvatarCommand(rawMsg)) {
    steps.push("Entendi — você quer trocar meu avatar. Vou trocar de verdade e te confirmo com o resultado.");
  } else if (detectAvatarRequestWithoutChoice(rawMsg)) {
    steps.push(
      "Você quer trocar meu avatar, mas não disse para qual. Vou te mostrar os que tenho aqui e você escolhe — sem fingir que já troquei."
    );
  } else {
    const githubPlan = detectGitHubToolAction(rawMsg, githubLogin);
    const isVercelIntent =
      lowerMsg.includes("vercel") ||
      lowerMsg.includes("deployment") ||
      (lowerMsg.includes("projeto") && lowerMsg.includes("vercel"));

    if (githubPlan && githubConnected) {
      const what =
        githubPlan.action === "issues_list" || githubPlan.action === "issues_get"
          ? "as issues"
          : githubPlan.action === "pulls_list"
            ? "os pull requests"
            : githubPlan.action === "actions_list"
              ? "os workflows"
              : "os repositórios";
      const target = githubPlan.owner && githubPlan.repo
        ? `${githubPlan.owner}/${githubPlan.repo}`
        : githubPlan.repo ?? "seu GitHub";
      steps.push(
        `Você quer ver ${what} de ${target}. Seu GitHub está conectado${githubLogin ? ` (@${githubLogin})` : ""}, então vou consultar lá e te trazer o que encontrar — só leitura, nada é alterado.`
      );
    } else if (githubPlan && !githubConnected) {
      steps.push(
        "Isso eu só consigo ver com seu GitHub conectado, e ele ainda não está. Vou te mostrar o caminho para conectar em vez de chutar uma resposta."
      );
    } else if (isVercelIntent && vercelConnected) {
      steps.push(
        "Você perguntou da Vercel. Ela está conectada, então vou consultar o estado real lá e responder com o que encontrar."
      );
    } else if (isVercelIntent && !vercelConnected) {
      steps.push(
        "Isso eu só consigo ver com sua Vercel conectada, e ela ainda não está. Vou te mostrar o caminho para conectar em vez de inventar um estado."
      );
    } else if (greeting && rawMsg.length <= 80) {
      steps.push("Recebi sua saudação — vou responder como gente, sem burocracia.");
    } else {
      steps.push(
        "Entendi seu pedido. Vou responder com o que sei de verdade; o que eu não tiver como verificar, eu declaro em vez de inventar."
      );
    }
  }

  if (artifactsCount > 0) {
    steps.push(
      artifactsCount === 1
        ? "Também vou olhar o arquivo que você anexou antes de responder."
        : `Também vou olhar os ${artifactsCount} arquivos que você anexou antes de responder.`
    );
  }
  if (hasActiveMission) {
    steps.push("Tem uma missão ativa vinculada a esta conversa — vou levar isso em conta.");
  }
  if (opts.effortStep) steps.push(opts.effortStep);
  if (opts.manifestNovelties && opts.manifestNovelties > 0) {
    steps.push("Notei que o sistema ganhou coisas novas desde a última conversa; já me atualizei sobre elas.");
  }

  return steps.map((text, idx) => ({
    id: `step-${idx + 1}`,
    index: idx + 1,
    text,
  }));
}
