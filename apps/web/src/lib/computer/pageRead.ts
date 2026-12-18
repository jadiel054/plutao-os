/**
 * LEITURA DE TELA do navegador do bot (puro, sem I/O).
 *
 * Lacuna provada em 2026-12-18: após o login o bot só sabia URL/título
 * ("inspect") e clicava por coordenada às cegas — não lia a tela, não
 * identificava botões/campos e acabava dizendo que não tem ferramenta
 * ou mandando o Jadiel fazer manual. Agora a página é lida como um
 * humano lê: texto visível + elementos interativos numerados
 * (botões, links, campos), e o agente clica/digita pelo número ou
 * pelo rótulo — descobrir o site, não adivinhar coordenada.
 */
export type PageElement = {
  index: number;
  tag: string;
  /** button | link | input | select | textarea | outro papel ARIA. */
  role: string;
  label: string;
  href?: string | null;
  inputType?: string | null;
  placeholder?: string | null;
};

export type PageSnapshot = {
  url: string | null;
  title: string | null;
  /** Texto visível resumido (teto aplicado na coleta). */
  text: string;
  elements: PageElement[];
};

export const PAGE_READ_MAX_ELEMENTS = 80;
export const PAGE_READ_MAX_TEXT = 4000;
export const PAGE_TYPE_MAX_TEXT = 500;

function normalizeLabel(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Resolve clique/digitação por índice (da última leitura) ou rótulo.
 * Rótulo: igualdade normalizada primeiro, depois "contém" — o mais
 * curto que contém (evita pegar o card inteiro em vez do botão).
 */
export function matchPageElement(
  elements: PageElement[],
  target: { index?: number; label?: string }
): PageElement | null {
  if (typeof target.index === "number") {
    return elements.find((el) => el.index === target.index) ?? null;
  }
  const wanted = normalizeLabel(target.label ?? "");
  if (!wanted) return null;
  const exact = elements.filter((el) => normalizeLabel(el.label) === wanted);
  if (exact.length > 0) return exact[0] ?? null;
  const containing = elements
    .filter((el) => normalizeLabel(el.label).includes(wanted))
    .sort((a, b) => a.label.length - b.label.length);
  return containing[0] ?? null;
}

/** Campo de senha nunca recebe digitação do agente (só card seguro/cofre). */
export function isPasswordElement(el: PageElement): boolean {
  return (el.inputType ?? "").toLowerCase() === "password";
}

/** Snapshot em texto compacto para o modelo decidir o próximo passo. */
export function formatPageSnapshot(snapshot: PageSnapshot): string {
  const lines: string[] = [
    `Página: ${snapshot.title ?? "(sem título)"} — ${snapshot.url ?? "(sem URL)"}`,
  ];
  const text = snapshot.text.trim().slice(0, PAGE_READ_MAX_TEXT);
  if (text) lines.push(`Texto visível:\n${text}`);
  if (snapshot.elements.length > 0) {
    lines.push("Elementos interativos (use kind click/type com index ou label):");
    for (const el of snapshot.elements.slice(0, PAGE_READ_MAX_ELEMENTS)) {
      const extra = [
        el.inputType ? `type=${el.inputType}` : null,
        el.placeholder ? `placeholder="${el.placeholder}"` : null,
        el.href ? `href=${el.href}` : null,
      ]
        .filter(Boolean)
        .join(" ");
      lines.push(`[${el.index}] ${el.role} "${el.label}"${extra ? ` (${extra})` : ""}`);
    }
  } else {
    lines.push("Nenhum elemento interativo visível nesta tela.");
  }
  return lines.join("\n");
}

