import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Phase 1: no image optimization yet
  images: { unoptimized: true },

  // Monorepo workspace packages consumed by the app
  transpilePackages: ["@plutao/db", "@plutao/domain"],

  // Client-only TTS engines (dynamic import). Keep off the Node server bundle.
  // typescript: compilador TS usado pela análise de conteúdo da Nix (AST real).
  // undici: Agent undici do safeFetch (lookup validador anti-DNS-rebinding).
  serverExternalPackages: ["@realtimex/piper-tts-web", "kokoro-js", "exceljs", "playwright-core", "typescript", "undici"],

  // playwright-core lê `browsers.json` no carregamento do pacote, mas o
  // Next não o inclui no trace da função serverless (ele não é alcançado
  // por import estático desde que browserless.ts passou a carregar o
  // pacote por import dinâmico em open()). Sem isto, open() falharia em
  // produção ao conectar ao Browserless. Padrões relativos à raiz do app
  // (apps/web, onde está este next.config.ts); o segundo cobre o caso de
  // o npm workspaces hoistar o pacote para node_modules da raiz do repo.
  // Rotas afetadas: as que importam (transitivamente) o provider
  // Browserless, o executor local de navegador (Bot Loja) ou disparam o
  // runtime-worker.
  outputFileTracingIncludes: {
    // Qualquer rota de API pode disparar a abertura do computador (sala
    // do bot, chat via tool do agente, stream de tela): sem o
    // browsers.json na função, o import dinâmico do playwright-core
    // morre em produção com "Cannot find module .../browsers.json" e a
    // sessão nunca abre naquela rota — era o caso de
    // /api/bots/[id]/computer, que não estava listada. O arquivo é
    // pequeno; incluir em toda /api/** fecha a classe inteira do bug.
    "/api/**": [
      "./node_modules/playwright-core/browsers.json",
      "../../node_modules/playwright-core/browsers.json",
    ],
    "/api/computer/workspace": [
      "./node_modules/playwright-core/browsers.json",
      "../../node_modules/playwright-core/browsers.json",
    ],
    // Chave da rota dinâmica com colchetes ESCAPADOS: as chaves são globs
    // casados com picomatch (ver collect-build-traces do Next e a doc de
    // `output`), então `[conversationId]` sem escape seria lido como
    // classe de caracteres e nunca casaria com a rota literal.
    "/api/computer/\\[conversationId\\]": [
      "./node_modules/playwright-core/browsers.json",
      "../../node_modules/playwright-core/browsers.json",
    ],
    "/api/cron/runtime-worker": [
      "./node_modules/playwright-core/browsers.json",
      "../../node_modules/playwright-core/browsers.json",
    ],
    "/api/queues/runtime-worker": [
      "./node_modules/playwright-core/browsers.json",
      "../../node_modules/playwright-core/browsers.json",
    ],
    "/api/runtime/queue": [
      "./node_modules/playwright-core/browsers.json",
      "../../node_modules/playwright-core/browsers.json",
    ],
    // Bot Loja v1: a rota importa o executor local (browserExecutor), que
    // carrega playwright-core por import dinâmico — mesmo caso das demais.
    "/api/bots/store/run": [
      "./node_modules/playwright-core/browsers.json",
      "../../node_modules/playwright-core/browsers.json",
    ],
  },

  // Piper WASM glue does require("fs") for the Node path; browser needs empty shim.
  // NÃO aliasar `path` — quebra path.normalize no prerender (ex. /404).
  turbopack: {
    resolveAlias: {
      fs: "./src/lib/voice/empty-shim.js",
    },
  },

  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...(config.resolve.fallback ?? {}),
        fs: false,
        path: false,
        crypto: false,
      };
    }
    return config;
  },

  // PWA: Service Worker in public/sw.js enables transparent updates
  // (skipWaiting + clients.claim) so Vercel deploys apply without reinstall.
  headers: async () => [
    {
      // Manifest e SW sempre revalidados: é assim que o PWA instalado
      // percebe identidade nova e regenera o splash de abertura.
      source: "/manifest.webmanifest",
      headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }],
    },
    {
      source: "/sw.js",
      headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }],
    },
    {
      source: "/(.*)",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        // microphone=(self) required for future ASR / getUserMedia; camera and geo stay blocked
        { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
        { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
        // Report-only CSP: observe violations without breaking the app.
        // Allows blob/data/wasm/worker for on-device voice and local models;
        // connect-src covers same-origin APIs plus common model/voice hosts the app already uses.
        {
          key: "Content-Security-Policy-Report-Only",
          value: [
            "default-src 'self'",
            "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob: https:",
            "font-src 'self' data:",
            "connect-src 'self' https: wss: blob:",
            "media-src 'self' blob: data:",
            "worker-src 'self' blob:",
            "child-src 'self' blob:",
            "frame-ancestors 'none'",
            "base-uri 'self'",
            "form-action 'self'",
          ].join("; "),
        },
        ...(process.env.NODE_ENV === "production"
          ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
          : []),
      ],
    },
  ],

  // Identidade Órbita: assets antigos em public/ (losango verde) nunca mais
  // são servidos — redirects rodam antes do filesystem e apontam para /brand.
  redirects: async () => [
    { source: "/favicon.ico", destination: "/brand/favicon.ico", permanent: false },
    { source: "/icon.png", destination: "/brand/icon-512.png", permanent: false },
    { source: "/icon_192.png", destination: "/brand/icon-192.png", permanent: false },
    { source: "/icon_512.png", destination: "/brand/icon-512.png", permanent: false },
    { source: "/apple-touch-icon.png", destination: "/brand/apple-icon.png", permanent: false },
    { source: "/icons/icon_192.png", destination: "/brand/icon-192.png", permanent: false },
  ],

  // Build: warnings de ESLint não bloqueiam; errors (ex: no-explicit-any) ainda falham
  eslint: {
    ignoreDuringBuilds: false,
  },
};

export default nextConfig;
