"use client";

/**
 * Última fronteira: erro no layout raiz. Substitui o documento inteiro,
 * por isso html/body próprios e estilo inline noite índigo + âmbar
 * (CSS global pode não ter carregado quando isto aparece).
 */
export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="pt-BR">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#10131f",
          color: "#e8eaf2",
          fontFamily: "system-ui, sans-serif",
          padding: 24,
          textAlign: "center",
        }}
      >
        <main>
          <h1 style={{ fontSize: 20, margin: "0 0 8px" }}>O Plutão tropeçou ao abrir</h1>
          <p style={{ fontSize: 14, lineHeight: 1.6, color: "#a7adc2", margin: "0 0 16px" }}>
            Nada foi apagado. Tente de novo; se continuar, recarregue a página.
          </p>
          <button
            type="button"
            onClick={reset}
            style={{
              minHeight: 44,
              borderRadius: 12,
              border: "none",
              padding: "0 20px",
              background: "#f5b544",
              color: "#10131f",
              fontSize: 14,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Tentar de novo
          </button>
        </main>
      </body>
    </html>
  );
}
