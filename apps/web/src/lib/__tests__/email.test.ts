import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendTransactionalEmail } from "@/lib/email";

const originalKey = process.env.RESEND_API_KEY;
const CODE = "482913";
const RECIPIENT = "destino@test.plutao.app";

function loggedText(): string {
  return vi
    .mocked(console.error)
    .mock.calls.flat()
    .map(String)
    .join(" ");
}

beforeEach(() => {
  delete process.env.RESEND_API_KEY;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  if (originalKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalKey;
  vi.restoreAllMocks();
});

describe("sendTransactionalEmail", () => {
  it("não chama o provedor e registra erro sanitizado sem a chave", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const result = await sendTransactionalEmail({
      to: RECIPIENT,
      subject: "Código",
      html: `<p>${CODE}</p>`,
    });

    expect(result).toEqual({
      delivered: false,
      provider: "none",
      reason: "not_configured",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(loggedText()).not.toContain(CODE);
    expect(loggedText()).not.toContain(RECIPIENT);
  });

  it("não ecoa o corpo da resposta do provedor em falha", async () => {
    process.env.RESEND_API_KEY = "test-key";
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 422,
      text: async () => `rejected ${CODE} for ${RECIPIENT}`,
    } as unknown as Response);

    const result = await sendTransactionalEmail({
      to: RECIPIENT,
      subject: "Código",
      html: `<p>${CODE}</p>`,
    });

    expect(result).toEqual({
      delivered: false,
      provider: "resend",
      reason: "provider_error",
    });
    const logged = loggedText();
    expect(logged).toContain("422");
    expect(logged).not.toContain(CODE);
    expect(logged).not.toContain(RECIPIENT);
  });

  it("envia via Resend quando a chave está configurada", async () => {
    process.env.RESEND_API_KEY = "test-key";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
    } as unknown as Response);

    const result = await sendTransactionalEmail({
      to: RECIPIENT,
      subject: "Código",
      html: `<p>${CODE}</p>`,
      text: `Código: ${CODE}`,
    });

    expect(result).toEqual({ delivered: true, provider: "resend" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      to: [RECIPIENT],
      subject: "Código",
    });
    expect(console.error).not.toHaveBeenCalled();
  });

  it("trata falha de rede sem expor detalhes", async () => {
    process.env.RESEND_API_KEY = "test-key";
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error(`network down for ${RECIPIENT}`)
    );

    const result = await sendTransactionalEmail({
      to: RECIPIENT,
      subject: "Código",
      html: `<p>${CODE}</p>`,
    });

    expect(result).toEqual({
      delivered: false,
      provider: "resend",
      reason: "network_error",
    });
    expect(loggedText()).not.toContain(RECIPIENT);
    expect(loggedText()).not.toContain(CODE);
  });
});
