# Navegador hospedado (Kernel) — roteiro de ativação

Passo a passo para o Jadiel ativar o navegador hospedado do bot no
**Kernel Free**, o provedor recomendado desde 13/12/2026. É uma vez só
(~10 min). As rodadas agendadas do Bot Loja seguem no GitHub Actions e
**não precisam de chave nenhuma** — o Kernel é para a sessão interativa
longa (assistir, intervir, esperar aprovação, futuro login com mandato).

**Você cria a conta e cola a chave você mesmo, direto na Vercel. Nunca
mande a API key no chat** — nem para a Aura, nem para ninguém. A chave
nunca é digitada na tela do Plutão; aquela tela só mostra o *nome* da
variável que falta.

## Por que Kernel (e o que aconteceu com o Browserless)

- **Kernel Free:** US$ 5 de crédito **todo mês**, sessão longa, standby
  sem cobrança esperando aprovação, live view. Headless ≈ US$ 0,06/h
  (≈83 h/mês no crédito); headful custa 8× (≈10 h) — por isso o Plutão
  abre **sempre headless**.
- **Browserless Free (legado):** ~8 h/mês, mas a **sessão máxima é de
  2 minutos** — não serve para fluxo de agente. Continua suportado para
  quem já configurou, mas não é o caminho.
- **Anchor Browser Free (reserva):** também US$ 5/mês recorrente. Se o
  Kernel mudar preço ou cair, é a segunda perna — mesmo código CDP.
  Não precisa criar conta agora.
- **Google:** não é opção grátis (sandbox exige cartão/billing).

## 1. Criar a conta e a chave no Kernel

1. Entre em <https://www.kernel.sh> e crie a conta gratuita (plano
   Free, US$ 5 de crédito/mês). **Não cadastre cartão** se ele deixar
   seguir sem — e, se pedir, pare e fale com a Aura antes.
2. No painel, gere uma **API key** e copie. Ela aparece uma vez só;
   guarde até colar na Vercel no passo seguinte.
3. Confira no painel se existe **teto de gasto / alerta de uso** e
   deixe ligado: o plano é "$0 + uso" e o comportamento ao fim do
   crédito sem cartão não está documentado com clareza. A regra da
   casa: estouro tem que virar parada, nunca fatura surpresa.

## 2. Criar as variáveis na Vercel

1. Vercel → projeto **plutao-os** → **Settings → Environment
   Variables** (Production).
2. Crie **`KERNEL_API_KEY`** com a chave copiada.
3. Não precisa declarar provedor: o Plutão detecta automaticamente o
   que estiver executável. **`PLUTAO_COMPUTER_PROVIDER`** é só
   preferência opcional (ex.: `kernel`) quando mais de um provedor
   estiver configurado.
4. **Redeploy** da produção para o servidor ler as variáveis novas.
   Variável criada sem redeploy — ou só no escopo Preview — o servidor
   de produção não lê, e a tela continua mostrando o estado antigo.

(Opcional, depois: `KERNEL_MAX_SESSION_MS` muda o limite local da
sessão — padrão 30 min, teto de segurança 2 h. Não precisa mexer.)

## 3. Testar

1. Abra **plutao-os.vercel.app/navegador** logado. A tela bloqueada
   some e aparece "Abrir sessão" com provedor `kernel`.
2. Abra uma sessão numa página pública qualquer e veja a tela ao vivo
   responder. Feche a sessão ao terminar.
3. Se der erro de chave recusada: a chave foi copiada errada ou
   revogada — gere outra no Kernel e atualize a variável na Vercel +
   redeploy. Se der limite/crédito: confira o uso no painel do Kernel.

## Disciplina de crédito (para os US$ 5 renderem)

- O Plutão já abre **headless** — não há botão para mudar isso hoje, e
  é de propósito: headful queimaria o crédito 8× mais rápido.
- Sessão aberta e esquecida consome; feche ao terminar. Se o processo
  cair sem fechar, o browser remoto se encerra sozinho após ~5 min de
  inatividade (timeout configurado pelo Plutão).
- Login em site sensível (ML/Shopee) **não** entra nesta etapa: antes
  é preciso testar página pública a partir do IP deles (EUA) e ler os
  termos de retenção. Sessão logada só com mandato, como combinado.

## Voltar atrás

Para voltar ao Browserless com os dois configurados, declare a
preferência `PLUTAO_COMPUTER_PROVIDER=browserless` e redeploy.
Apagar a `KERNEL_API_KEY`
desliga o navegador hospedado sem quebrar nada — a tela volta a
mostrar o bloqueio honesto, e o Bot Loja segue rodando no Actions.
