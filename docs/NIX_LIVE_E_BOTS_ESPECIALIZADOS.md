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

## Verificações executadas neste checkout

- 9 testes direcionados passaram em 3 arquivos: serialização/allowlist dos bots, endpoint de execução de bot e endpoint de sessão Live.
- `npm run build` passou após limpar `.next` e regenerar os tipos.
- `npm run typecheck` passou após esse build.
- ESLint nos arquivos web alterados terminou sem erros; permaneceu um aviso de dependência React Hook já existente em `NixVoiceAssist.tsx` (`snapshotState`).
- `node --check apps/android/scripts/apply-branding.mjs` e `git diff --check` passaram.
- Um fixture temporário com a estrutura Android gerada confirmou cópia das classes Java, registro do plugin na `MainActivity`, permissões foreground e declaração do serviço `MediaProjection`. O fixture foi removido depois da verificação.

## Limitações conhecidas deste ambiente

Não foi possível executar build Gradle/APK nem teste interativo da captura Android: este sandbox não tem Android SDK, Gradle, ADB, emulador ou dispositivo físico, e o projeto Android é gerado pelos workflows. Também não foi feita chamada real à API Realtime: não há `NIX_REALTIME_API_KEY` dedicado e a variável `OPENAI_API_KEY` disponível no sandbox é uma credencial gerenciada para o proxy de desenvolvimento, não validada contra o endpoint direto da OpenAI. Esses testes dependem de CI Android, uma credencial Realtime apropriada e dispositivos/navegador com microfone e permissão de captura.
