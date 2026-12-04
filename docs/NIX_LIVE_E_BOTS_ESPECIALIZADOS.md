# Nix Live, compartilhamento Android e bots especializados

## O que esta frente entrega

- **Nix Live:** sessão WebRTC de áudio contínuo com credencial efêmera criada no servidor, detecção de pausas/interrupção por voz, transcrição em português, rota atual como contexto leve e ferramenta para delegar uma tarefa solicitada explicitamente ao runtime durável. Conteúdo visual só é transmitido depois que o usuário autoriza o compartilhamento de tela.
- **Contexto visual:** no navegador, captura controlada pelo diálogo nativo de compartilhamento; no Android, autorização pelo diálogo `MediaProjection`, captura real de quadros e serviço foreground com notificação persistente. O usuário pode parar o compartilhamento a qualquer momento.
- **Bots especializados:** missão baseada no perfil salvo do bot (identidade, instruções, contexto de conhecimento, memória e ferramentas permitidas), criada como missão persistente e executada pela mesma fila/runtime durável. A allowlist é aplicada antes do dispatch; os Write Gates e confirmações já existentes continuam valendo.

## Configuração necessária

No servidor de produção, configure `NIX_REALTIME_API_KEY` com uma chave direta da OpenAI habilitada para Realtime. `NIX_REALTIME_MODEL` é opcional e usa `gpt-realtime` por padrão. Se a chave dedicada estiver ausente, o endpoint tenta `OPENAI_API_KEY`; nesse caso, ela também precisa ser uma chave direta que autentique a API Realtime, não apenas uma credencial de proxy compatível com chat. A chave de servidor nunca é enviada ao navegador: somente o segredo efêmero da sessão é entregue ao cliente.

A delegação de missões também exige a configuração de modelo cloud já usada pelo runtime do Plutão. Sem ela, a sessão Live pode funcionar, mas a rota de missão responde com configuração de modelo indisponível. As rotas exigem sessão autenticada e aplicam o limitador existente.

## Testes manuais antes da liberação

### Nix Live na web

1. Configure a chave Realtime direta e o modelo cloud, entre com uma conta autenticada e inicie Nix Live em um navegador com microfone.
2. Verifique áudio nos dois sentidos e a escuta contínua. Durante uma resposta falada, interrompa Nix com voz e confirme que ela para e volta a escutar.
3. Compartilhe uma janela/tela pelo diálogo do navegador, mostre conteúdo diferente e confirme que Nix recebe contexto visual. Pare o compartilhamento e encerre a sessão; confira que microfone, trilhas de mídia e indicadores foram desligados.
4. Peça explicitamente uma tarefa autônoma. Confirme que o runtime retorna uma missão/job persistente, que o resultado aparece no fluxo normal e que ações externas sensíveis continuam sujeitas aos gates e confirmações. Não trate o simples enfileiramento como conclusão.
5. Faça uma tentativa sem autenticação e outra sem chave Realtime; espere, respectivamente, `401` e indisponibilidade de configuração (`503`).

### Android físico

1. Gere o projeto Android pelos mesmos passos do workflow, sincronize Capacitor e aplique `apps/android/scripts/apply-branding.mjs`; compile e instale em dispositivo físico.
2. Inicie Nix Live, toque em compartilhar tela e aceite a confirmação de captura do próprio Android. Verifique a notificação persistente do serviço e a chegada de quadros visuais reais a Nix.
3. Teste negar/cancelar a autorização, encerrar pelo app, interromper pelo Android, girar a tela e retomar uma nova sessão. Confirme que a captura para e que o serviço foreground termina em cada caminho de encerramento.
4. Repita em uma versão Android suportada pela matriz de CI e em um dispositivo de baixa/média capacidade; observe uso de memória, calor, latência e estabilidade de áudio durante a captura.

### Bot especializado

1. Abra um bot ativo próprio em `/bots/[id]`, delegue uma tarefa com contexto e acompanhe a missão/job no cockpit.
2. Confirme nos resultados que identidade, instruções e conhecimento do bot foram preservados; solicite uma ferramenta habilitada e confirme que uma ferramenta fora da allowlist não é executada.
3. Reenvie a mesma requisição com a mesma chave de idempotência e confirme que não surge uma segunda missão. Repita com bot arquivado/inativo e confirme que não é executado.
4. Quando a tarefa tentar uma escrita externa sensível, valide o fluxo de aprovação existente; nenhum bot deve ultrapassar os Write Gates.

## Sistema de voz completo (orbe, wake phrase, permissões, segundo plano)

A camada de experiência de voz sobre o Nix Live:

- **Orbe flutuante única (`NixVoiceOrb`):** substitui os botões retangulares repetidos em todas as páginas. UM controle circular fixo reflete o estado real da sessão por anel colorido (máquina de estados `idle → connecting → listening ⇄ thinking/speaking → error/idle`, fail-closed: evento fora de ordem não corrompe o estado) e expande um painel compacto com as ações reais. Os componentes `NixLiveControl` e `NixVoiceAssist` rodam em variante `embedded`: executam as sessões (WebRTC e Web Speech) sem UI própria e são comandados pela orbe por eventos — a orbe nunca assume sucesso sem o estado verdadeiro de quem executa.
- **Wake phrase (“Hey, Nix” / “Ei, Nix” / “Olá, Nix” / “Plutão”):** `lib/voice/wakeWord.ts` sobre reconhecimento contínuo, com reinício determinístico, cooldown pós-ativação (não reativa no eco da resposta) e falha de permissão PERMANENTE (sem loop). Com comando na mesma frase, o restante é despachado ao núcleo agêntico; sem comando, abre a sessão Live. Disponível onde há Web Speech (desktop/PWA); no APK fica oculta com honestidade (fail-closed), pois o WebView não expõe reconhecimento contínuo confiável.
- **Barge-in/interrupção:** o VAD do servidor continua cortando a resposta; a orbe adiciona indicação local de fala via `SpeechMonitor` (RMS sobre o stream remoto WebRTC) e o controlador de wake phrase suspende-se enquanto a Nix fala.
- **Detecção automática de plataforma (`lib/platform/platform.ts`):** fonte única que classifica `android-apk / ios-apk / pwa / mobile-web / desktop-web` e declara capacidades (reconhecimento de fala, getDisplayMedia, MediaProjection, notificações nativas). Todos os módulos de voz consultam daqui em vez de checks ad-hoc espalhados.
- **Permissões no primeiro acesso (`lib/voice/voicePermissions.ts`):** no primeiro uso, microfone (getUserMedia com liberação imediata das trilhas de sonda) e notificações (`ensureNotificationPermissionWithStatus`) são pedidos nativamente uma vez, idempotente, marcado em storage; negação é estado honesto exibido com ação “Permitir”. A tela NUNCA é persistida: diálogo nativo do sistema por sessão (MediaProjection no Android, getDisplayMedia no navegador).
- **Execução em segundo plano no APK:** `NixVoiceSessionService` (foreground service tipo `microphone`, canal de baixa importância, notificação persistente “Nix está ouvindo” com toque para reabrir) sobe/desce com a sessão Live via `NixVoicePlugin`; ponte JS em `lib/voice/voiceSessionService.ts` é no-op fora do Android e nunca derruba a sessão por falha do serviço. Registro do plugin, permissão `FOREGROUND_SERVICE_MICROPHONE` e declaração do serviço são reaplicados por `scripts/apply-branding.mjs`.
- **Aviso de bateria (`lib/voice/batteryAdvisory.ts`):** Battery Status API quando disponível (nível ≤35% avisa, ≤15% recomenda carregador; carregando não avisa); sem API (APK e navegadores sem suporte), aviso estático informativo. A sessão nunca é bloqueada por bateria.

**Testes (86 novos, todos determinísticos, sem rede/DOM real):** matcher e controlador de wake phrase (barreiras de timer, cooldown, erro fatal/transiente, dispose); máquina de estados (barge-in, transições ilegais não alteram estado); medidor de energia (RMS, limiar, início/fim de fala, stop sem estado preso); aviso de bateria (níveis, carregando, fallback); permissões (negação honesta, reprocessamento, idempotência, storage indisponível); plataforma (classificação e capacidades por ambiente).

**Verificações:** `vitest` 1.603 testes passando (215 arquivos), `tsc --noEmit` sem erros, `eslint` sem erros nos arquivos alterados, `next build` OK. Smoke pendente (depende de dispositivo): wake phrase em navegador Chromium, serviço foreground em Android físico, onboarding de permissões no APK.

## Verificações executadas neste checkout

- 9 testes direcionados passaram em 3 arquivos: serialização/allowlist dos bots, endpoint de execução de bot e endpoint de sessão Live.
- `npm run build` passou após limpar `.next` e regenerar os tipos.
- `npm run typecheck` passou após esse build.
- ESLint nos arquivos web alterados terminou sem erros; permaneceu um aviso de dependência React Hook já existente em `NixVoiceAssist.tsx` (`snapshotState`).
- `node --check apps/android/scripts/apply-branding.mjs` e `git diff --check` passaram.
- Um fixture temporário com a estrutura Android gerada confirmou cópia das classes Java, registro do plugin na `MainActivity`, permissões foreground e declaração do serviço `MediaProjection`. O fixture foi removido depois da verificação.

## Limitações conhecidas deste ambiente

Não foi possível executar build Gradle/APK nem teste interativo da captura Android: este sandbox não tem Android SDK, Gradle, ADB, emulador ou dispositivo físico, e o projeto Android é gerado pelos workflows. Também não foi feita chamada real à API Realtime: não há `NIX_REALTIME_API_KEY` dedicado e a variável `OPENAI_API_KEY` disponível no sandbox é uma credencial gerenciada para o proxy de desenvolvimento, não validada contra o endpoint direto da OpenAI. Esses testes dependem de CI Android, uma credencial Realtime apropriada e dispositivos/navegador com microfone e permissão de captura.
