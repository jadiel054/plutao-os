"use client";

/**
 * Aba Conversão do espaço do Bot Loja (F6).
 *
 * Livro de conversão: lançamento semanal dos 4 números do painel de
 * afiliados do ML por etiqueta (cliques, pedidos, comissão, período),
 * histórico cruzado com rodada/produtos/publicações da etiqueta e
 * revisão de mandato com evidência (sugestão fundamentada; quem ajusta
 * o teto é o Jadiel, pelo botão — nunca auto-ajuste silencioso).
 *
 * Sem lançamento, a tela diz isso — ausência de registro nunca aparece
 * como "vendeu zero". Roteiro completo em docs/CONVERSAO_ROTEIRO.md.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ConfirmDialog,
  EmptyState,
  SkeletonList,
  type ConfirmDetail,
} from "@/components/ui/foundation";
import { RollingNumber } from "@/components/bots/store/StoreSpaceUi";
import { HelpTip } from "@/components/ui/micro";
import type { ToastType } from "@/components/Toast";
import { parseBotMandateBody } from "@/lib/bots/botMandateView";
import {
  CONVERSION_CHANNELS,
  conversionChannelLabel,
  formatBRL,
  parseStoreConversionBody,
  recentConversionSummary,
  summarizeConversionByTag,
  sumConversion,
  todayInSaoPaulo,
  type ConversionChannel,
  type MandateReviewSuggestion,
  type StoreConversionPayload,
} from "@/lib/bots/storeConversionView";

type MandateReviewItem = {
  channel: "instagram" | "youtube";
  label: string;
  hasMandate: boolean;
  declaredAccount: boolean;
  currentCap: number;
  publishedCount: number;
  conversion: { clicks: number; orders: number; commissionCents: number; entries: number };
  suggestion: MandateReviewSuggestion;
};

function parseMandateReview(body: unknown): MandateReviewItem[] {
  if (!body || typeof body !== "object") return [];
  const review = (body as { mandateReview?: unknown }).mandateReview;
  if (!Array.isArray(review)) return [];
  return review.filter(
    (item): item is MandateReviewItem =>
      Boolean(item) &&
      typeof item === "object" &&
      ((item as MandateReviewItem).channel === "instagram" ||
        (item as MandateReviewItem).channel === "youtube") &&
      typeof (item as MandateReviewItem).suggestion?.reason === "string"
  );
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
  return typeof body?.message === "string" && body.message ? body.message : fallback;
}

function formatDateBR(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return year && month && day ? `${day}/${month}/${year}` : isoDate;
}

function defaultPeriod(): { start: string; end: string } {
  const end = todayInSaoPaulo();
  const startDate = new Date(`${end}T12:00:00Z`);
  startDate.setUTCDate(startDate.getUTCDate() - 6);
  return { start: startDate.toISOString().slice(0, 10), end };
}

const inputClass =
  "min-h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base sm:text-sm";
const labelClass = "block text-xs font-mono font-semibold text-[var(--text-muted)] mb-1";
const cardClass = "rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3";

export function ConversionTab({
  onNotify,
}: {
  onNotify?: (message: string, type?: ToastType) => void;
}) {
  const [payload, setPayload] = useState<StoreConversionPayload | null>(null);
  const [review, setReview] = useState<MandateReviewItem[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNoticeState] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [confirm, setConfirm] = useState<{
    title: string;
    detail: ConfirmDetail;
    confirmLabel: string;
    danger: boolean;
    action: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const setNotice = useCallback(
    (next: { kind: "ok" | "error"; text: string } | null) => {
      if (next && onNotify) {
        onNotify(next.text, next.kind === "ok" ? "success" : "error");
        setNoticeState(null);
      } else {
        setNoticeState(next);
      }
    },
    [onNotify]
  );

  const initialPeriod = useMemo(defaultPeriod, []);
  const [tag, setTag] = useState("");
  const [channel, setChannel] = useState<ConversionChannel>("geral");
  const [periodStart, setPeriodStart] = useState(initialPeriod.start);
  const [periodEnd, setPeriodEnd] = useState(initialPeriod.end);
  const [clicks, setClicks] = useState("");
  const [orders, setOrders] = useState("");
  const [commission, setCommission] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/bots/store/conversion", { cache: "no-store" });
      if (!res.ok) throw new Error(await readErrorMessage(res, "Falha ao ler a conversão."));
      const body = await res.json().catch(() => null);
      setPayload(parseStoreConversionBody(body));
      setReview(parseMandateReview(body));
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Falha ao ler a conversão.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const entries = useMemo(() => payload?.entries ?? [], [payload]);
  const totals = useMemo(() => sumConversion(entries), [entries]);
  const recent = useMemo(() => recentConversionSummary(entries), [entries]);
  const byTag = useMemo(() => summarizeConversionByTag(entries), [entries]);
  const contextByTag = useMemo(
    () => new Map((payload?.knownTags ?? []).map((context) => [context.tag, context])),
    [payload]
  );

  async function submitEntry() {
    setBusy("save");
    setNotice(null);
    try {
      const res = await fetch("/api/bots/store/conversion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tag: tag.trim(),
          channel,
          periodStart,
          periodEnd,
          clicks: clicks === "" ? NaN : Number(clicks),
          orders: orders === "" ? NaN : Number(orders),
          commissionReais: commission.trim() === "" ? "0" : commission.trim(),
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res, "Não consegui gravar o lançamento."));
      const body = (await res.json().catch(() => null)) as { corrected?: unknown } | null;
      setNotice({
        kind: "ok",
        text: body?.corrected
          ? "Lançamento corrigido — mesma etiqueta, canal e período atualizam a linha, sem duplicar."
          : "Lançamento gravado. O próximo ranking já aprende com ele.",
      });
      setClicks("");
      setOrders("");
      setCommission("");
      await load();
    } catch (error) {
      setNotice({
        kind: "error",
        text: error instanceof Error ? error.message : "Não consegui gravar o lançamento.",
      });
    } finally {
      setBusy(null);
    }
  }

  async function deleteEntry(id: string) {
    setBusy(`delete-${id}`);
    setNotice(null);
    try {
      const res = await fetch(`/api/bots/store/conversion?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(await readErrorMessage(res, "Não consegui apagar."));
      setNotice({ kind: "ok", text: "Lançamento apagado." });
      await load();
    } catch (error) {
      setNotice({
        kind: "error",
        text: error instanceof Error ? error.message : "Não consegui apagar.",
      });
    } finally {
      setBusy(null);
    }
  }

  /** Ajusta o teto do mandato para o sugerido, preservando declaração/conta. */
  async function applySuggestedCap(item: MandateReviewItem) {
    setBusy(`cap-${item.channel}`);
    setNotice(null);
    try {
      const mandateRes = await fetch("/api/bots/store/mandate", { cache: "no-store" });
      if (!mandateRes.ok) throw new Error("Não consegui ler o mandato atual.");
      const mandateBody = parseBotMandateBody(await mandateRes.json().catch(() => null));
      const current =
        item.channel === "youtube" ? mandateBody.youtubeMandate : mandateBody.mandate;
      if (!current) {
        throw new Error(`Sem mandato do ${item.label} para ajustar — conceda na aba Cofre.`);
      }
      const res = await fetch("/api/bots/store/mandate", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: item.channel,
          maxPerDay: item.suggestion.suggestedCap,
          declaredAccount: current.constraints.declaredAccount,
          accountUsername: current.constraints.accountUsername,
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res, "Não consegui ajustar o teto."));
      setNotice({
        kind: "ok",
        text: `Teto do ${item.label} ajustado para ${item.suggestion.suggestedCap}/dia.`,
      });
      await load();
    } catch (error) {
      setNotice({
        kind: "error",
        text: error instanceof Error ? error.message : "Não consegui ajustar o teto.",
      });
    } finally {
      setBusy(null);
    }
  }

  if (loadError) {
    return (
      <div className={cardClass}>
        <p className="text-sm text-[var(--text-primary)]">{loadError}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
        >
          Tentar de novo
        </button>
      </div>
    );
  }

  if (!payload) {
    return (
      <div aria-label="Lendo o livro de conversão">
        <SkeletonList rows={3} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {notice && (
        <p
          className={`rounded-xl border px-3 py-2 text-sm ${
            notice.kind === "ok"
              ? "border-[var(--success)] text-[var(--success)]"
              : "border-[var(--danger)] text-[var(--danger)]"
          }`}
        >
          {notice.text}
        </p>
      )}

      {!payload.tableExists ? (
        <div className={cardClass}>
          <h3 className="text-sm font-semibold">Livro de conversão ainda não ativado</h3>
          <p className="text-sm text-[var(--text-muted)]">
            Falta aplicar a migration 0052 no banco. Até lá, o ranking segue sem
            aprendizado e nada quebra — quando ativar, o lançamento semanal leva
            poucos minutos.
          </p>
        </div>
      ) : (
        <>
          <div className={cardClass}>
            <h3 className="text-sm font-semibold">Resumo do livro</h3>
            {totals.entries === 0 ? (
              <EmptyState
                title="Nenhum lançamento ainda"
                description="Isso não quer dizer venda zero — quer dizer que ainda não sabemos. Lance os números do painel de afiliados do ML no formulário abaixo (roteiro curto no fim desta aba)."
              />
            ) : (
              <div className="space-y-1 text-sm">
                <p>
                  Total registrado:{" "}
                  <strong>
                    <RollingNumber value={totals.clicks} /> clique(s)
                  </strong>
                  ,{" "}
                  <strong>
                    <RollingNumber value={totals.orders} /> pedido(s)
                  </strong>
                  ,{" "}
                  <strong>{formatBRL(totals.commissionCents)}</strong> de comissão em{" "}
                  {totals.entries} lançamento(s).
                </p>
                {recent.entries > 0 ? (
                  <p className="text-[var(--text-muted)]">
                    Períodos terminando nos últimos 7 dias:{" "}
                    <RollingNumber value={recent.clicks} /> clique(s),{" "}
                    <RollingNumber value={recent.orders} /> pedido(s),{" "}
                    {formatBRL(recent.commissionCents)}.
                  </p>
                ) : (
                  <p className="text-[var(--text-muted)]">
                    Nenhum lançamento recente — a semana ainda não foi lançada.
                  </p>
                )}
              </div>
            )}
          </div>

          <div className={cardClass}>
            <h3 className="text-sm font-semibold">Lançar números da semana</h3>
            <p className="text-xs text-[var(--text-muted)]">
              Leia no painel Afiliados e Criadores → Métricas do ML, filtrando pela
              etiqueta. Lançar de novo a mesma etiqueta/canal/período corrige a
              linha, sem duplicar.
            </p>
            <div>
              <label className={labelClass} htmlFor="conversion-tag">
                Etiqueta
                <HelpTip label="etiqueta de conversão">
                  É o código que vai nos links de afiliado do lote (ex.:
                  plutao-20261213-ranking). No painel do Mercado Livre você filtra
                  por ela para ver cliques, pedidos e comissão daquele lote — é
                  assim que o ranking aprende com venda real.
                </HelpTip>
              </label>
              <input
                id="conversion-tag"
                className={inputClass}
                value={tag}
                onChange={(event) => setTag(event.target.value)}
                placeholder="plutao-20261213-ranking"
                list="conversion-known-tags"
                autoCapitalize="none"
                autoCorrect="off"
              />
              <datalist id="conversion-known-tags">
                {payload.knownTags.map((context) => (
                  <option key={context.tag} value={context.tag} />
                ))}
              </datalist>
              {payload.knownTags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {payload.knownTags.slice(0, 6).map((context) => (
                    <button
                      key={context.tag}
                      type="button"
                      onClick={() => setTag(context.tag)}
                      className="rounded-full border border-[var(--border)] min-h-11 px-3 py-2 text-xs"
                    >
                      {context.tag}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={labelClass} htmlFor="conversion-channel">Canal</label>
                <select
                  id="conversion-channel"
                  className={inputClass}
                  value={channel}
                  onChange={(event) => setChannel(event.target.value as ConversionChannel)}
                >
                  {CONVERSION_CHANNELS.map((option) => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="conversion-commission">Comissão (R$)</label>
                <input
                  id="conversion-commission"
                  className={inputClass}
                  value={commission}
                  onChange={(event) => setCommission(event.target.value)}
                  placeholder="12,34"
                  inputMode="decimal"
                />
              </div>
              <div className="col-span-2 min-[400px]:col-span-1">
                <label className={labelClass} htmlFor="conversion-start">Período — início</label>
                <input
                  id="conversion-start"
                  type="date"
                  className={inputClass}
                  value={periodStart}
                  onChange={(event) => setPeriodStart(event.target.value)}
                />
              </div>
              <div className="col-span-2 min-[400px]:col-span-1">
                <label className={labelClass} htmlFor="conversion-end">Período — fim</label>
                <input
                  id="conversion-end"
                  type="date"
                  className={inputClass}
                  value={periodEnd}
                  onChange={(event) => setPeriodEnd(event.target.value)}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="conversion-clicks">Cliques</label>
                <input
                  id="conversion-clicks"
                  className={inputClass}
                  value={clicks}
                  onChange={(event) => setClicks(event.target.value)}
                  placeholder="0"
                  inputMode="numeric"
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="conversion-orders">Pedidos</label>
                <input
                  id="conversion-orders"
                  className={inputClass}
                  value={orders}
                  onChange={(event) => setOrders(event.target.value)}
                  placeholder="0"
                  inputMode="numeric"
                />
              </div>
            </div>
            <button
              type="button"
              disabled={busy === "save"}
              onClick={() => void submitEntry()}
              className="plutao-press min-h-11 w-full rounded-lg bg-[var(--selo)] px-3 py-2 text-sm font-semibold text-[var(--base)] disabled:opacity-60"
            >
              {busy === "save" ? "Gravando…" : "Gravar lançamento"}
            </button>
          </div>

          {byTag.length > 0 && (
            <div className={cardClass}>
              <h3 className="text-sm font-semibold">Histórico por etiqueta</h3>
              <div className="space-y-3">
                {byTag.map((summary) => {
                  const context = contextByTag.get(summary.tag);
                  return (
                    <div key={summary.tag} className="border-b border-[var(--border)] pb-3 last:border-0 last:pb-0">
                      <p className="text-sm font-mono">{summary.tag}</p>
                      <p className="text-sm">
                        <RollingNumber value={summary.clicks} /> clique(s) ·{" "}
                        <RollingNumber value={summary.orders} /> pedido(s) ·{" "}
                        {formatBRL(summary.commissionCents)} · até{" "}
                        {formatDateBR(summary.lastPeriodEnd)} ·{" "}
                        {summary.channels.map(conversionChannelLabel).join(", ")}
                      </p>
                      {context && context.products.length > 0 && (
                        <p className="text-xs text-[var(--text-muted)]">
                          Produtos do lote:{" "}
                          {context.products.map((product) => product.title).join(" · ")}
                        </p>
                      )}
                      {context &&
                        (context.publications.instagram > 0 ||
                          context.publications.youtube > 0) && (
                          <p className="text-xs text-[var(--text-muted)]">
                            Publicações: {context.publications.instagram} no Instagram,{" "}
                            {context.publications.youtube} no YouTube.
                          </p>
                        )}
                    </div>
                  );
                })}
              </div>
              <div className="space-y-1">
                {entries.slice(0, 12).map((entry) => (
                  <div key={entry.id} className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                    <span>
                      {entry.tag} · {conversionChannelLabel(entry.channel)} ·{" "}
                      {formatDateBR(entry.periodStart)}–{formatDateBR(entry.periodEnd)} ·{" "}
                      {entry.clicks} cliques · {entry.orders} pedidos ·{" "}
                      {formatBRL(entry.commissionCents)}
                    </span>
                    <button
                      type="button"
                      disabled={busy === `delete-${entry.id}`}
                      onClick={() =>
                        setConfirm({
                          title: "Apagar este lançamento?",
                          confirmLabel: "Apagar lançamento",
                          danger: true,
                          detail: {
                            does: `Remove do livro a linha ${entry.tag} · ${conversionChannelLabel(entry.channel)} · ${formatDateBR(entry.periodStart)}–${formatDateBR(entry.periodEnd)} (${entry.clicks} cliques, ${entry.orders} pedidos). O ranking deixa de aprender com ela.`,
                            doesNot:
                              "Não mexe nos números do painel do ML nem em publicações já feitas.",
                            target: `Etiqueta ${entry.tag}`,
                            reversible: false,
                            reversibleNote: "para voltar, lance os números de novo",
                            requestedBy: "Você, pelo botão Apagar",
                          },
                          action: () => deleteEntry(entry.id),
                        })
                      }
                      className="shrink-0 min-h-11 rounded-lg border border-[var(--border)] px-3 py-2"
                    >
                      Apagar
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {review.length > 0 && (
            <div className={cardClass}>
              <h3 className="text-sm font-semibold">Revisão de mandato com evidência</h3>
              <p className="text-xs text-[var(--text-muted)]">
                Sugestão a partir do que foi lançado por canal — lançamento
                &ldquo;geral&rdquo; não entra na conta de um canal. Quem decide é você;
                nada muda sozinho.
              </p>
              {review.map((item) => (
                <div key={item.channel} className="border-b border-[var(--border)] pb-3 last:border-0 last:pb-0 space-y-1">
                  <p className="text-sm font-semibold">
                    {item.label} — teto atual {item.currentCap}/dia
                    {!item.hasMandate && " (sem mandato concedido)"}
                  </p>
                  <p className="text-sm text-[var(--text-muted)]">{item.suggestion.reason}</p>
                  {(item.suggestion.action === "subir" ||
                    item.suggestion.action === "descer") &&
                    item.hasMandate && (
                      <button
                        type="button"
                        disabled={busy === `cap-${item.channel}`}
                        onClick={() =>
                          setConfirm({
                            title: `Ajustar o teto do ${item.label} para ${item.suggestion.suggestedCap}/dia?`,
                            confirmLabel: "Ajustar teto",
                            danger: false,
                            detail: {
                              does: `Muda o teto de publicação do ${item.label} de ${item.currentCap}/dia para ${item.suggestion.suggestedCap}/dia, mantendo conta declarada e credencial como estão.`,
                              doesNot:
                                "Não publica nada agora e não mexe no outro canal.",
                              target: `Mandato de publicação do ${item.label}`,
                              reversible: true,
                              reversibleNote: "dá para mudar de novo na aba Cofre",
                              requestedBy: "Você, aceitando a sugestão com evidência",
                            },
                            action: () => applySuggestedCap(item),
                          })
                        }
                        className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm disabled:opacity-60"
                      >
                        {busy === `cap-${item.channel}`
                          ? "Ajustando…"
                          : `Ajustar para ${item.suggestion.suggestedCap}/dia`}
                      </button>
                    )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <div className={cardClass}>
        <h3 className="text-sm font-semibold">Roteiro rápido (1x/semana, minutos)</h3>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-[var(--text-muted)]">
          <li>Abra o Mercado Livre → Afiliados e Criadores → Métricas.</li>
          <li>Escolha o período (ex.: últimos 7 dias) e filtre por etiqueta.</li>
          <li>Para cada etiqueta usada, anote cliques, pedidos e ganhos/comissão.</li>
          <li>Lance aqui na aba Conversão, uma etiqueta por vez.</li>
          <li>
            Para separar Instagram de YouTube, gere links com etiqueta diferente por
            canal (ex.: sufixo -ig / -yt) e lance cada uma no seu canal.
          </li>
        </ol>
        <p className="text-xs text-[var(--text-muted)]">
          O ranking aprende com o livro: produto e faixa de preço que venderam sobem
          com o motivo escrito no painel; produto anunciado há 7+ dias com lançamento
          e zero pedidos sai da lista. Sem lançamento, nada é punido.
        </p>
      </div>

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.title ?? ""}
        detail={confirm?.detail ?? { does: "", reversible: true }}
        confirmLabel={confirm?.confirmLabel}
        danger={confirm?.danger}
        busy={confirmBusy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (!confirm) return;
          setConfirmBusy(true);
          void confirm.action().finally(() => {
            setConfirmBusy(false);
            setConfirm(null);
          });
        }}
      />
    </div>
  );
}
