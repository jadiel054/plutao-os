import { describe, expect, it } from "vitest";
import {
  checkJsSyntax,
  formatVerifyReport,
  verifyDeployUrl,
  verifyGeneratedFiles,
} from "../buildVerify";

describe("F7 verificação do código gerado", () => {
  it("JS válido passa, JS quebrado falha com o problema nomeado", () => {
    expect(checkJsSyntax("const a = 1; console.log(a);")).toBeNull();
    expect(checkJsSyntax("const a = ;")).not.toBeNull();
  });

  it("ESM válido passa sem executar o código", () => {
    expect(
      checkJsSyntax('import { x } from "./x.js";\nexport const y = x + 1;\nexport default y;')
    ).toBeNull();
    expect(checkJsSyntax('import { x } from "./x.js";\nconst y = ;')).not.toBeNull();
  });

  it("conjunto íntegro: html referencia arquivos existentes", () => {
    const report = verifyGeneratedFiles([
      { path: "index.html", content: '<link href="style.css"><script src="app.js"></script>' },
      { path: "style.css", content: "body { color: red; }" },
      { path: "app.js", content: "console.log('ok');" },
      { path: "dados.json", content: '{"a":1}' },
    ]);
    expect(report.failures).toEqual([]);
    expect(report.checked).toBe(4);
  });

  it("referência quebrada, JSON inválido e CSS desbalanceado são nomeados", () => {
    const report = verifyGeneratedFiles([
      { path: "index.html", content: '<script src="sumiu.js"></script>' },
      { path: "dados.json", content: "{quebrado" },
      { path: "style.css", content: "body { color: red;" },
    ]);
    expect(report.failures).toHaveLength(3);
    expect(report.failures[0].problem).toContain("sumiu.js");
  });

  it("script inline quebrado falha; TypeScript é declarado sem verificação", () => {
    const report = verifyGeneratedFiles([
      { path: "index.html", content: "<script>const a = ;</script>" },
      { path: "app.tsx", content: "export const A = () => <div/>;" },
    ]);
    expect(report.failures).toHaveLength(1);
    expect(report.skipped).toEqual(["app.tsx"]);
  });

  it("URL de deploy conferida por fetch real (mock) com título", async () => {
    const fetchFn = async () =>
      new Response("<html><head><title>Lista</title></head><body>oi</body></html>", {
        status: 200,
      });
    const check = await verifyDeployUrl("https://meu-sistema.vercel.app", fetchFn as typeof fetch);
    expect(check.ok).toBe(true);
    expect(check.status).toBe(200);
    expect(check.title).toBe("Lista");
  });

  it("URL fora do domínio de deploy é recusada sem fetch", async () => {
    let called = false;
    const fetchFn = async () => {
      called = true;
      return new Response("x", { status: 200 });
    };
    const check = await verifyDeployUrl("https://exemplo.com", fetchFn as typeof fetch);
    expect(check.ok).toBe(false);
    expect(called).toBe(false);
  });

  it("relatório declara honestamente que teste executado não roda aqui", () => {
    const text = formatVerifyReport({ checked: 2, failures: [], skipped: [] }, null);
    expect(text).toContain("nenhum problema");
    expect(text).toContain("não rodam neste ambiente");
  });
});
