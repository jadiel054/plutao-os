/**
 * Fase 2 — ADAPTADOR REAL: Browserless Cloud (plano Free) via CDP.
 *
 * Conexao REAL com Chromium remoto:
 *   wss://production-sfo.browserless.io/chromium?token=...
 * via playwright-core (connectOverCDP). Tela REAL via CDP Screencast
 * (Page.startScreencast, frames JPEG) e input REAL via CDP
 * (Input.dispatchMouseEvent / dispatchKeyEvent / navigation).
 *
 * Limitacoes REAIS do plano Free (verificadas na documentacao oficial
 * docs.browserless.io, nov/2026):
 *  - Duracao maxima de sessao: 2 minutos por conexao.
 *  - Concorrencia: 2 navegadores (o Plutao usa no maximo 1).
 *  - 1.000 unidades/mes (1 unidade = 30s de navegador; ~8h no total). Sem
 *    overage: novas conexoes sao REJEITADAS (429) quando a cota acaba.
 *  - Reconectar conta como NOVA conexao e o estado do navegador NAO e'
 *    preservado no plano Free (sessoes persistentes sao de plano pago).
 *    O estado que sobrevive e' o do sandbox de arquivos da conversa.
 *  - Live URL interativo existe no Free, mas e' URL publica por portador —
 *    o Plutao NAO usa: tela e input passam pelas rotas autenticadas.
 */
import { randomUUID } from "node:crypto";
import { normalizeEnvValue } from "../env";
import { isForbiddenNavigateUrl, egressDecisionForUrl, isLoginScreen } from "../urlGuard";
import { classifyDomLogin, type DomLoginSignals } from "../loginDetect";
import {
  INTERSTITIAL_CANDIDATE_LABELS,
  PAGE_READ_MAX_ELEMENTS,
  PAGE_READ_MAX_TEXT,
  matchPageElement,
  type PageSnapshot,
} from "../pageRead";
// Import apenas de TIPOS: o `playwright-core` em runtime é carregado por
// import dinâmico dentro de open() (abaixo). Um import estático aqui faz o
// Node carregar o pacote — e ler `browsers.json` — no import do módulo,
// o que quebra com `Cannot find module '.../playwright-core/browsers.json'`
// em serverless/Vercel até em rotas que nunca abrem navegador.
import type { Browser, CDPSession, Page } from "playwright-core";
import {
  ComputerProviderError,
  type ComputerBrowserAction,
  type ComputerActionResult,
  type ComputerConnectionInfo,
  type ComputerController,
  type ComputerProvider,
  type ComputerScreenFrame,
  type ComputerSession,
  type ComputerSessionSnapshot,
  type ComputerSessionStatus,
  type CreateSessionOptions,
} from "../provider";

const BROWSERLESS_FREE_MAX_SESSION_MS = 2 * 60 * 1000;
const BROWSERLESS_FREE_MONTHLY_UNITS = 1000;
const UNIT_MS = 30_000;

/**
 * Ritmo garantido da tela: captura real (Page.captureScreenshot) a cada
 * 2 s enquanto houver espectador e nenhum quadro de screencast recente.
 * O screencast headless pode ficar mudo (página em branco não repinta) —
 * sem a bomba de captura a tela ficava "conectado" sem quadro nenhum.
 * A UI nomeia esse ritmo; não é fingido de vídeo ao vivo.
 */
/** Teclas nomeadas → CDP (key/code/virtual key). */
const NAMED_CDP_KEYS: Record<string, { key: string; code: string; vk: number }> = {
  Enter: { key: "Enter", code: "Enter", vk: 13 },
  Escape: { key: "Escape", code: "Escape", vk: 27 },
  Tab: { key: "Tab", code: "Tab", vk: 9 },
  Backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  Delete: { key: "Delete", code: "Delete", vk: 46 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  Home: { key: "Home", code: "Home", vk: 36 },
  End: { key: "End", code: "End", vk: 35 },
  PageUp: { key: "PageUp", code: "PageUp", vk: 33 },
  PageDown: { key: "PageDown", code: "PageDown", vk: 34 },
  F5: { key: "F5", code: "F5", vk: 116 },
};

export const SCREEN_CAPTURE_INTERVAL_MS = 2_000;
const CDP_CONNECT_TIMEOUT_MS = 15_000;
const CDP_CALL_TIMEOUT_MS = 10_000;

/**
 * Detalhe de erro seguro para log e tela: mensagens do Playwright/CDP
 * carregam a URL de conexão com credencial efêmera (jwt/token) — nunca
 * podem sair do servidor como vieram.
 */
export function sanitizeComputerErrorDetail(raw: string): string {
  return raw
    .replace(/wss?:\/\/\S+/gi, "[url de conexão omitida]")
    .replace(/https?:\/\/\S+/gi, "[url omitida]")
    .replace(/\b(jwt|token|api[_-]?key|authorization)\s*[:=]\s*\S+/gi, "$1=[omitido]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [omitido]")
    .slice(0, 300);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${label} não respondeu em ${Math.round(ms / 1000)}s`)),
        ms
      );
      timer.unref?.();
    }),
  ]);
}

export type BrowserlessConfig = {
  token: string;
  endpoint: string; // wss://…/chromium (sem token dependendo do fluxo)
  maxSessionMs: number;
  monthlyBudgetUnits: number;
  /**
   * Provedor dono da sessão quando o endpoint vem de outro serviço
   * (ex.: Kernel cria o browser via API e devolve a URL CDP pronta).
   * Ausente = "browserless".
   */
  providerKind?: ComputerSessionSnapshot["provider"];
  /**
   * Resolve a URL CDP completa (com credencial efêmera) sob demanda e,
   * opcionalmente, como liberar o recurso remoto ao encerrar. Usado pelo
   * provedor Kernel: a URL só existe depois do POST /browsers e o browser
   * remoto precisa de DELETE ao fechar — sem isso ele fica em standby
   * consumindo a janela de inatividade. A URL NUNCA é persistida/logada.
   */
  resolveCdpEndpoint?: () => Promise<{
    url: string;
    dispose?: () => Promise<void>;
    /**
     * Browser remoto já existia antes desta tentativa (recuperado pelo
     * nome no Kernel): falha de conexão NÃO o deleta — a próxima
     * tentativa pode recuperar a mesma página.
     */
    preExisting?: boolean;
  }>;
};

export function readBrowserlessConfig(): BrowserlessConfig | null {
  const token = normalizeEnvValue(process.env.BROWSERLESS_API_TOKEN);
  if (!token) return null;
  const endpoint =
    normalizeEnvValue(process.env.BROWSERLESS_ENDPOINT) ||
    "wss://production-sfo.browserless.io/chromium";
  // Parse de int opcional: undefined/string vazia/inválida → null (usa o
  // fallback); "0" é valor EXPLÍCITO e é respeitado (auditoria P2: uma cota
  // configurada como zero não pode virar o default do Free).
  const envMaxSession = parseOptionalInt(process.env.BROWSERLESS_MAX_SESSION_MS);
  const maxSessionMs = Math.min(
    BROWSERLESS_FREE_MAX_SESSION_MS,
    Math.max(10_000, envMaxSession ?? BROWSERLESS_FREE_MAX_SESSION_MS)
  );
  return {
    token,
    endpoint,
    maxSessionMs,
    monthlyBudgetUnits: Math.max(
      0,
      parseOptionalInt(process.env.PLUTAO_COMPUTER_MONTHLY_UNITS) ?? BROWSERLESS_FREE_MONTHLY_UNITS
    ),
  };
}

function parseOptionalInt(raw: string | undefined): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

/** Monta a WS URL efêmera em memória — NUNCA persistida nem logada. */
function cdpUrl(config: BrowserlessConfig): string {
  const suffix = config.endpoint.includes("?") ? "&" : "?";
  const timeout = Math.max(config.maxSessionMs, 10_000);
  return `${config.endpoint}${suffix}token=${encodeURIComponent(config.token)}&timeout=${timeout}`;
}

type CollectedElement = {
  index: number;
  tag: string;
  role: string;
  label: string;
  href: string | null;
  inputType: string | null;
  placeholder: string | null;
  labelSource: "aria" | "placeholder" | "title" | "name" | "text" | null;
};

/**
 * Coleta ÚNICA de elementos, executada DENTRO da página (serializada
 * pelo Playwright — autocontida, sem closure/import). Leitura, clique
 * e digitação usam a mesma ordem: o índice da leitura aponta para o
 * mesmo nó no clique.
 *
 * Além dos semânticos (a/button/input/[role]), enxerga candidato de
 * intersticial conhecido mesmo como `div` clicável sem role — o
 * seletor de idioma da Shopee sobre o Entrar (2026-12-28) não era
 * coletado e o clique determinístico nunca existia. Candidato exige
 * texto curto EXATO da lista fechada, nó folha (sem filho com o mesmo
 * texto) e visível; entra ANTES do teto, então modal em portal no fim
 * do DOM não cai fora dos 80. `pickIndex` devolve o nó (clique);
 * sem ele, devolve os dados (leitura).
 */
function collectNodesInPage(args: {
  maxElements: number;
  candidateLabels: string[];
  pickIndex?: number;
}): CollectedElement[] | Element | null {
  const visible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const st = getComputedStyle(el as HTMLElement);
    return r.width > 0 && r.height > 0 && st.display !== "none" && st.visibility !== "hidden";
  };
  const normalize = (value: string) =>
    value
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  const labelOf = (el: Element) => {
    const h = el as HTMLElement;
    const input = el as HTMLInputElement;
    const tag = el.tagName.toLowerCase();
    // Valor de campo NUNCA vira rótulo do snapshot/modelo. Em
    // input/textarea/select só metadados descrevem o campo; o
    // `value` de botão submit é o texto do botão, não dado digitado.
    if (tag === "input" && ["submit", "button", "reset"].includes(input.type)) {
      return (h.getAttribute("aria-label") || input.value || h.getAttribute("title") || "")
        .trim().slice(0, 120);
    }
    if (tag === "input" || tag === "textarea" || tag === "select") {
      return (
        h.getAttribute("aria-label") ||
        input.placeholder ||
        h.getAttribute("title") ||
        input.name ||
        ""
      ).trim().slice(0, 120);
    }
    return (
      h.getAttribute("aria-label") ||
      (h.innerText || "").trim().split("\n")[0] ||
      h.getAttribute("title") ||
      ""
    ).trim().slice(0, 120);
  };
  const semantic = [...document.querySelectorAll(
    'a[href],button,input,select,textarea,[role="button"],[role="link"],[role="tab"],[role="menuitem"]'
  )].filter(visible);
  const semanticSet = new Set(semantic);
  const wanted = new Set(args.candidateLabels);
  const candidates = [...document.querySelectorAll("div,span,li,p")]
    .filter((el) => {
      if (semanticSet.has(el) || !visible(el)) return false;
      const text = normalize((el as HTMLElement).innerText || "");
      if (!wanted.has(text)) return false;
      // Nó folha: pai e filho com o mesmo texto duplicariam o alvo;
      // fica o mais interno (é onde o handler costuma estar).
      return ![...el.children].some(
        (child) => normalize((child as HTMLElement).innerText || "") === text
      );
    })
    .slice(0, 12);
  // Overlay primeiro: opção de modal é o próximo passo, não o 81º link.
  const nodes = [...candidates, ...semantic].slice(0, args.maxElements);
  if (typeof args.pickIndex === "number") {
    const node = nodes[args.pickIndex] as HTMLElement | undefined;
    if (node) node.scrollIntoView({ block: "center" });
    return node ?? null;
  }
  return nodes.map((el, index) => {
    const h = el as HTMLElement;
    const input = el as HTMLInputElement;
    const tag = el.tagName.toLowerCase();
    const role =
      h.getAttribute("role") ||
      (tag === "a" ? "link" : tag === "button" ? "button" : tag);
    return {
      index,
      tag,
      role,
      label: labelOf(el) || "(sem rótulo)",
      href: tag === "a" ? (el as HTMLAnchorElement).href : null,
      inputType: tag === "input" ? input.type : null,
      placeholder: input.placeholder || null,
      labelSource: h.getAttribute("aria-label")
        ? ("aria" as const)
        : tag === "input" || tag === "textarea" || tag === "select"
          ? input.placeholder
            ? ("placeholder" as const)
            : h.getAttribute("title")
              ? ("title" as const)
              : input.name
                ? ("name" as const)
                : null
          : ("text" as const),
    };
  });
}

class BrowserlessSession implements ComputerSession {
  readonly id: string;
  readonly provider: ComputerSessionSnapshot["provider"];
  private status: ComputerSessionStatus = "creating";
  private controller: ComputerController = "agent";
  private error: string | null = null;
  private createdAt = Date.now();
  private lastSeenAt = Date.now();
  private leaseExpiresAt = Date.now();
  private closed = false;

  private browser: Browser | null = null;
  private page: Page | null = null;
  private cdp: CDPSession | null = null;
  private screenListeners = new Set<(frame: ComputerScreenFrame) => void>();
  private lastFrame: ComputerScreenFrame | null = null;
  private egressBlockedCount = 0;
  private lastKnownTitle: string | null = null;

  /** Título real após navegar: o Chromium mostra "Loading <url>" até a
   * página assentar — esse placeholder ia para a evidência como se fosse
   * o título (teste da #303). Espera curta pelo título de verdade. */
  private async settlePageTitle(): Promise<void> {
    for (let attempt = 0; attempt < 6; attempt++) {
      await this.refreshPageTitle();
      if (this.lastKnownTitle && !/^loading\s/i.test(this.lastKnownTitle)) return;
      await new Promise((resolve) => setTimeout(resolve, 500).unref?.());
    }
    if (this.lastKnownTitle && /^loading\s/i.test(this.lastKnownTitle)) {
      this.lastKnownTitle = null;
    }
  }

  private async refreshPageTitle(): Promise<void> {
    try {
      const title = this.page ? await this.page.title() : null;
      this.lastKnownTitle = title && /^loading\s/i.test(title) ? null : title;
    } catch {
      /* título é best-effort; URL segue identificando a página */
    }
  }
  constructor(
    private readonly config: BrowserlessConfig,
    readonly conversationId: string,
    readonly userId: string,
    durableId?: string,
    private readonly attachOnly = false
  ) {
    // Id durável (linha computer_sessions) quando o manager já fechou o
    // gate no store; re-attach de outra instância reabre o MESMO id.
    this.id = durableId ?? `cbrl-${randomUUID()}`;
    this.provider = config.providerKind ?? "browserless";
  }

  private disposeRemote: (() => Promise<void>) | null = null;
  private remotePreExisting = false;
  private framePumpTimer: ReturnType<typeof setInterval> | null = null;
  private captureInFlight = false;
  private lastFrameAt = 0;

  async open(): Promise<void> {
    if (this.closed) throw new ComputerProviderError("SESSION_NOT_FOUND", "Sessão já encerrada.");
    try {
      this.status = "creating";
      // Import dinâmico (não estático): o `playwright-core` só é carregado
      // quando uma sessão de navegador é realmente aberta. O pacote lê
      // `browsers.json` no carregamento, e esse arquivo não vai para o
      // pacote da função serverless no Vercel — com import estático, até
      // rotas que nunca usam navegador morriam no import (ver
      // outputFileTracingIncludes no next.config.ts).
      const { chromium } = await import("playwright-core");
      let url = cdpUrl(this.config);
      if (this.config.resolveCdpEndpoint) {
        const resolved = await this.config.resolveCdpEndpoint();
        url = resolved.url;
        this.disposeRemote = resolved.dispose ?? null;
        this.remotePreExisting = Boolean(resolved.preExisting);
      }
      this.browser = await chromium.connectOverCDP(url, {
        timeout: CDP_CONNECT_TIMEOUT_MS,
      });
      const context = this.browser.contexts()[0] ?? (await this.browser.newContext());
      this.page = context.pages()[0] ?? (await context.newPage());
      this.cdp = await context.newCDPSession(this.page);
      // EGRESS GUARD PRIMEIRO (auditoria de 2º nível): instalado ANTES de
      // qualquer interação com a página — antes de Page.enable, de métricas,
      // de screencast e de qualquer navegação. Nenhuma request da página pode
      // acontecer sem o guard ativo; a janela pré-navegação fica fechada.
      await this.installEgressGuard();
      await this.cdp.send("Page.enable").catch(() => undefined);
      // Viewport coerente para o screencast (chamada real de CDP).
      await this.cdp
        .send("Emulation.setDeviceMetricsOverride", {
          width: 1280,
          height: 720,
          deviceScaleFactor: 1,
          mobile: false,
        })
        .catch(() => undefined);
      if (!this.attachOnly) {
      this.cdp.on("Page.screencastFrame", (params) => this.onScreencastFrame(params));
      // Screencast é o caminho rápido quando a página repinta, mas NÃO é
      // requisito: em headless ele pode recusar/ficar mudo e a bomba de
      // captura periódica (abaixo) garante o quadro. Falha aqui não
      // derruba mais a sessão inteira.
      await withTimeout(
        this.cdp.send("Page.startScreencast", {
          format: "jpeg",
          quality: 60,
          maxWidth: 1280,
          maxHeight: 720,
          everyNthFrame: 1,
        }),
        CDP_CALL_TIMEOUT_MS,
        "Page.startScreencast"
      ).catch((error: unknown) => {
        console.error(
          "[computer/browserless] screencast indisponível; tela segue por captura periódica:",
          sanitizeComputerErrorDetail(error instanceof Error ? error.message : String(error))
        );
      });
      // PRIMEIRO QUADRO garantido: o screencast só emite em repintura e a
      // página inicial em branco pode nunca repintar — sem isto a tela
      // ficava "conectado" sem quadro nenhum (reteste 2026-12-15). A
      // captura inicial vira o frame de replay do stream.
      await this.captureFrameNow();
      }
      this.browser.on("disconnected", () => this.onDisconnected("conexão CDP perdida"));
      if (!this.attachOnly) this.startFramePump();
      await this.refreshPageTitle();
      this.status = "ready";
      this.createdAt = Date.now();
      this.renewLease();
    } catch (error) {
      this.status = "error";
      const rawMessage = error instanceof Error ? error.message : "falha ao conectar";
      const detail = sanitizeComputerErrorDetail(rawMessage);
      this.error = detail;
      // Causa NOMEADA no log do servidor (sem credencial): antes a falha
      // morria aqui sem nenhum registro e a tela só via "desligado".
      console.error(
        `[computer/browserless] open falhou (provedor ${this.provider}):`,
        detail
      );
      // Fail-closed (inclui egress guard): destrói a conexão parcial.
      // Browser pré-existente (recuperado pelo nome) NÃO é deletado: a
      // próxima tentativa pode reconectar na mesma página.
      await this.teardownBrowser(!this.remotePreExisting).catch(() => undefined);
      // Erro já nomeado pelo provedor (chave recusada, cota do Kernel,
      // Kernel fora do ar) atravessa como está — mascarar tudo de
      // "Chromium remoto" escondia a causa de quem podia corrigir.
      if (error instanceof ComputerProviderError) throw error;
      if (/429|rate|concurren|limite de sessões|simultâneas/i.test(rawMessage)) {
        throw new ComputerProviderError(
          "QUOTA_EXHAUSTED",
          "Provedor recusou nova conexão (cota de unidades ou concorrência esgotada).",
          detail
        );
      }
      throw new ComputerProviderError(
        "PROVIDER_UNAVAILABLE",
        `Não foi possível conectar ao Chromium remoto. (${detail})`,
        detail
      );
    }
  }

  private unitsUsed = 0;

  private renewLease(): void {
    const now = Date.now();
    this.lastSeenAt = now;
    // Prazo da sessão = teto duro desde a criação. Antes era
    // min(teto, agora+30s) e NADA renovava esse prazo no heartbeat/
    // stream/quadro: toda sessão "expirava" 30s depois de abrir e o
    // heartbeat a encerrava — estados contraditórios na tela e nenhum
    // quadro após a espera (reteste 2026-12-15). Inatividade do browser
    // remoto é do provedor (timeout dele); o canal tem lease próprio.
    this.leaseExpiresAt = sessionLeaseExpiresAt(this.createdAt, this.config.maxSessionMs);
    // Cota estimada: uma unidade por 30s de navegador real.
    this.unitsUsed = Math.ceil((now - this.createdAt) / UNIT_MS);
  }

  /**
   * EGRESS GUARD (CDP Fetch): intercepta TODAS as requisições da página —
   * cobre redirecionamentos e requisições secundárias, que fugiriam do
   * guard de navegação. Redes privadas/loopback/metadata falham com
   * BlockedByClient. Instalado ANTES da primeira navegação (ver open()).
   * Best-effort no Cloud (browser remoto); a garantia dura de rede é
   * política de egress no worker (self-hosted — docs/WORKER_COMPUTER_MINIPC.md).
   */
  /**
   * FAIL-CLOSED: se `Fetch.enable` falhar (ou o guard não puder ser
   * instalado), a inicialização é INTERROMPIDA com erro — o navegador nunca
   * navega desprotegido; o chamador (open()) destrói a sessão.
   * Limitação honesta: a proteção completa contra DNS rebinding/SSRF exige
   * validação de REDE no worker/egress, não apenas checagem de URL no app.
   */
  private async installEgressGuard(): Promise<void> {
    const cdp = this.cdp;
    if (!cdp) {
      throw new ComputerProviderError("PROVIDER_UNAVAILABLE", "Sem sessão CDP para instalar o guard de egress.");
    }
    cdp.on("Fetch.requestPaused", (params: { requestId: string; request?: { url?: string } }) => {
      void this.onEgressRequestPaused(params).catch(() => undefined);
    });
    await withTimeout(cdp.send("Fetch.enable", {}), CDP_CALL_TIMEOUT_MS, "Fetch.enable");
  }

  private async onEgressRequestPaused(params: { requestId: string; request?: { url?: string } }): Promise<void> {
    const cdp = this.cdp;
    if (!cdp) return;
    const decision = egressDecisionForUrl(params.request?.url ?? "");
    if (decision.allow) {
      await cdp.send("Fetch.continueRequest", { requestId: params.requestId }).catch(() => undefined);
      return;
    }
    this.egressBlockedCount += 1;
    await cdp
      .send("Fetch.failRequest", { requestId: params.requestId, errorReason: decision.errorReason })
      .catch(() => undefined);
  }

  egressBlockedRequests(): number {
    return this.egressBlockedCount;
  }

  private onScreencastFrame(params: {
    data?: string;
    metadata?: { deviceWidth?: number; deviceHeight?: number };
    sessionId?: number;
  }): void {
    if (!params.data || this.closed) return;
    const frame: ComputerScreenFrame = {
      data: params.data,
      width: params.metadata?.deviceWidth ?? 1280,
      height: params.metadata?.deviceHeight ?? 720,
      capturedAt: Date.now(),
    };
    this.lastFrame = frame;
    this.lastFrameAt = frame.capturedAt;
    this.lastSeenAt = Date.now();
    for (const listener of this.screenListeners) {
      try {
        listener(frame);
      } catch {
        /* listener do request termineu — não derruba a sessão */
      }
    }
    if (typeof params.sessionId === "number") {
      void this.cdp
        ?.send("Page.screencastFrameAck", { sessionId: params.sessionId })
        .catch(() => undefined);
    }
  }

  /** Captura real imediata da página atual; vira quadro para os ouvintes. */
  private async captureFrameNow(): Promise<void> {
    const cdp = this.cdp;
    if (!cdp || this.closed || this.captureInFlight) return;
    this.captureInFlight = true;
    try {
      const shot = await withTimeout(
        cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 60 }),
        CDP_CALL_TIMEOUT_MS,
        "Page.captureScreenshot"
      ).catch(() => null);
      const data = (shot as { data?: string } | null)?.data;
      if (data) this.onScreencastFrame({ data });
      await this.refreshPageTitle();
    } finally {
      this.captureInFlight = false;
    }
  }

  /**
   * Bomba de captura: com espectador conectado e sem quadro recente do
   * screencast, captura a página real a cada SCREEN_CAPTURE_INTERVAL_MS.
   * É o que garante quadro em página parada/em branco e em headless sem
   * screencast. Sem espectador, não captura (não queima o provedor).
   */
  private startFramePump(): void {
    if (this.framePumpTimer) return;
    this.framePumpTimer = setInterval(() => {
      if (this.closed || this.screenListeners.size === 0) return;
      if (Date.now() - this.lastFrameAt < SCREEN_CAPTURE_INTERVAL_MS - 200) return;
      void this.captureFrameNow();
    }, SCREEN_CAPTURE_INTERVAL_MS);
    this.framePumpTimer.unref?.();
  }

  private onDisconnected(reason: string): void {
    if (this.closed) return;
    if (this.status !== "reconnecting") {
      this.status = "reconnecting";
      this.error = reason;
    }
  }

  snapshot(): ComputerSessionSnapshot {
    const live: ComputerSessionStatus =
      this.status === "ready" && Date.now() > this.leaseExpiresAt
        ? "expired"
        : this.status;
    return {
      sessionId: this.id,
      provider: this.provider,
      status: live,
      controller: this.controller,
      createdAt: this.createdAt,
      leaseExpiresAt: this.leaseExpiresAt,
      lastSeenAt: this.lastSeenAt,
      unitsUsed: this.unitsUsed,
      error: this.error,
      pageUrl: this.page?.url() ?? null,
      pageTitle: this.lastKnownTitle,
    };
  }

  connectionInfo(screenEndpoint: string, inputEndpoint: string): ComputerConnectionInfo {
    const snap = this.snapshot();
    return {
      sessionId: snap.sessionId,
      provider: this.provider,
      status: snap.status,
      controller: snap.controller,
      screenTransport: "sse-screencast-proxy",
      screenEndpoint,
      inputEndpoint,
    };
  }

  /**
   * CAS exclusivo de controle. Seção síncrona do event-loop: entre a checagem
   * e a atribuição não há await — atômico nesta instância; a exclusividade
   * entre instâncias fica no sessionManager (ver Fase 4).
   */
  compareAndSetController(from: ComputerController, to: ComputerController): boolean {
    if (this.controller !== from) return false;
    this.controller = to;
    return true;
  }

  async executeAction(
    action: ComputerBrowserAction,
    options?: { signal?: AbortSignal }
  ): Promise<ComputerActionResult | void> {
    // FENCING: nenhuma etapa é executada (nem começada) com lock perdido.
    const guard = () => {
      if (options?.signal?.aborted) {
        throw new ComputerProviderError(
          "SESSION_NOT_FOUND",
          "Ação humana abortada: lock perdido (controle mudou ou ação mais recente assumiu)."
        );
      }
    };
    guard();
    const snap = this.snapshot();
    if (this.closed || snap.status === "closed" || snap.status === "expired") {
      throw new ComputerProviderError("SESSION_NOT_FOUND", "Sessão de navegador não está ativa.");
    }
    if (snap.status === "reconnecting") {
      throw new ComputerProviderError("PROVIDER_UNAVAILABLE", "Sessão reconectando; tente novamente.");
    }
    const cdp = this.cdp;
    if (!cdp || !this.page) {
      throw new ComputerProviderError("PROVIDER_UNAVAILABLE", "Sem sessão CDP ativa.");
    }
    // Página real pós-ação para TODA ação (clique/tecla/scroll também):
    // antes só navigate devolvia URL/título e a evidência saía
    // "Página não identificada" com a página aberta na tela.
    const currentPageInfo = async () => {
      const pageUrl = this.page?.url() ?? null;
      let pageTitle: string | null = null;
      try {
        pageTitle = this.page ? await this.page.title() : null;
        this.lastKnownTitle = pageTitle;
      } catch {
        pageTitle = null;
      }
      const dom = await this.detectLoginDom().catch(() => null);
      return {
        pageUrl: pageUrl ?? undefined,
        pageTitle: pageTitle ?? undefined,
        isLogin: isLoginScreen(pageUrl, pageTitle) || (dom ? classifyDomLogin(dom) : false),
      };
    };
    if (action.kind === "navigate") {
      if (isForbiddenNavigateUrl(action.url)) {
        throw new ComputerProviderError(
          "NOT_AUTHORIZED",
          "URL de navegação não permitida (endereços internos/privados são bloqueados)."
        );
      }
      guard();
      // domcontentloaded, não "load": página com recurso pendurado
      // segurava a requisição (e os controles da tela) por minutos.
      try {
        await this.page.goto(action.url, { timeout: 20_000, waitUntil: "domcontentloaded" });
      } catch (error) {
        // Timeout de domcontentloaded ≠ navegação falhou: a página pode
        // ter chegado (example.org no reteste da #304). Se a URL atual é
        // a pedida, é sucesso real; senão o erro sobe nomeado.
        const current = this.page.url();
        let arrived = false;
        try {
          arrived = new URL(current).hostname === new URL(action.url).hostname;
        } catch { arrived = false; }
        if (!arrived) throw error;
      }
      guard();
      await this.settlePageTitle();
      this.renewLease();
      return currentPageInfo();
    }
    if (action.kind === "mouse") {
      guard();
      const button = action.button ?? "left";
      switch (action.type) {
        case "move":
          await cdp.send("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: action.x,
            y: action.y,
            button,
            buttons: action.button ? 1 : 0,
          });
          break;
        case "down":
          await cdp.send("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: action.x,
            y: action.y,
            button,
            buttons: 1,
            clickCount: action.clickCount ?? 1,
          });
          break;
        case "up":
          await cdp.send("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: action.x,
            y: action.y,
            button,
            buttons: 0,
            clickCount: action.clickCount ?? 1,
          });
          break;
        case "click":
          await cdp.send("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: action.x,
            y: action.y,
            button,
            buttons: 1,
            clickCount: action.clickCount ?? 1,
          });
          await cdp.send("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: action.x,
            y: action.y,
            button,
            buttons: 0,
            clickCount: action.clickCount ?? 1,
          });
          break;
      }
      this.renewLease();
      return currentPageInfo();
    }
    if (action.kind === "key") {
      guard();
      if (action.text.length > 64) {
        throw new ComputerProviderError("PROVIDER_UNAVAILABLE", "Texto acima do limite.");
      }
      const modifiers = action.modifiers ?? 0;
      const named = NAMED_CDP_KEYS[action.text];
      if (named) {
        // Tecla nomeada (setas/Enter/F5…) com modificadores: Alt+← volta,
        // Alt+→ avança — sem isto não havia voltar/avançar/recarregar.
        await cdp.send("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: named.key,
          code: named.code,
          windowsVirtualKeyCode: named.vk,
          modifiers,
        });
        await cdp.send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: named.key,
          code: named.code,
          windowsVirtualKeyCode: named.vk,
          modifiers,
        });
      } else if (modifiers && [...action.text].length === 1) {
        const char = action.text;
        await cdp.send("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: char,
          code: /^[a-z]$/i.test(char) ? `Key${char.toUpperCase()}` : undefined,
          modifiers,
        });
        await cdp.send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: char,
          code: /^[a-z]$/i.test(char) ? `Key${char.toUpperCase()}` : undefined,
          modifiers,
        });
      } else {
        // Texto em LOTE num comando só (Input.insertText): antes cada
        // caractere era um par keyDown/keyUp — e, pior, cada caractere
        // virava uma requisição HTTP serial no cliente (~40s p/ 15 chars).
        await cdp.send("Input.insertText", { text: action.text });
      }
      this.renewLease();
      return currentPageInfo();
    }
    // scroll
    guard();
    await cdp
      .send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: action.x,
        y: action.y,
        deltaX: action.deltaX,
        deltaY: action.deltaY,
      })
      .catch(async () => {
        const page = this.page;
        if (page) {
          await page.evaluate(
            ([scrollX, scrollY]) => {
              window.scrollBy(scrollX ?? 0, scrollY ?? 0);
            },
            [action.deltaX, action.deltaY] as const
          );
        }
      });
    this.renewLease();
    return currentPageInfo();
  }

  subscribeScreen(listener: (frame: ComputerScreenFrame) => void): () => void {
    this.screenListeners.add(listener);
    this.lastSeenAt = Date.now();
    // Espectador novo sem quadro fresco: captura já, sem esperar o
    // próximo tick da bomba nem uma repintura que pode nunca vir.
    if (Date.now() - this.lastFrameAt >= SCREEN_CAPTURE_INTERVAL_MS) {
      void this.captureFrameNow();
    }
    return () => {
      this.screenListeners.delete(listener);
    };
  }

  /** Frame mais recente para replay imediato em reconexões de SSE. */
  getLastFrame(): ComputerScreenFrame | null {
    return this.lastFrame;
  }

  /** Captura imediata sob demanda (prévia do card via attach efêmero). */
  /** URL/título vivos da página (evidência não usa snapshot velho). */
  async refreshPageInfo(): Promise<{ pageUrl: string | null; pageTitle: string | null }> {
    await this.settlePageTitle();
    return { pageUrl: this.page?.url() ?? null, pageTitle: this.lastKnownTitle };
  }

  /** Sinais de login no DOM visível (modal incluso) — F6. */
  async detectLoginDom(): Promise<DomLoginSignals | null> {
    if (!this.page) return null;
    return this.page.evaluate(() => {
      const visible = (el: Element) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        const st = getComputedStyle(el as HTMLElement);
        return r.width > 0 && r.height > 0 && st.display !== "none" && st.visibility !== "hidden";
      };
      const inputs = [...document.querySelectorAll("input")].filter(visible) as HTMLInputElement[];
      const pw = inputs.filter((i) => i.type === "password");
      const user = inputs.filter((i) =>
        ["email", "text", "tel"].includes(i.type) &&
        /user|email|login|conta|cpf/i.test(`${i.name} ${i.id} ${i.autocomplete} ${i.placeholder}`)
      );
      const code = inputs.filter((i) =>
        i.autocomplete === "one-time-code" ||
        /code|codigo|otp|token/i.test(`${i.name} ${i.id} ${i.autocomplete} ${i.placeholder}`)
      );
      const email = inputs.filter((i) =>
        i.type === "email" || ["email", "username"].includes(i.autocomplete)
      );
      const submit = [...document.querySelectorAll('button[type="submit"],input[type="submit"],button')]
        .filter(visible)
        .some((b) => /entrar|login|acessar|continuar|sign in/i.test((b as HTMLElement).innerText || (b as HTMLInputElement).value || ""));
      const contextText = [...document.querySelectorAll("h1,h2,h3,button,label")]
        .filter(visible)
        .map((el) => (el as HTMLElement).innerText || "")
        .join(" ");
      const hasLoginContext = /entrar|faça login|fazer login|acessar (sua )?conta|sign in|bem-vindo de volta/i.test(contextText);
      return {
        visiblePasswordInputs: pw.length,
        visibleUsernameInputs: user.length,
        visibleCodeInputs: code.length,
        hasSubmit: submit,
        visibleEmailInputs: email.length,
        hasLoginContext,
      };
    }).catch(() => null);
  }

  /**
   * Preenche usuário+senha e submete (F6). Valores só entram na página;
   * resultado nunca os ecoa. Setter nativo + eventos p/ frameworks.
   */
  async fillLoginForm(username: string, password: string): Promise<{ filled: boolean; submitted: boolean }> {
    if (!this.page) return { filled: false, submitted: false };
    const result = await this.page.evaluate(([u, pw]) => {
      const visible = (el: Element) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const inputs = [...document.querySelectorAll("input")].filter(visible) as HTMLInputElement[];
      const pass = inputs.find((i) => i.type === "password");
      if (!pass) return { filled: false, submitted: false };
      const form = pass.form;
      const scope = form ? [...form.querySelectorAll("input")] as HTMLInputElement[] : inputs;
      const user = scope.find((i) => i !== pass && ["email", "text", "tel"].includes(i.type));
      const set = (el: HTMLInputElement, v: string) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (setter) setter.call(el, v); else el.value = v;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      if (user) set(user, u);
      set(pass, pw);
      let submitted = false;
      const btn = (form ? [...form.querySelectorAll('button[type="submit"],input[type="submit"],button')] : [...document.querySelectorAll("button")])
        .filter(visible)
        .find((b) => /entrar|login|acessar|continuar|sign in/i.test((b as HTMLElement).innerText || (b as HTMLInputElement).value || ""));
      if (btn) { (btn as HTMLElement).click(); submitted = true; }
      else if (form) { form.requestSubmit(); submitted = true; }
      return { filled: true, submitted };
    }, [username, password] as const).catch(() => ({ filled: false, submitted: false }));
    if (result.submitted) {
      await this.page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => undefined);
      await this.settlePageTitle().catch(() => undefined);
    }
    this.renewLease();
    return result;
  }

  /** Preenche só o email e submete (dispara código de uso único). */
  async fillEmailForm(email: string): Promise<{ filled: boolean; submitted: boolean }> {
    if (!this.page) return { filled: false, submitted: false };
    const result = await this.page.evaluate((u) => {
      const visible = (el: Element) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const inputs = [...document.querySelectorAll("input")].filter(visible) as HTMLInputElement[];
      const field = inputs.find((i) => ["email", "text", "tel"].includes(i.type) && i.type !== "password");
      if (!field) return { filled: false, submitted: false };
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (setter) setter.call(field, u); else field.value = u;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
      const form = field.form;
      const btn = (form ? [...form.querySelectorAll('button[type="submit"],input[type="submit"],button')] : [...document.querySelectorAll("button")])
        .filter(visible)
        .find((b) => /entrar|login|acessar|continuar|enviar|sign in|code|código/i.test((b as HTMLElement).innerText || (b as HTMLInputElement).value || ""));
      let submitted = false;
      if (btn) { (btn as HTMLElement).click(); submitted = true; }
      else if (form) { form.requestSubmit(); submitted = true; }
      return { filled: true, submitted };
    }, email).catch(() => ({ filled: false, submitted: false }));
    if (result.submitted) {
      await this.page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => undefined);
      await this.settlePageTitle().catch(() => undefined);
    }
    this.renewLease();
    return result;
  }

  /**
   * Coleta única (leitura/clique/digitação usam a MESMA ordem de
   * elementos, então o índice da leitura aponta para o mesmo nó).
   * Roda dentro da página via evaluate; devolve só dados, sem HTML cru.
   */
  private async collectInteractive(): Promise<CollectedElement[]> {
    if (!this.page) return [];
    const result = await this.page
      .evaluate(collectNodesInPage, {
        maxElements: PAGE_READ_MAX_ELEMENTS,
        candidateLabels: [...INTERSTITIAL_CANDIDATE_LABELS],
      })
      .catch(() => []);
    return Array.isArray(result) ? result : [];
  }

  /** Lê a tela: texto visível + elementos numerados (conhecer o site). */
  async readPage(): Promise<PageSnapshot | null> {
    if (!this.page) return null;
    const [elements, text] = await Promise.all([
      this.collectInteractive(),
      this.page.evaluate((maxText) => {
        const raw = document.body?.innerText ?? "";
        return raw.replace(/\n{3,}/g, "\n\n").trim().slice(0, maxText);
      }, PAGE_READ_MAX_TEXT).catch(() => ""),
    ]);
    const info = await this.refreshPageInfo().catch(() => null);
    this.renewLease();
    return {
      url: info?.pageUrl ?? this.page.url() ?? null,
      title: info?.pageTitle ?? null,
      text,
      elements,
    };
  }

  private async resolveElementHandle(target: { index?: number; label?: string }) {
    if (!this.page) return null;
    const elements = await this.collectInteractive();
    const matched = matchPageElement(elements, target);
    if (!matched) return null;
    // Reconsulta na mesma ordem e pega o nó pelo índice casado.
    const handle = await this.page
      .evaluateHandle(collectNodesInPage, {
        maxElements: PAGE_READ_MAX_ELEMENTS,
        candidateLabels: [...INTERSTITIAL_CANDIDATE_LABELS],
        pickIndex: matched.index,
      })
      .catch(() => null);
    if (!handle) return null;
    const isNull = await handle.evaluate((node) => node === null).catch(() => true);
    if (isNull) {
      await handle.dispose().catch(() => undefined);
      return null;
    }
    return { matched, handle };
  }

  async clickElement(target: { index?: number; label?: string }): Promise<{ clicked: boolean; label?: string; error?: string; via?: "mouse" | "synthetic" }> {
    const resolved = await this.resolveElementHandle(target);
    if (!resolved?.handle) return { clicked: false, error: "elemento não encontrado nesta tela — leia a página de novo (kind read) e escolha pelo índice/rótulo atual" };
    // Mouse REAL (CDP) no centro do nó: `.click()` sintético não
    // dispara handler de pointerdown e modal React ignorava a
    // dispensa (Shopee 2026-12-28). Sintético só como reserva sem
    // caixa/CDP; quem confirma o efeito é a pós-condição no loop.
    let via: "mouse" | "synthetic" | null = null;
    const box = await resolved.handle
      .asElement()
      ?.boundingBox()
      .catch(() => null);
    if (box && this.cdp && box.width > 0 && box.height > 0) {
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      try {
        await this.cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved", x, y, button: "left", buttons: 0,
        });
        await this.cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1,
        });
        await this.cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1,
        });
        via = "mouse";
      } catch {
        via = null;
      }
    }
    if (!via) {
      const clicked = await resolved.handle.evaluate((node) => {
        if (!node) return false;
        (node as HTMLElement).click();
        return true;
      }).catch(() => false);
      if (clicked) via = "synthetic";
    }
    await resolved.handle.dispose().catch(() => undefined);
    if (via) {
      await this.page?.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => undefined);
      await this.settlePageTitle().catch(() => undefined);
      this.renewLease();
    }
    return via
      ? { clicked: true, label: resolved.matched.label, via }
      : { clicked: false, label: resolved.matched.label, error: "clique não executou neste elemento" };
  }

  async typeIntoElement(
    target: { index?: number; label?: string },
    text: string,
    options?: { submit?: boolean }
  ): Promise<{ typed: boolean; label?: string; error?: string }> {
    const resolved = await this.resolveElementHandle(target);
    if (!resolved?.handle) return { typed: false, error: "campo não encontrado nesta tela — leia a página de novo (kind read)" };
    if ((resolved.matched.inputType ?? "").toLowerCase() === "password") {
      await resolved.handle.dispose().catch(() => undefined);
      return { typed: false, label: resolved.matched.label, error: "campo de senha nunca recebe digitação do agente — credencial só pelo card seguro/cofre" };
    }
    const typed = await resolved.handle.evaluate((node, value) => {
      if (!node) return false;
      const el = node as unknown as HTMLInputElement | HTMLTextAreaElement;
      el.focus();
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, value); else el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }, text).catch(() => false);
    if (typed && options?.submit) {
      await this.page?.keyboard.press("Enter").catch(() => undefined);
      await this.page?.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => undefined);
      await this.settlePageTitle().catch(() => undefined);
    }
    await resolved.handle.dispose().catch(() => undefined);
    if (typed) this.renewLease();
    return typed
      ? { typed: true, label: resolved.matched.label }
      : { typed: false, label: resolved.matched.label, error: "digitação não executou neste campo" };
  }

  async captureFrame(): Promise<ComputerScreenFrame | null> {
    await this.captureFrameNow();
    return this.lastFrame;
  }

  async reconnect(): Promise<void> {
    if (this.closed) throw new ComputerProviderError("SESSION_NOT_FOUND", "Sessão encerrada.");
    if (this.controller === "human") {
      throw new ComputerProviderError(
        "PROVIDER_UNAVAILABLE",
        "Reconexão bloqueada durante o controle humano — devolva o controle primeiro."
      );
    }
    this.status = "reconnecting";
    this.error = null;
    // Mantém o browser remoto: reconectar recupera o mesmo pelo nome.
    await this.teardownBrowser(false);
    try {
      await this.open();
      // Plano Free: navegador novo (sem estado de navegador); ttl precisa ser
      // recontado a partir da nova conexão.
      this.createdAt = Date.now();
      this.renewLease();
    } catch (error) {
      this.status = "error";
      throw error;
    }
  }

  private async teardownBrowser(disposeRemote = true): Promise<void> {
    if (this.framePumpTimer) {
      clearInterval(this.framePumpTimer);
      this.framePumpTimer = null;
    }
    // Attach efêmero: só desanexa a conexão CDP. Fechar a página ou
    // deletar o browser mataria a sessão viva da outra instância.
    const stops = this.attachOnly
      ? [
          () => this.cdp?.detach().catch(() => undefined),
          () => this.browser?.close().catch(() => undefined),
        ]
      : [
          () => this.cdp?.send("Page.stopScreencast").catch(() => undefined),
          () => this.cdp?.detach().catch(() => undefined),
          () => this.page?.close().catch(() => undefined),
          () => this.browser?.close().catch(() => undefined),
        ];
    for (const stop of stops) {
      try {
        // Sem teto, browser.close() pendurado segurava a resposta do
        // input (controles travados na tela até recarregar).
        await withTimeout(Promise.resolve(stop()), 3_000, "teardown do navegador");
      } catch {
        /* teardown best-effort */
      }
    }
    this.cdp = null;
    this.page = null;
    this.browser = null;
    if (disposeRemote && !this.attachOnly && this.disposeRemote) {
      const dispose = this.disposeRemote;
      this.disposeRemote = null;
      await dispose().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.status = "closed";
    this.screenListeners.clear();
    await this.teardownBrowser();
  }
}

/** Prazo duro da sessão: criação + duração máxima do provedor. */
export function sessionLeaseExpiresAt(createdAt: number, maxSessionMs: number): number {
  return createdAt + Math.max(10_000, maxSessionMs);
}

export function createBrowserlessProvider(config: BrowserlessConfig): ComputerProvider {
  return {
    kind: "browserless",
    isConfigured: () => Boolean(config.token),
    limits: () => ({
      maxSessionMs: config.maxSessionMs,
      maxConcurrentSessions: 1,
      monthlyBudgetUnits: config.monthlyBudgetUnits,
      notes: [
        "Plano Free: sessão máxima de 2 minutos por conexão",
        "1.000 unidades/mês (≈8h de navegador); sem overage — conexões novas são recusadas ao fim da cota",
        "Reconexão no Free abre navegador novo e NÃO preserva o estado do navegador (estado segue no sandbox da conversa)",
      ],
    }),
    createSession: ({ conversationId, userId, sessionId, attachOnly }: CreateSessionOptions) => {
      const session = new BrowserlessSession(config, conversationId, userId, sessionId, attachOnly);
      return session.open().then(() => session as ComputerSession);
    },
  };
}
