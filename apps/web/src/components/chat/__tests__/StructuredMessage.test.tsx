// @vitest-environment jsdom
/**
 * StructuredMessage — resumo de fontes é "Fontes consultadas"
 * (restos 349), nunca "Fontes de ferramenta" na tela.
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { StructuredMessage } from "../StructuredMessage";

describe("StructuredMessage — Fontes consultadas", () => {
  it("nomeia as fontes consultadas sem termo interno", () => {
    render(
      <StructuredMessage
        role="assistant"
        content="O título exato da página é “Wikipédia, a enciclopédia livre”."
        steps={[
          {
            type: "tool_call",
            toolCall: {
              id: "tc-1",
              provider: "computer",
              capability: "browser_navigate",
              status: "ok",
              summaryOutput: "Abri a Wikipédia.",
            },
          },
        ]}
      />
    );
    expect(screen.getByText("Fontes consultadas")).toBeTruthy();
    expect(screen.queryByText(/Fontes de ferramenta/)).toBeNull();
    expect(screen.getByText(/Wikipédia, a enciclopédia livre/)).toBeTruthy();
  });
});
