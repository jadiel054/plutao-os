import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, ChevronDown, CircleHelp, LifeBuoy, MessageSquareText, ShieldCheck } from "lucide-react";
import { DocShell } from "@/components/DocShell";

export const metadata: Metadata = {
  title: "Central de ajuda",
  description: "Como usar o Plutão: missões, evidência, conectores e privacidade.",
};

const FAQ = [
  {
    q: "O que é uma missão?",
    a: "Missão é a unidade de trabalho do Plutão: um objetivo com plano, execução, evidência e critério de conclusão. Diferente de uma conversa solta, a missão guarda estado, passos e resultados no servidor — mesmo se você fechar o navegador.",
  },
  {
    q: "Por que o Plutão pede confirmação antes de executar?",
    a: "Para alinhar o caminho. O Núcleo resume o que entendeu, propõe passos e só avança com alinhamento explícito. Isso evita executar plano errado e gera trilha auditável.",
  },
  {
    q: "O que é evidência?",
    a: "Registro factual do que aconteceu na execução (resultado de ferramenta, erro, checkpoint). Texto do modelo sozinho não fecha uma missão: a conclusão exige evidência compatível com a definição de pronto.",
  },
  {
    q: "Como funcionam os conectores?",
    a: "Conectores ligam contas externas (começando pelo GitHub) com estados claros: desconectado, autorizando, conectado, reconectar ou erro. O token fica criptografado no servidor. Só com status conectado o Executor pode chamar tools daquela conta.",
  },
  {
    q: "Como conectar um agente ao Plutão via MCP?",
    a: "Use https://plutao-os.vercel.app/api/mcp. O acesso é OAuth 2.1 com PKCE e somente leitura: status, conectores sem tokens, conversas e detalhes de missões. Clientes MCP modernos podem usar Client ID Metadata Documents; clientes com registro dinâmico recebem um erro que identifica o callback HTTPS não permitido. Callbacks HTTPS precisam ser autorizados exatamente; HTTP só é aceito para localhost, 127.0.0.1 ou [::1].",
  },
  {
    q: "Posso interromper uma missão?",
    a: "Sim. Use parar missão na interface de execução. O estado passa a CANCELLED (terminal). Não reescreve evidência já gravada.",
  },
  {
    q: "Modo offline faz o quê?",
    a: "Preferência de modelo local (quando disponível no dispositivo). Missões e conta continuam no servidor quando há rede. Offline não substitui conectores que dependem de OAuth na nuvem.",
  },
  {
    q: "Onde gerencio privacidade e dados?",
    a: "Em Configurações → Privacidade: exportação local, limpeza de cache neste dispositivo e saída de conta. A Política de Privacidade descreve o tratamento de dados pessoais.",
  },
  {
    q: "A Central de ajuda terá um assistente?",
    a: "A estrutura está pronta para respostas orientadas a perguntas frequentes. Um assistente de suporte no app, restrito a tópicos de produto Plutão, pode ser ligado em versão futura sem misturar com a execução de missões.",
  },
] as const;

const STEPS = [
  {
    title: "Crie sua conta",
    body: "Cadastro por e-mail com confirmação de senha. A sessão fica no servidor e pode ser encerrada a qualquer momento.",
    icon: ShieldCheck,
  },
  {
    title: "Abra o Chat",
    body: "Descreva o objetivo em linguagem natural. O Nix responde ou propõe uma missão com plano, quando a tarefa exige execução real.",
    icon: MessageSquareText,
  },
  {
    title: "Alinhe o plano",
    body: "Revise passos, ferramentas e critérios de conclusão. Nada é executado antes do seu alinhamento explícito.",
    icon: CircleHelp,
  },
  {
    title: "Acompanhe e decida",
    body: "No Cockpit você vê andamento, evidência, custo e intervenções. Pause, ajuste ou encerre quando precisar.",
    icon: LifeBuoy,
  },
] as const;

export default function AjudaPage() {
  return (
    <DocShell title="Central de ajuda" eyebrow="Suporte do produto" updated="2026-11-29">
      <p>
        Este espaço explica como o Plutão organiza trabalho: missões, plano, evidência e
        conectores. Não é um manual genérico de “assistente” — é o mapa do sistema que você está
        usando.
      </p>

      <div className="grid gap-3 pt-2 sm:grid-cols-2">
        {STEPS.map((step, index) => (
          <div key={step.title} className="panel-interactive rounded-2xl border border-[var(--v2-line)] bg-white/[0.02] p-4">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--v2-line)] bg-white/[0.03] text-[var(--v2-text-2)]">
                <step.icon size={15} strokeWidth={1.8} />
              </span>
              <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--v2-text-3)]">
                Passo 0{index + 1}
              </span>
            </div>
            <h3 className="mt-3 text-[13.5px] font-semibold text-[var(--v2-text)]">{step.title}</h3>
            <p className="mt-1.5 text-[12.5px] leading-5 text-[var(--v2-text-2)]">{step.body}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2 pt-2">
        <Link href="/chat" className="btn btn-primary btn-sm">
          Abrir o Chat
          <ArrowRight size={14} />
        </Link>
        <Link href="/configuracoes?tab=conectores" className="btn btn-secondary btn-sm">
          Configurar conectores
        </Link>
        <Link href="/download" className="btn btn-ghost btn-sm">
          Instalar no Android
        </Link>
      </div>

      <h2 className="pt-4 text-[15px] font-semibold text-[var(--v2-text)]">Perguntas frequentes</h2>
      <div className="divide-y divide-[var(--v2-line)] overflow-hidden rounded-2xl border border-[var(--v2-line)] bg-white/[0.015]">
        {FAQ.map((item) => (
          <details key={item.q} className="group px-4 py-3 open:bg-white/[0.02]">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-[13px] font-medium text-[var(--v2-text)] [&::-webkit-details-marker]:hidden">
              {item.q}
              <ChevronDown size={15} className="shrink-0 text-[var(--v2-text-3)] transition-transform group-open:rotate-180" />
            </summary>
            <p className="mt-2 text-[12.5px] leading-5 text-[var(--v2-text-2)]">{item.a}</p>
          </details>
        ))}
      </div>

      <h2 className="pt-4 text-[15px] font-semibold text-[var(--v2-text)]">Documentos</h2>
      <ul className="grid gap-2 sm:grid-cols-3">
        {[
          { href: "/legal/termos", label: "Termos de uso" },
          { href: "/legal/privacidade", label: "Política de Privacidade" },
          { href: "/legal/licencas", label: "Licenças de software" },
        ].map((doc) => (
          <li key={doc.href}>
            <Link
              href={doc.href}
              className="flex items-center justify-between rounded-xl border border-[var(--v2-line)] bg-white/[0.02] px-3 py-2.5 text-[12.5px] text-[var(--v2-text-2)] transition-colors hover:border-[var(--v2-line-strong)] hover:text-[var(--v2-text)]"
            >
              {doc.label}
              <ArrowRight size={13} />
            </Link>
          </li>
        ))}
      </ul>

      <p className="pt-4 text-[11px] leading-5 text-[var(--v2-text-3)]">
        Dúvidas de conta ou exclusão de dados: use Configurações → Privacidade ou o canal de
        contato indicado nos Termos quando publicado pelo operador do serviço.
      </p>
    </DocShell>
  );
}
