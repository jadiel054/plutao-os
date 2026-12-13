# Publicação no Instagram — roteiro de ativação (F4)

Passo a passo para o Jadiel ativar a publicação automática de Reels do
Bot Loja na conta profissional dele, via API oficial do Meta. É uma vez
só (~15 min); depois o bot publica dentro do mandato (teto diário,
conta declarada, só item aprovado com link e vídeo aprovado).

**Você faz login e cola o token você mesmo, direto na aba Cofre do
Bot Loja. Nunca mande token, senha ou o segredo do app no chat** — nem
para a Aura, nem para ninguém.

## Antes de começar

- Conta do Instagram **profissional** (Business ou Creator). Se ainda
  for pessoal: app do Instagram → Configurações → Tipo de conta →
  mudar para profissional.
- A conta profissional precisa estar **ligada a uma Página do
  Facebook** (Instagram → Configurações → Central de Contas, ou nas
  configurações da Página). Sem Página, a API oficial não publica.
- Custo zero: app do Meta e publicação na própria conta não custam
  nada. Como é a **sua própria conta**, o acesso padrão (Standard
  Access) basta — não precisa passar pela revisão de app do Meta.

## 1. Criar o app no Meta for Developers

1. Entre em <https://developers.facebook.com> com seu Facebook.
2. **Meus apps → Criar app**.
3. Tipo de uso: escolha a opção de **Empresa** (gerenciar dados de
   empresa / Instagram). Dê um nome qualquer, ex.: `Plutao Bot Loja`.
4. No painel do app, **Adicionar produto**: adicione **Instagram**
   (Instagram Graph API) e, se pedir, **Login do Facebook**.
5. Em **Funções do app**, confirme que sua conta é administradora do
   app (quem cria já é).

## 2. Gerar o token com permissão de publicar

1. Abra o **Graph API Explorer**:
   <https://developers.facebook.com/tools/explorer/>
2. No topo, selecione **o seu app** (`Plutao Bot Loja`).
3. Em **Permissões**, adicione:
   - `pages_show_list`
   - `pages_read_engagement`
   - `instagram_basic`
   - `instagram_content_publish` ← é esta que publica
4. Clique em **Gerar token de acesso** e autorize com sua conta,
   selecionando a Página ligada ao Instagram profissional.
5. Esse token dura ~1 hora. Troque por um de **longa duração**
   (~60 dias): no painel do app, **Ferramentas → Access Token Tool**,
   ou pela URL abaixo no seu navegador (preencha com os dados do seu
   app — ID e segredo ficam em **Configurações → Básico** do app):

   ```
   https://graph.facebook.com/v21.0/oauth/access_token?grant_type=fb_exchange_token&client_id=SEU_APP_ID&client_secret=SEU_APP_SECRET&fb_exchange_token=TOKEN_CURTO
   ```

   A resposta traz `access_token` — esse é o token para o cofre.

## 3. Pegar o ID numérico da conta profissional

Ainda no Graph API Explorer, com o token gerado:

1. Consulte `me/accounts` → anote o `id` da sua Página.
2. Consulte `SEU_PAGE_ID?fields=instagram_business_account` → o `id`
   dentro de `instagram_business_account` é o **ID da conta
   profissional** (número longo, ex.: `17841400008460056`).

## 4. Guardar no cofre do Bot Loja

1. No Plutão: **Bot Loja → aba Cofre**.
2. Finalidade: **Publicação no Instagram (token do Meta)**.
3. Usuário: o @ da conta profissional. ID numérico: o do passo 3.
4. Segredo: cole o token de longa duração e **Guardar no cofre**.
   Depois de salvo, o valor nunca mais aparece — só o bot usa, no
   servidor, no momento de publicar.

## 5. Declarar a mídia no Mercado Livre

No cadastro de afiliado do Mercado Livre, declare a conta/mídia do
Instagram onde os Reels vão sair. **Venda gerada por mídia não
declarada não paga comissão** (regra do programa). Sem essa
declaração, o Plutão se recusa a publicar — de propósito.

## 6. Conceder o mandato

Na aba Cofre, cartão **Mandato de publicação**:

1. Teto por dia (comece com **3**).
2. @ da conta que vai publicar.
3. Marque **"Declarei esta conta/mídia no cadastro de afiliado"**.
4. **Conceder mandato**.

Pronto: item aprovado + link colado + vídeo aprovado → botão
**Publicar no Instagram** na fila. Cada publicação fica registrada
(media id, link do Reel, horário) e aparece no feed da aba
Computador. A legenda sai com `#publi`, preço datado, link de
afiliado e marcação de conteúdo gerado com IA.

## Manutenção e limites honestos

- **Token expira em ~60 dias.** Quando expirar, a publicação falha
  com "token expirado" — gere um novo (passo 2) e salve de novo na
  aba Cofre; salvar substitui o anterior.
- Limite da API do Meta: até **25 publicações por 24h** por conta
  (o teto do mandato, bem menor, é quem manda no dia a dia).
- Se o Instagram demorar processando o vídeo, o item fica
  "processando" e o botão vira **Concluir publicação** — clicar de
  novo continua do mesmo envio, sem duplicar o post.
- **Revogar o mandato** (aba Cofre) para tudo na hora. Excluir a
  credencial do cofre também.
- Se o app do Instagram oferecer o rótulo "informação de IA" no post
  publicado, ative — a legenda já declara, o rótulo reforça.
