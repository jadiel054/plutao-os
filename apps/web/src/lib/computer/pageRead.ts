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
  /** Origem do rótulo; sem origem confiável, campo não expõe label cru. */
  labelSource?: "aria" | "placeholder" | "title" | "name" | "text" | null;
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
  const safe = elements.map((el) => ({ ...el, label: safeElementLabel(el) }));
  if (typeof target.index === "number") {
    return safe.find((el) => el.index === target.index) ?? null;
  }
  const wanted = normalizeLabel(target.label ?? "");
  if (!wanted) return null;
  const exact = safe.filter((el) => normalizeLabel(el.label) === wanted);
  if (exact.length > 0) return exact[0] ?? null;
  const containing = safe
    .filter((el) => normalizeLabel(el.label).includes(wanted))
    .sort((a, b) => a.label.length - b.label.length);
  return containing[0] ?? null;
}

/** Campo de senha nunca recebe digitação do agente (só card seguro/cofre). */
export function isPasswordElement(el: PageElement): boolean {
  return (el.inputType ?? "").toLowerCase() === "password";
}

/**
 * Rótulo seguro para snapshot/modelo. Valor de input NUNCA é rótulo:
 * provedores antigos podiam preencher `label` com `input.value`, então a
 * formatação também falha fechado para campos de formulário. Só
 * placeholder/tipo descrevem o campo; senha vira descrição genérica.
 */
export function safeElementLabel(el: PageElement): string {
  if (isPasswordElement(el)) return "campo de senha";
  const tag = el.tag.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    // value de submit/button/reset é a legenda do botão, não dado digitado.
    if (["submit", "button", "reset"].includes((el.inputType ?? "").toLowerCase())) {
      return el.label.trim().slice(0, 120) || "botão";
    }
    if (
      el.labelSource &&
      ["aria", "placeholder", "title", "name"].includes(el.labelSource) &&
      el.label.trim()
    ) {
      return el.label.trim().slice(0, 120);
    }
    const placeholder = el.placeholder?.trim();
    if (placeholder) return placeholder.slice(0, 120);
    const type = (el.inputType ?? "").trim().toLowerCase();
    return type ? `campo ${type}` : "campo";
  }
  return el.label;
}

/**
 * Snapshot em texto compacto para o modelo decidir o próximo passo.
 * Enxuto por padrão no loop (custo zero): teto menor de texto/elementos;
 * quem precisa da leitura completa pede os tetos máximos.
 */
export function formatPageSnapshot(
  snapshot: PageSnapshot,
  opts?: { maxText?: number; maxElements?: number }
): string {
  const maxText = opts?.maxText ?? PAGE_READ_MAX_TEXT;
  const maxElements = opts?.maxElements ?? PAGE_READ_MAX_ELEMENTS;
  const lines: string[] = [
    `Página: ${snapshot.title ?? "(sem título)"} — ${snapshot.url ?? "(sem URL)"}`,
  ];
  const text = snapshot.text.trim().slice(0, maxText);
  if (text) lines.push(`Texto visível:\n${text}`);
  if (snapshot.elements.length > 0) {
    lines.push("Elementos interativos (use kind click/type com index ou label):");
    for (const el of snapshot.elements.slice(0, maxElements)) {
      const extra = [
        el.inputType ? `type=${el.inputType}` : null,
        el.placeholder ? `placeholder="${el.placeholder}"` : null,
        el.href ? `href=${el.href}` : null,
      ]
        .filter(Boolean)
        .join(" ");
      lines.push(`[${el.index}] ${el.role} "${safeElementLabel(el)}"${extra ? ` (${extra})` : ""}`);
    }
  } else {
    lines.push("Nenhum elemento interativo visível nesta tela.");
  }
  return lines.join("\n");
}

/**
 * DIFF DE TELA (reforço D — snapshot enxuto): depois da primeira leitura,
 * cada ação devolve só o que mudou (URL/título, elementos que entraram/
 * saíram, texto novo resumido), não a página inteira de novo. É o que
 * fecha Ler Tela → Loop sem pesar custo/latência a cada passo.
 */
export type PageSnapshotDiff = {
  urlChanged: boolean;
  titleChanged: boolean;
  added: PageElement[];
  removed: PageElement[];
  textChanged: boolean;
};

function elementKey(el: PageElement): string {
  return `${el.role}|${normalizeLabel(safeElementLabel(el))}|${el.href ?? ""}|${el.inputType ?? ""}`;
}

export function diffPageSnapshots(
  previous: PageSnapshot | null,
  next: PageSnapshot
): PageSnapshotDiff {
  if (!previous) {
    return {
      urlChanged: true,
      titleChanged: true,
      added: next.elements,
      removed: [],
      textChanged: true,
    };
  }
  const prevKeys = new Map(previous.elements.map((el) => [elementKey(el), el]));
  const nextKeys = new Map(next.elements.map((el) => [elementKey(el), el]));
  return {
    urlChanged: previous.url !== next.url,
    titleChanged: previous.title !== next.title,
    added: next.elements.filter((el) => !prevKeys.has(elementKey(el))),
    removed: previous.elements.filter((el) => !nextKeys.has(elementKey(el))),
    textChanged: previous.text.trim() !== next.text.trim(),
  };
}

const DIFF_MAX_ELEMENTS = 30;
const DIFF_MAX_TEXT = 1200;

/**
 * Texto do diff para o modelo. Sem leitura anterior (ou página nova),
 * devolve o snapshot enxuto completo; com anterior, só as mudanças +
 * os elementos atuais numerados que importam para o próximo passo.
 */
export function formatPageSnapshotDiff(
  previous: PageSnapshot | null,
  next: PageSnapshot
): string {
  if (!previous || previous.url !== next.url) {
    return formatPageSnapshot(next, { maxText: 2000, maxElements: 50 });
  }
  const diff = diffPageSnapshots(previous, next);
  const lines: string[] = [
    `Página: ${next.title ?? "(sem título)"} — ${next.url ?? "(sem URL)"}`,
  ];
  if (!diff.titleChanged && !diff.textChanged && diff.added.length === 0 && diff.removed.length === 0) {
    lines.push("A tela não mudou desde a última leitura.");
  } else {
    if (diff.added.length > 0) {
      lines.push("Elementos novos na tela:");
      for (const el of diff.added.slice(0, DIFF_MAX_ELEMENTS)) {
        const extra = [
          el.inputType ? `type=${el.inputType}` : null,
          el.placeholder ? `placeholder="${el.placeholder}"` : null,
        ].filter(Boolean).join(" ");
        lines.push(`[${el.index}] ${el.role} "${safeElementLabel(el)}"${extra ? ` (${extra})` : ""}`);
      }
    }
    if (diff.removed.length > 0) {
      lines.push(
        `Saíram da tela: ${diff.removed.slice(0, DIFF_MAX_ELEMENTS).map((el) => `"${safeElementLabel(el)}"`).join(", ")}`
      );
    }
    if (diff.textChanged) {
      lines.push(`Texto visível agora:\n${next.text.trim().slice(0, DIFF_MAX_TEXT)}`);
    }
  }
  if (next.elements.length > 0) {
    lines.push("Elementos atuais (use kind click/type com index ou label):");
    for (const el of next.elements.slice(0, 50)) {
      const extra = [
        el.inputType ? `type=${el.inputType}` : null,
        el.placeholder ? `placeholder="${el.placeholder}"` : null,
      ].filter(Boolean).join(" ");
      lines.push(`[${el.index}] ${el.role} "${safeElementLabel(el)}"${extra ? ` (${extra})` : ""}`);
    }
  }
  return lines.join("\n");
}

/**
 * Banner de cookies visível na tela: nomeia em vez de deixar o popup
 * mudo no quadro (bateria 2026-12-19, Mercado Livre). Devolve o rótulo
 * do botão de aceitar quando ele existe, para o agente dispensar o
 * banner como próximo passo; sem botão, só nomeia. Pura.
 */
export function cookieBannerAcceptLabel(
  snapshot: Pick<PageSnapshot, "text" | "elements"> | null | undefined
): string | null {
  if (!snapshot) return null;
  const text = normalizeLabel(snapshot.text ?? "");
  const mentionsCookies = /\bcookies?\b/.test(text);
  const accept = snapshot.elements.find((el) => {
    const label = normalizeLabel(safeElementLabel(el));
    return (
      /aceitar( todos)?( os)?( cookies)?$|accept( all)?( cookies)?$|concordo|entendi|ok, entendi/.test(label) &&
      (mentionsCookies || /cookie/.test(label))
    );
  });
  if (accept) return safeElementLabel(accept);
  return mentionsCookies ? "" : null;
}

/**
 * Rótulos curtos de intersticial conhecido (normalizados). A coleta no
 * navegador usa esta lista para enxergar opção de modal mesmo quando
 * ela é `div` clicável sem role/tag semântica (Shopee 2026-12-28:
 * seletor de idioma sobre o Entrar não era coletado, então o clique
 * determinístico nunca existia). Lista fechada e curta de propósito:
 * não despeja a página inteira no modelo.
 */
export const INTERSTITIAL_CANDIDATE_LABELS = [
  "portugues (br)",
  "english",
  "aceitar todos os cookies",
  "aceitar cookies",
  "aceitar todos",
  "accept all cookies",
  "accept cookies",
  "accept all",
  "concordo",
  "entendi",
] as const;

export type InterstitialKind = "language" | "cookies" | "enter";

/**
 * Overlay de intersticial PRESENTE na tela (texto ou elementos), mesmo
 * quando nenhum clique coletado o dispensa. É o que permite nomear
 * "seletor continua sobre a tela" em vez de afirmar dispensa sem
 * evidência — e pegar modal tardio antes do card de login nascer.
 */
export function interstitialOverlayPresent(
  snapshot: Pick<PageSnapshot, "text" | "elements"> | null | undefined
): { language: boolean; cookies: boolean } {
  if (!snapshot) return { language: false, cookies: false };
  const text = normalizeLabel(snapshot.text ?? "");
  const norm = snapshot.elements.map((el) => normalizeLabel(safeElementLabel(el)));
  const language =
    /selecione seu idioma|select your language|escolha seu idioma|choose your language/.test(text) ||
    (norm.includes("portugues (br)") && norm.includes("english"));
  const cookies = cookieBannerAcceptLabel(snapshot) !== null;
  return { language, cookies };
}

/**
 * Pós-condição do clique de dispensa: só é "dispensado" se o snapshot
 * DEPOIS prova que o overlay sumiu (idioma/cookies) ou que a tela
 * avançou rumo ao login (Entre: senha visível, URL mudou ou o próprio
 * botão saiu). Clique sem efeito devolve false — nunca vira nota de
 * dispensa (Shopee pós-#379: clique anotado, overlay intacto).
 */
export function interstitialClickEffective(
  kind: InterstitialKind,
  before: Pick<PageSnapshot, "url" | "text" | "elements"> | null | undefined,
  after: Pick<PageSnapshot, "url" | "text" | "elements"> | null | undefined
): boolean {
  if (!after) return false;
  const overlay = interstitialOverlayPresent(after);
  if (kind === "language") return !overlay.language;
  if (kind === "cookies") return !overlay.cookies;
  const hasPassword = after.elements.some(isPasswordElement);
  if (hasPassword) return true;
  if (before?.url && after.url && before.url !== after.url) return true;
  const norm = after.elements.map((el) => normalizeLabel(safeElementLabel(el)));
  return !norm.some((l) =>
    ["entre", "entrar", "acesse", "acesse sua conta", "login"].includes(l)
  );
}

/**
 * Próximo clique determinístico de intersticial (Shopee 2026-12-28):
 * idioma → cookies → Entre (só objetivo de conta). Sem depender do
 * modelo repetir read até timeout; formulário real não clica nada.
 */
export function interstitialNextClick(
  snapshot: Pick<PageSnapshot, "text" | "elements"> | null | undefined,
  opts: { wantsAccount: boolean }
): { label: string; kind: InterstitialKind } | null {
  if (!snapshot) return null;
  const labels = snapshot.elements.map((el) => safeElementLabel(el));
  const norm = labels.map(normalizeLabel);
  const hasPassword = snapshot.elements.some(isPasswordElement);
  // Overlay sobre o formulário real (Shopee pós-#376): idioma/cookies
  // dispensam mesmo com senha na tela, antes do card seguro; só o
  // clique "Entre" é barrado em formulário real.
  const langIdx = norm.findIndex((l) => l === "portugues (br)");
  if (langIdx >= 0 && norm.some((l) => l === "english")) {
    return { label: labels[langIdx]!, kind: "language" };
  }
  const cookie = cookieBannerAcceptLabel(snapshot);
  if (cookie) return { label: cookie, kind: "cookies" };
  if (opts.wantsAccount && !hasPassword) {
    const enterIdx = norm.findIndex((l) => ["entre", "entrar", "acesse", "acesse sua conta", "login"].includes(l));
    if (enterIdx >= 0) return { label: labels[enterIdx]!, kind: "enter" };
  }
  return null;
}
