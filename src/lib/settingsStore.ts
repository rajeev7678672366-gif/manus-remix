import { UserSettings, VoiceCommandHistoryEntry } from '@/types/settings';
import { setPerformanceProfileConfiguration, getActivePerformanceProfile } from '@/lib/performanceEngine';
import { applyViewDensityToDocument, DEFAULT_VIEW_DENSITY, normalizeViewDensity } from '@/lib/viewDensity';
import {
  DEFAULT_VIDEO_SEARCH_SILENCE_TIMEOUT,
  normalizeVideoSearchSilenceTimeout,
} from '@/lib/voiceVideoSearch';

const SETTINGS_KEY = 'manus_user_settings';
export const MAX_VOICE_COMMAND_HISTORY = 5;

const VALID_VOICE_COMMAND_SOURCES = new Set<NonNullable<VoiceCommandHistoryEntry['source']>>([
  'voice_input',
  'voice_call',
  'approval',
  'prompt',
]);

export function normalizeVoiceCommandHistory(raw: unknown): VoiceCommandHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const normalized: VoiceCommandHistoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const transcript = typeof record.transcript === 'string' ? record.transcript.trim().slice(0, 240) : '';
    const action = typeof record.action === 'string' ? record.action.trim().slice(0, 64) : '';
    const targetName = typeof record.targetName === 'string' ? record.targetName.trim().slice(0, 128) : '';
    if (!transcript || !action || !targetName) continue;

    const id =
      typeof record.id === 'string' && record.id.trim()
        ? record.id.trim().slice(0, 80)
        : `vcmd_${normalized.length}_${Date.now()}`;
    const executedAt =
      typeof record.executedAt === 'string' && !Number.isNaN(Date.parse(record.executedAt))
        ? record.executedAt
        : new Date().toISOString();
    const url =
      typeof record.url === 'string' && record.url.trim()
        ? record.url.trim().slice(0, 512)
        : undefined;
    const source =
      typeof record.source === 'string' &&
      VALID_VOICE_COMMAND_SOURCES.has(record.source as NonNullable<VoiceCommandHistoryEntry['source']>)
        ? (record.source as VoiceCommandHistoryEntry['source'])
        : undefined;

    normalized.push({
      id,
      transcript,
      action,
      targetName,
      ...(url ? { url } : {}),
      executedAt,
      ...(source ? { source } : {}),
    });

    if (normalized.length >= MAX_VOICE_COMMAND_HISTORY) break;
  }
  return normalized;
}

export const DEFAULT_SETTINGS: UserSettings = {
  // General
  theme: 'light',
  viewDensity: DEFAULT_VIEW_DENSITY,
  defaultMode: 'chat',
  language: 'en',
  soundEffects: true,
  reducedMotion: false,
  autoScrollToResults: true,

  // Robot appearance and animation
  robotState: 'idle',
  robotShape: 'rectangle',
  robotTheme: 0,
  robotSpeed: 1,
  robotSeed: 0.3,
  robotPaused: false,
  robotInteractive: true,
  robotAntenna: true,
  robotFloorShadow: true,
  robotCloudSync: false,

  // AI & Intelligence
  defaultModel: 'manus-1.6-lite',
  temperature: 0.7,
  enableWebSearch: true,
  enableCodeSandbox: true,
  deepResearchMode: false,
  streamingSpeed: 'fast',
  openRouterApiKey: '',
  workModeApiKey: '',

  // Personalization
  userName: '',
  userRole: 'Developer / Builder',
  aboutUser: '',
  customInstructions: 'Be direct, helpful, and provide high-quality responses with code examples when relevant.',
  responseTone: 'balanced',

  // Voice & Audio
  voicePersona: 'marcus',
  voiceInputLanguage: 'en-US',
  speechSpeed: 1.0,
  voicePitch: 1.0,
  enableAudioFilter: true,
  autoPlayAudio: false,
  enableHandsFreeVoice: false,
  autoSubmitVoiceAfterSilence: true,
  autoSubmitSilenceDelay: 7,
  videoSearchSilenceTimeout: DEFAULT_VIDEO_SEARCH_SILENCE_TIMEOUT,
  voiceCommandHistory: [],

  // Security, Authorization & Permissions
  toolApprovalPolicy: 'ask_sensitive',
  enableAgentToolLoop: false,
  enableBackgroundNotifications: true,
  enablePhoneCommands: true,

  // Performance & Rendering (Target Device Profile: 2GB RAM Android)
  ultraLiteMode: true,
  performanceProfile: 'auto',
  experimentalFrameRateBoost: false,
  frameRateTarget: 60,

  lastUpdated: new Date().toISOString(),
};

let cachedSettings: UserSettings | null = null;

export function getSettings(): UserSettings {
  if (cachedSettings) return cachedSettings;
  if (typeof localStorage === 'undefined') {
    return { ...DEFAULT_SETTINGS };
  }
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      cachedSettings = { ...DEFAULT_SETTINGS };
      return cachedSettings;
    }
    const parsed = JSON.parse(raw);
    cachedSettings = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      videoSearchSilenceTimeout: normalizeVideoSearchSilenceTimeout(parsed?.videoSearchSilenceTimeout),
      voiceCommandHistory: normalizeVoiceCommandHistory(parsed?.voiceCommandHistory),
    };
    return cachedSettings;
  } catch (err) {
    cachedSettings = { ...DEFAULT_SETTINGS };
    return cachedSettings;
  }
}

export function saveSettings(updates: Partial<UserSettings>): UserSettings {
  try {
    const current = getSettings();
    const updated: UserSettings = {
      ...current,
      ...updates,
      videoSearchSilenceTimeout: normalizeVideoSearchSilenceTimeout(
        updates.videoSearchSilenceTimeout ?? current.videoSearchSilenceTimeout
      ),
      voiceCommandHistory: normalizeVoiceCommandHistory(
        updates.voiceCommandHistory !== undefined
          ? updates.voiceCommandHistory
          : current.voiceCommandHistory
      ),
      lastUpdated: new Date().toISOString(),
    };
    cachedSettings = updated;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(updated));

    // Sync Ultra-Lite Performance Engine configuration if updated
    if (typeof updates.ultraLiteMode === 'boolean' || updates.performanceProfile) {
      setPerformanceProfileConfiguration({
        ultraLiteMode: updated.ultraLiteMode,
        performanceProfile: updated.performanceProfile,
      });
    }

    // Also sync selected model if updated
    if (updates.defaultModel) {
      localStorage.setItem('selected_manus_model', updates.defaultModel);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('manus_model_changed', { detail: { modelId: updates.defaultModel } }));
      }
    }

    // Also sync default mode if updated
    if (updates.defaultMode) {
      localStorage.setItem('manus_chat_work_mode', updates.defaultMode);
      // Notify mode subscribers so the header / agent hook follow the new default
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('manus_mode_changed', { detail: updates.defaultMode }));
      }
    }

    // Also sync theme key if updated
    if (updates.theme) {
      localStorage.setItem('theme', updated.theme);
    }

    // Apply view density CSS variables immediately when updated
    if (updates.viewDensity !== undefined) {
      updated.viewDensity = normalizeViewDensity(updates.viewDensity);
      cachedSettings = updated;
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(updated));
      applyViewDensityToDocument(updated.viewDensity);
    }

    // Dispatch global event for components to react in real-time
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('manus_settings_updated', { detail: updated }));
    }
    return updated;
  } catch (err) {
    console.error('Failed to save settings:', err);
    return getSettings();
  }
}

export function resetSettings(): UserSettings {
  try {
    localStorage.removeItem(SETTINGS_KEY);
    const defaults = { ...DEFAULT_SETTINGS };
    cachedSettings = defaults;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(defaults));
    localStorage.setItem('theme', defaults.theme);
    setPerformanceProfileConfiguration({
      ultraLiteMode: defaults.ultraLiteMode,
      performanceProfile: defaults.performanceProfile,
    });
    applyViewDensityToDocument(defaults.viewDensity);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('manus_settings_updated', { detail: defaults }));
    }
    return defaults;
  } catch (err) {
    cachedSettings = { ...DEFAULT_SETTINGS };
    return cachedSettings;
  }
}

export function getVoiceCommandHistory(): VoiceCommandHistoryEntry[] {
  return [...normalizeVoiceCommandHistory(getSettings().voiceCommandHistory)];
}

export function recordVoiceCommandHistory(entry: {
  transcript: string;
  action: string;
  targetName: string;
  url?: string;
  executedAt?: string;
  source?: VoiceCommandHistoryEntry['source'];
}): VoiceCommandHistoryEntry[] {
  const transcript = String(entry.transcript || '').trim().slice(0, 240);
  const action = String(entry.action || '').trim().slice(0, 64);
  const targetName = String(entry.targetName || '').trim().slice(0, 128);
  if (!transcript || !action || !targetName) {
    return getVoiceCommandHistory();
  }

  const nextEntry: VoiceCommandHistoryEntry = {
    id: `vcmd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    transcript,
    action,
    targetName,
    ...(entry.url ? { url: String(entry.url).trim().slice(0, 512) } : {}),
    executedAt:
      entry.executedAt && !Number.isNaN(Date.parse(entry.executedAt))
        ? entry.executedAt
        : new Date().toISOString(),
    ...(entry.source && VALID_VOICE_COMMAND_SOURCES.has(entry.source) ? { source: entry.source } : {}),
  };

  const existing = getVoiceCommandHistory();
  const nextHistory = [nextEntry, ...existing].slice(0, MAX_VOICE_COMMAND_HISTORY);
  const saved = saveSettings({ voiceCommandHistory: nextHistory });
  const persisted = normalizeVoiceCommandHistory(saved.voiceCommandHistory);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('manus_voice_command_logged', {
        detail: { entry: nextEntry, history: persisted },
      })
    );
  }
  return persisted;
}

export function clearVoiceCommandHistory(): VoiceCommandHistoryEntry[] {
  saveSettings({ voiceCommandHistory: [] });
  return [];
}

/**
 * Chat tool loop gate. Defaults to off so the single-shot streaming path runs
 * exactly as before unless the user turns the experiment on in Settings.
 */
export function isAgentToolLoopEnabled(): boolean {
  return getSettings().enableAgentToolLoop === true;
}

export const settingsStore = {
  get: getSettings,
  save: saveSettings,
  reset: resetSettings,
  getVoiceCommandHistory,
  recordVoiceCommandHistory,
  clearVoiceCommandHistory,
};

let sharedAudioContext: AudioContext | null = null;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedAudioContext && sharedAudioContext.state !== 'closed') {
    if (sharedAudioContext.state === 'suspended') {
      sharedAudioContext.resume().catch(() => {});
    }
    return sharedAudioContext;
  }
  const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioContextClass) return null;
  sharedAudioContext = new AudioContextClass();
  return sharedAudioContext;
}

/**
 * Play gentle synthesized chime using a single shared Web Audio API context
 * (prevents AudioContext native thread/heap leaks on 2GB RAM Android WebViews)
 */
export function playNotificationSound(type: 'success' | 'send' | 'pop' | 'error' = 'pop') {
  try {
    const settings = getSettings();
    if (!settings.soundEffects) return;
    // Skip nonessential decorative sound synthesis in ultra-lite mode when document is hidden
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (getActivePerformanceProfile() === 'ultra-lite' && type === 'pop') return;

    const ctx = getSharedAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // ignore
      }
    };

    if (type === 'error') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(300, now);
      osc.frequency.exponentialRampToValueAtTime(150, now + 0.15);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      osc.start(now);
      osc.stop(now + 0.15);
      return;
    }

    if (type === 'send') {
      // Crisp subtle upward click
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
      osc.start(now);
      osc.stop(now + 0.08);
    } else if (type === 'success') {
      // Pleasant two-tone chime
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(587.33, now); // D5
      osc.frequency.setValueAtTime(880, now + 0.09); // A5
      gain.gain.setValueAtTime(0.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
      osc.start(now);
      osc.stop(now + 0.35);
    } else {
      // Soft pop
      osc.type = 'sine';
      osc.frequency.setValueAtTime(600, now);
      osc.frequency.exponentialRampToValueAtTime(300, now + 0.05);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      osc.start(now);
      osc.stop(now + 0.05);
    }
  } catch (err) {
    // Ignore audio permission/context errors silently
  }
}

/**
 * Export all workspace data (tasks, projects, library items, settings)
 */
export function exportWorkspaceBackup(): string {
  const data = {
    exportDate: new Date().toISOString(),
    version: 'manus-2.4.0',
    settings: getSettings(),
    tasks: localStorage.getItem('manus_agent_tasks') 
      ? JSON.parse(localStorage.getItem('manus_agent_tasks') || '[]') 
      : [],
    projects: localStorage.getItem('manus_agent_projects') 
      ? JSON.parse(localStorage.getItem('manus_agent_projects') || '[]') 
      : [],
    library: localStorage.getItem('manus_shared_library') 
      ? JSON.parse(localStorage.getItem('manus_shared_library') || '[]') 
      : [],
  };
  return JSON.stringify(data, null, 2);
}

/**
 * Import and restore workspace data
 */
export function importWorkspaceBackup(rawJson: string): boolean {
  try {
    const data = JSON.parse(rawJson);
    if (data.settings) {
      const normalizedImported: UserSettings = {
        ...DEFAULT_SETTINGS,
        ...data.settings,
        videoSearchSilenceTimeout: normalizeVideoSearchSilenceTimeout(data.settings?.videoSearchSilenceTimeout),
        voiceCommandHistory: normalizeVoiceCommandHistory(data.settings?.voiceCommandHistory),
      };
      cachedSettings = normalizedImported;
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalizedImported));
      window.dispatchEvent(new CustomEvent('manus_settings_updated', { detail: normalizedImported }));
    }
    if (Array.isArray(data.tasks)) {
      localStorage.setItem('manus_agent_tasks', JSON.stringify(data.tasks));
      window.dispatchEvent(new CustomEvent('manus_tasks_updated'));
    }
    if (Array.isArray(data.projects)) {
      localStorage.setItem('manus_agent_projects', JSON.stringify(data.projects));
      window.dispatchEvent(new CustomEvent('manus_projects_updated'));
    }
    if (Array.isArray(data.library)) {
      localStorage.setItem('manus_shared_library', JSON.stringify(data.library));
    }
    return true;
  } catch (err) {
    console.error('Failed to import backup:', err);
    return false;
  }
}

/**
 * Clear all chat & task history
 */
export function clearAllWorkspaceHistory(): void {
  try {
    localStorage.removeItem('manus_agent_tasks');
    window.dispatchEvent(new CustomEvent('manus_tasks_updated'));
  } catch (err) {
    console.error('Failed to clear history:', err);
  }
}
