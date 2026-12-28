/**
 * COMPUTADOR DO PLUTÃO — CONTRATO INDEPENDENTE DE PROVEDOR (Fase 1).
 *
 * Unico ponto de acoplamento com executores de navegador remoto. Quem
 * implementa este contrato hoje:
 *  - "kernel": Kernel Free (recomendado) — browser hospedado via API + CDP.
 *  - "browserless": Browserless Cloud Free (legado) — Chromium real via CDP.
 *  - "self-hosted": o mesmo protocolo CDP apontado para um navegador próprio
 *    (mini PC com browserless docker) — Fase 5, desabilitado sem endpoint.
 *
 * Regras obligatorias do contrato:
 *  - NUNCA expor tokens/endpoints com segredo: as informacoes de conexao
 *    autorizadas (getConnectionInfo) so contêm identificador, provedor,
 *    transportes e status. O frontend acessa a tela/input EXCLUSIVAMENTE
 *    por rotas proxys autenticadas do Plutao.
 *  - Controle agente x humano e' EXCLUSIVO e atomico; quem coordena e' o
 *    sessionManager (Fase 4) — o provedor so executa o que lhe e' pedido
 *    apos a exclusividade ser garantida.
 *  - Toda troca de provedor nao deve exigir mudanca no Chat: a troca e'
 *    configuravel por ambiente (PLUTAO_COMPUTER_PROVIDER).
 */

export type ComputerProviderKind = "kernel" | "browserless" | "self-hosted";

export type ComputerSessionStatus =
  | "creating"
  | "ready"
  | "reconnecting"
  | "closed"
  | "expired"
  | "error";

export type ComputerController = "agent" | "human";

export type ComputerErrorReason =
  | "PROVIDER_UNCONFIGURED"
  | "SESSION_LIMIT"
  | "QUOTA_EXHAUSTED"
  | "PROVIDER_UNAVAILABLE"
  | "SESSION_NOT_FOUND"
  | "NOT_AUTHORIZED";

export class ComputerProviderError extends Error {
  readonly reason: ComputerErrorReason;
  readonly detail?: string;

  constructor(reason: ComputerErrorReason, message: string, detail?: string) {
    super(message);
    this.name = "ComputerProviderError";
    this.reason = reason;
    this.detail = detail;
  }
}

export type ComputerMouseEvent = {
  kind: "mouse";
  type: "move" | "down" | "up" | "click";
  x: number;
  y: number;
  button?: "left" | "right" | "middle";
  clickCount?: number;
};

export type ComputerKeyEvent = {
  kind: "key";
  type: "press" | "down" | "up";
  /** Caractere(s) ou tecla nomeada (Enter, ArrowLeft, F5…). */
  text: string;
  /** Bits CDP: alt=1, ctrl=2, meta=4, shift=8 (ex.: Alt+← = voltar). */
  modifiers?: number;
};

export type ComputerScrollEvent = {
  kind: "scroll";
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
};

export type ComputerNavigationEvent = {
  kind: "navigate";
  url: string;
};

export type ComputerBrowserAction =
  | ComputerMouseEvent
  | ComputerKeyEvent
  | ComputerScrollEvent
  | ComputerNavigationEvent;

/** Frame JPEG capturado do Chromium real (CDP Screencast), base64. */
export type ComputerScreenFrame = {
  data: string;
  width: number;
  height: number;
  capturedAt: number;
};

export type ComputerSessionSnapshot = {
  sessionId: string;
  provider: ComputerProviderKind;
  status: ComputerSessionStatus;
  controller: ComputerController;
  createdAt: number;
  /** Prazo de morte da sessao (lease) — tambem reiniciado por atividade. */
  leaseExpiresAt: number;
  /** Ultima interacao real (input/screencast) — base da expiracao por inatividade. */
  lastSeenAt: number;
  /** Estimativa de unidades consumidas (1 unidade = 30s de navegador). */
  unitsUsed: number;
  error: string | null;
  /** Página real atual (URL/título), quando a conexão viva a conhece. */
  pageUrl?: string | null;
  pageTitle?: string | null;
};

/**
 * Informacoes de conexao AUTORIZADAS para exibicao no Chat.
 * Proibido enviar token, URL com credencial, host do provedor ou CDP direto.
 */
export type ComputerConnectionInfo = {
  sessionId: string;
  provider: ComputerProviderKind;
  status: ComputerSessionStatus;
  controller: ComputerController;
  screenTransport: "sse-screencast-proxy";
  screenEndpoint: string;
  inputEndpoint: string;
};

export type CreateSessionOptions = {
  conversationId: string;
  userId: string;
  /**
   * Id durável da linha `computer_sessions` (manager chama primeiro o
   * store para o gate atômico e depois pede ao provedor QUE SESSÃO abrir;
   * re-attach de outra instância reabre com o MESMO id — no Free isto é
   * um navegador novo). Ausente: o provedor gera o seu.
   */
  sessionId?: string;
  /**
   * Attach EFÊMERO para executar ação (input humano/tool do agente) numa
   * sessão cujo canal de tela vive em OUTRA instância: conecta no mesmo
   * browser nomeado sem screencast e, ao fechar, só desanexa — nunca
   * fecha a página nem deleta o browser remoto. Sem isto, o input caía
   * em instância sem o lease do canal e morria em CHANNEL_BUSY enquanto
   * o stream renovava o lease (0/15 caracteres no teste da #302).
   */
  attachOnly?: boolean;
};

export type ComputerActionResult = {
  /** URL final depois da navegação (redirects inclusos). */
  pageUrl?: string;
  /** Título da página (quando disponível). */
  pageTitle?: string;
  /** True quando a página final parece tela de login (heurística de URL/título). */
  isLogin?: boolean;
};

export type ComputerSession = {
  readonly id: string;
  readonly provider: ComputerProviderKind;
  snapshot(): ComputerSessionSnapshot;
  connectionInfo(screenEndpoint: string, inputEndpoint: string): ComputerConnectionInfo;
  /** Executa acao real de navegador (mouse/teclado/scroll/navegacao). */
  executeAction(
    action: ComputerBrowserAction,
    options?: { signal?: AbortSignal }
  ): Promise<ComputerActionResult | void>;
  /** Assina frames reais de screencast. Retorna funcao de cancelamento. */
  subscribeScreen(listener: (frame: ComputerScreenFrame) => void): () => void;
  /** Frame mais recente (replay imediato em reconexão de SSE). */
  getLastFrame(): ComputerScreenFrame | null;
  /** Captura imediata sob demanda (prévia via attach efêmero), quando suportado. */
  captureFrame?(): Promise<ComputerScreenFrame | null>;
  /** URL/título vivos da página atual, quando suportado. */
  refreshPageInfo?(): Promise<{ pageUrl: string | null; pageTitle: string | null }>;
  /** Sinais de login no DOM (modal incluso), quando suportado. */
  detectLoginDom?(): Promise<import("./loginDetect").DomLoginSignals | null>;
  /**
   * Preenche login server-side (F6): valores nunca voltam no resultado.
   * Só o executor chama, com mandato/consentimento já conferidos.
   */
  fillLoginForm?(username: string, password: string): Promise<{ filled: boolean; submitted: boolean }>;
  /** Etapa email/código: preenche só o email e submete para disparar o código. */
  fillEmailForm?(email: string): Promise<{ filled: boolean; submitted: boolean }>;
  /**
   * Lê a tela como um humano: texto visível + elementos interativos
   * numerados (botões/links/campos). É o que permite conhecer o site
   * e descobrir o próximo passo após o login, sem coordenada às cegas.
   */
  readPage?(): Promise<import("./pageRead").PageSnapshot | null>;
  /** Clica num elemento da leitura (índice ou rótulo). */
  clickElement?(target: { index?: number; label?: string }): Promise<{
    clicked: boolean;
    label?: string;
    error?: string;
    /** Mouse real (CDP) ou reserva sintética; efeito é pós-condição do loop. */
    via?: "mouse" | "synthetic";
  }>;
  /**
   * Digita num campo da leitura (índice ou rótulo). Campo de senha é
   * recusado sempre — credencial só pelo card seguro/cofre.
   */
  typeIntoElement?(
    target: { index?: number; label?: string },
    text: string,
    options?: { submit?: boolean }
  ): Promise<{ typed: boolean; label?: string; error?: string }>;
  /**
   * CAS do controle agente × humano: só troca se o estado atual for `from`.
   * Exclusividade atômica — a chamada perdedora devolve false.
   */
  compareAndSetController(from: ComputerController, to: ComputerController): boolean;
  /** Tenta reconectar o navegador (no Free inicia navegador novo). */
  reconnect(): Promise<void>;
  close(): Promise<void>;
};

export type ComputerProvider = {
  readonly kind: ComputerProviderKind;
  isConfigured(): boolean;
  /** Limites REAIS do provedor — usados para TTL, cota e mensagens honestas. */
  limits(): {
    maxSessionMs: number;
    maxConcurrentSessions: number;
    monthlyBudgetUnits: number;
    notes: string[];
  };
  createSession(options: CreateSessionOptions): Promise<ComputerSession>;
};
