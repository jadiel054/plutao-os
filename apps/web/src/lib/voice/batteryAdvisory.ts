/**
 * Aviso de bateria para sessões contínuas de voz — client-only.
 *
 * Sessões de escuta contínua consomem bateria de forma perceptível. Antes de
 * iniciar (especialmente no APK, onde o serviço foreground mantém o microfone
 * ativo), a orbe consulta a Battery Status API quando disponível e sempre
 * entrega um aviso honesto — inclusive estático quando a API não existe.
 * A sessão NUNCA é bloqueada por bateria: o aviso é informativo.
 */

export type BatteryAdvisory = {
  /** API de bateria disponível e leitura obtida. */
  measured: boolean;
  level: number | null;
  charging: boolean | null;
  /** Mensagem em pt-BR para exibir; null quando não há nada a alertar. */
  message: string | null;
};

type BatteryManagerLike = {
  level: number;
  charging: boolean;
};

type BatteryNavigator = {
  getBattery?: () => Promise<BatteryManagerLike>;
};

export const LOW_BATTERY_THRESHOLD = 0.35;
export const CRITICAL_BATTERY_THRESHOLD = 0.15;

export function advisoryMessage(
  level: number,
  charging: boolean
): string | null {
  if (charging) return null;
  if (level <= CRITICAL_BATTERY_THRESHOLD) {
    return `Bateria em ${Math.round(level * 100)}%. A escuta contínua consome energia rapidamente — considere conectar o carregador.`;
  }
  if (level <= LOW_BATTERY_THRESHOLD) {
    return `Bateria em ${Math.round(level * 100)}%. A sessão de voz contínua pode reduzir a duração da bateria.`;
  }
  return null;
}

export async function getBatteryAdvisory(): Promise<BatteryAdvisory> {
  try {
    if (typeof navigator === "undefined") {
      return staticAdvisory();
    }
    const batteryNav = navigator as unknown as BatteryNavigator;
    if (typeof batteryNav.getBattery !== "function") {
      return staticAdvisory();
    }
    const battery = await batteryNav.getBattery();
    const level = Number.isFinite(battery.level) ? battery.level : null;
    const charging = typeof battery.charging === "boolean" ? battery.charging : null;
    const message =
      level !== null && charging !== null ? advisoryMessage(level, charging) : null;
    return { measured: level !== null, level, charging, message };
  } catch {
    return staticAdvisory();
  }
}

/** Aviso estático (sem leitura): APK e navegadores sem Battery Status API. */
function staticAdvisory(): BatteryAdvisory {
  return {
    measured: false,
    level: null,
    charging: null,
    message:
      "A escuta contínua consome bateria. Em segundo plano, o Android mostra a notificação de sessão ativa; desligue a sessão quando não precisar.",
  };
}
