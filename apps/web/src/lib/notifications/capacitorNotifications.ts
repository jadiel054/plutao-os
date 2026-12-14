import { LocalNotifications, Channel } from "@capacitor/local-notifications";
import { Capacitor } from "@capacitor/core";

export type NotificationCategory = "missions" | "tasks" | "alerts";

export interface ChannelConfig {
  id: string;
  name: string;
  description: string;
  sound: string; // Ex: "plutao_chime" (refere-se a res/raw/plutao_chime)
}

/**
 * Mapeamento dos IDs de canais padrão para o sistema Android.
 */
export const CATEGORY_CHANNELS: Record<NotificationCategory, { name: string; description: string; defaultSound: string }> = {
  missions: {
    name: "Missões",
    description: "Notificações de progresso e conclusão de missões",
    defaultSound: "plutao_chime",
  },
  tasks: {
    name: "Tarefas",
    description: "Lembretes e mudanças de status de tarefas",
    defaultSound: "task_nudge",
  },
  alerts: {
    name: "Alertas Críticos",
    description: "Alertas críticos, falhas e aprovações de segurança",
    defaultSound: "alert_critical",
  },
};

/**
 * Android Notification Channel Manager
 *
 * NOTA TÉCNICA IMPORTANTE DO ANDROID:
 * O SO Android bloqueia a alteração de som e importância em um Notification Channel que já foi criado.
 * Para atualizar o toque de uma categoria no Android, é OBRIGATÓRIO deletar o canal existente
 * com `LocalNotifications.deleteChannel()` e recriá-lo com as novas configurações e o novo arquivo de áudio.
 */
export async function setupCategoryChannel(
  category: NotificationCategory,
  soundName?: string
): Promise<string> {
  if (!Capacitor.isNativePlatform()) {
    return `web_${category}`;
  }

  const channelInfo = CATEGORY_CHANNELS[category];
  const sound = soundName || channelInfo.defaultSound;
  const channelId = `plutao_channel_${category}`;

  try {
    // Tenta deletar o canal antigo se existir para permitir atualização do som escolhido
    await LocalNotifications.deleteChannel({ id: channelId }).catch(() => {
      /* ignora se não existir */
    });

    const channel: Channel = {
      id: channelId,
      name: channelInfo.name,
      description: channelInfo.description,
      sound: sound, // Sem extensão para res/raw/ no Android
      importance: category === "alerts" ? 5 : 4,
      visibility: 1,
      vibration: true,
      lights: true,
      lightColor: "#6366F1",
    };

    await LocalNotifications.createChannel(channel);
    return channelId;
  } catch (error) {
    console.error(`[CapacitorNotifications] Erro ao configurar canal para ${category}:`, error);
    return channelId;
  }
}

/**
 * Garante que todos os canais de notificação por categoria estejam configurados no APK nativo.
 */
export async function syncNativeNotificationChannels(sounds: {
  missions?: string;
  tasks?: string;
  alerts?: string;
  soundGlobal?: string;
}): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;

  const missionSound = sounds.missions || sounds.soundGlobal || CATEGORY_CHANNELS.missions.defaultSound;
  const taskSound = sounds.tasks || sounds.soundGlobal || CATEGORY_CHANNELS.tasks.defaultSound;
  const alertSound = sounds.alerts || sounds.soundGlobal || CATEGORY_CHANNELS.alerts.defaultSound;

  await Promise.all([
    setupCategoryChannel("missions", missionSound),
    setupCategoryChannel("tasks", taskSound),
    setupCategoryChannel("alerts", alertSound),
  ]);
}

export type NotificationPermissionStatus =
  | "granted"
  | "denied"
  | "prompt"
  | "unsupported";

function webNotification(): typeof Notification | null {
  if (typeof window === "undefined") return null;
  // Notification API exige contexto seguro (https/localhost); em WebView
  // sem suporte ela simplesmente não existe — estado honesto, não "granted".
  if (window.isSecureContext === false) return null;
  return "Notification" in window ? window.Notification : null;
}

function mapWebPermission(
  permission: NotificationPermission
): NotificationPermissionStatus {
  if (permission === "granted") return "granted";
  if (permission === "denied") return "denied";
  return "prompt";
}

/**
 * Lê o estado da permissão de notificações SEM pedir nada.
 * Web: só lê `Notification.permission`. Nativo: só `checkPermissions`.
 */
export async function readNotificationPermissionStatus(): Promise<NotificationPermissionStatus> {
  if (!Capacitor.isNativePlatform()) {
    const notification = webNotification();
    if (!notification) return "unsupported";
    return mapWebPermission(notification.permission);
  }
  try {
    const status = await LocalNotifications.checkPermissions();
    if (status.display === "granted") return "granted";
    if (status.display === "denied") return "denied";
    return "prompt";
  } catch (e) {
    console.error("[CapacitorNotifications] Erro ao checar permissão:", e);
    return "unsupported";
  }
}

/**
 * Pede a permissão de notificações de verdade (diálogo do navegador/SO).
 *
 * Web: `Notification.requestPermission()` só mostra diálogo quando o estado
 * é "default" (prompt). Se já está "denied", nenhum site consegue reabrir o
 * diálogo — retorna "denied" sem fingir pedido, e a UI explica o caminho
 * manual nas configurações. Sem Notification API: "unsupported".
 */
export async function requestNotificationPermissionWithStatus(): Promise<NotificationPermissionStatus> {
  if (!Capacitor.isNativePlatform()) {
    const notification = webNotification();
    if (!notification) return "unsupported";
    const current = mapWebPermission(notification.permission);
    if (current !== "prompt") return current;
    try {
      return mapWebPermission(await notification.requestPermission());
    } catch (e) {
      console.error("[CapacitorNotifications] Erro ao pedir permissão web:", e);
      return mapWebPermission(notification.permission);
    }
  }

  try {
    const status = await LocalNotifications.checkPermissions();
    if (status.display === "granted") return "granted";
    if (status.display === "denied") return "denied";

    // Solicita apenas se estiver em estado 'prompt' ou 'prompt-with-rationale'
    const request = await LocalNotifications.requestPermissions();
    return request.display === "granted" ? "granted" : "denied";
  } catch (e) {
    console.error("[CapacitorNotifications] Erro ao checar/solicitar permissão:", e);
    return "unsupported";
  }
}

/**
 * Orientação honesta quando o diálogo não pode mais ser aberto pelo site
 * ("denied") ou a API não existe ("unsupported"). Null quando não precisa.
 */
export function notificationPermissionHelp(
  status: NotificationPermissionStatus,
  native: boolean
): string | null {
  if (status === "unsupported") {
    return native
      ? "Este aparelho não expõe permissão de notificações para o app."
      : "Este navegador não oferece notificações para sites (comum em WebView dentro de outro app). Abra o Plutão no Chrome ou no app para receber avisos.";
  }
  if (status !== "denied") return null;
  if (native) {
    return "O Android não reabre esse diálogo pelo app. Libere em Configurações do aparelho > Aplicativos > Plutão > Notificações, depois toque em “Verificar de novo”.";
  }
  return "O navegador não reabre esse diálogo pelo site, e a opção pode nem aparecer nas permissões da página. No Chrome Android: menu ⋮ > Configurações > Configurações do site > Notificações — ative e tire plutao-os.vercel.app da lista de bloqueados. Depois toque em “Verificar de novo”.";
}

/**
 * Compatibilidade: pede a permissão (diálogo quando possível).
 * Para apenas ler o estado, use readNotificationPermissionStatus.
 */
export async function ensureNotificationPermissionWithStatus(): Promise<NotificationPermissionStatus> {
  return requestNotificationPermissionWithStatus();
}

/**
 * Solicita permissões de notificação no Android/iOS se necessário.
 */
export async function requestNativeNotificationPermissions(): Promise<boolean> {
  const status = await ensureNotificationPermissionWithStatus();
  return status === "granted";
}

/**
 * Agenda/dispara uma notificação nativa para a categoria especificada.
 */
export async function scheduleNativeNotification(options: {
  id?: number;
  category: NotificationCategory;
  title: string;
  body: string;
  extra?: Record<string, unknown>;
}): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;

  const channelId = `plutao_channel_${options.category}`;
  const notificationId = options.id ?? Math.floor(Math.random() * 100000);

  try {
    await LocalNotifications.schedule({
      notifications: [
        {
          id: notificationId,
          title: options.title,
          body: options.body,
          channelId: channelId,
          extra: options.extra ?? {},
          smallIcon: "ic_launcher",
          iconColor: "#6366F1",
        },
      ],
    });
  } catch (error) {
    console.error(`[CapacitorNotifications] Erro ao agendar notificação em ${options.category}:`, error);
  }
}

/**
 * Dispara uma notificação para a categoria dada com canal e som garantidos no Android.
 */
export async function triggerCategoryNotification(options: {
  category: NotificationCategory;
  title: string;
  body: string;
  soundId?: string;
  extra?: Record<string, unknown>;
}): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;

  if (options.soundId) {
    await setupCategoryChannel(options.category, options.soundId);
  }

  await scheduleNativeNotification({
    category: options.category,
    title: options.title,
    body: options.body,
    extra: options.extra,
  });
}
