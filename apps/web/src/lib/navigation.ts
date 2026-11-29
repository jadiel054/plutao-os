import {
  Activity,
  Bot,
  CircleHelp,
  CreditCard,
  Cpu,
  Globe2,
  LayoutDashboard,
  MessageSquare,
  Plug,
  Settings,
  Sparkles,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type NavEntry = {
  href: string;
  label: string;
  shortLabel?: string;
  description: string;
  icon: LucideIcon;
  tour?: string;
  accent?: "chat" | "bots" | "ops" | "web";
};

export type NavGroup = {
  label: string;
  items: NavEntry[];
};

/** Destinos primários: aparecem na sidebar, na tab bar e no command palette. */
export const PRIMARY_NAV: NavEntry[] = [
  {
    href: "/chat",
    label: "Chat",
    description: "Converse com a Nix e construa com o agente",
    icon: MessageSquare,
    tour: "open-chat",
    accent: "chat",
  },
  {
    href: "/cockpit",
    label: "Missões",
    shortLabel: "Missões",
    description: "Cockpit operacional, fila e execução",
    icon: LayoutDashboard,
    tour: "open-cockpit",
    accent: "ops",
  },
  {
    href: "/bots",
    label: "Bots",
    description: "Assistentes independentes com configuração própria",
    icon: Bot,
    accent: "bots",
  },
  {
    href: "/navegador",
    label: "Navegador",
    description: "Sessões de navegação operadas pelo agente",
    icon: Globe2,
    accent: "web",
  },
];

/** Destinos de plataforma: agrupados por função na sidebar. */
export const PLATFORM_NAV: NavGroup[] = [
  {
    label: "Plataforma",
    items: [
      {
        href: "/conectores",
        label: "Conectores",
        description: "Contas, permissões e ferramentas",
        icon: Plug,
      },
      {
        href: "/personalizacao",
        label: "Personalização",
        description: "Identidade, personas e voz",
        icon: Sparkles,
      },
      {
        href: "/modelos",
        label: "Modelos",
        description: "Catálogo, modo de operação e modelos locais",
        icon: Cpu,
      },
      {
        href: "/artemis",
        label: "Executores",
        description: "Máquinas e sessões de execução",
        icon: Activity,
      },
    ],
  },
  {
    label: "Conta",
    items: [
      {
        href: "/planos",
        label: "Planos",
        description: "Uso, limites e cobrança",
        icon: CreditCard,
      },
      {
        href: "/configuracoes",
        label: "Configurações",
        description: "Conta, segurança e preferências",
        icon: Settings,
        tour: "settings-link",
      },
      {
        href: "/ajuda",
        label: "Ajuda",
        description: "Guias, atalhos e suporte",
        icon: CircleHelp,
      },
    ],
  },
];

export const SECONDARY_NAV: NavEntry[] = PLATFORM_NAV.flatMap((group) => group.items);

export const ALL_NAV: NavEntry[] = [...PRIMARY_NAV, ...SECONDARY_NAV];

export function isNavActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function findNavEntry(pathname: string): NavEntry | undefined {
  return [...ALL_NAV]
    .sort((a, b) => b.href.length - a.href.length)
    .find((entry) => isNavActive(pathname, entry.href));
}

/** Itens da tab bar mobile (o quinto item é "Mais"). */
export const MOBILE_TABS: NavEntry[] = PRIMARY_NAV.slice(0, 4);
