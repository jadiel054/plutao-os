# Plutão Android branding

Identidade Órbita (planeta índigo + anel âmbar + lua), escolhida pelo Jadiel
em 2026-12-17. O ícone adaptativo usa o vetor em
`res/drawable-v24/ic_launcher_foreground.xml`. Os PNGs legados de splash e
launcher neste diretório ainda são da identidade antiga (losango verde) porque
binário não sobe pelo caminho de push de texto — `scripts/apply-branding.mjs`
sobrescreve todos eles no projeto gerado, antes do Gradle, com o ícone Órbita
512 de `apps/web/src/lib/brand/iconData.ts`. Não confiar nesses PNGs como
fonte visual.

- Fundo de ícone e splash: `#0A0E1F` (noite índigo da identidade Órbita).
- Foreground adaptativo: símbolo transparente na área segura de 108dp.
- Fallback legado: `ic_launcher.png` e `ic_launcher_round.png` em mdpi, hdpi, xhdpi,
  xxhdpi e xxxhdpi.
- Splash: orientações portrait/landscape em todas as densidades geradas pelo template.

O diretório `android/` é regenerado pelo CI. O workflow executa
`scripts/apply-branding.mjs` depois de `cap add`/`cap sync` para copiar estes assets para
o projeto nativo antes do Gradle.
