# Publicação no YouTube — roteiro de ativação (F5)

Passo a passo para o Jadiel ativar a publicação automática de Shorts do
Bot Loja no canal faceless dele, via YouTube Data API v3 oficial. É uma
vez só (~20 min); depois o bot publica dentro do mandato (teto diário,
canal declarado, só item aprovado com link e vídeo aprovado).

**Você autoriza o canal e cola as credenciais você mesmo, direto na
aba Cofre do Bot Loja. Nunca mande Client Secret, refresh token ou
senha no chat** — nem para a Aura, nem para ninguém.

## Antes de começar

- Um **canal do YouTube** (faceless, sem aparecer). Se ainda não tem:
  youtube.com → seu avatar → Criar canal. Anote o **@ do canal**.
- Uma conta Google dona desse canal. O projeto no Google Cloud é
  **grátis** e não pede cartão para a YouTube Data API.
- Quota real (documentação do Google, dez/2026): **100 uploads/dia**
  por projeto, em bucket próprio — muito acima do teto do mandato
  (padrão 3/dia). Desde 02/11/2026, vídeo enviado por projeto não
  auditado **não fica mais travado em privado**; auditoria só é
  necessária para pedir quota maior que a padrão.
- Todo Short sai com **#publi**, link de afiliado, marcação de IA
  (`containsSyntheticMedia`) e de promoção paga garantidos pelo
  sistema — não depende de você lembrar.

## 1. Criar o projeto e ativar a API

1. Entre em <https://console.cloud.google.com> com a conta dona do
   canal.
2. **Selecionar projeto → Novo projeto**. Nome qualquer, ex.:
   `Plutao Bot Loja`. Criar e selecionar o projeto.
3. **APIs e serviços → Biblioteca** → busque **YouTube Data API v3** →
   **Ativar**.

## 2. Tela de consentimento OAuth (importante: publicar o app)

1. **APIs e serviços → Tela de permissão OAuth**.
2. Tipo de usuário: **Externo**. Preencha nome do app (ex.:
   `Plutao Bot Loja`) e seu e-mail nos campos obrigatórios.
3. Em **Escopos**, adicione:
   `https://www.googleapis.com/auth/youtube.upload`
4. **Publique o app** (botão "Publicar aplicativo" / status "Em
   produção"). Isso é decisivo: com o app em modo de **teste**, o
   refresh token **expira em 7 dias** e o bot para de publicar. Em
   produção (mesmo sem verificação do Google), o refresh token dura.
   Como o único usuário é você, a tela de "app não verificado" na
   autorização é esperada — avance em "Avançado → Acessar mesmo assim".

## 3. Criar a credencial OAuth

1. **APIs e serviços → Credenciais → Criar credenciais → ID do cliente
   OAuth**.
2. Tipo: **Aplicativo da Web**. Nome qualquer.
3. Em **URIs de redirecionamento autorizados**, adicione exatamente:
   `https://developers.google.com/oauthplayground`
4. Criar. Guarde o **Client ID** e o **Client Secret** que aparecem —
   você vai colar os dois na aba Cofre (nunca no chat).

## 4. Autorizar o canal uma vez e gerar o refresh token

Usamos o OAuth Playground do próprio Google com a sua credencial:

1. Abra <https://developers.google.com/oauthplayground>.
2. Clique na engrenagem (canto superior direito) → marque **Use your
   own OAuth credentials** → cole seu **Client ID** e **Client
   Secret**.
3. No passo 1 (Select & authorize APIs), cole o escopo
   `https://www.googleapis.com/auth/youtube.upload` e clique
   **Authorize APIs**.
4. Faça login com a conta dona do canal e autorize. Se aparecer a
   tela de app não verificado: **Avançado → Acessar Plutao Bot Loja
   (não seguro)** — é o seu próprio app.
5. De volta ao Playground, clique **Exchange authorization code for
   tokens**. Copie o **Refresh token** que aparece.

Guarde esse refresh token só para colar no cofre no passo seguinte.
Ele é a chave permanente de publicação do canal: quem tem ele +
Client Secret publica no seu canal.

## 5. Guardar no cofre do Bot Loja

1. Plutão → Bot Loja → aba **Cofre**.
2. Em **Credenciais do bot**, finalidade:
   **Publicação no YouTube (OAuth do canal)**.
3. Preencha @ do canal, **Client ID**, **Client Secret** e **Refresh
   token** → **Guardar no cofre**.
4. Depois de salvar, os valores não aparecem mais — só o bot usa, no
   servidor, no momento de publicar. Salvar de novo substitui
   (rotação).

## 6. Declarar o canal no Mercado Livre e conceder o mandato

1. No cadastro de afiliado do ML, declare o canal do YouTube como
   mídia. **Venda por mídia não declarada não paga comissão** — por
   isso o sistema não publica sem essa declaração marcada.
2. Na aba Cofre, seção **Mandato de publicação (YouTube)**: teto por
   dia (comece com 3), @ do canal, marque a declaração →
   **Conceder mandato**.

Pronto: vídeo aprovado com link ganha o botão **Publicar no YouTube**
na fila. Cada publicação registra evidência (link do Short, horário)
e aparece no feed do Computador. Revogar o mandato para tudo na hora,
sem mexer no Instagram.

## Limites e honestidade

- **Quota**: 100 uploads/dia por projeto (bucket próprio, reseta à
  meia-noite do Pacífico). O teto do mandato (padrão 3/dia) é o limite
  que vale na prática — bem abaixo da quota.
- **Refresh token**: dura enquanto você não revogar o acesso nem
  trocar a senha da conta Google. Se um dia a publicação falhar com
  "autorização expirada ou revogada", repita o passo 4 e cole o novo
  refresh token no cofre.
- **App não verificado**: o Google pode limitar escopos sensíveis de
  apps não verificados a poucos usuários — como o único usuário é
  você, funciona. Verificação só faria sentido se outras pessoas
  fossem usar o app.
- **Agendamento**: a API aceita `publishAt` (vídeo nasce privado e o
  YouTube publica na hora marcada). O sistema já suporta; o botão da
  fila publica na hora.
- **Sem prova ainda**: esta frente entra sem publicação real. A prova
  que fecha a F5 é 1 Short real publicado no teste completo F1–F6,
  depois que você fizer este roteiro.
