/**
 * Modelo único de navegação (fatia 1 da frente de UX).
 *
 * Fonte da verdade para barra inferior (celular), navegação web, menu
 * "Mais" agrupado, atalhos de toque longo e páginas da busca global.
 * Nenhuma página do app fica órfã: toda rota principal está aqui ou é
 * subpágina de um destino daqui (ex.: /bots/loja dentro de Bots).
 */

export type NavItem = {
  href: string;
  label: string;
  description?: string;
  tour?: string;
  /** Palavras extras para a busca global encontrar a página. */
  keywords?: string;
};

export type NavGroup = {
  title: string;
  items: NavItem[];
};

export type NavShortcut = {
  href: string;
  label: string;
  description?: string;
};

export const PRIMARY_NAV: NavItem[] = [
  { href: "/chat", label: "Chat", tour: "open-chat", keywords: "conversa nix mensagem" },
  { href: "/bots", label: "Bots", keywords: "agentes loja bot" },
  {
    href: "/escritorio",
    label: "Escritório",
    description: "Equipe digital: salas, computadores e missões",
    keywords: "equipe salas missoes",
  },
  { href: "/cockpit", label: "Cockpit", tour: "open-cockpit", keywords: "missoes painel evidencias" },
  { href: "/navegador", label: "Navegador", keywords: "browser kernel computador" },
];

/** Menu "Mais" organizado em grupos expansíveis (celular e web). */
export const SECONDARY_NAV_GROUPS: NavGroup[] = [
  {
    title: "Trabalho",
    items: [
      { href: "/conectores", label: "Conectores", description: "Contas, permissões e ferramentas", keywords: "github vercel neon integracoes" },
      { href: "/modelos", label: "Modelos", description: "Catálogo e modo de operação", keywords: "ia groq llm" },
      { href: "/artemis", label: "Executores", description: "Máquinas e sessões de execução", keywords: "artemis runner maquina" },
    ],
  },
  {
    title: "Conta",
    items: [
      { href: "/personalizacao", label: "Personalização", description: "Identidade, personas e voz", keywords: "tema paleta aparencia persona" },
      { href: "/planos", label: "Planos", description: "Uso, limites e cobrança", keywords: "assinatura preco uso" },
      { href: "/configuracoes", label: "Configurações", description: "Conta, segurança e preferências", tour: "settings-link", keywords: "conta seguranca preferencias tema paleta" },
    ],
  },
];

export const SECONDARY_NAV: NavItem[] = SECONDARY_NAV_GROUPS.flatMap((group) => group.items);

/** Páginas que a busca global oferece sem precisar do servidor. */
export const SEARCHABLE_PAGES: NavItem[] = [
  ...PRIMARY_NAV,
  ...SECONDARY_NAV,
  { href: "/bots/loja", label: "Bot Loja", description: "Fila, computador, chat, cofre e conversão", keywords: "loja afiliado mercado livre vendas" },
  { href: "/configuracoes/consentimentos", label: "Consentimentos", description: "Permissões e consentimentos da conta", keywords: "privacidade permissoes lgpd" },
];

/** Atalhos de toque longo nos itens principais da barra inferior. */
export const NAV_SHORTCUTS: Record<string, NavShortcut[]> = {
  "/chat": [{ href: "/chat", label: "Abrir o Chat", description: "Conversar com a Nix" }],
  "/bots": [
    { href: "/bots/loja", label: "Bot Loja", description: "Fila, vídeo e publicação" },
    { href: "/bots", label: "Todos os bots", description: "Equipe e espaços" },
  ],
  "/escritorio": [{ href: "/escritorio", label: "Abrir o Escritório", description: "Salas e computadores" }],
  "/cockpit": [{ href: "/cockpit", label: "Abrir o Cockpit", description: "Missões e evidências" }],
  "/navegador": [{ href: "/navegador", label: "Abrir o Navegador", description: "Computador do bot" }],
};

export function isNavActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Remove acentos e caixa para comparar texto de busca. */
export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

export function filterSearchablePages(query: string, limit = 6): NavItem[] {
  const needle = normalizeSearchText(query);
  if (!needle) return SEARCHABLE_PAGES.slice(0, limit);
  return SEARCHABLE_PAGES.filter((page) =>
    normalizeSearchText(`${page.label} ${page.description ?? ""} ${page.keywords ?? ""}`).includes(needle),
  ).slice(0, limit);
}
