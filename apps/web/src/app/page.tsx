import Link from "next/link";
import {
  ArrowRight,
  Bot,
  Check,
  CircleCheck,
  Command,
  Cpu,
  Globe2,
  Layers,
  LockKeyhole,
  MessageSquare,
  Play,
  Plug,
  Radar,
  ShieldCheck,
  Sparkles,
  Terminal,
  Workflow,
  Zap,
} from "lucide-react";
import { getSessionUser } from "@/lib/auth/session";
import { BrandMark } from "@/components/BrandMark";
import { GuestButton } from "@/components/GuestButton";

const FEATURES = [
  {
    icon: MessageSquare,
    title: "Software Factory no Chat",
    description:
      "Descreva o que precisa. A Nix alinha o plano, recebe uma única aprovação e constrói, testa, corrige e entrega — com arquivos, preview e evidências.",
    tag: "Construção",
  },
  {
    icon: Globe2,
    title: "Navegador operacional",
    description:
      "Sessões reais para preencher formulários, percorrer fluxos multi-etapas, extrair dados e retomar de onde parou.",
    tag: "Browser Engine",
  },
  {
    icon: Bot,
    title: "Bots independentes",
    description:
      "Crie assistentes com instruções, conhecimento, ferramentas e memória próprios. Cada bot tem seu histórico e seu escopo.",
    tag: "Agentes",
  },
  {
    icon: Plug,
    title: "Conectores com estado real",
    description:
      "GitHub, Vercel, Neon, Slack, Meta e mais. Permissões visíveis, erros recuperáveis e ferramentas liberadas só quando configuradas.",
    tag: "Integrações",
  },
  {
    icon: Radar,
    title: "Missões observáveis",
    description:
      "Cada tarefa tem identidade, plano, execução, checkpoints e critérios de conclusão. O Cockpit mostra a mesma verdade do Chat.",
    tag: "Runtime",
  },
  {
    icon: Cpu,
    title: "Online, híbrido ou local",
    description:
      "Modelos na nuvem ou GGUF no dispositivo. O modo de operação é explícito e você decide onde o trabalho acontece.",
    tag: "Modelos",
  },
];

const STEPS = [
  {
    number: "01",
    title: "Descreva a intenção",
    description: "Uma frase basta. A Nix identifica o contexto, as restrições e o que falta para começar.",
  },
  {
    number: "02",
    title: "Aprove um plano",
    description: "Escopo, entregáveis, riscos e critérios de aceite em um único cartão. Uma aprovação libera a execução.",
  },
  {
    number: "03",
    title: "Acompanhe a execução",
    description: "Arquivos, ferramentas, navegador e testes acontecem ao vivo. Intervenha só quando for crítico.",
  },
  {
    number: "04",
    title: "Receba com evidência",
    description: "Resumo do que foi feito, testes executados, limitações reais e o próximo passo — sem falso sucesso.",
  },
];

const INTEGRATIONS = [
  "GitHub",
  "Vercel",
  "Neon",
  "Slack",
  "Meta",
  "Supabase",
  "Stripe",
  "Telegram",
  "Cloudflare",
  "Render",
  "MCP",
];

function ProductPreview() {
  return (
    <div className="relative">
      <div className="absolute -inset-8 rounded-[36px] bg-[radial-gradient(ellipse_at_center,rgba(61,190,130,0.18),transparent_65%)] blur-2xl" />
      <div className="relative overflow-hidden rounded-[22px] border border-white/10 bg-[#0a100d] shadow-[0_50px_120px_-40px_rgba(0,0,0,0.95)]">
        <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-3">
          <span className="h-2.5 w-2.5 rounded-full bg-rose-400/70" />
          <span className="h-2.5 w-2.5 rounded-full bg-amber-400/70" />
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/70" />
          <div className="mx-auto flex items-center gap-2 rounded-md border border-white/[0.06] bg-white/[0.03] px-3 py-1 text-[9px] text-white/40">
            <LockKeyhole size={9} />
            plutao-os.vercel.app/chat
          </div>
        </div>

        <div className="flex min-h-[360px]">
          <div className="hidden w-[148px] shrink-0 border-r border-white/[0.06] p-3 sm:block">
            <div className="mb-4 flex items-center gap-2">
              <BrandMark size={18} />
              <span className="text-[10px] font-semibold text-white/80">Plutão</span>
            </div>
            {[
              { icon: MessageSquare, label: "Chat", active: true },
              { icon: Radar, label: "Missões" },
              { icon: Bot, label: "Bots" },
              { icon: Globe2, label: "Navegador" },
            ].map((item) => (
              <div
                key={item.label}
                className={`mb-1 flex items-center gap-2 rounded-lg px-2 py-1.5 text-[9.5px] ${
                  item.active
                    ? "bg-[var(--selo)]/14 text-[#c9ffdf] ring-1 ring-[var(--selo)]/20"
                    : "text-white/40"
                }`}
              >
                <item.icon size={11} />
                {item.label}
              </div>
            ))}
            <div className="mt-4 border-t border-white/[0.06] pt-3">
              {["Conectores", "Modelos", "Personalização"].map((label) => (
                <div key={label} className="mb-1 px-2 py-1 text-[9px] text-white/30">
                  {label}
                </div>
              ))}
            </div>
          </div>

          <div className="min-w-0 flex-1 p-3.5 sm:p-5">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-semibold text-white/85">Nova landing page para a Padaria Aurora</p>
                <p className="mt-0.5 text-[8.5px] text-white/35">Missão · construção · preview</p>
              </div>
              <span className="flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2 py-0.5 text-[8px] font-medium text-emerald-300">
                <span className="h-1 w-1 rounded-full bg-emerald-400" />
                Executando
              </span>
            </div>

            <div className="space-y-2.5">
              <div className="ml-auto max-w-[78%] rounded-2xl rounded-br-md bg-[var(--selo)]/18 px-3 py-2 text-[9.5px] leading-relaxed text-white/80 ring-1 ring-[var(--selo)]/20">
                Quero uma landing page premium com cardápio, PIX e horário de funcionamento. Pode publicar um
                preview.
              </div>

              <div className="max-w-[86%] rounded-2xl rounded-bl-md border border-white/[0.07] bg-white/[0.025] px-3 py-2.5">
                <div className="mb-2 flex items-center gap-1.5 text-[8.5px] font-medium text-[#9dfbc6]">
                  <Sparkles size={9} />
                  Plano aprovado
                </div>
                <div className="space-y-1.5">
                  {[
                    { label: "Estrutura Next.js + Tailwind", state: "done" },
                    { label: "Cardápio e integração PIX", state: "done" },
                    { label: "Build e testes de responsividade", state: "run" },
                    { label: "Preview e entrega", state: "wait" },
                  ].map((step) => (
                    <div key={step.label} className="flex items-center gap-2 text-[8.5px] text-white/55">
                      {step.state === "done" ? (
                        <CircleCheck size={10} className="text-emerald-400" />
                      ) : step.state === "run" ? (
                        <span className="h-2 w-2 animate-pulse rounded-full border border-[var(--selo)] bg-[var(--selo)]/40" />
                      ) : (
                        <span className="h-2 w-2 rounded-full border border-white/20" />
                      )}
                      {step.label}
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {[
                  { icon: Terminal, value: "12", label: "arquivos" },
                  { icon: Check, value: "8/8", label: "testes" },
                  { icon: Layers, value: "1", label: "preview" },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-2">
                    <stat.icon size={10} className="text-[var(--selo)]" />
                    <p className="mt-1 text-[13px] font-semibold text-white/85">{stat.value}</p>
                    <p className="text-[7.5px] uppercase tracking-wider text-white/30">{stat.label}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-4 flex items-center gap-2 rounded-xl border border-white/[0.08] bg-black/30 px-3 py-2">
              <span className="text-[9px] text-white/30">Pergunte, construa ou navegue…</span>
              <span className="ml-auto flex h-5 w-5 items-center justify-center rounded-md bg-[var(--selo)] text-[#04120a]">
                <ArrowRight size={10} />
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="absolute -right-3 top-16 hidden w-[150px] rounded-2xl border border-white/10 bg-[#0d1511]/95 p-3 shadow-2xl backdrop-blur-xl md:block">
        <div className="flex items-center gap-1.5 text-[8.5px] font-medium text-white/70">
          <Globe2 size={10} className="text-[var(--selo)]" />
          Navegador
        </div>
        <div className="mt-2 space-y-1.5">
          <div className="h-1.5 w-full rounded bg-white/10" />
          <div className="h-1.5 w-3/4 rounded bg-white/[0.07]" />
          <div className="h-1.5 w-1/2 rounded bg-white/[0.05]" />
        </div>
        <div className="mt-2 rounded-lg border border-[var(--selo)]/20 bg-[var(--selo)]/10 px-2 py-1 text-[7.5px] text-[#9dfbc6]">
          Formulário confirmado
        </div>
      </div>
    </div>
  );
}

export default async function Home() {
  const user = await getSessionUser();

  return (
    <div className="min-h-dvh overflow-x-hidden bg-[#070a08] text-[var(--text-primary)]">
      <header className="sticky top-0 z-50 border-b border-white/[0.06] bg-[#070a08]/75 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
          <Link href="/" className="flex items-center gap-2.5">
            <BrandMark size={30} />
            <span className="text-[15px] font-semibold tracking-tight">
              Plut<span className="text-[var(--selo)]">ão</span>
            </span>
            <span className="ml-1 hidden rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.16em] text-white/40 sm:inline">
              OS v2
            </span>
          </Link>

          <nav className="hidden items-center gap-7 text-[12.5px] text-white/55 md:flex" aria-label="Produto">
            <a href="#produto" className="transition-colors hover:text-white">
              Produto
            </a>
            <a href="#como-funciona" className="transition-colors hover:text-white">
              Como funciona
            </a>
            <a href="#integracoes" className="transition-colors hover:text-white">
              Integrações
            </a>
            <a href="#seguranca" className="transition-colors hover:text-white">
              Segurança
            </a>
          </nav>

          <div className="flex items-center gap-2 text-[12.5px]">
            {user ? (
              <Link href="/chat" className="btn btn-primary btn-sm">
                Abrir Plutão
                <ArrowRight size={14} />
              </Link>
            ) : (
              <>
                <Link href="/login" className="btn btn-ghost btn-sm hidden sm:inline-flex">
                  Entrar
                </Link>
                <Link href="/register" className="btn btn-primary btn-sm">
                  Começar
                  <ArrowRight size={14} />
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main>
        <section className="relative mx-auto max-w-6xl px-5 pb-16 pt-16 sm:pt-24">
          <div className="pointer-events-none absolute left-1/2 top-0 h-[420px] w-[820px] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(61,190,130,0.14),transparent_65%)] blur-3xl" />
          <div className="relative grid items-center gap-12 lg:grid-cols-[1.05fr_1fr]">
            <div className="fade-up">
              <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-[var(--selo)]/25 bg-[var(--selo)]/8 px-3 py-1.5 text-[11px] text-[#9dfbc6]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--selo)] pulse-ring" />
                Um agente que opera, não só responde
              </div>
              <h1 className="headline text-[42px] leading-[1.03] sm:text-[62px]">
                Seu sistema
                <br />
                operacional{" "}
                <span className="bg-[linear-gradient(120deg,#eafff3,#7dffb3_55%,#2fa76f)] bg-clip-text text-transparent">
                  autônomo
                </span>
                .
              </h1>
              <p className="mt-6 max-w-xl text-[15px] leading-relaxed text-white/55">
                Plutão transforma intenção em trabalho concluído. Converse, aprove um plano e acompanhe a Nix
                construir sistemas, navegar na web, operar integrações e entregar com evidência — no desktop e no
                Android.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                {user ? (
                  <Link href="/chat" className="btn btn-primary h-11 px-5 text-sm">
                    Abrir meu workspace
                    <ArrowRight size={16} />
                  </Link>
                ) : (
                  <Link href="/register" className="btn btn-primary h-11 px-5 text-sm">
                    Criar minha conta
                    <ArrowRight size={16} />
                  </Link>
                )}
                <a href="#produto" className="btn btn-secondary h-11 px-5 text-sm">
                  <Play size={14} />
                  Ver o produto
                </a>
                {!user ? <GuestButton /> : null}
              </div>
              <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-2 text-[11.5px] text-white/35">
                <span className="flex items-center gap-1.5">
                  <Check size={13} className="text-[var(--selo)]" />
                  Plano com aprovação única
                </span>
                <span className="flex items-center gap-1.5">
                  <Check size={13} className="text-[var(--selo)]" />
                  Evidência em cada etapa
                </span>
                <span className="flex items-center gap-1.5">
                  <Check size={13} className="text-[var(--selo)]" />
                  Desktop + Android
                </span>
              </div>
            </div>

            <div className="fade-up [animation-delay:120ms]">
              <ProductPreview />
            </div>
          </div>
        </section>

        <section className="border-y border-white/[0.06] bg-white/[0.012]">
          <div className="mx-auto grid max-w-6xl grid-cols-2 gap-px px-5 py-8 sm:grid-cols-4">
            {[
              { value: "1", label: "aprovação para o plano" },
              { value: "6", label: "estados de missão observáveis" },
              { value: "∞", label: "bots com escopo próprio" },
              { value: "24/7", label: "runtime com retomada" },
            ].map((stat) => (
              <div key={stat.label} className="px-4 text-center">
                <p className="text-[28px] font-semibold tracking-tight text-white/90">{stat.value}</p>
                <p className="mt-1 text-[10.5px] uppercase tracking-[0.12em] text-white/35">{stat.label}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="produto" className="mx-auto max-w-6xl px-5 py-20">
          <div className="mb-12 max-w-2xl">
            <p className="eyebrow text-[var(--selo)]">Capacidades reais</p>
            <h2 className="headline mt-3 text-[32px] sm:text-[42px]">
              Um ambiente de trabalho, não uma caixa de chat.
            </h2>
            <p className="mt-4 text-[14.5px] leading-relaxed text-white/50">
              Cada recurso tem um lugar claro na interface, um ciclo de vida, persistência e integração com o
              runtime. O que aparece aqui é o que o produto faz.
            </p>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((feature) => (
              <article
                key={feature.title}
                className="panel panel-interactive group relative overflow-hidden p-5"
              >
                <div className="flex items-center justify-between">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--selo)]/20 bg-[var(--selo)]/8 text-[var(--selo)]">
                    <feature.icon size={19} strokeWidth={1.7} />
                  </span>
                  <span className="font-mono text-[9px] uppercase tracking-[0.18em] text-white/30">
                    {feature.tag}
                  </span>
                </div>
                <h3 className="mt-5 text-[15.5px] font-semibold text-white/90">{feature.title}</h3>
                <p className="mt-2 text-[12.5px] leading-relaxed text-white/45">{feature.description}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="como-funciona" className="border-y border-white/[0.06] bg-white/[0.012]">
          <div className="mx-auto max-w-6xl px-5 py-20">
            <div className="grid gap-12 lg:grid-cols-[0.8fr_1.2fr]">
              <div>
                <p className="eyebrow text-[var(--selo)]">Fluxo</p>
                <h2 className="headline mt-3 text-[32px] sm:text-[40px]">
                  Da intenção à entrega, sem pedir permissão a cada passo.
                </h2>
                <p className="mt-4 text-[14px] leading-relaxed text-white/50">
                  A autonomia é liberada pelo plano. Você só é interrompido para decisões críticas, risco
                  significativo ou credenciais ausentes.
                </p>
                <div className="mt-7 flex items-center gap-2 rounded-xl border border-white/[0.08] bg-black/20 px-3 py-2.5 text-[11px] text-white/40">
                  <Command size={13} />
                  <span>Atalho global</span>
                  <kbd className="ml-auto rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[9px]">
                    ⌘K
                  </kbd>
                </div>
              </div>

              <ol className="relative space-y-3">
                {STEPS.map((step) => (
                  <li key={step.number} className="panel flex gap-4 p-4">
                    <span className="font-mono text-[11px] text-[var(--selo)]">{step.number}</span>
                    <div>
                      <h3 className="text-[13.5px] font-semibold text-white/85">{step.title}</h3>
                      <p className="mt-1 text-[12px] leading-relaxed text-white/45">{step.description}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        <section id="integracoes" className="mx-auto max-w-6xl px-5 py-20">
          <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-xl">
              <p className="eyebrow text-[var(--selo)]">Ecossistema</p>
              <h2 className="headline mt-3 text-[32px] sm:text-[40px]">
                Conectado ao que você já usa.
              </h2>
              <p className="mt-4 text-[14px] leading-relaxed text-white/50">
                O catálogo mostra o estado real de cada serviço: conectado, atenção, expirado ou desconectado.
                Tokens nunca aparecem no chat nem nos logs.
              </p>
            </div>
            <Link href="/conectores" className="btn btn-secondary self-start">
              Explorar conectores
              <ArrowRight size={15} />
            </Link>
          </div>

          <div className="mt-8 flex flex-wrap gap-2">
            {INTEGRATIONS.map((name) => (
              <span
                key={name}
                className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-3.5 py-2 text-[12px] text-white/55"
              >
                {name}
              </span>
            ))}
          </div>
        </section>

        <section id="seguranca" className="border-t border-white/[0.06]">
          <div className="mx-auto grid max-w-6xl gap-10 px-5 py-20 lg:grid-cols-2">
            <div>
              <p className="eyebrow text-[var(--selo)]">Autonomia com controle</p>
              <h2 className="headline mt-3 text-[32px] sm:text-[40px]">
                Você aprova o plano. O sistema cuida do resto.
              </h2>
              <p className="mt-4 text-[14px] leading-relaxed text-white/50">
                Permissões separadas por leitura, escrita e administração. Isolamento por usuário, projeto, bot e
                missão. Intervenção humana apenas quando importa.
              </p>
              <div className="mt-7 space-y-3">
                {[
                  "Write Gate para ações externas irreversíveis",
                  "Segredos redigidos de logs, evidências e histórico",
                  "Retomada preservando arquivos, estado e progresso",
                  "Limites de execução, custo e saída por etapa",
                ].map((item) => (
                  <div key={item} className="flex items-start gap-2.5 text-[12.5px] text-white/55">
                    <ShieldCheck size={15} className="mt-0.5 shrink-0 text-[var(--selo)]" />
                    {item}
                  </div>
                ))}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {[
                {
                  icon: Zap,
                  title: "Aprovação única",
                  text: "O plano acordado libera etapas rotineiras sem confirmação repetida.",
                },
                {
                  icon: Workflow,
                  title: "Retomada real",
                  text: "Jobs, leases e checkpoints permitem continuar depois de uma falha.",
                },
                {
                  icon: LockKeyhole,
                  title: "Menor privilégio",
                  text: "Bots só recebem as ferramentas explicitamente habilitadas.",
                },
                {
                  icon: Sparkles,
                  title: "Sem falso sucesso",
                  text: "Conclusão só é declarada com critérios e artefatos verificáveis.",
                },
              ].map((card) => (
                <div key={card.title} className="panel p-4">
                  <card.icon size={17} className="text-[var(--selo)]" />
                  <h3 className="mt-3 text-[13px] font-semibold text-white/85">{card.title}</h3>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-white/45">{card.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-5 pb-20">
          <div className="relative overflow-hidden rounded-[26px] border border-[var(--selo)]/25 bg-[linear-gradient(135deg,rgba(61,190,130,0.16),rgba(61,190,130,0.03)_55%,transparent)] p-8 sm:p-12">
            <div className="pointer-events-none absolute -right-20 -top-20 h-64 w-64 rounded-full bg-[var(--selo)]/20 blur-3xl" />
            <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="eyebrow text-[#9dfbc6]">Comece agora</p>
                <h2 className="headline mt-2 text-[30px] sm:text-[38px]">
                  Dê ao seu trabalho um sistema operacional.
                </h2>
                <p className="mt-2 text-[13.5px] text-white/55">
                  Crie sua conta, conecte suas ferramentas e conduza a primeira missão.
                </p>
              </div>
              <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
                {user ? (
                  <Link href="/chat" className="btn btn-primary h-11 px-5">
                    Abrir Chat
                    <ArrowRight size={16} />
                  </Link>
                ) : (
                  <Link href="/register" className="btn btn-primary h-11 px-5">
                    Criar conta
                    <ArrowRight size={16} />
                  </Link>
                )}
                <Link href="/download" className="btn btn-secondary h-11 px-5">
                  Baixar para Android
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/[0.06]">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-5 py-10 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <BrandMark size={22} />
            <span className="text-[12.5px] font-medium text-white/60">Plutão OS</span>
            <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-white/25">Orbital</span>
          </div>
          <nav className="flex flex-wrap gap-x-6 gap-y-2 text-[11.5px] text-white/35" aria-label="Rodapé">
            <Link href="/ajuda" className="hover:text-white/70">
              Ajuda
            </Link>
            <Link href="/legal/termos" className="hover:text-white/70">
              Termos
            </Link>
            <Link href="/legal/privacidade" className="hover:text-white/70">
              Privacidade
            </Link>
            <Link href="/legal/licencas" className="hover:text-white/70">
              Licenças
            </Link>
            <Link href="/download" className="hover:text-white/70">
              Android
            </Link>
          </nav>
          <p className="text-[10.5px] text-white/25">
            Sistema Abraçado com o Esforço, Dedicação e Evolução.
          </p>
        </div>
      </footer>
    </div>
  );
}
