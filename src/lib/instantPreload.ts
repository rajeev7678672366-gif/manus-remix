/**
 * Instant Module Preloader & Promise Cache for Deku AI
 *
 * Caches dynamic import promises so React.lazy panels, modals, drawers, and views
 * resolve in 0ms on click/tap after background warming or pointer-intent hover/touch.
 */

type ModuleLoader<T> = () => Promise<T>;

function createCachedLoader<T>(loader: ModuleLoader<T>): ModuleLoader<T> {
  let cached: Promise<T> | null = null;
  return () => {
    if (!cached) {
      cached = loader().catch((err) => {
        cached = null;
        throw err;
      });
    }
    return cached;
  };
}

export const loadChatView = createCachedLoader(() =>
  import('@/components/agent/ChatView').then((m) => ({ default: m.ChatView }))
);

export const loadWebsiteBuilderView = createCachedLoader(() =>
  import('@/components/agent/WebsiteBuilderView').then((m) => ({ default: m.WebsiteBuilderView }))
);

export const loadImageStudioPage = createCachedLoader(() =>
  import('@/components/image-studio/ImageStudioPage').then((m) => ({ default: m.ImageStudioPage }))
);

export const loadScheduledTasksPage = createCachedLoader(() =>
  import('@/pages/ScheduledTasksPage').then((m) => ({ default: m.ScheduledTasksPage }))
);

export const loadHistoryPanel = createCachedLoader(() =>
  import('@/components/history/HistoryPanel').then((m) => ({ default: m.HistoryPanel }))
);

export const loadSettingsModal = createCachedLoader(() =>
  import('@/components/settings/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);

export const loadConnectorsStorePanel = createCachedLoader(() =>
  import('@/components/connectors/ConnectorsStorePanel').then((m) => ({
    default: m.ConnectorsStorePanel,
  }))
);

export const loadTagAnalyticsModal = createCachedLoader(() =>
  import('@/components/analytics/TagAnalyticsModal').then((m) => ({
    default: m.TagAnalyticsModal,
  }))
);

export const loadAndroidVoiceSettings = createCachedLoader(() =>
  import('@/components/settings/AndroidVoiceSettings').then((m) => ({
    default: m.AndroidVoiceSettings,
  }))
);

export const loadAndroidConnectorsSettings = createCachedLoader(() =>
  import('@/components/settings/AndroidConnectorsSettings').then((m) => ({
    default: m.AndroidConnectorsSettings,
  }))
);

export const loadMyAIChat = createCachedLoader(() =>
  import('@/components/chat/MyAIChat').then((m) => ({ default: m.MyAIChat }))
);

export const loadGalaxyCollectionPage = createCachedLoader(() =>
  import('@/features/galaxy/GalaxyCollectionPage').then((m) => ({
    default: m.GalaxyCollectionPage,
  }))
);

export const loadProjectModal = createCachedLoader(() =>
  import('@/components/projects/ProjectModal').then((m) => ({ default: m.ProjectModal }))
);

export const loadProjectViewModal = createCachedLoader(() =>
  import('@/components/projects/ProjectViewModal').then((m) => ({ default: m.ProjectViewModal }))
);

export const loadConnectorConfigModal = createCachedLoader(() =>
  import('@/components/connectors/ConnectorConfigModal').then((m) => ({
    default: m.ConnectorConfigModal,
  }))
);

export const loadGoogleDrivePickerModal = createCachedLoader(() =>
  import('@/components/workspace/GoogleDrivePickerModal').then((m) => ({
    default: m.GoogleDrivePickerModal,
  }))
);

export function preloadChatView(): void {
  void loadChatView().catch(() => {});
}

export function preloadHistoryPanel(): void {
  void loadHistoryPanel().catch(() => {});
}

export function preloadImageStudioPage(): void {
  void loadImageStudioPage().catch(() => {});
}

export function preloadScheduledTasksPage(): void {
  void loadScheduledTasksPage().catch(() => {});
}

export function preloadSettingsModal(): void {
  void loadSettingsModal().catch(() => {});
}

export function preloadConnectorsPanel(): void {
  void loadConnectorsStorePanel().catch(() => {});
}

export function preloadTagAnalyticsModal(): void {
  void loadTagAnalyticsModal().catch(() => {});
}

export function preloadGalaxyCollectionPage(): void {
  void loadGalaxyCollectionPage().catch(() => {});
}

export function preloadProjectModals(): void {
  void loadProjectModal().catch(() => {});
  void loadProjectViewModal().catch(() => {});
}

let workspaceWarmupScheduled = false;

/**
 * True on devices where background preloading costs more than it saves: 2GB-class phones,
 * low core counts, Data Saver, and 2G/3G links. Warmup work competes with the first tap
 * on exactly these devices, so they only get the chat view, and only at genuine idle.
 */
function isWarmupConstrained(): boolean {
  if (typeof navigator === 'undefined') return true;
  const nav = navigator as any;
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection || {};
  if (conn.saveData) return true;
  const effectiveType = String(conn.effectiveType || '');
  if (effectiveType === 'slow-2g' || effectiveType === '2g' || effectiveType === '3g') return true;
  const deviceMemory = Number(nav.deviceMemory);
  if (Number.isFinite(deviceMemory) && deviceMemory > 0 && deviceMemory <= 2) return true;
  const cores = Number(nav.hardwareConcurrency);
  if (Number.isFinite(cores) && cores > 0 && cores <= 4) return true;
  return false;
}

/**
 * Warms high-frequency workspace chunks in the background right after first paint
 * so opening Chat, Connectors, Plugins, History, Settings, Analytics, or Projects
 * feels completely instantaneous on the very first click/tap.
 */
export function scheduleWorkspaceWarmup(): void {
  if (workspaceWarmupScheduled || typeof window === 'undefined') return;
  workspaceWarmupScheduled = true;

  const ric = (window as any).requestIdleCallback as
    | ((cb: () => void, opts?: { timeout: number }) => number)
    | undefined;

  if (isWarmupConstrained()) {
    // Constrained device: warm only the chat view, and only once the browser is genuinely
    // idle, so no preload competes with the landing page's first interaction.
    if (typeof ric === 'function') {
      ric(() => preloadChatView(), { timeout: 4000 });
    } else {
      window.setTimeout(() => preloadChatView(), 2500);
    }
    return;
  }

  const runWaveOne = () => {
    preloadChatView();
    preloadConnectorsPanel();
    preloadHistoryPanel();
    preloadSettingsModal();
  };

  const runWaveTwo = () => {
    preloadTagAnalyticsModal();
    preloadProjectModals();
  };

  if (typeof ric === 'function') {
    ric(
      () => {
        runWaveOne();
        ric(runWaveTwo, { timeout: 600 });
      },
      { timeout: 180 }
    );
  } else {
    window.setTimeout(() => {
      runWaveOne();
      window.setTimeout(runWaveTwo, 180);
    }, 60);
  }
}

export function dismissBootLoader(): void {
  if (typeof window === 'undefined') return;
  const dismiss = (window as any).__dekuDismissBootLoader;
  if (typeof dismiss === 'function') {
    dismiss();
  }
}
