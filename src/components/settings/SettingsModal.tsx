import React, { useState, useEffect } from 'react';
import {
  X, 
  Monitor, 
  Sun, 
  Moon, 
  Brain, 
  User, 
  Volume2, 
  Shield, 
  Info, 
  Download, 
  Upload, 
  Trash2, 
  RotateCcw, 
  Check, 
  Sparkles, 
  Zap, 
  Cpu, 
  Globe, 
  Terminal, 
  VolumeX, 
  Keyboard,
  Bot,
  Github,
  Cloud,
  Flame,
  Database as DatabaseIcon,
  Smartphone,
  Activity,
  Loader2
} from 'lucide-react';
// Removed import AndroidMainSettings
// import { DiagnosticPanel } from './DiagnosticPanel';
// Removed import AndroidGeneralSettings
import { useFirebase } from '@/context/FirebaseContext';
import { getAuthSubmitButtonState } from '@/lib/authUi';
import { GitHubRepositoryBrowser } from './GitHubRepositoryBrowser';
import { PersonalizationMemoriesSection } from './PersonalizationMemoriesSection';
import {
  MIN_VIDEO_SEARCH_SILENCE_TIMEOUT,
  MAX_VIDEO_SEARCH_SILENCE_TIMEOUT,
  VIDEO_SEARCH_SILENCE_PRESETS,
  normalizeVideoSearchSilenceTimeout,
} from '@/lib/voiceVideoSearch';
import { 
  UserSettings, 
  AppTheme, 
  ViewDensity,
  AppMode, 
  ResponseTone, 
  VoicePersona 
} from '@/types/settings';
import { normalizeViewDensity } from '@/lib/viewDensity';
import { 
  getSettings, 
  saveSettings, 
  resetSettings, 
  playNotificationSound, 
  exportWorkspaceBackup, 
  importWorkspaceBackup, 
  clearAllWorkspaceHistory 
} from '@/lib/settingsStore';
import { MODEL_CATALOG, useSelectedModel } from '@/lib/modelCatalog';
import {
  requestMicrophonePermission,
  requestCameraAccess,
  requestGeolocationPermission,
  requestNotificationPermission,
  requestClipboardPermission,
  requestPersistentStoragePermission,
  requestScreenSharePermission,
  requestAllDekuPermissions,
  getPermissionsStatus,
  PermissionState,
  PermissionsStatus,
} from '@/lib/permissionsManager';
import { MicrophonePermissionModal } from '@/components/voice/MicrophonePermissionModal';
import { useTheme } from '@/context/ThemeContext';
import { AnimatePresence, motion, useDragControls, useReducedMotion, type PanInfo } from 'framer-motion';
import {
  WORKSPACE_BACKDROP_VARIANTS,
  WORKSPACE_DIALOG_SPRING_VARIANTS,
  WORKSPACE_REDUCED_MOTION_VARIANTS,
  WORKSPACE_TAB_HEADER_SPRING,
} from '@/lib/panelMotion';
import { shouldDismissModalOnSwipe } from '@/lib/swipeToDismiss';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Slider } from '@/components/ui/slider';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { speakCleanHumanVoice, stopCleanSpeech } from '@/lib/speechSynthesis';
import {
  measurePerformanceSnapshot,
  runUltraLiteBenchmark,
  trimAllManagedCaches,
  getActivePerformanceProfile,
  PerformanceProfileSetting,
  PerformanceMeasurementSnapshot,
} from '@/lib/performanceEngine';

import { SUPPORTED_VOICE_LANGUAGES } from '@/lib/voiceTranslationEngine';

const VOICE_LANGUAGE_OPTIONS = SUPPORTED_VOICE_LANGUAGES;
import { WorkspaceConnectButton } from '../workspace/WorkspaceConnectButton';
import { ConnectedAppsDashboard, WorkspaceConnectionsDashboard } from '../workspace/WorkspaceConnectionsDashboard';
import { RobotHead } from 'robot-heads';

const ROBOT_THEMES = [
  { label: 'Pure Black', shell: '#000000', trim: '#777777', screen: '#FAFAFA' },
  { label: 'Graphite', shell: '#111111', trim: '#777777', screen: '#F2F2F2' },
  { label: 'Slate Gray', shell: '#333333', trim: '#AAAAAA', screen: '#FFFFFF' },
  { label: 'Silver Mono', shell: '#777777', trim: '#E0E0E0', screen: '#FFFFFF' },
];

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onBack?: () => void;
  initialTab?: SettingsTab;
  activeTaskInfo?: {
    taskId?: string | null;
    prompt?: string;
    taskStatus?: 'idle' | 'running' | 'completed' | 'error';
    messages?: any[];
    steps?: any[];
    result?: any;
  };
}

type SettingsTab = 'general' | 'robot' | 'ai' | 'diagnostics' | 'personalization' | 'voice' | 'data' | 'connectors' | 'about';

export function SettingsModal({ isOpen, onClose, onBack, initialTab, activeTaskInfo }: SettingsModalProps) {
  const { theme, setTheme } = useTheme();
  const dragControls = useDragControls();
  const prefersReducedMotion = useReducedMotion();
  const {
    user: fbUser,
    pendingAuthAction,
    signInWithGoogle,
    signInAsGuest,
    signOut: fbSignOut,
  } = useFirebase();
  const googleAuthButton = getAuthSubmitButtonState(pendingAuthAction, 'google', 'Sign in with Google');
  const guestAuthButton = getAuthSubmitButtonState(pendingAuthAction, 'guest', 'Guest Login');
  const signOutButton = getAuthSubmitButtonState(pendingAuthAction, 'sign-out', 'Sign Out', 'Signing out...');
  const [settings, setSettings] = useState<UserSettings>(getSettings());
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab || 'general');
  const [isExporting, setIsExporting] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showAndroidView, setShowAndroidView] = useState(false);
  const [micStatus, setMicStatus] = useState<PermissionState>('prompt');
  const [cameraStatus, setCameraStatus] = useState<PermissionState>('prompt');
  const [permissionsStatus, setPermissionsStatus] = useState<PermissionsStatus>({
    microphone: 'prompt',
    camera: 'prompt',
    geolocation: 'prompt',
    notifications: 'prompt',
    clipboard: 'prompt',
    persistentStorage: 'prompt',
    screenShare: 'prompt',
  });
  const [isRequestingAllPermissions, setIsRequestingAllPermissions] = useState(false);
  const [showMicHelpModal, setShowMicHelpModal] = useState(false);
  const { modelId: activeCatalogModelId, selectModel: selectCatalogModel } = useSelectedModel();
  const [accentCombo, setAccentCombo] = useState(() => {
    try { return localStorage.getItem('manus_accent_combo_mono') || 'mono'; } catch { return 'mono'; }
  });
  const accentCombos = [
    { id: 'mono', label: 'Pure Black', primary: '0 0% 0%', ring: '0 0% 0%', swatches: ['#000000', '#777777'] },
    { id: 'ocean', label: 'Rich Black', primary: '0 0% 6.7%', ring: '0 0% 6.7%', swatches: ['#111111', '#777777'] },
    { id: 'violet', label: 'Dark Gray', primary: '0 0% 20%', ring: '0 0% 20%', swatches: ['#333333', '#AAAAAA'] },
    { id: 'emerald', label: 'Graphite', primary: '0 0% 9%', ring: '0 0% 9%', swatches: ['#171717', '#777777'] },
    { id: 'sunset', label: 'Medium Gray', primary: '0 0% 46.7%', ring: '0 0% 46.7%', swatches: ['#777777', '#E0E0E0'] },
    { id: 'rose', label: 'High Contrast', primary: '0 0% 0%', ring: '0 0% 0%', swatches: ['#000000', '#FFFFFF'] },
  ];

  const applyAccentCombo = (id: string) => {
    const combo = accentCombos.find((item) => item.id === id) || accentCombos[0];
    setAccentCombo(combo.id);
    const root = document.documentElement;
    if (combo.id === 'mono') {
      root.style.removeProperty('--primary');
      root.style.removeProperty('--ring');
      root.style.removeProperty('--sidebar-primary');
    } else {
      root.style.setProperty('--primary', combo.primary);
      root.style.setProperty('--ring', combo.ring);
      root.style.setProperty('--sidebar-primary', combo.primary);
    }
    try { localStorage.setItem('manus_accent_combo_mono', combo.id); } catch {}
  };

  useEffect(() => {
    applyAccentCombo(accentCombo);
  // Apply once on mount and whenever the selected accent changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accentCombo]);


  const checkMediaPermissions = async () => {
    const status = await getPermissionsStatus();
    setPermissionsStatus(status);
    setMicStatus(status.microphone);
    setCameraStatus(status.camera);
  };

  useEffect(() => {
    if (isOpen) {
      setSettings(getSettings());
      setShowClearConfirm(false);
      checkMediaPermissions();
      if (initialTab) {
        setActiveTab(initialTab);
      }
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    const handleOpenSettingsEvent = (e: any) => {
      if (e.detail?.tab) {
        setActiveTab(e.detail.tab);
      }
    };
    window.addEventListener('manus_open_settings', handleOpenSettingsEvent);
    return () => window.removeEventListener('manus_open_settings', handleOpenSettingsEvent);
  }, []);

  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const updateSetting = <K extends keyof UserSettings>(key: K, value: UserSettings[K]) => {
    const updated = saveSettings({ [key]: value });
    setSettings(updated);

    if (key === 'theme') {
      setTheme(value as any);
    }

    if (key === 'soundEffects' && value === true) {
      playNotificationSound('pop');
    }
  };

  const handleThemeChange = (newTheme: AppTheme) => {
    setTheme(newTheme);
    const updated = saveSettings({ theme: newTheme });
    setSettings(updated);
    toast.success(`Theme set to ${newTheme.charAt(0).toUpperCase() + newTheme.slice(1)}`);
  };

  const handleViewDensityChange = (newDensity: ViewDensity) => {
    const normalized = normalizeViewDensity(newDensity);
    const updated = saveSettings({ viewDensity: normalized });
    setSettings(updated);
    toast.success(`View density set to ${normalized === 'compact' ? 'Compact' : 'Spacious'}`);
  };

  const handleExportData = () => {
    try {
      setIsExporting(true);
      const json = exportWorkspaceBackup();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `manus-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success('Workspace exported');
    } catch {
      toast.error('Failed to export backup');
    } finally {
      setIsExporting(false);
    }
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const content = event.target?.result as string;
        const success = importWorkspaceBackup(content);
        if (success) {
          setSettings(getSettings());
          toast.success('Workspace restored');
        } else {
          toast.error('Invalid backup file');
        }
      } catch {
        toast.error('Error reading backup file');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleClearHistory = () => {
    clearAllWorkspaceHistory();
    setShowClearConfirm(false);
    toast.success('History cleared');
  };

  const handleResetDefaults = () => {
    const def = resetSettings();
    setSettings(def);
    setTheme('light');
    toast.success('Restored defaults');
  };

  const handleSettingsSwipeEnd = (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (shouldDismissModalOnSwipe(info)) {
      onClose();
    }
  };

  const tabs: { id: SettingsTab; label: string; icon: React.ElementType }[] = [
    { id: 'general', label: 'General', icon: Sun },
    { id: 'robot', label: 'Robot', icon: Bot },
    { id: 'ai', label: 'AI & Models', icon: Brain },
    { id: 'personalization', label: 'Personalization', icon: User },
    { id: 'voice', label: 'Voice & Audio', icon: Volume2 },
    { id: 'data', label: 'Data & Privacy', icon: Shield },
    { id: 'about', label: 'About', icon: Info },
  ];

  // if (showAndroidView) {
  //   return <AndroidGeneralSettings onBack={() => setShowAndroidView(false)} isOpen={isOpen} />;
  // }

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="settings-modal-backdrop"
          variants={WORKSPACE_BACKDROP_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="flex fixed inset-0 z-50 items-center justify-center p-2 sm:p-4 bg-black/45 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div 
            data-testid="settings-modal-swipe-container"
            data-spring-transition="true"
            variants={prefersReducedMotion ? WORKSPACE_REDUCED_MOTION_VARIANTS : WORKSPACE_DIALOG_SPRING_VARIANTS}
            initial="hidden"
            animate="visible"
            exit="exit"
            style={{
              // Track the visual viewport so the sheet never extends behind the
              // on-screen keyboard on mobile. The Tailwind classes below stay
              // as the no-JS fallback; the inline values take precedence.
              height: 'min(560px, calc(var(--app-viewport-height, 100dvh) - 1rem))',
              maxHeight: 'calc(var(--app-viewport-height, 100dvh) - 1rem)',
            }}
            className="w-full max-w-2xl h-[min(560px,calc(100dvh-1rem))] max-h-[calc(100dvh-1rem)] bg-white/[0.98] dark:bg-[#121214]/[0.98] backdrop-blur-md border border-border/80 dark:border-white/[0.14] rounded-2xl shadow-[0_24px_64px_-16px_rgba(0,0,0,0.28)] dark:shadow-[0_24px_64px_-16px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.05)] flex flex-col overflow-hidden text-foreground gpu-accelerated will-change-transform"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-dialog-title"
            drag="y"
            dragControls={dragControls}
            dragListener={false}
            dragDirectionLock
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.04, bottom: 0.45 }}
            dragMomentum={false}
            onDragEnd={handleSettingsSwipeEnd}
          >
          {/* Minimal Header */}
          <div
            data-testid="settings-modal-drag-header"
            onPointerDown={(e) => {
              const target = e.target as HTMLElement | null;
              if (target?.closest('button, a, input, select, textarea, [data-no-swipe]')) return;
              dragControls.start(e);
            }}
            className="px-4 sm:px-5 py-3 sm:py-3.5 border-b border-border/50 flex items-center justify-between gap-2 shrink-0 min-w-0 touch-none"
          >
            <div className="flex items-center gap-2 min-w-0">
              <h2 id="settings-dialog-title" className="font-sans text-sm font-semibold tracking-tight text-foreground truncate">
                Settings
              </h2>
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <button
                onClick={() => setShowAndroidView(true)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted/70 active:scale-95 transition-all cursor-pointer"
                title="Switch to Android 15 Edge-to-Edge Settings View"
              >
                <Smartphone size={14} />
                <span>Android 15 View</span>
              </button>
              <button 
                onClick={onClose}
                className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/70 active:scale-95 transition-all cursor-pointer"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>
          </div>

        {/* Content Layout */}
        <div className="flex-1 flex flex-col sm:flex-row overflow-hidden min-h-0 min-w-0">
          {/* Minimalist Sidebar */}
          <nav className="w-full sm:w-48 border-b sm:border-b-0 sm:border-r border-border/50 p-2 shrink-0 flex sm:flex-col gap-0.5 overflow-x-auto sm:overflow-y-auto no-scrollbar bg-neutral-50/[0.98] dark:bg-[#17171A]/[0.98]">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <motion.button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  data-state={isActive ? 'active' : 'inactive'}
                  data-spring-tab="true"
                  onClick={() => setActiveTab(tab.id)}
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.95 }}
                  transition={prefersReducedMotion ? { duration: 0.01 } : WORKSPACE_TAB_HEADER_SPRING}
                  className={cn(
                    "relative flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors text-left whitespace-nowrap cursor-pointer shrink-0",
                    isActive
                      ? "text-background font-semibold"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
                  )}
                >
                  {isActive && (
                    <motion.span
                      layoutId="settings-active-tab-pill"
                      transition={prefersReducedMotion ? { duration: 0.01 } : WORKSPACE_TAB_HEADER_SPRING}
                      className="absolute inset-0 rounded-lg bg-foreground shadow-2xs"
                      aria-hidden="true"
                    />
                  )}
                  <Icon size={14} className="relative z-10 shrink-0" />
                  <span className="relative z-10">{tab.label}</span>
                </motion.button>
              );
            })}
          </nav>

          {/* Active Tab Panel */}
          <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 sm:p-6 custom-scrollbar bg-white/[0.98] dark:bg-[#121214]/[0.98] min-h-0 min-w-0">
            {/* GENERAL TAB */}
            {activeTab === 'general' && (
              <div className="space-y-5 animate-in fade-in duration-100">
                {/* Appearance */}
                <section className="space-y-3 pb-5 border-b border-border/50">
                  <div>
                    <p className="text-xs font-semibold text-foreground">Appearance</p>
                    <p className="text-[11px] text-muted-foreground">Personalize the look of your workspace</p>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: 'light', label: 'Light', icon: Sun },
                      { id: 'dark', label: 'Dark', icon: Moon },
                      { id: 'system', label: 'System', icon: Monitor },
                    ].map((item) => {
                      const Icon = item.icon;
                      const isSelected = theme === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleThemeChange(item.id as AppTheme)}
                          className={cn(
                            "flex items-center justify-center gap-2 py-2 px-3 rounded-lg border text-xs font-medium transition-all cursor-pointer",
                            isSelected
                              ? "border-neutral-900/30 dark:border-white/30 bg-neutral-100 dark:bg-white/15 text-neutral-950 dark:text-white shadow-2xs ring-1 ring-border"
                              : "border-border/70 dark:border-white/15 hover:border-border dark:hover:border-white/30 text-neutral-700 dark:text-neutral-200 hover:text-neutral-950 dark:hover:text-white bg-neutral-50 dark:bg-white/[0.06]"
                          )}
                        >
                          <Icon size={14} stroke="currentColor" className="shrink-0 text-current" />
                          <span className="text-current">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="space-y-2 pt-1">
                    <div>
                      <p className="text-xs font-medium text-foreground">Accent colour</p>
                      <p className="text-[11px] text-muted-foreground">Buttons, highlights, and focus states</p>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {accentCombos.map((combo) => {
                        const selected = accentCombo === combo.id;
                        return (
                          <button
                            key={combo.id}
                            type="button"
                            onClick={() => applyAccentCombo(combo.id)}
                            aria-pressed={selected}
                            className={cn(
                              "flex items-center gap-2 rounded-xl border px-2.5 py-2 text-xs transition-all text-left",
                              selected ? "border-foreground/30 bg-muted/60 ring-1 ring-border" : "border-border/60 hover:bg-muted/40"
                            )}
                          >
                            <span className="flex -space-x-1.5 shrink-0" aria-hidden="true">
                              {combo.swatches.map((colour) => (
                                <span key={colour} className="h-5 w-5 rounded-full border-2 border-background" style={{ backgroundColor: colour }} />
                              ))}
                            </span>
                            <span className="flex-1">{combo.label}</span>
                            {selected && <Check size={14} className="text-foreground" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* View Density */}
                  <div className="space-y-2 pt-2 border-t border-border/40" data-testid="view-density-section">
                    <div>
                      <p className="text-xs font-medium text-foreground">View Density</p>
                      <p className="text-[11px] text-muted-foreground">Adjust spacing and font size across your workspace</p>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        {
                          id: 'compact' as ViewDensity,
                          label: 'Compact',
                          description: 'Dense for desktop',
                          icon: Monitor,
                        },
                        {
                          id: 'spacious' as ViewDensity,
                          label: 'Spacious',
                          description: 'Mobile-optimized',
                          icon: Smartphone,
                        },
                      ].map((option) => {
                        const Icon = option.icon;
                        const activeDensity = normalizeViewDensity(settings.viewDensity);
                        const isSelected = activeDensity === option.id;
                        return (
                          <button
                            key={option.id}
                            type="button"
                            data-testid={`view-density-${option.id}`}
                            aria-pressed={isSelected}
                            onClick={() => handleViewDensityChange(option.id)}
                            className={cn(
                              "flex items-center gap-2.5 py-2 px-3 rounded-xl border text-left transition-all cursor-pointer",
                              isSelected
                                ? "border-neutral-900/30 dark:border-white/30 bg-neutral-100 dark:bg-white/15 text-neutral-950 dark:text-white shadow-2xs ring-1 ring-border"
                                : "border-border/70 dark:border-white/15 hover:border-border dark:hover:border-white/30 text-neutral-700 dark:text-neutral-200 hover:text-neutral-950 dark:hover:text-white bg-neutral-50 dark:bg-white/[0.06]"
                            )}
                          >
                            <Icon size={14} stroke="currentColor" className="shrink-0 text-neutral-900 dark:text-neutral-100" />
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-medium leading-tight text-neutral-950 dark:text-white">{option.label}</p>
                              <p className="text-[10px] text-neutral-600 dark:text-neutral-300 truncate">{option.description}</p>
                            </div>
                            {isSelected && <Check size={14} className="text-neutral-950 dark:text-white shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>

                {/* Workspace defaults */}
                <section className="space-y-2 pb-5 border-b border-border/50">
                  <div className="pb-1">
                    <p className="text-xs font-semibold text-foreground">Workspace defaults</p>
                    <p className="text-[11px] text-muted-foreground">Choose how tasks start and set your language</p>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2">
                    <div>
                      <p className="text-xs font-medium text-foreground">Default Mode</p>
                      <p className="text-[11px] text-muted-foreground">Select default task launch mode</p>
                    </div>
                    <div className="inline-flex rounded-lg border border-border/60 p-0.5 bg-muted/30 shrink-0">
                      <button
                        onClick={() => updateSetting('defaultMode', 'chat')}
                        className={cn(
                          "px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer",
                          settings.defaultMode === 'chat'
                            ? "bg-background text-foreground shadow-2xs font-semibold"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        Chat
                      </button>
                      <button
                        onClick={() => updateSetting('defaultMode', 'work')}
                        className={cn(
                          "px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer",
                          settings.defaultMode === 'work'
                            ? "bg-background text-foreground shadow-2xs font-semibold"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        Agent Work
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 pt-3 border-t border-border/40">
                    <div>
                      <p className="text-xs font-medium text-foreground">Language</p>
                      <p className="text-[11px] text-muted-foreground">Display and prompt locale</p>
                    </div>
                    <select
                      value={settings.language}
                      onChange={(e) => updateSetting('language', e.target.value as any)}
                      className="text-xs bg-muted/40 border border-border/60 rounded-lg px-2.5 py-1 font-medium cursor-pointer focus:outline-none focus:ring-1 focus:ring-foreground/20"
                      aria-label="Language selection"
                    >
                      <option value="en">English (US)</option>
                      <option value="hi">हिंदी (Hindi)</option>
                      <option value="es">Español</option>
                      <option value="fr">Français</option>
                      <option value="de">Deutsch</option>
                      <option value="ja">日本語</option>
                      <option value="zh">中文</option>
                    </select>
                  </div>
                </section>

                {/* Experience */}
                <section className="pb-5 border-b border-border/50">
                  <div className="mb-1">
                    <p className="text-xs font-semibold text-foreground">Experience</p>
                    <p className="text-[11px] text-muted-foreground">Adjust sounds, motion, and result behavior</p>
                  </div>
                  <div className="divide-y divide-border/40">
                    <div className="flex items-center justify-between gap-3 py-3">
                      <div>
                        <p className="text-xs font-medium text-foreground">Sound Effects</p>
                        <p className="text-[11px] text-muted-foreground">Play subtle chimes on completions</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {settings.soundEffects && (
                          <button
                            onClick={() => playNotificationSound('success')}
                            className="text-[11px] text-muted-foreground hover:text-foreground px-1.5 py-0.5 rounded hover:bg-muted/50 cursor-pointer"
                          >
                            Test
                          </button>
                        )}
                        <button
                          onClick={() => updateSetting('soundEffects', !settings.soundEffects)}
                          role="switch"
                          aria-checked={settings.soundEffects}
                          aria-label="Toggle sound effects"
                          className={cn(
                            "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                            settings.soundEffects ? "bg-foreground" : "bg-muted"
                          )}
                        >
                          <span
                            className={cn(
                              "pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-xs transform transition duration-200 ease-in-out",
                              settings.soundEffects ? "translate-x-4" : "translate-x-0"
                            )}
                          />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3 py-3">
                      <div>
                        <p className="text-xs font-medium text-foreground">Reduced Motion</p>
                        <p className="text-[11px] text-muted-foreground">Minimize decorative animations</p>
                      </div>
                      <button
                        onClick={() => updateSetting('reducedMotion', !settings.reducedMotion)}
                        role="switch"
                        aria-checked={settings.reducedMotion}
                        aria-label="Toggle reduced motion"
                        className={cn(
                          "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                          settings.reducedMotion ? "bg-foreground" : "bg-muted"
                        )}
                      >
                        <span
                          className={cn(
                            "pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-xs transform transition duration-200 ease-in-out",
                            settings.reducedMotion ? "translate-x-4" : "translate-x-0"
                          )}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-3 py-3">
                      <div>
                        <p className="text-xs font-medium text-foreground">Auto-scroll to Results</p>
                        <p className="text-[11px] text-muted-foreground">Keep new results in view when a run finishes</p>
                      </div>
                      <button
                        onClick={() => updateSetting('autoScrollToResults', settings.autoScrollToResults === false ? true : false)}
                        role="switch"
                        aria-checked={settings.autoScrollToResults !== false}
                        aria-label="Toggle auto-scroll to results"
                        className={cn(
                          "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                          settings.autoScrollToResults !== false ? "bg-foreground" : "bg-muted"
                        )}
                      >
                        <span
                          className={cn(
                            "pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-xs transform transition duration-200 ease-in-out",
                            settings.autoScrollToResults !== false ? "translate-x-4" : "translate-x-0"
                          )}
                        />
                      </button>
                    </div>
                  </div>
                </section>

                {/* Performance */}
                <section className="space-y-3 pb-5 border-b border-border/50">
                  <div>
                    <p className="text-xs font-semibold text-foreground">Performance</p>
                    <p className="text-[11px] text-muted-foreground">Tune memory use and responsiveness</p>
                  </div>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <p className="text-xs font-medium text-foreground">Ultra-Lite Mode</p>
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-foreground text-background">
                            {getActivePerformanceProfile().toUpperCase()}
                          </span>
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          Reduces memory use and costly visual effects on low-memory devices
                        </p>
                      </div>
                      <button
                        onClick={() => {
                          const next = !(settings.ultraLiteMode ?? true);
                          updateSetting('ultraLiteMode', next);
                          updateSetting('performanceProfile', next ? 'ultra-lite' : 'balanced');
                          toast.success(next ? 'Ultra-Lite 2GB RAM Engine enabled' : 'Switched to Balanced performance profile');
                        }}
                        role="switch"
                        aria-checked={settings.ultraLiteMode ?? true}
                        aria-label="Toggle Ultra-Lite Mode"
                        className={cn(
                          "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                          (settings.ultraLiteMode ?? true) ? "bg-foreground" : "bg-muted"
                        )}
                      >
                        <span
                          className={cn(
                            "pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-xs transform transition duration-200 ease-in-out",
                            (settings.ultraLiteMode ?? true) ? "translate-x-4" : "translate-x-0"
                          )}
                        />
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                      {(
                        [
                          { id: 'auto', label: 'Auto (2GB)' },
                          { id: 'ultra-lite', label: 'Ultra-Lite' },
                          { id: 'saver', label: 'Saver' },
                          { id: 'balanced', label: 'Balanced' },
                        ] as { id: PerformanceProfileSetting; label: string }[]
                      ).map((prof) => {
                        const currentProf = settings.performanceProfile || 'auto';
                        const isSelected = currentProf === prof.id;
                        return (
                          <button
                            key={prof.id}
                            type="button"
                            onClick={() => {
                              updateSetting('performanceProfile', prof.id);
                              updateSetting('ultraLiteMode', prof.id === 'ultra-lite' || prof.id === 'auto');
                              toast.success(`Performance profile set to ${prof.label}`);
                            }}
                            className={cn(
                              "py-1.5 px-2 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer text-center",
                              isSelected
                                ? "bg-foreground text-background border-foreground font-semibold"
                                : "border-border/60 text-muted-foreground hover:text-foreground bg-card/40"
                            )}
                          >
                            {prof.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>

                {/* Connected accounts */}
                <section className="space-y-1">
                  <div className="pb-1">
                    <p className="text-xs font-semibold text-foreground">Connected accounts</p>
                    <p className="text-[11px] text-muted-foreground">Manage the services available in your workspace</p>
                  </div>
                  <div className="divide-y divide-border/40">
                    <div className="py-3 space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-xs font-medium text-foreground">Google Workspace</p>
                          <p className="text-[11px] text-muted-foreground">Connect Calendar, Gmail, and Drive</p>
                        </div>
                        <WorkspaceConnectButton />
                      </div>
                      <WorkspaceConnectionsDashboard />
                    </div>
                    <div className="flex items-center justify-between gap-3 py-3">
                      <div>
                        <p className="text-xs font-medium text-foreground">GitHub</p>
                        <p className="text-[11px] text-muted-foreground">Browse your connected repositories</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveTab('connectors')}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border/70 hover:bg-muted text-xs font-medium transition-colors cursor-pointer shrink-0"
                      >
                        <Github size={14} />
                        <span>Browse Repositories</span>
                      </button>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {/* GITHUB & REPOSITORIES TAB */}
            {activeTab === 'connectors' && (
              <div className="space-y-4 animate-in fade-in duration-100">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">GitHub Repositories</h3>
                  <p className="text-xs text-muted-foreground">Browse, search, and inspect user-accessible repositories for your GitHub connection.</p>
                </div>
                <GitHubRepositoryBrowser />
              </div>
            )}

            {/* ROBOT CUSTOMIZATION TAB */}
            {activeTab === 'robot' && (
              <div className="space-y-5 animate-in fade-in duration-100">
                <div>
                  <p className="text-xs font-medium text-foreground mb-1">Customize Robot</p>
                  <p className="text-[11px] text-muted-foreground">Personalize the robot face shown on the home page. Changes save automatically.</p>
                </div>

                {/* Live Interactive Robot Avatar Preview */}
                <div className="flex flex-col items-center justify-center p-4 rounded-2xl border border-border/60 bg-muted/20 backdrop-blur-xs">
                  <RobotHead
                    state={(settings.robotState as any) || 'idle'}
                    shape={(settings.robotShape as any) || 'rectangle'}
                    size={128}
                    color={ROBOT_THEMES[settings.robotTheme ?? 0]?.shell || ROBOT_THEMES[0].shell}
                    trimColor={ROBOT_THEMES[settings.robotTheme ?? 0]?.trim || ROBOT_THEMES[0].trim}
                    screenColor={ROBOT_THEMES[settings.robotTheme ?? 0]?.screen || ROBOT_THEMES[0].screen}
                    speed={settings.robotSpeed ?? 1}
                    paused={settings.robotPaused ?? false}
                    interactive={settings.robotInteractive ?? true}
                    antenna={settings.robotAntenna ?? true}
                    floorShadow={settings.robotFloorShadow ?? true}
                    seed={settings.robotSeed ?? 0.3}
                    className="shrink-0"
                  />
                  <span className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider mt-2">
                    Live Robot Preview
                  </span>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <p className="text-xs font-medium text-foreground">Animation State</p>
                      <p className="text-[11px] text-muted-foreground">Choose the robot's expression and activity</p>
                    </div>
                    <select aria-label="Robot animation state" value={settings.robotState} onChange={(e) => updateSetting('robotState', e.target.value)} className="text-xs bg-muted/40 border border-border/60 rounded-lg px-2.5 py-1.5 text-foreground">
                      {[
                        { value: 'idle', label: 'Idle' }, { value: 'thinking', label: 'Thinking' },
                        { value: 'searching', label: 'Searching' }, { value: 'listening', label: 'Listening' },
                        { value: 'speaking', label: 'Speaking' }, { value: 'working', label: 'Working' },
                        { value: 'happy', label: 'Happy' }, { value: 'error', label: 'Error' },
                        { value: 'sleeping', label: 'Sleeping' },
                      ].map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </div>

                  <div className="flex items-center justify-between gap-4 pt-3 border-t border-border/40">
                    <div>
                      <p className="text-xs font-medium text-foreground">Robot Shape</p>
                      <p className="text-[11px] text-muted-foreground">Change the face outline</p>
                    </div>
                    <select aria-label="Robot shape" value={settings.robotShape} onChange={(e) => updateSetting('robotShape', e.target.value)} className="text-xs bg-muted/40 border border-border/60 rounded-lg px-2.5 py-1.5 text-foreground">
                      <option value="rectangle">TV / Rectangle</option><option value="square">Square</option><option value="circle">Circle</option><option value="hexagon">Hexagon</option>
                    </select>
                  </div>

                  <div className="flex items-center justify-between gap-4 pt-3 border-t border-border/40">
                    <div>
                      <p className="text-xs font-medium text-foreground">Color Style</p>
                      <p className="text-[11px] text-muted-foreground">Choose the robot's shell and screen colors</p>
                    </div>
                    <select aria-label="Robot color theme" value={settings.robotTheme} onChange={(e) => updateSetting('robotTheme', Number(e.target.value))} className="text-xs bg-muted/40 border border-border/60 rounded-lg px-2.5 py-1.5 text-foreground">
                      <option value={0}>Deku blue</option><option value={1}>Graphite</option><option value={2}>Mint</option><option value={3}>Violet</option>
                    </select>
                  </div>

                  <div className="pt-3 border-t border-border/40">
                    <div className="flex items-center justify-between mb-2">
                      <div><p className="text-xs font-medium text-foreground">Animation Speed</p><p className="text-[11px] text-muted-foreground">Adjust how quickly the robot moves</p></div>
                      <span className="text-xs font-mono text-muted-foreground">{settings.robotSpeed.toFixed(1)}×</span>
                    </div>
                    <input aria-label="Robot animation speed" type="range" min="0.5" max="1.8" step="0.1" value={settings.robotSpeed} onChange={(e) => updateSetting('robotSpeed', Number(e.target.value))} className="w-full accent-foreground" />
                  </div>

                  <div className="pt-3 border-t border-border/40">
                    <div className="flex items-center justify-between mb-2">
                      <div><p className="text-xs font-medium text-foreground">Animation Timing</p><p className="text-[11px] text-muted-foreground">Fine-tune the animation variation</p></div>
                      <span className="text-xs font-mono text-muted-foreground">{settings.robotSeed.toFixed(1)}</span>
                    </div>
                    <input aria-label="Robot animation timing" type="range" min="0" max="1" step="0.1" value={settings.robotSeed} onChange={(e) => updateSetting('robotSeed', Number(e.target.value))} className="w-full accent-foreground" />
                  </div>

                  <div className="pt-3 border-t border-border/40 space-y-3">
                    {[
                      { key: 'robotPaused' as const, label: 'Pause Animation', desc: 'Keep the robot face still' },
                      { key: 'robotInteractive' as const, label: 'Pointer / Click Interaction', desc: 'Allow the robot to react to pointer and click input' },
                      { key: 'robotAntenna' as const, label: 'Show Antenna', desc: 'Display the robot antenna' },
                      { key: 'robotFloorShadow' as const, label: 'Floor Shadow', desc: 'Show a shadow beneath the robot' },
                      { key: 'robotCloudSync' as const, label: 'Cloud-Sync Personality & Themes', desc: 'Enables cloud-syncing of custom robot personalities and visual themes across different devices' },
                    ].map((item) => (
                      <div key={item.key} className="flex items-center justify-between gap-4">
                        <div><p className="text-xs font-medium text-foreground">{item.label}</p><p className="text-[11px] text-muted-foreground">{item.desc}</p></div>
                        <button type="button" onClick={() => updateSetting(item.key, !settings[item.key])} role="switch" aria-checked={settings[item.key]} aria-label={item.label} className={cn("relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none", settings[item.key] ? "bg-foreground" : "bg-muted")}>
                          <span className={cn("pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-xs transform transition duration-200 ease-in-out", settings[item.key] ? "translate-x-4" : "translate-x-0")} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* AI & INTELLIGENCE TAB */}
            {activeTab === 'ai' && (
              <div className="space-y-6 animate-in fade-in duration-100">
                {/* Default Model */}
                <div>
                  <p className="text-xs font-medium text-foreground mb-1">Model Selection</p>
                  <p className="text-[11px] text-muted-foreground mb-3">Choose the default intelligence engine</p>
                  
                  <div className="space-y-1.5">
                    {MODEL_CATALOG.map((m) => {
                      const isSelected = activeCatalogModelId === m.id;
                      return (
                        <div
                          key={m.id}
                          role="button"
                          tabIndex={0}
                          data-testid={`settings-model-option-${m.id}`}
                          onClick={() => {
                            selectCatalogModel(m.id);
                            updateSetting('defaultModel', m.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              selectCatalogModel(m.id);
                              updateSetting('defaultModel', m.id);
                            }
                          }}
                          className={cn(
                            "flex items-center justify-between p-2.5 rounded-lg border text-left cursor-pointer transition-colors",
                            isSelected
                              ? "border-foreground/30 bg-muted/60 text-foreground"
                              : "border-border/60 hover:border-border text-muted-foreground hover:text-foreground bg-card/30"
                          )}
                        >
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-medium text-foreground">{m.name}</span>
                              <span className="text-[10px] text-muted-foreground px-1.5 py-0.2 rounded bg-muted">
                                {m.badge}
                              </span>
                            </div>
                            <p className="text-[11px] text-muted-foreground mt-0.5">{m.desc}</p>
                          </div>
                          {isSelected && <Check size={14} className="text-foreground shrink-0" />}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Temperature Slider */}
                <div className="pt-4 border-t border-border/50">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <p className="text-xs font-medium text-foreground">Temperature</p>
                      <p className="text-[11px] text-muted-foreground">Balance factual precision vs creativity</p>
                    </div>
                    <span className="text-xs font-mono text-muted-foreground px-1.5 py-0.5 rounded bg-muted">
                      {settings.temperature.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={settings.temperature}
                    onChange={(e) => updateSetting('temperature', parseFloat(e.target.value))}
                    aria-label="Temperature slider"
                    className="w-full accent-foreground h-1.5 bg-muted rounded-lg cursor-pointer"
                  />
                  <div className="flex justify-between text-[10px] text-muted-foreground mt-1.5">
                    <span>Precise (0.0)</span>
                    <span>Balanced (0.7)</span>
                    <span>Creative (1.0)</span>
                  </div>
                </div>

                {/* Capabilities */}
                <div className="pt-4 border-t border-border/50 space-y-3">
                  <p className="text-xs font-medium text-foreground">Capabilities</p>

                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-xs text-foreground">Web Search Grounding</p>
                      <p className="text-[11px] text-muted-foreground">Access live web information</p>
                    </div>
                    <button
                      onClick={() => updateSetting('enableWebSearch', !settings.enableWebSearch)}
                      role="switch"
                      aria-checked={settings.enableWebSearch}
                      aria-label="Toggle web search"
                      className={cn(
                        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                        settings.enableWebSearch ? "bg-foreground" : "bg-muted"
                      )}
                    >
                      <span className={cn("pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-xs transform transition duration-200 ease-in-out", settings.enableWebSearch ? "translate-x-4" : "translate-x-0")} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-xs text-foreground">Code Sandbox Execution</p>
                      <p className="text-[11px] text-muted-foreground">Run calculations and code snippets</p>
                    </div>
                    <button
                      onClick={() => updateSetting('enableCodeSandbox', !settings.enableCodeSandbox)}
                      role="switch"
                      aria-checked={settings.enableCodeSandbox}
                      aria-label="Toggle code sandbox"
                      className={cn(
                        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                        settings.enableCodeSandbox ? "bg-foreground" : "bg-muted"
                      )}
                    >
                      <span className={cn("pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-xs transform transition duration-200 ease-in-out", settings.enableCodeSandbox ? "translate-x-4" : "translate-x-0")} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-xs text-foreground">Agent Tool Loop (experimental)</p>
                      <p className="text-[11px] text-muted-foreground">Let chat run tools in steps; risky tools ask first</p>
                    </div>
                    <button
                      onClick={() => updateSetting('enableAgentToolLoop', !settings.enableAgentToolLoop)}
                      role="switch"
                      aria-checked={Boolean(settings.enableAgentToolLoop)}
                      aria-label="Toggle agent tool loop"
                      className={cn(
                        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                        settings.enableAgentToolLoop ? "bg-foreground" : "bg-muted"
                      )}
                    >
                      <span className={cn("pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-xs transform transition duration-200 ease-in-out", settings.enableAgentToolLoop ? "translate-x-4" : "translate-x-0")} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-xs text-foreground">Deep Multi-Step Research</p>
                      <p className="text-[11px] text-muted-foreground">Conduct iterative multi-query analysis</p>
                    </div>
                    <button
                      onClick={() => updateSetting('deepResearchMode', !settings.deepResearchMode)}
                      role="switch"
                      aria-checked={settings.deepResearchMode}
                      aria-label="Toggle deep research mode"
                      className={cn(
                        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                        settings.deepResearchMode ? "bg-foreground" : "bg-muted"
                      )}
                    >
                      <span className={cn("pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-xs transform transition duration-200 ease-in-out", settings.deepResearchMode ? "translate-x-4" : "translate-x-0")} />
                    </button>
                  </div>
                </div>

                {/* <DiagnosticPanel activeTaskInfo={activeTaskInfo} /> */}
              </div>
            )}

            {/* DIAGNOSTICS TAB */}
            {activeTab === 'diagnostics' && (
              <div className="space-y-5 animate-in fade-in duration-100">
                {(() => {
                  const snap: PerformanceMeasurementSnapshot = measurePerformanceSnapshot();
                  return (
                    <>
                      <div className="flex items-center justify-between gap-2 pb-3 border-b border-border/50">
                        <div>
                          <h3 className="text-sm font-semibold text-foreground">Ultra-Lite Performance Engine</h3>
                          <p className="text-[11px] text-muted-foreground">
                            Target Device Profile: 2GB RAM Android ({snap.activeProfile.toUpperCase()} active)
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const evicted = trimAllManagedCaches(0.25);
                              setSettings({ ...getSettings() });
                              toast.success(`Trimmed caches (${evicted} entries released)`);
                            }}
                            className="px-2.5 py-1.5 rounded-lg border border-border text-[11px] font-medium hover:bg-muted transition-colors cursor-pointer"
                          >
                            Trim RAM
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const report = runUltraLiteBenchmark();
                              setSettings({ ...getSettings() });
                              toast.success(
                                `Benchmark passed: ${report.renderReductionRatio}% stream render reduction, P95 scroll ${report.simulatedScrollP95FrameMs}ms`
                              );
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-foreground text-background text-[11px] font-semibold hover:opacity-90 transition-opacity cursor-pointer"
                          >
                            Run Benchmark
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                        <div className="p-3 rounded-xl border border-border/60 bg-muted/20">
                          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">JS Heap Usage</p>
                          <p className="text-base font-bold font-mono text-foreground mt-0.5">
                            {snap.memory.usedJSHeapMB} MB
                          </p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            {snap.memory.heapUtilizationPercent}% of {snap.memory.jsHeapLimitMB} MB budget
                          </p>
                        </div>

                        <div className="p-3 rounded-xl border border-border/60 bg-muted/20">
                          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">DOM & Caches</p>
                          <p className="text-base font-bold font-mono text-foreground mt-0.5">
                            {snap.memory.domNodeCount} nodes
                          </p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            {snap.memory.managedCacheEntries} cached · {snap.memory.activeObjectUrls} blobs
                          </p>
                        </div>

                        <div className="p-3 rounded-xl border border-border/60 bg-muted/20">
                          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Scroll & Frame Time</p>
                          <p className="text-base font-bold font-mono text-foreground mt-0.5">
                            {snap.scrolling.averageFps} FPS
                          </p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            P95: {snap.scrolling.p95FrameTimeMs}ms · {snap.scrolling.droppedFrames} drops
                          </p>
                        </div>

                        <div className="p-3 rounded-xl border border-border/60 bg-muted/20">
                          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Long Tasks (&gt;50ms)</p>
                          <p className="text-base font-bold font-mono text-foreground mt-0.5">
                            {snap.longTasks.count} tasks
                          </p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            TBT: {snap.longTasks.totalBlockingTimeMs}ms · Max: {snap.longTasks.maxDurationMs}ms
                          </p>
                        </div>

                        <div className="p-3 rounded-xl border border-border/60 bg-muted/20">
                          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">SSE Stream Batching</p>
                          <p className="text-base font-bold font-mono text-foreground mt-0.5">
                            {snap.streaming.renderReductionPercent}% saved
                          </p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            {snap.streaming.batchedCommitsFlushed} flushes / {snap.streaming.rawChunksReceived} chunks
                          </p>
                        </div>

                        <div className="p-3 rounded-xl border border-border/60 bg-muted/20">
                          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">DB & Network Dedup</p>
                          <p className="text-base font-bold font-mono text-foreground mt-0.5">
                            {snap.networkAndDb.deduplicatedRequestsSaved + snap.networkAndDb.firestoreReadsSaved + snap.networkAndDb.firestoreWritesCoalesced} saved
                          </p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            Mount: {snap.timing.appMountDurationMs}ms · HW: {snap.hardware.deviceMemoryGB}GB/{snap.hardware.hardwareConcurrency}C
                          </p>
                        </div>
                      </div>
                    </>
                  );
                })()}
              </div>
            )}

            {/* PERSONALIZATION TAB */}
            {activeTab === 'personalization' && (
              <div className="space-y-6 animate-in fade-in duration-100">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-medium text-foreground block mb-1">
                      Display Name
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Alex"
                      value={settings.userName}
                      onChange={(e) => updateSetting('userName', e.target.value)}
                      className="w-full text-xs bg-muted/30 border border-border/70 rounded-lg px-3 py-2 text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 focus:ring-foreground/20"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-foreground block mb-1">
                      Role / Profession
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Software Engineer"
                      value={settings.userRole}
                      onChange={(e) => updateSetting('userRole', e.target.value)}
                      className="w-full text-xs bg-muted/30 border border-border/70 rounded-lg px-3 py-2 text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 focus:ring-foreground/20"
                    />
                  </div>
                </div>

                <div className="pt-4 border-t border-border/50">
                  <p className="text-xs font-medium text-foreground mb-1">Tone & Style</p>
                  <p className="text-[11px] text-muted-foreground mb-2.5">Set the assistant response character</p>
                  
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {[
                      { id: 'balanced', label: 'Balanced' },
                      { id: 'concise', label: 'Concise' },
                      { id: 'professional', label: 'Professional' },
                      { id: 'creative', label: 'Creative' },
                      { id: 'academic', label: 'Academic' },
                    ].map((tone) => {
                      const isSelected = settings.responseTone === tone.id;
                      return (
                        <button
                          key={tone.id}
                          onClick={() => updateSetting('responseTone', tone.id as ResponseTone)}
                          className={cn(
                            "py-2 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer text-center",
                            isSelected
                              ? "border-foreground/30 bg-muted/70 text-foreground shadow-2xs font-semibold"
                              : "border-border/60 hover:border-border text-muted-foreground hover:text-foreground bg-card/40"
                          )}
                        >
                          {tone.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="pt-4 border-t border-border/50">
                  <label className="text-xs font-medium text-foreground block mb-1">
                    Custom Instructions
                  </label>
                  <p className="text-[11px] text-muted-foreground mb-2">
                    Appended to every prompt across sessions
                  </p>
                  <textarea
                    rows={4}
                    placeholder="e.g. Respond with concise bullet points. Prefer TypeScript examples..."
                    value={settings.customInstructions}
                    onChange={(e) => updateSetting('customInstructions', e.target.value)}
                    className="w-full text-xs bg-muted/30 border border-border/70 rounded-lg p-2.5 text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-foreground/20 leading-relaxed resize-none"
                  />
                </div>

                {/* Saved Memories Management */}
                <PersonalizationMemoriesSection />
              </div>
            )}

            {/* VOICE & AUDIO TAB */}
            {activeTab === 'voice' && (
              <div className="space-y-6 animate-in fade-in duration-100">
                <div>
                  <p className="text-xs font-medium text-foreground mb-1">Voice Persona</p>
                  <p className="text-[11px] text-muted-foreground mb-2.5">Select voice for audio responses</p>
                  
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {[
                      { id: 'marcus', name: 'Marcus', desc: 'Human Male • Warm' },
                      { id: 'onyx', name: 'Onyx', desc: 'Deep Male • Resonant' },
                      { id: 'echo', name: 'Echo', desc: 'Smooth Male • Calm' },
                      { id: 'tintin', name: 'Tintin', desc: 'Natural Male • Crisp' },
                      { id: 'nova', name: 'Nova', desc: 'Warm Human' },
                      { id: 'alloy', name: 'Alloy', desc: 'Neutral Natural' },
                      { id: 'shimmer', name: 'Shimmer', desc: 'Bright Female' },
                      { id: 'fable', name: 'Fable', desc: 'Clear Natural' },
                    ].map((v) => {
                      const isSelected = settings.voicePersona === v.id;
                      return (
                        <button
                          key={v.id}
                          onClick={() => {
                            updateSetting('voicePersona', v.id as VoicePersona);
                            speakCleanHumanVoice(`Hello! This is ${v.name}, speaking to you in natural human audio.`, {
                              voicePersona: v.id,
                              rate: settings.speechSpeed,
                              volume: 1.0,
                            });
                          }}
                          className={cn(
                            "flex items-center justify-between p-2.5 rounded-lg border text-left cursor-pointer transition-colors group",
                            isSelected
                              ? "border-foreground/30 bg-muted/70 text-foreground font-semibold ring-1 ring-foreground/20"
                              : "border-border/60 hover:border-border text-muted-foreground hover:text-foreground bg-card/40"
                          )}
                        >
                          <div>
                            <p className="text-xs font-medium text-foreground">{v.name}</p>
                            <p className="text-[10px] text-muted-foreground">{v.desc}</p>
                          </div>
                          {isSelected ? (
                            <Check size={12} className="text-foreground" />
                          ) : (
                            <Volume2 size={12} className="opacity-0 group-hover:opacity-60 transition-opacity text-muted-foreground" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Voice Input Language (Voice-to-Text) Selector */}
                <div className="pt-4 border-t border-border/50">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <p className="text-xs font-medium text-foreground flex items-center gap-1.5">
                        Voice Input Language (Voice-to-Text)
                        <Globe size={14} className="text-muted-foreground" />
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Select your preferred spoken language for dictating prompts and voice messaging
                      </p>
                    </div>
                  </div>

                  <Select
                    value={settings.voiceInputLanguage || 'en-US'}
                    onValueChange={(val) => {
                      updateSetting('voiceInputLanguage', val);
                      const opt = VOICE_LANGUAGE_OPTIONS.find(o => o.code === val);
                      toast.success(`Voice input language set to ${opt?.name || val}`);
                    }}
                  >
                    <SelectTrigger className="w-full h-9 text-xs bg-card/40 border-border/60">
                      <SelectValue placeholder="Select preferred voice input language" />
                    </SelectTrigger>
                    <SelectContent className="max-h-60 overflow-y-auto">
                      {VOICE_LANGUAGE_OPTIONS.map((lang) => (
                        <SelectItem key={lang.code} value={lang.code} className="text-xs cursor-pointer">
                          <span className="flex items-center gap-2">
                            <span>{lang.flag}</span>
                            <span className="font-medium">{lang.name}</span>
                            <span className="text-[10px] font-mono text-muted-foreground ml-2 opacity-80">({lang.code})</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="pt-4 border-t border-border/50">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <p className="text-xs font-medium text-foreground">Speech Speed</p>
                      <p className="text-[11px] text-muted-foreground">Playback rate for voice synthesis</p>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    {[0.75, 1.0, 1.25, 1.5].map((spd) => (
                      <button
                        key={spd}
                        onClick={() => updateSetting('speechSpeed', spd)}
                        className={cn(
                          "flex-1 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer",
                          settings.speechSpeed === spd
                            ? "bg-foreground text-background font-semibold border-foreground"
                            : "border-border/60 hover:border-border text-muted-foreground hover:text-foreground bg-card/40"
                        )}
                      >
                        {spd}x
                      </button>
                    ))}
                  </div>
                </div>

                {/* Voice Pitch Adjustment Slider */}
                <div className="pt-4 border-t border-border/50">
                  <div className="flex items-center justify-between mb-2.5">
                    <div>
                      <p className="text-xs font-medium text-foreground">Voice Pitch</p>
                      <p className="text-[11px] text-muted-foreground">Fine-tune vocal tone to sound more natural or clear</p>
                    </div>
                    <span className="text-xs font-mono px-2 py-0.5 rounded bg-muted text-foreground font-semibold">
                      {(settings.voicePitch ?? 1.0).toFixed(2)}x
                    </span>
                  </div>
                  <div className="space-y-2">
                    <Slider
                      value={[settings.voicePitch ?? 1.0]}
                      min={0.5}
                      max={1.5}
                      step={0.05}
                      onValueChange={([val]) => {
                        updateSetting('voicePitch', val);
                      }}
                      onValueCommit={([val]) => {
                        speakCleanHumanVoice(`Voice pitch adjusted to ${val.toFixed(2)}`, {
                          voicePersona: settings.voicePersona,
                          pitch: val,
                          rate: settings.speechSpeed,
                          volume: 1.0,
                        });
                      }}
                    />
                    <div className="flex justify-between text-[10px] text-muted-foreground font-medium pt-1">
                      <span>0.5x (Deeper)</span>
                      <span>1.0x (Natural)</span>
                      <span>1.5x (Higher)</span>
                    </div>
                  </div>
                </div>

                {/* Audio Processing Filter Checkbox */}
                <div className="pt-4 border-t border-border/50">
                  <div className="flex items-start gap-3 p-3 rounded-xl border border-border/60 bg-card/40 hover:bg-card/70 transition-colors">
                    <Checkbox
                      id="enable-audio-filter"
                      checked={settings.enableAudioFilter ?? true}
                      onCheckedChange={(checked) => {
                        const isChecked = checked === true;
                        updateSetting('enableAudioFilter', isChecked);
                        if (isChecked) {
                          toast.success('Audio clarity filter enabled (Noise reduced & speech enhanced)');
                        } else {
                          toast.info('Audio filter disabled');
                        }
                      }}
                      className="mt-0.5"
                    />
                    <label htmlFor="enable-audio-filter" className="cursor-pointer select-none space-y-0.5">
                      <p className="text-xs font-medium text-foreground flex items-center gap-1.5">
                        Audio Processing Filter
                        <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.2 rounded font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                          Recommended
                        </span>
                      </p>
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        Reduces background noise, equalizes frequency bands, and sharpens vocal articulation for clean human speech.
                      </p>
                    </label>
                  </div>

                  {/* Auto-Submit Speech After 7s Silence */}
                  <div className="flex items-start gap-3 p-3 mt-2.5 rounded-xl border border-border/60 bg-card/40 hover:bg-card/70 transition-colors">
                    <Checkbox
                      id="enable-auto-submit-silence"
                      checked={settings.autoSubmitVoiceAfterSilence ?? true}
                      onCheckedChange={(checked) => {
                        const isChecked = checked === true;
                        updateSetting('autoSubmitVoiceAfterSilence', isChecked);
                        if (isChecked) {
                          toast.success('Auto-submit after 7s silence enabled');
                        } else {
                          toast.info('Auto-submit after 7s silence disabled');
                        }
                      }}
                      className="mt-0.5"
                    />
                    <label htmlFor="enable-auto-submit-silence" className="cursor-pointer select-none space-y-0.5">
                      <p className="text-xs font-medium text-foreground flex items-center gap-1.5">
                        Auto-Submit Speech After 7s Silence
                        <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.2 rounded font-semibold bg-primary/10 text-primary">
                          7 Seconds
                        </span>
                      </p>
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        Automatically sends the transcribed prompt to the AI assistant if you remain silent for more than 7 seconds after speaking.
                      </p>
                    </label>
                  </div>

                  {/* Video Search Silence Timeout */}
                  <div className="flex flex-col gap-2.5 p-3 mt-2.5 rounded-xl border border-border/60 bg-card/40 hover:bg-card/70 transition-colors">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="video-search-silence-timeout" className="text-xs font-medium text-foreground flex items-center gap-1.5">
                        Silence Timeout
                        <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.2 rounded font-semibold bg-primary/10 text-primary font-mono">
                          {normalizeVideoSearchSilenceTimeout(settings.videoSearchSilenceTimeout)}s
                        </span>
                      </label>
                      <span className="text-[10px] text-muted-foreground font-mono">
                        {MIN_VIDEO_SEARCH_SILENCE_TIMEOUT}s – {MAX_VIDEO_SEARCH_SILENCE_TIMEOUT}s
                      </span>
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      Automatically stops voice-activated video search listening mode after the selected period of user silence.
                    </p>
                    <input
                      id="video-search-silence-timeout"
                      data-testid="settings-video-search-silence-timeout"
                      type="range"
                      min={MIN_VIDEO_SEARCH_SILENCE_TIMEOUT}
                      max={MAX_VIDEO_SEARCH_SILENCE_TIMEOUT}
                      step={1}
                      value={normalizeVideoSearchSilenceTimeout(settings.videoSearchSilenceTimeout)}
                      onChange={(e) => {
                        const nextSec = normalizeVideoSearchSilenceTimeout(Number(e.target.value));
                        updateSetting('videoSearchSilenceTimeout', nextSec);
                      }}
                      className="w-full accent-foreground cursor-pointer"
                    />
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {VIDEO_SEARCH_SILENCE_PRESETS.map((sec) => {
                        const active = normalizeVideoSearchSilenceTimeout(settings.videoSearchSilenceTimeout) === sec;
                        return (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => {
                              updateSetting('videoSearchSilenceTimeout', sec);
                              toast.success(`Video search silence timeout set to ${sec}s`);
                            }}
                            className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border transition-colors cursor-pointer ${
                              active
                                ? 'bg-foreground text-background border-foreground'
                                : 'bg-background text-muted-foreground border-border hover:text-foreground'
                            }`}
                          >
                            {sec}s
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Experimental Frame Rate Boost (120 FPS) */}
                  <div className="flex items-start gap-3 p-3 mt-2.5 rounded-xl border border-amber-500/30 bg-amber-500/5 hover:bg-amber-500/10 transition-colors">
                    <Checkbox
                      id="enable-frame-rate-boost"
                      checked={settings.experimentalFrameRateBoost ?? true}
                      onCheckedChange={(checked) => {
                        const isChecked = checked === true;
                        updateSetting('experimentalFrameRateBoost', isChecked);
                        if (isChecked) {
                          toast.success('Experimental Frame Rate Boost Enabled (120 FPS Mode)');
                        } else {
                          toast.info('Frame Rate Boost Disabled (60 FPS Standard Mode)');
                        }
                      }}
                      className="mt-0.5 border-amber-500/50 data-[state=checked]:bg-amber-500 data-[state=checked]:text-black"
                    />
                    <label htmlFor="enable-frame-rate-boost" className="cursor-pointer select-none space-y-0.5">
                      <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                        <Zap size={14} className="text-amber-500 fill-amber-500/30" />
                        Experimental Frame Rate Boost
                        <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.2 rounded font-semibold bg-amber-500/20 text-amber-600 dark:text-amber-400 border border-amber-500/30 font-mono">
                          120 FPS Active
                        </span>
                      </p>
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        Unlocks 120 FPS+ high refresh rate WebGL 3D avatar rendering, dynamic frequency spectrum bars, and hardware-accelerated fluid motion.
                      </p>
                    </label>
                  </div>
                </div>

                {/* Microphone & Camera Permission Check */}
                <div className="pt-4 border-t border-border/50 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-foreground uppercase tracking-wider text-muted-foreground/80">
                      Device Access & Media Permissions
                    </p>
                    <button
                      type="button"
                      data-testid="settings-allow-all-permissions-btn"
                      disabled={isRequestingAllPermissions}
                      onClick={async () => {
                        if (isRequestingAllPermissions) return;
                        setIsRequestingAllPermissions(true);
                        toast.info('Requesting all Deku permissions...');
                        try {
                          const outcome = await requestAllDekuPermissions();
                          setPermissionsStatus(outcome.status);
                          setMicStatus(outcome.status.microphone);
                          setCameraStatus(outcome.status.camera);
                          const totalRequested = outcome.granted.length + outcome.denied.length;
                          if (outcome.granted.length > 0 && outcome.denied.length === 0) {
                            toast.success(`All ${outcome.granted.length} Deku permissions granted!`);
                          } else if (outcome.granted.length > 0) {
                            toast.success(`Granted ${outcome.granted.length} of ${totalRequested} permissions. You can unblock remaining ones in browser site settings.`);
                          } else {
                            toast.error('Permissions were not granted. Please allow access in your browser site settings.', { duration: 5000 });
                          }
                        } finally {
                          setIsRequestingAllPermissions(false);
                        }
                      }}
                      className="px-3.5 py-1.5 rounded-xl border border-border hover:border-foreground/40 bg-muted/50 hover:bg-muted text-xs font-semibold text-foreground transition-all cursor-pointer shrink-0 shadow-xs disabled:opacity-50"
                    >
                      {isRequestingAllPermissions ? 'Requesting All...' : 'Allow All Permissions'}
                    </button>
                  </div>

                  {/* Microphone Permission */}
                  <div className="p-3.5 rounded-xl border border-border/60 bg-card/40 space-y-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs font-medium text-foreground flex items-center gap-2">
                          Microphone Permission
                          {micStatus === 'granted' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                              Granted 🟢
                            </span>
                          )}
                          {micStatus === 'prompt' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                              Permission Needed 🟡
                            </span>
                          )}
                          {(micStatus === 'denied' || micStatus === 'unsupported') && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                              Blocked / Denied 🔴
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {micStatus === 'granted'
                            ? 'Microphone is active and ready for voice input & live calls.'
                            : micStatus === 'denied'
                            ? 'Microphone access is blocked in your browser. Unblock in site settings.'
                            : 'Request microphone access to dictate prompts and talk with AI.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          toast.info('Requesting microphone permission...');
                          const granted = await requestMicrophonePermission();
                          await checkMediaPermissions();
                          if (granted) {
                            toast.success('Microphone permission GRANTED! 🎙️', { icon: '🎙️' });
                          } else {
                            toast.error('Microphone permission was not granted. Please check browser site settings -> Microphone -> Allow.', { duration: 5000 });
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-xl border border-border hover:border-foreground/40 bg-muted/50 hover:bg-muted text-xs font-semibold text-foreground transition-all cursor-pointer shrink-0 ml-3 shadow-xs"
                      >
                        {micStatus === 'granted' ? 'Re-test Mic 🎙️' : 'Grant / Enable Mic 🎙️'}
                      </button>
                    </div>

                    {micStatus === 'denied' && (
                      <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/20 text-[11px] text-rose-600 dark:text-rose-300 flex items-center justify-between gap-2">
                        <div>
                          <p className="font-semibold">Microphone access is blocked</p>
                          <p className="mt-0.5 opacity-90">Allow Microphone in your browser address bar settings to dictate prompts.</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowMicHelpModal(true)}
                          className="px-2.5 py-1 rounded-lg bg-rose-500 text-white font-medium text-xs hover:bg-rose-600 transition-colors shrink-0 cursor-pointer shadow-xs"
                        >
                          Unblock Guide 🎙️
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Camera Permission */}
                  <div className="p-3.5 rounded-xl border border-border/60 bg-card/40 space-y-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs font-medium text-foreground flex items-center gap-2">
                          Camera Permission
                          {cameraStatus === 'granted' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                              Granted 🟢
                            </span>
                          )}
                          {cameraStatus === 'prompt' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                              Permission Needed 🟡
                            </span>
                          )}
                          {(cameraStatus === 'denied' || cameraStatus === 'unsupported') && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                              Blocked / Denied 🔴
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {cameraStatus === 'granted'
                            ? 'Camera is active and ready for visual attachments & photo captures.'
                            : cameraStatus === 'denied'
                            ? 'Camera access is blocked in your browser. Unblock in site settings.'
                            : 'Request camera access to capture photos and analyze documents with AI.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          toast.info('Requesting camera permission...');
                          const granted = await requestCameraAccess();
                          await checkMediaPermissions();
                          if (granted) {
                            toast.success('Camera permission GRANTED! 📷', { icon: '📷' });
                          } else {
                            toast.error('Camera permission was not granted. Please check browser site settings -> Camera -> Allow.', { duration: 5000 });
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-xl border border-border hover:border-foreground/40 bg-muted/50 hover:bg-muted text-xs font-semibold text-foreground transition-all cursor-pointer shrink-0 ml-3 shadow-xs"
                      >
                        {cameraStatus === 'granted' ? 'Re-test Camera 📷' : 'Grant / Enable Camera 📷'}
                      </button>
                    </div>

                    {cameraStatus === 'denied' && (
                      <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/20 text-[11px] text-rose-600 dark:text-rose-300">
                        <p className="font-semibold">How to enable Camera in Chrome/Edge:</p>
                        <p className="mt-0.5 opacity-90">1. Click the lock/sliders icon 🔒 in the browser address bar above.</p>
                        <p className="opacity-90">2. Toggle <strong>Camera</strong> to <strong>Allow</strong>.</p>
                        <p className="opacity-90">3. Reload the page and click <em>Re-test Camera</em> above.</p>
                      </div>
                    )}
                  </div>

                  {/* Location (Geolocation) Permission */}
                  <div className="p-3.5 rounded-xl border border-border/60 bg-card/40 space-y-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs font-medium text-foreground flex items-center gap-2">
                          Location (Geolocation)
                          {permissionsStatus.geolocation === 'granted' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                              Granted 🟢
                            </span>
                          )}
                          {permissionsStatus.geolocation === 'prompt' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                              Permission Needed 🟡
                            </span>
                          )}
                          {(permissionsStatus.geolocation === 'denied' || permissionsStatus.geolocation === 'unsupported') && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                              Blocked / Denied 🔴
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {permissionsStatus.geolocation === 'granted'
                            ? 'Location access is active for real-time local context.'
                            : permissionsStatus.geolocation === 'denied'
                            ? 'Location access is blocked in your browser site settings.'
                            : 'Allow location access for local weather, maps, and regionally relevant answers.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          toast.info('Requesting location permission...');
                          const granted = await requestGeolocationPermission();
                          await checkMediaPermissions();
                          if (granted) {
                            toast.success('Location permission granted!');
                          } else {
                            toast.error('Location permission was not granted. Check browser site settings -> Location -> Allow.', { duration: 5000 });
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-xl border border-border hover:border-foreground/40 bg-muted/50 hover:bg-muted text-xs font-semibold text-foreground transition-all cursor-pointer shrink-0 ml-3 shadow-xs"
                      >
                        {permissionsStatus.geolocation === 'granted' ? 'Re-test Location' : 'Grant Location'}
                      </button>
                    </div>
                  </div>

                  {/* Desktop Notifications Permission */}
                  <div className="p-3.5 rounded-xl border border-border/60 bg-card/40 space-y-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs font-medium text-foreground flex items-center gap-2">
                          Desktop Notifications
                          {permissionsStatus.notifications === 'granted' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                              Granted 🟢
                            </span>
                          )}
                          {permissionsStatus.notifications === 'prompt' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                              Permission Needed 🟡
                            </span>
                          )}
                          {(permissionsStatus.notifications === 'denied' || permissionsStatus.notifications === 'unsupported') && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                              Blocked / Denied 🔴
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {permissionsStatus.notifications === 'granted'
                            ? 'Desktop notifications are enabled for completed Deku tasks.'
                            : permissionsStatus.notifications === 'denied'
                            ? 'Notifications are blocked in your browser site settings.'
                            : 'Allow alerts when long-running research or agent tasks finish in the background.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          toast.info('Requesting notification permission...');
                          const granted = await requestNotificationPermission();
                          await checkMediaPermissions();
                          if (granted) {
                            toast.success('Desktop notifications enabled!');
                          } else {
                            toast.error('Notification permission was not granted. Check browser site settings -> Notifications -> Allow.', { duration: 5000 });
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-xl border border-border hover:border-foreground/40 bg-muted/50 hover:bg-muted text-xs font-semibold text-foreground transition-all cursor-pointer shrink-0 ml-3 shadow-xs"
                      >
                        {permissionsStatus.notifications === 'granted' ? 'Re-test Alerts' : 'Grant Alerts'}
                      </button>
                    </div>
                  </div>

                  {/* Clipboard Access Permission */}
                  <div className="p-3.5 rounded-xl border border-border/60 bg-card/40 space-y-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs font-medium text-foreground flex items-center gap-2">
                          Clipboard Access
                          {permissionsStatus.clipboard === 'granted' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                              Granted 🟢
                            </span>
                          )}
                          {permissionsStatus.clipboard === 'prompt' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                              Permission Needed 🟡
                            </span>
                          )}
                          {(permissionsStatus.clipboard === 'denied' || permissionsStatus.clipboard === 'unsupported') && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                              Blocked / Denied 🔴
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {permissionsStatus.clipboard === 'granted'
                            ? 'Clipboard read and write access is ready for Deku workflows.'
                            : permissionsStatus.clipboard === 'denied'
                            ? 'Clipboard access is blocked in your browser site settings.'
                            : 'Allow one-click copying and pasting of prompts, code snippets, and UI components.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          toast.info('Requesting clipboard permission...');
                          const granted = await requestClipboardPermission();
                          await checkMediaPermissions();
                          if (granted) {
                            toast.success('Clipboard access granted!');
                          } else {
                            toast.error('Clipboard permission was not granted. Check browser site settings -> Clipboard -> Allow.', { duration: 5000 });
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-xl border border-border hover:border-foreground/40 bg-muted/50 hover:bg-muted text-xs font-semibold text-foreground transition-all cursor-pointer shrink-0 ml-3 shadow-xs"
                      >
                        {permissionsStatus.clipboard === 'granted' ? 'Re-test Clipboard' : 'Grant Clipboard'}
                      </button>
                    </div>
                  </div>

                  {/* Persistent Storage Permission */}
                  <div className="p-3.5 rounded-xl border border-border/60 bg-card/40 space-y-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs font-medium text-foreground flex items-center gap-2">
                          Persistent Local Storage
                          {permissionsStatus.persistentStorage === 'granted' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                              Granted 🟢
                            </span>
                          )}
                          {permissionsStatus.persistentStorage === 'prompt' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                              Permission Needed 🟡
                            </span>
                          )}
                          {(permissionsStatus.persistentStorage === 'denied' || permissionsStatus.persistentStorage === 'unsupported') && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                              Blocked / Denied 🔴
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {permissionsStatus.persistentStorage === 'granted'
                            ? 'Persistent storage is active for your Deku workspace data.'
                            : 'Protect saved chats, settings, favorites, and offline caches from browser eviction.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          toast.info('Requesting persistent storage...');
                          const granted = await requestPersistentStoragePermission();
                          await checkMediaPermissions();
                          if (granted) {
                            toast.success('Persistent storage enabled!');
                          } else {
                            toast.info('Browser kept standard storage mode for this origin.');
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-xl border border-border hover:border-foreground/40 bg-muted/50 hover:bg-muted text-xs font-semibold text-foreground transition-all cursor-pointer shrink-0 ml-3 shadow-xs"
                      >
                        {permissionsStatus.persistentStorage === 'granted' ? 'Storage Active' : 'Enable Storage'}
                      </button>
                    </div>
                  </div>

                  {/* Screen Share Permission */}
                  <div className="p-3.5 rounded-xl border border-border/60 bg-card/40 space-y-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs font-medium text-foreground flex items-center gap-2">
                          Screen Share
                          {permissionsStatus.screenShare === 'granted' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                              Granted 🟢
                            </span>
                          )}
                          {permissionsStatus.screenShare === 'prompt' && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                              On Demand 🟡
                            </span>
                          )}
                          {(permissionsStatus.screenShare === 'denied' || permissionsStatus.screenShare === 'unsupported') && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                              Unsupported 🔴
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          Share your screen or window during live visual troubleshooting sessions.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          toast.info('Opening screen share picker...');
                          const granted = await requestScreenSharePermission();
                          if (granted) {
                            setPermissionsStatus((prev) => ({ ...prev, screenShare: 'granted' }));
                            toast.success('Screen share permission verified!');
                          } else {
                            toast.error('Screen share was cancelled or blocked by your browser.');
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-xl border border-border hover:border-foreground/40 bg-muted/50 hover:bg-muted text-xs font-semibold text-foreground transition-all cursor-pointer shrink-0 ml-3 shadow-xs"
                      >
                        Test Screen Share
                      </button>
                    </div>
                  </div>
                </div>

                <div className="pt-4 border-t border-border/50 flex items-center justify-between">
                  <div>
                    <p className="text-xs font-medium text-foreground">Auto-Play Audio</p>
                    <p className="text-[11px] text-muted-foreground">Read responses aloud automatically</p>
                  </div>
                  <button
                    onClick={() => updateSetting('autoPlayAudio', !settings.autoPlayAudio)}
                    role="switch"
                    aria-checked={settings.autoPlayAudio}
                    aria-label="Toggle auto play audio"
                    className={cn(
                      "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                      settings.autoPlayAudio ? "bg-foreground" : "bg-muted"
                    )}
                  >
                    <span className={cn("pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-xs transform transition duration-200 ease-in-out", settings.autoPlayAudio ? "translate-x-4" : "translate-x-0")} />
                  </button>
                </div>
              </div>
            )}

            {/* DATA & PRIVACY TAB */}
            {activeTab === 'data' && (
              <div className="space-y-6 animate-in fade-in duration-100">
                {/* Firebase Cloud Sync & Database Card */}
                <div className="p-4 rounded-xl border border-border/80 bg-card/60 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-lg bg-amber-500/10 text-amber-500 flex items-center justify-center shrink-0">
                        <Flame size={18} />
                      </div>
                      <div>
                        <h4 className="text-xs font-semibold text-foreground flex items-center gap-2">
                          Firebase Firestore Cloud Sync
                          <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                            Active 🟢
                          </span>
                        </h4>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {import.meta.env.DEV ? (
                            <>
                              Region: <span className="text-foreground font-medium">Asia-Southeast</span>{' '}
                              <span className="font-mono text-[10px] text-muted-foreground">(dev: eternal-envoy-cnzsc / asia-southeast1)</span>
                            </>
                          ) : (
                            <>
                              Region: <span className="text-foreground font-medium">Asia-Southeast</span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="p-3 rounded-lg bg-muted/30 border border-border/40 text-[11px] space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Database Engine:</span>
                      <span className="font-medium text-foreground">Cloud Firestore (Enterprise)</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Authentication:</span>
                      <span className="font-medium text-foreground">{fbUser ? fbUser.email : 'Google Login Available'}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Persistent Collections:</span>
                      <span className="font-mono text-[10px] text-foreground">users, conversations, messages, projects</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <div className="text-[11px] text-muted-foreground">
                      {fbUser ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                          Signed in as {fbUser.displayName || fbUser.email}
                        </span>
                      ) : (
                        <span>Sign in to automatically sync your chats & projects across devices.</span>
                      )}
                    </div>
                    {fbUser ? (
                      <button
                        type="button"
                        onClick={() => void fbSignOut()}
                        disabled={signOutButton.disabled}
                        aria-busy={signOutButton.isLoading}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-border hover:border-destructive hover:text-destructive rounded-lg transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {signOutButton.isLoading && <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />}
                        <span>{signOutButton.label}</span>
                      </button>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void signInWithGoogle()}
                          disabled={googleAuthButton.disabled}
                          aria-busy={googleAuthButton.isLoading}
                          className="flex items-center gap-2 px-3 py-1.5 text-xs font-semibold bg-foreground text-background rounded-lg hover:opacity-90 transition-opacity cursor-pointer shadow-xs disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          {googleAuthButton.isLoading ? (
                            <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
                          ) : (
                            <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24">
                              <path fill="currentColor" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                              <path fill="currentColor" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                              <path fill="currentColor" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                              <path fill="currentColor" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                            </svg>
                          )}
                          <span>{googleAuthButton.label}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void signInAsGuest()}
                          disabled={guestAuthButton.disabled}
                          aria-busy={guestAuthButton.isLoading}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border border-border hover:bg-muted/50 rounded-lg transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          {guestAuthButton.isLoading && <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />}
                          <span>{guestAuthButton.label}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <p className="text-xs font-medium text-foreground mb-1">Backup & Restore</p>
                  <p className="text-[11px] text-muted-foreground mb-3">
                    Export your tasks, projects, and settings as a JSON file or restore from a previous file.
                  </p>

                  <div className="flex gap-2">
                    <button
                      onClick={handleExportData}
                      disabled={isExporting}
                      className="flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-lg border border-border/80 hover:border-foreground/30 text-xs font-medium text-foreground bg-muted/30 hover:bg-muted/60 transition-colors cursor-pointer"
                    >
                      <Download size={14} className="text-muted-foreground" />
                      <span>Export Backup</span>
                    </button>

                    <label className="flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-lg border border-border/80 hover:border-foreground/30 text-xs font-medium text-foreground bg-muted/30 hover:bg-muted/60 transition-colors cursor-pointer">
                      <Upload size={14} className="text-muted-foreground" />
                      <span>Restore Backup</span>
                      <input
                        type="file"
                        accept=".json"
                        onChange={handleImportFile}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>

                <div className="pt-4 border-t border-border/50 space-y-3">
                  <p className="text-xs font-medium text-foreground">Maintenance</p>

                  <div className="flex items-center justify-between p-3 rounded-lg border border-border/50 bg-muted/10">
                    <div>
                      <p className="text-xs font-medium text-foreground">Clear Session History</p>
                      <p className="text-[11px] text-muted-foreground">Delete past chats and agent tasks</p>
                    </div>

                    {showClearConfirm ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={handleClearHistory}
                          className="px-2.5 py-1 text-xs font-medium bg-destructive text-destructive-foreground rounded-md hover:opacity-90 transition-opacity cursor-pointer"
                        >
                          Confirm
                        </button>
                        <button
                          onClick={() => setShowClearConfirm(false)}
                          className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setShowClearConfirm(true)}
                        className="px-2.5 py-1 text-xs font-medium text-destructive border border-destructive/30 hover:bg-destructive/10 rounded-md transition-colors cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>

                  <div className="flex items-center justify-between p-3 rounded-lg border border-border/50 bg-muted/10">
                    <div>
                      <p className="text-xs font-medium text-foreground">Reset All Settings</p>
                      <p className="text-[11px] text-muted-foreground">Restore original workspace defaults</p>
                    </div>
                    <button
                      onClick={handleResetDefaults}
                      className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium border border-border/60 hover:border-border rounded-md text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                    >
                      <RotateCcw size={12} />
                      <span>Reset</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* ABOUT TAB */}
            {activeTab === 'about' && (
              <div className="space-y-6 animate-in fade-in duration-100">
                <div>
                  <div className="flex items-center gap-2.5 mb-1.5">
                    <div className="w-6 h-6 rounded-md bg-foreground text-background flex items-center justify-center font-bold text-xs">
                      D
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-foreground">Deku AI Workspace</p>
                      <p className="text-[11px] text-muted-foreground">Version 2.4.0</p>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed mt-2">
                    Autonomous execution engine with multi-step research, web browsing, code sandbox, and site generation capabilities.
                  </p>
                </div>

                <div className="pt-4 border-t border-border/50">
                  <p className="text-xs font-medium text-foreground mb-2">Shortcuts</p>
                  <div className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between py-1 border-b border-border/30">
                      <span className="text-muted-foreground text-xs">Open Settings</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-muted text-[10px] font-mono text-muted-foreground">Ctrl / ⌘ + ,</kbd>
                    </div>
                    <div className="flex items-center justify-between py-1 border-b border-border/30">
                      <span className="text-muted-foreground text-xs">Open History</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-muted text-[10px] font-mono text-muted-foreground">Ctrl / ⌘ + H</kbd>
                    </div>
                    <div className="flex items-center justify-between py-1 border-b border-border/30">
                      <span className="text-muted-foreground text-xs">Send Message</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-muted text-[10px] font-mono text-muted-foreground">Enter</kbd>
                    </div>
                    <div className="flex items-center justify-between py-1">
                      <span className="text-muted-foreground text-xs">New line in input</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-muted text-[10px] font-mono text-muted-foreground">Shift + Enter</kbd>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Minimal Footer */}
        <div
          onPointerDown={(e) => {
            const target = e.target as HTMLElement | null;
            if (target?.closest('button, a, input, select, textarea, [data-no-swipe]')) return;
            dragControls.start(e);
          }}
          className="px-5 py-2.5 border-t border-border/50 flex items-center justify-between shrink-0 bg-muted/10 touch-none"
        >
          <span className="text-[11px] text-muted-foreground">
            Saved automatically
          </span>
          <button
            onClick={onClose}
            className="px-3 py-1 rounded-md bg-foreground text-background font-medium text-xs hover:opacity-90 transition-opacity cursor-pointer"
          >
            Done
          </button>
        </div>
        </motion.div>
      </motion.div>
      )}
    </AnimatePresence>
  );
}

