import { describe, expect, it } from "vitest";
import {
  cookieBannerAcceptLabel,
  INTERSTITIAL_CANDIDATE_LABELS,
  interstitialClickEffective,
  interstitialNextClick,
  interstitialOverlayPresent,
  diffPageSnapshots,
  formatPageSnapshot,
  formatPageSnapshotDiff,
  type PageSnapshot,
  isPasswordElement,
  matchPageElement,
  type PageElement,
} from "../pageRead";
import { parseAgentComputerInput } from "@/lib/chat/computerAgentTool";
import {
  detectChatBrowserRequest,
  detectContinueRequest,
} from "@/lib/chat/browserRequest";

const elements: PageElement[] = [
  { index: 0, tag: "a", role: "link", label: "Minha conta", href: "https://exemplo.com/conta" },
  { index: 1, tag: "button", role: "button", label: "Gerar link de afiliado" },
  { index: 2, tag: "input", role: "input", label: "Buscar produtos", inputType: "search", placeholder: "Buscar produtos" },
  { index: 3, tag: "input", role: "input", label: "Senha", inputType: "password" },
];

describe("leitura de tela pós-login", () => {
  it("casa elemento por índice e por rótulo (sem acento/caixa)", () => {
    expect(matchPageElement(elements, { index: 1 })?.label).toContain("Gerar link");
    expect(matchPageElement(elements, { label: "minha conta" })?.index).toBe(0);
    expect(matchPageElement(elements, { label: "gerar link" })?.index).toBe(1);
    expect(matchPageElement(elements, { label: "inexistente" })).toBeNull();
  });

  it("campo de senha é identificado para recusa de digitação", () => {
    expect(isPasswordElement(elements[3]!)).toBe(true);
    expect(isPasswordElement(elements[2]!)).toBe(false);
  });

  it("formata snapshot com elementos numerados para o modelo", () => {
    const text = formatPageSnapshot({
      url: "https://www.mercadolivre.com.br/",
      title: "Mercado Livre",
      text: "Olá, Jadiel",
      elements,
    });
    expect(text).toContain("[1] button \"Gerar link de afiliado\"");
    expect(text).toContain("Olá, Jadiel");
  });
});

describe("tool computer: read/click/type", () => {
  it("parseia read, click por label/index e type com submit", () => {
    expect(parseAgentComputerInput('{"kind":"read","objective":"t"}')?.action).toEqual({ kind: "read" });
    expect(parseAgentComputerInput('{"kind":"click","label":"Minha conta"}')?.action).toMatchObject({ kind: "click", label: "Minha conta" });
    expect(parseAgentComputerInput('{"kind":"click","index":2}')?.action).toMatchObject({ kind: "click", index: 2 });
    expect(parseAgentComputerInput('{"kind":"type","label":"Buscar","text":"fone","submit":true}')?.action)
      .toMatchObject({ kind: "type", text: "fone", submit: true });
  });

  it("recusa click/type sem alvo e type sem texto", () => {
    expect(parseAgentComputerInput('{"kind":"click"}')).toBeNull();
    expect(parseAgentComputerInput('{"kind":"type","label":"Buscar"}')).toBeNull();
  });
});

describe("fluxo completo: tarefa no site e continuar pós-login", () => {
  it("tarefa em site nomeado dispara navegador", () => {
    expect(detectChatBrowserRequest("Gere o link de afiliado no Mercado Livre")?.url)
      .toContain("mercadolivre");
    expect(detectChatBrowserRequest("Publique o produto na Shopee")?.url).toContain("shopee");
  });

  it("opinião sobre o site não dispara", () => {
    expect(detectChatBrowserRequest("O que você acha do Mercado Livre?")).toBeNull();
  });

  it("continue/prossiga é detectado; negação não", () => {
    expect(detectContinueRequest("Continue")).toBe(true);
    expect(detectContinueRequest("prossiga aí")).toBe(true);
    expect(detectContinueRequest("não continue")).toBe(false);
  });
});

describe("snapshot enxuto com diff (reforço D)", () => {
  const base: PageSnapshot = {
    url: "https://kiwify.com.br",
    title: "Kiwify",
    text: "Bem-vindo",
    elements: [
      { index: 0, tag: "a", role: "link", label: "Login", href: "/login" },
      { index: 1, tag: "a", role: "link", label: "Preços", href: "/precos" },
    ],
  };
  it("diff marca elemento novo e removido sem repetir a página inteira", () => {
    const next: PageSnapshot = {
      ...base,
      text: "Bem-vindo de volta",
      elements: [
        { index: 0, tag: "a", role: "link", label: "Login", href: "/login" },
        { index: 1, tag: "button", role: "button", label: "Meus produtos" },
      ],
    };
    const diff = diffPageSnapshots(base, next);
    expect(diff.added.map((e) => e.label)).toEqual(["Meus produtos"]);
    expect(diff.removed.map((e) => e.label)).toEqual(["Preços"]);
    const text = formatPageSnapshotDiff(base, next);
    expect(text).toContain("Elementos novos");
    expect(text).toContain("Meus produtos");
    expect(text.length).toBeLessThan(formatPageSnapshot(next).length + 400);
  });
  it("sem mudança declara tela igual; página nova devolve snapshot enxuto", () => {
    expect(formatPageSnapshotDiff(base, base)).toContain("não mudou");
    const other = { ...base, url: "https://kiwify.com.br/login", title: "Entrar" };
    expect(formatPageSnapshotDiff(base, other)).toContain("Entrar");
    expect(formatPageSnapshotDiff(null, base)).toContain("Login");
  });
});

describe("snapshot nunca vaza valor de input como rótulo", () => {
  const secret = "senha-super-secreta-123";
  const snap: PageSnapshot = {
    url: "https://kiwify.com.br/login",
    title: "Entrar",
    text: "Entre na sua conta",
    elements: [
      { index: 0, tag: "input", role: "input", label: "jadiel@exemplo.com", inputType: "email" },
      { index: 1, tag: "input", role: "input", label: secret, inputType: "password" },
      { index: 2, tag: "input", role: "input", label: "Entrar", inputType: "submit" },
      { index: 3, tag: "input", role: "input", label: "Email", inputType: "email", labelSource: "aria" },
    ],
  };
  it("senha e email preenchidos não aparecem no snapshot nem no diff", () => {
    const text = formatPageSnapshot(snap);
    expect(text).not.toContain(secret);
    expect(text).not.toContain("jadiel@exemplo.com");
    expect(text).toContain("campo de senha");
    expect(text).toContain('[2] input "Entrar"');
    expect(text).toContain('[3] input "Email"');
    const diff = formatPageSnapshotDiff({ ...snap, elements: [] }, snap);
    expect(diff).not.toContain(secret);
    expect(diff).not.toContain("jadiel@exemplo.com");
    expect(matchPageElement(snap.elements, { label: secret })).toBeNull();
    expect(matchPageElement(snap.elements, { label: "Email" })?.index).toBe(3);
  });
});

describe("cookieBannerAcceptLabel", () => {
  it("acha o aceitar do banner de cookies e nomeia sem botão", () => {
    expect(
      cookieBannerAcceptLabel({
        text: "Usamos cookies para melhorar sua experiência.",
        elements: [
          { index: 1, tag: "button", role: "button", label: "Aceitar cookies", labelSource: "text" },
          { index: 2, tag: "button", role: "button", label: "Já tenho conta", labelSource: "text" },
        ],
      })
    ).toBe("Aceitar cookies");
    expect(
      cookieBannerAcceptLabel({ text: "Este site usa cookies.", elements: [] })
    ).toBe("");
    expect(
      cookieBannerAcceptLabel({ text: "Olá! Acesse sua conta", elements: [] })
    ).toBeNull();
  });
});

describe("interstitialNextClick Shopee 2026-12-28", () => {
  const el=(index:number,label:string,inputType?:string)=>({index,tag:inputType?"input":"button",role:"button",label,inputType:inputType??null,labelSource:"text" as const});
  it("idioma primeiro, cookies Aceitar todos os cookies, depois Entre", () => {
    const snap={text:"Selecione seu idioma Aceitar todos os cookies",elements:[el(1,"Português (BR)"),el(2,"English"),el(3,"Aceitar todos os cookies"),el(4,"Entre")]};
    expect(interstitialNextClick(snap,{wantsAccount:true})).toEqual({label:"Português (BR)",kind:"language"});
    expect(cookieBannerAcceptLabel(snap)).toBe("Aceitar todos os cookies");
    const semIdioma={text:snap.text,elements:snap.elements.slice(2)};
    expect(interstitialNextClick(semIdioma,{wantsAccount:true})?.kind).toBe("cookies");
    const home={text:"Shopee",elements:[el(4,"Entre")]};
    expect(interstitialNextClick(home,{wantsAccount:true})).toEqual({label:"Entre",kind:"enter"});
    expect(interstitialNextClick(home,{wantsAccount:false})).toBeNull();
  });
  it("formulário real de login não clica nada", () => {
    const login={text:"Entre",elements:[el(1,"Email","email"),el(2,"Senha","password"),el(3,"Entre")]};
    expect(interstitialNextClick(login,{wantsAccount:true})).toBeNull();
  });
  it("idioma/cookies sobre formulário real dispensam antes do card", () => {
    const login={text:"Selecione seu idioma Usamos cookies Aceitar todos os cookies",elements:[el(1,"Português (BR)"),el(2,"English"),el(3,"Aceitar todos os cookies"),el(4,"Email","email"),el(5,"Senha","password"),el(6,"ENTRAR")]};
    expect(interstitialNextClick(login,{wantsAccount:true})).toEqual({label:"Português (BR)",kind:"language"});
    const semIdioma={text:login.text,elements:login.elements.slice(2)};
    expect(interstitialNextClick(semIdioma,{wantsAccount:true})?.kind).toBe("cookies");
    const limpo={text:"Entrar",elements:login.elements.slice(3)};
    expect(interstitialNextClick(limpo,{wantsAccount:true})).toBeNull();
  });
});

describe("overlay presente e pós-condição de dispensa (Shopee pós-#379)", () => {
  const div = (index: number, label: string) => ({
    index, tag: "div", role: "div", label, labelSource: "text" as const,
  });
  const loginEls = [
    { index: 90, tag: "input", role: "input", label: "Email", inputType: "email", labelSource: "text" as const },
    { index: 91, tag: "input", role: "input", label: "Senha", inputType: "password", labelSource: "text" as const },
  ];
  it("div clicável além do teto de 80 é alvo de dispensa", () => {
    const snap = {
      url: "https://shopee.com.br/buyer/login",
      text: "Selecione seu idioma Português (BR) English Entrar",
      elements: [div(85, "Português (BR)"), div(86, "English"), ...loginEls],
    };
    expect(interstitialNextClick(snap, { wantsAccount: true }))
      .toEqual({ label: "Português (BR)", kind: "language" });
    expect(interstitialOverlayPresent(snap)).toEqual({ language: true, cookies: false });
  });
  it("clique sem efeito NÃO é dispensa; overlay sumido é", () => {
    const before = {
      url: "https://shopee.com.br/buyer/login",
      text: "Selecione seu idioma Português (BR) English",
      elements: [div(0, "Português (BR)"), div(1, "English"), ...loginEls],
    };
    expect(interstitialClickEffective("language", before, before)).toBe(false);
    const after = { url: before.url, text: "Entrar", elements: loginEls };
    expect(interstitialClickEffective("language", before, after)).toBe(true);
    expect(interstitialOverlayPresent(after)).toEqual({ language: false, cookies: false });
  });
  it("cookies: aceitar sumido confirma; banner intacto não", () => {
    const before = {
      url: "https://shopee.com.br/buyer/login",
      text: "Usamos cookies Aceitar todos os cookies",
      elements: [div(0, "Aceitar todos os cookies"), ...loginEls],
    };
    expect(interstitialClickEffective("cookies", before, before)).toBe(false);
    const after = { url: before.url, text: "Entrar", elements: loginEls };
    expect(interstitialClickEffective("cookies", before, after)).toBe(true);
  });
  it("Entre: avança com senha/URL nova; parado na home não confirma", () => {
    const home = {
      url: "https://shopee.com.br/",
      text: "Shopee Entre",
      elements: [{ index: 0, tag: "a", role: "link", label: "Entre", labelSource: "text" as const }],
    };
    expect(interstitialClickEffective("enter", home, home)).toBe(false);
    const login = { url: "https://shopee.com.br/buyer/login", text: "Entrar", elements: loginEls };
    expect(interstitialClickEffective("enter", home, login)).toBe(true);
  });
  it("overlay no texto sem clique coletado é detectado para nomear", () => {
    const snap = {
      url: "https://shopee.com.br/buyer/login",
      text: "Selecione seu idioma Entrar",
      elements: loginEls,
    };
    expect(interstitialNextClick(snap, { wantsAccount: true })).toBeNull();
    expect(interstitialOverlayPresent(snap).language).toBe(true);
  });
  it("lista de candidatos da coleta cobre idioma e cookies", () => {
    expect(INTERSTITIAL_CANDIDATE_LABELS).toContain("portugues (br)");
    expect(INTERSTITIAL_CANDIDATE_LABELS).toContain("aceitar todos os cookies");
  });
});
