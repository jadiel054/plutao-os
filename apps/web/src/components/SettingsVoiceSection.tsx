"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  VOICE_PACKS,
  DEFAULT_PACK_ID,
  DEFAULT_VOICE_ID,
  getPack,
  type VoicePackId,
} from "@/lib/voice/packs";
import {
  defaultVoicePrefs,
  downloadPack,
  isPackMarkedReady,
  clearPackReady,
  speakText,
  stopSpeaking,
  SAMPLE_PHRASE,
  SAMPLE_PHRASE_PT,
  type VoiceRuntimePrefs,
  type PackStatus,
} from "@/lib/voice/engine";
import { formatPlaybackClock } from "@/lib/voice/audioPlayback";
import {
  effectiveVoicePath,
  filterVoices,
  friendlyVoiceName,
  voiceBadge,
  voiceSubtitle,
  voiceVerificationLines,
  type VoiceGenderFilter,
} from "@/lib/voice/voiceCatalog";

type Props = {
  onNotify?: (message: string, type: "success" | "info" | "warning" | "error") => void;
};

function formatDownloadError(e: unknown): string {
  if (e instanceof Error) {
    const msg = e.message || e.name || "erro desconhecido";
    return msg.length > 160 ? `${msg.slice(0, 157)}…` : msg;
  }
  return String(e);
}

/** Beep curto se toggle de sons estiver ligado (localStorage). */
function playSuccessToneIfEnabled() {
  try {
    if (typeof window === "undefined") return;
    const raw =
      localStorage.getItem("plutao_sounds_enabled") ??
      localStorage.getItem("plutao_ui_sounds") ??
      localStorage.getItem("sounds");
    if (raw === "0" || raw === "false" || raw === "off") return;
    if (raw === null || raw === "1" || raw === "true" || raw === "on" || raw === "") {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = 880;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
      osc.stop(ctx.currentTime + 0.2);
      void ctx.close().catch(() => undefined);
    }
  } catch {
    /* ignore */
  }
}

export function SettingsVoiceSection({ onNotify }: Props) {
  const [prefs, setPrefs] = useState<VoiceRuntimePrefs>(defaultVoicePrefs());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [packStatuses, setPackStatuses] = useState<Record<string, PackStatus>>({});
  const [progress, setProgress] = useState<Record<string, number>>({});
  const [detail, setDetail] = useState<Record<string, string>>({});
  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleClock, setSampleClock] = useState<string | null>(null);
  const [genderFilter, setGenderFilter] = useState<VoiceGenderFilter>("todas");
  const downloadingRef = useRef<Set<string>>(new Set());
  const resumeAttemptedRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/user/preferences", { cache: "no-store" });
      if (res.status === 401) {
        onNotify?.("Faça login para salvar preferências de voz", "warning");
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      const v = data.preferences?.voice ?? {};
      const next: VoiceRuntimePrefs = {
        enabled: Boolean(v.enabled),
        packId: typeof v.packId === "string" ? v.packId : DEFAULT_PACK_ID,
        voiceId: typeof v.voiceId === "string" ? v.voiceId : DEFAULT_VOICE_ID,
        speed: typeof v.speed === "number" ? v.speed : 1,
        volume: typeof v.volume === "number" ? v.volume : 0.9,
      };
      setPrefs(next);

      const statuses: Record<string, PackStatus> = {};
      for (const p of VOICE_PACKS) {
        statuses[p.id] = isPackMarkedReady(p.id) ? "ready" : "idle";
      }
      setPackStatuses(statuses);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
  }, [load]);


  const persist = useCallback(async (next: VoiceRuntimePrefs) => {
    setSaving(true);
    try {
      const res = await fetch("/api/user/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voice: next }),
      });
      if (!res.ok) {
        onNotify?.("Não foi possível salvar preferências de voz", "error");
        return;
      }
      setPrefs(next);
    } finally {
      setSaving(false);
    }
    }, [onNotify]);

  const runDownload = useCallback(
    async (packId: VoicePackId, opts?: { silentResume?: boolean }) => {
      if (downloadingRef.current.has(packId)) return;
      downloadingRef.current.add(packId);
      setPackStatuses((s) => ({ ...s, [packId]: "downloading" }));
      setProgress((p) => ({ ...p, [packId]: opts?.silentResume ? p[packId] ?? 0 : 0 }));
      try {
        await downloadPack(packId, (pct, status, d) => {
          setProgress((p) => ({ ...p, [packId]: pct }));
          setPackStatuses((s) => ({ ...s, [packId]: status }));
          if (d) setDetail((x) => ({ ...x, [packId]: d }));
        });
        setPackStatuses((s) => ({ ...s, [packId]: "ready" }));
        // Pack baixado é para falar: liga a voz do Plutão em vez de
        // deixar desligado falando pela voz do aparelho sem avisar.
        setPrefs((current) => {
          if (current.packId === packId && !current.enabled) {
            void persist({ ...current, enabled: true });
          }
          return current;
        });
        if (packId === "supertonic-pt-br") {
          onNotify?.("Pack pronto — voz Supertonic disponível", "success");
          playSuccessToneIfEnabled();
        } else {
          onNotify?.(`Pack ${packId} pronto neste dispositivo`, "success");
        }
      } catch (e) {
        setPackStatuses((s) => ({ ...s, [packId]: "error" }));
        const short = formatDownloadError(e);
        console.error("[voice] download pack failed", {
          packId,
          error: e,
          message: e instanceof Error ? e.message : String(e),
          name: e instanceof Error ? e.name : typeof e,
          stack: e instanceof Error ? e.stack : undefined,
        });
        onNotify?.(`Falha no download: ${short}`, "error");
      } finally {
        downloadingRef.current.delete(packId);
      }
    },
    [onNotify, persist]
  );

  useEffect(() => {
    let cancelled = false;

    async function tryResume() {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (isPackMarkedReady("supertonic-pt-br")) return;
      if (downloadingRef.current.has("supertonic-pt-br")) return;

      try {
        const { hasPartialDownload } = await import("@/lib/voice/supertonic/download");
        const has = await hasPartialDownload();
        if (!has || cancelled) return;
        if (!resumeAttemptedRef.current) {
          resumeAttemptedRef.current = true;
          onNotify?.("Retomando download Supertonic de onde parou…", "info");
        }
        await runDownload("supertonic-pt-br", { silentResume: true });
      } catch (e) {
        console.warn("[voice] resume check failed", e);
      }
    }

    void tryResume();

    function onVis() {
      if (document.visibilityState === "visible") {
        void tryResume();
      }
    }
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [onNotify, runDownload]);


  function handleRemove(packId: string) {
    clearPackReady(packId);
    setPackStatuses((s) => ({ ...s, [packId]: "idle" }));
    setProgress((p) => ({ ...p, [packId]: 0 }));
    onNotify?.("Pack removido deste dispositivo (cache local)", "info");
  }

  async function handleSample() {
    setSampleBusy(true);
    setSampleClock(null);
    try {
      const pack = getPack(prefs.packId);
      const phrase =
        pack?.id === "piper-pt-br" || pack?.id === "supertonic-pt-br"
          ? SAMPLE_PHRASE_PT
          : SAMPLE_PHRASE;
      const result = await speakText(phrase, prefs, {
        onProgress: (pct, status, d) => {
          const id = prefs.packId;
          setProgress((p) => ({ ...p, [id]: pct }));
          setPackStatuses((s) => ({ ...s, [id]: status }));
          if (d) setDetail((x) => ({ ...x, [id]: d }));
        },
        onPlaybackTick: (elapsedMs, totalMs) => {
          if (totalMs == null) {
            setSampleClock("Reproduzindo…");
            return;
          }
          setSampleClock(
            `${formatPlaybackClock(elapsedMs)} / ${formatPlaybackClock(totalMs)}`
          );
        },
      });
      if (result.engine === "native" && prefs.enabled) {
        onNotify?.("Usando voz nativa do sistema enquanto o pack não está pronto", "info");
      }
    } finally {
      setSampleBusy(false);
      setSampleClock(null);
    }
  }

  function selectPack(packId: VoicePackId) {
    const pack = getPack(packId);
    if (!pack) return;
    const voiceId = pack.voices[0]?.id ?? DEFAULT_VOICE_ID;
    const ready = isPackMarkedReady(packId);
    void persist({ ...prefs, packId, voiceId, enabled: prefs.enabled || ready });
  }

  const activePack = getPack(prefs.packId) ?? VOICE_PACKS[0];

  if (loading) {
    return (
      <div className="text-sm text-[var(--text-muted)] font-mono py-6">Carregando voz…</div>
    );
  }

  return (
    <div className="space-y-8 max-w-xl">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold text-[var(--text-primary)] tracking-tight">Voz</h2>
        <p className="text-xs text-[var(--text-muted)] leading-relaxed">
          Síntese on-device. O texto não sai do navegador. Kokoro (EN); Supertonic 3 (pt-BR, 10 vozes);
          Piper (pt-BR leve, 1 voz). Packs grandes usam download em partes com retomada.
        </p>
      </div>

      {(() => {
        const path = effectiveVoicePath({
          enabled: prefs.enabled,
          packReady: (packStatuses[prefs.packId] ?? "idle") === "ready",
          packName: activePack.name,
        });
        return (
          <div
            className={`rounded-xl border px-4 py-3 ${
              path.packReadyButOff
                ? "border-[var(--warning)]/60 bg-[var(--warning)]/10"
                : "border-[var(--border)] bg-[var(--surface)]"
            }`}
          >
            <label className="flex min-h-11 items-center justify-between gap-4">
              <div>
                <div className="text-sm text-[var(--text-primary)]">
                  Usar voz do Plutão (neste aparelho)
                </div>
                <div className="text-xs text-[var(--text-muted)] mt-0.5">{path.explanation}</div>
              </div>
              <input
                type="checkbox"
                checked={prefs.enabled}
                disabled={saving}
                onChange={(e) => void persist({ ...prefs, enabled: e.target.checked })}
                className="h-5 w-5 shrink-0 accent-[var(--selo)]"
              />
            </label>
            {path.packReadyButOff ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => void persist({ ...prefs, enabled: true })}
                className="mt-2 min-h-11 rounded-lg bg-[var(--selo)] px-4 text-xs font-semibold text-[var(--base)] disabled:opacity-40"
              >
                Usar a voz do Plutão agora
              </button>
            ) : null}
          </div>
        );
      })()}

      <div className="space-y-3">
        <div className="text-xs uppercase tracking-wider text-[var(--text-muted)]">Packs</div>
        {VOICE_PACKS.map((pack) => {
          const st = packStatuses[pack.id] ?? "idle";
          const pct = progress[pack.id] ?? 0;
          const statusLabel =
            st === "ready"
              ? "Pronto"
              : st === "downloading"
                ? `Baixando… ${pct}%`
                : st === "error"
                  ? "Erro"
                  : "Não baixado";
          const selected = prefs.packId === pack.id;

          return (
            <section
              key={pack.id}
              className={`rounded-xl border p-4 space-y-3 ${
                selected
                  ? "border-[var(--selo)]/60 bg-[var(--surface)]"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <button
                  type="button"
                  className="text-left flex-1"
                  onClick={() => selectPack(pack.id)}
                >
                  <div className="text-sm font-medium text-[var(--text-primary)]">
                    {pack.name}
                    {selected ? (
                      <span className="ml-2 text-xs text-[var(--selo)] font-mono">ativo</span>
                    ) : null}
                  </div>
                  <div className="text-xs text-[var(--text-muted)] mt-1">{pack.description}</div>
                  <div className="text-xs font-mono text-[var(--text-muted)] mt-2">
                    ~{pack.approxSizeMb} MB · {pack.languages.join(", ")} · {statusLabel}
                  </div>
                  {detail[pack.id] && (st === "downloading" || st === "error") ? (
                    <div className="text-xs text-[var(--text-secondary)] mt-1">{detail[pack.id]}</div>
                  ) : null}
                </button>
              </div>
              {st === "downloading" ? (
                <div className="h-1.5 rounded-full bg-[var(--base)] overflow-hidden">
                  <div
                    className="h-full bg-[var(--selo)] transition-all duration-200"
                    style={{ width: `${Math.max(4, pct)}%` }}
                  />
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={st === "downloading" || st === "ready"}
                  onClick={() => void runDownload(pack.id)}
                  className="rounded-lg bg-[var(--selo)] text-[var(--base)] text-xs font-semibold px-3 py-2 disabled:opacity-40"
                >
                  {st === "ready" ? "Já baixado" : "Baixar pack"}
                </button>
                <button
                  type="button"
                  disabled={st !== "ready"}
                  onClick={() => handleRemove(pack.id)}
                  className="rounded-lg border border-[var(--border)] text-xs px-3 py-2 text-[var(--text-secondary)] disabled:opacity-40"
                >
                  Remover
                </button>
                {!selected ? (
                  <button
                    type="button"
                    onClick={() => selectPack(pack.id)}
                    className="rounded-lg border border-[var(--border)] text-xs px-3 py-2 text-[var(--text-secondary)]"
                  >
                    Usar este pack
                  </button>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs uppercase tracking-wider text-[var(--text-muted)]">Voz</span>
          <div className="flex gap-1" role="group" aria-label="Filtrar vozes por gênero">
            {(
              [
                ["todas", "Todas"],
                ["Female", "Feminino"],
                ["Male", "Masculino"],
              ] as Array<[VoiceGenderFilter, string]>
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={genderFilter === value}
                onClick={() => setGenderFilter(value)}
                className={`min-h-11 rounded-full border px-3 text-xs font-medium ${
                  genderFilter === value
                    ? "border-[var(--selo)] bg-[var(--selo)]/15 text-[var(--text-primary)]"
                    : "border-[var(--border)] text-[var(--text-secondary)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div
          role="radiogroup"
          aria-label="Escolher voz"
          className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]"
        >
          {filterVoices(activePack.voices, genderFilter).map((v) => {
            const selected = prefs.voiceId === v.id;
            const badge = voiceBadge(v);
            return (
              <button
                key={v.id}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={saving}
                onClick={() => void persist({ ...prefs, voiceId: v.id })}
                className={`flex min-h-11 w-full items-center gap-3 border-b border-[var(--border)] px-4 py-2.5 text-left last:border-b-0 ${
                  selected ? "bg-[var(--selo)]/10" : ""
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-[var(--text-primary)]">
                      {friendlyVoiceName(v)}
                    </span>
                    {badge ? (
                      <span className="shrink-0 rounded-full border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                        {badge}
                      </span>
                    ) : null}
                  </span>
                  <span className="block truncate text-xs text-[var(--text-muted)]">
                    {voiceSubtitle(v)}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                    selected
                      ? "border-[var(--selo)] bg-[var(--selo)] text-[var(--base)]"
                      : "border-[var(--border)] text-transparent"
                  }`}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 12.5 9.5 18 20 6.5" />
                  </svg>
                </span>
              </button>
            );
          })}
          {filterVoices(activePack.voices, genderFilter).length === 0 ? (
            <p className="px-4 py-3 text-xs text-[var(--text-muted)]">
              Nenhuma voz neste filtro para o pack ativo.
            </p>
          ) : null}
        </div>
        {(() => {
          const [savedLine, pathLine] = voiceVerificationLines({
            pack: activePack,
            voice: activePack.voices.find((v) => v.id === prefs.voiceId),
            enabled: prefs.enabled,
            packReady: (packStatuses[prefs.packId] ?? "idle") === "ready",
          });
          return (
            <div className="space-y-0.5 text-xs leading-relaxed text-[var(--text-muted)]">
              <p>{savedLine}</p>
              <p>{pathLine}</p>
            </div>
          );
        })()}
      </div>

      <label className="block space-y-2">
        <div className="flex justify-between text-xs uppercase tracking-wider text-[var(--text-muted)]">
          <span>Velocidade</span>
          <span className="font-mono normal-case">{prefs.speed.toFixed(1)}x</span>
        </div>
        <input
          type="range"
          min={0.5}
          max={2}
          step={0.1}
          value={prefs.speed}
          onChange={(e) => setPrefs((p) => ({ ...p, speed: Number(e.target.value) }))}
          onMouseUp={() => void persist(prefs)}
          onTouchEnd={() => void persist(prefs)}
          className="w-full accent-[var(--selo)]"
        />
      </label>

      <label className="block space-y-2">
        <div className="flex justify-between text-xs uppercase tracking-wider text-[var(--text-muted)]">
          <span>Volume</span>
          <span className="font-mono normal-case">{Math.round(prefs.volume * 100)}%</span>
        </div>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={prefs.volume}
          onChange={(e) => setPrefs((p) => ({ ...p, volume: Number(e.target.value) }))}
          onMouseUp={() => void persist(prefs)}
          onTouchEnd={() => void persist(prefs)}
          className="w-full accent-[var(--selo)]"
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={sampleBusy}
          onClick={() => void handleSample()}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] text-xs font-medium px-4 py-2.5 hover:bg-[var(--surface-hover)] disabled:opacity-50"
        >
          {sampleBusy ? (sampleClock ?? "Reproduzindo…") : "Ouvir amostra"}
        </button>
        <button
          type="button"
          onClick={() => {
            stopSpeaking();
            setSampleBusy(false);
            setSampleClock(null);
          }}
          className="rounded-xl border border-[var(--border)] text-xs px-4 py-2.5 text-[var(--text-muted)]"
        >
          Parar
        </button>
        {sampleBusy && sampleClock && sampleClock.includes("/") ? (
          <span className="text-xs font-mono text-[var(--text-muted)] tabular-nums">
            {sampleClock}
          </span>
        ) : null}
      </div>
    </div>
  );
}
