import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { ChatExportFormat } from '@/lib/chatExport';
import type { ActiveWorkspacePanel } from '@/lib/panelNavigation';
import { checkMicrophonePermissionState } from '@/lib/permissionsManager';
import { getSettings } from '@/lib/settingsStore';
import { speakCleanHumanVoice } from '@/lib/speechSynthesis';
import {
  WORKSPACE_VOICE_COMMAND_EVENT,
  executeAndLogVoiceCommand,
  logSuccessfulVoiceCommand,
  matchVoiceCommand,
  stripVoiceWakePrefix,
  type VoiceCommandResult,
  type WorkspaceNavigationTarget,
  type WorkspaceTaskAction,
  type WorkspaceUiAction,
  type WorkspaceVoiceCommandEventDetail,
} from '@/lib/voiceCommands';
import { emitRobotEvent } from '@/hooks/useRobotStateController';
import {
  extractTranscriptFromResults,
  isSpeechRecognitionSupported,
} from '@/components/voice/VoiceInputButton';
import { classifyAndroidAppDirectRequest } from '@/lib/androidAppLaunchShortcut';

export const VOICE_COMMAND_TOGGLE_EVENT = 'manus_toggle_voice_command_mode';
export const VOICE_COMMAND_START_EVENT = 'manus_start_voice_command_mode';
export const VOICE_COMMAND_STOP_EVENT = 'manus_stop_voice_command_mode';
export const VOICE_COMMAND_STATE_EVENT = 'manus_voice_command_state';
export const SIDEBAR_SEARCH_OPEN_EVENT = 'manus_open_sidebar_search';

export interface WorkspaceVoiceCommandHandlers {
  onStartTask: (prompt: string, options?: any) => void | Promise<void>;
  onNewTask: () => void;
  onPauseTask?: () => void | boolean | Promise<void | boolean>;
  onResumeTask?: () => void | boolean | Promise<void | boolean>;
  onStopTask?: () => void;
  onExportChat?: (format: ChatExportFormat) => void | Promise<void>;
  onNavigate: (path: string) => void;
  onGoBack: () => void;
  onOpenPanel: (panel: Exclude<ActiveWorkspacePanel, null>) => void;
  onClosePanel: () => void;
  onSetHistoryTab?: (tab: 'sessions' | 'all' | 'photos' | 'videos' | 'docs') => void;
  onSetSettingsTab?: (
    tab: 'general' | 'robot' | 'ai' | 'personalization' | 'voice' | 'data' | 'about'
  ) => void;
  onOpenSidebar: () => void;
  onCloseSidebar: () => void;
  onToggleSidebar: () => void;
  onSetTheme: (theme: 'light' | 'dark') => void;
  onToggleTheme: () => void;
  onOpenSearch?: (query?: string) => void;
  onStopListening?: () => void;
}

/**
 * Pure dispatcher that routes a matched workspace VoiceCommandResult
 * to the appropriate workspace navigation, task initiation, or UI handler.
 */
export function dispatchWorkspaceVoiceCommandAction(
  cmd: VoiceCommandResult,
  handlers: WorkspaceVoiceCommandHandlers
): boolean {
  if (!cmd || !cmd.matched) return false;

  if (cmd.action === 'workspace_navigate') {
    const target = cmd.parameters?.target as WorkspaceNavigationTarget | undefined;
    switch (target) {
      case 'home':
        handlers.onClosePanel();
        handlers.onNavigate('/');
        return true;
      case 'history': {
        const tab = (cmd.parameters?.tab || 'sessions') as
          | 'sessions'
          | 'all'
          | 'photos'
          | 'videos'
          | 'docs';
        handlers.onSetHistoryTab?.(tab);
        handlers.onOpenPanel('history');
        return true;
      }
      case 'settings': {
        const tab = (cmd.parameters?.tab || 'general') as
          | 'general'
          | 'robot'
          | 'ai'
          | 'personalization'
          | 'voice'
          | 'data'
          | 'about';
        handlers.onSetSettingsTab?.(tab);
        handlers.onOpenPanel('settings');
        return true;
      }
      case 'connectors':
        handlers.onOpenPanel('connectors');
        return true;
      case 'plugins':
        handlers.onOpenPanel('plugins');
        return true;
      case 'analytics':
        handlers.onOpenPanel('analytics');
        return true;
      case 'scheduled':
        handlers.onClosePanel();
        handlers.onNavigate('/scheduled');
        return true;
      case 'images':
        handlers.onClosePanel();
        handlers.onNavigate('/images');
        return true;
      case 'search': {
        const query = typeof cmd.parameters?.query === 'string' ? cmd.parameters.query : '';
        handlers.onOpenSidebar();
        handlers.onOpenSearch?.(query);
        return true;
      }
      default:
        return false;
    }
  }

  if (cmd.action === 'workspace_task') {
    const taskAction = cmd.parameters?.taskAction as WorkspaceTaskAction | undefined;
    switch (taskAction) {
      case 'initiate_task': {
        const prompt = typeof cmd.parameters?.prompt === 'string' ? cmd.parameters.prompt.trim() : '';
        if (!prompt) return false;
        handlers.onClosePanel();
        void handlers.onStartTask(prompt, cmd.parameters?.options || {});
        return true;
      }
      case 'new_task':
        handlers.onNewTask();
        return true;
      case 'pause_task':
        void handlers.onPauseTask?.();
        return true;
      case 'resume_task':
        void handlers.onResumeTask?.();
        return true;
      case 'stop_task':
        handlers.onStopTask?.();
        return true;
      case 'export_chat': {
        const format = (cmd.parameters?.format || 'json') as ChatExportFormat;
        void handlers.onExportChat?.(format);
        return true;
      }
      default:
        return false;
    }
  }

  if (cmd.action === 'workspace_ui') {
    const uiAction = cmd.parameters?.uiAction as WorkspaceUiAction | undefined;
    switch (uiAction) {
      case 'open_sidebar':
        handlers.onOpenSidebar();
        return true;
      case 'close_sidebar':
        handlers.onCloseSidebar();
        return true;
      case 'toggle_sidebar':
        handlers.onToggleSidebar();
        return true;
      case 'close_panel':
        handlers.onClosePanel();
        return true;
      case 'go_back':
        handlers.onGoBack();
        return true;
      case 'set_theme': {
        const theme = cmd.parameters?.theme === 'dark' ? 'dark' : 'light';
        handlers.onSetTheme(theme);
        return true;
      }
      case 'toggle_theme':
        handlers.onToggleTheme();
        return true;
      case 'stop_listening':
        handlers.onStopListening?.();
        return true;
      default:
        return false;
    }
  }

  return false;
}

/**
 * Resolves a finalized speech transcript spoken during hands-free workspace voice-command mode:
 * - Matches explicit navigation, task control, UI, or external commands first.
 * - Falls back to direct hands-free task initiation for natural spoken task prompts (>= 2 words or wake-prefixed).
 */
export function resolveHandsFreeVoiceTranscript(rawTranscript: string):
  | { kind: 'command'; command: VoiceCommandResult }
  | { kind: 'initiate_task'; prompt: string }
  | { kind: 'ignore' } {
  const trimmed = (rawTranscript || '').trim();
  if (!trimmed) return { kind: 'ignore' };

  // Android app launch commands and install-status questions bypass workspace
  // commands and are handled locally on-device once the task starts.
  const androidAppDirect = classifyAndroidAppDirectRequest(trimmed) !== null;
  if (androidAppDirect) return { kind: 'initiate_task', prompt: trimmed };

  const matched = matchVoiceCommand(trimmed);
  if (matched?.matched) {
    return { kind: 'command', command: matched };
  }

  const { text, hasWakeWord } = stripVoiceWakePrefix(trimmed);
  const candidate = (text || trimmed).trim();
  if (!candidate) return { kind: 'ignore' };

  const wordCount = candidate.split(/\s+/).filter(Boolean).length;
  if (hasWakeWord || wordCount >= 2) {
    return { kind: 'initiate_task', prompt: candidate };
  }

  return { kind: 'ignore' };
}

/**
 * Global Web Speech API voice-command controller for hands-free task initiation
 * and workspace navigation. Connects seamlessly into the existing Deku AI workspace
 * without altering the existing UI layout or controls.
 */
export function useVoiceCommandInterface(handlers: WorkspaceVoiceCommandHandlers) {
  const [isCommandListening, setIsCommandListening] = useState(false);
  const [lastTranscript, setLastTranscript] = useState('');
  const [lastCommand, setLastCommand] = useState<VoiceCommandResult | null>(null);

  const isSupported = isSpeechRecognitionSupported();
  const recognitionRef = useRef<any>(null);
  const isListeningRef = useRef(false);
  const isExplicitStopRef = useRef(false);
  const isRestartingRef = useRef(false);
  const rapidRestartCountRef = useRef(0);
  const lastRestartAtRef = useRef(0);
  const lastProcessedFinalRef = useRef('');

  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const emitStateEvent = useCallback(
    (listening: boolean) => {
      if (typeof window === 'undefined') return;
      window.dispatchEvent(
        new CustomEvent(VOICE_COMMAND_STATE_EVENT, {
          detail: { isListening: listening, supported: isSupported },
        })
      );
    },
    [isSupported]
  );

  const stopCommandListening = useCallback(() => {
    isExplicitStopRef.current = true;
    isListeningRef.current = false;
    isRestartingRef.current = false;
    rapidRestartCountRef.current = 0;
    lastProcessedFinalRef.current = '';

    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {}
    }

    setIsCommandListening(false);
    emitStateEvent(false);
    emitRobotEvent('VOICE_LISTENING_STOPPED');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('manus_robot_state_change', { detail: 'idle' }));
    }
  }, [emitStateEvent]);

  const executeWorkspaceCommand = useCallback(
    (cmd: VoiceCommandResult): boolean => {
      setLastCommand(cmd);
      return dispatchWorkspaceVoiceCommandAction(cmd, {
        ...handlersRef.current,
        onStopListening: () => {
          stopCommandListening();
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('manus_stop_voice_input'));
          }
          handlersRef.current.onStopListening?.();
        },
      });
    },
    [stopCommandListening]
  );

  const startCommandListening = useCallback(async () => {
    if (typeof window === 'undefined') return;
    if (isListeningRef.current) return;

    if (!window.isSecureContext) {
      toast.error('Microphone access requires HTTPS or localhost.');
      return;
    }

    try {
      const permState = await checkMicrophonePermissionState();
      if (permState === 'denied') {
        toast.error('Microphone permission is blocked in browser settings.');
        return;
      }
    } catch {}

    const SpeechRecognitionCtor =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognitionCtor) {
      toast.error('Voice commands are not supported in this browser. Please use Chrome, Edge, or Safari.');
      return;
    }

    // Stop any composer dictation instance to avoid two simultaneous SpeechRecognition sessions
    window.dispatchEvent(new CustomEvent('manus_stop_voice_input'));

    try {
      isExplicitStopRef.current = false;
      isRestartingRef.current = false;
      rapidRestartCountRef.current = 0;
      lastProcessedFinalRef.current = '';

      const recognition = new SpeechRecognitionCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      const settings = getSettings();
      const preferredLang = settings.voiceInputLanguage || 'en-US';
      recognition.lang =
        preferredLang === 'auto'
          ? typeof navigator !== 'undefined' && navigator.language
            ? navigator.language
            : 'en-US'
          : preferredLang;

      recognition.onstart = () => {
        const wasRestarting = isRestartingRef.current;
        isRestartingRef.current = false;
        isListeningRef.current = true;
        setIsCommandListening(true);
        emitStateEvent(true);
        if (!wasRestarting) {
          rapidRestartCountRef.current = 0;
          emitRobotEvent('VOICE_LISTENING_STARTED');
          window.dispatchEvent(new CustomEvent('manus_robot_state_change', { detail: 'listening' }));
          toast.info('Voice commands active — say a navigation command or task (Esc to stop)', {
            duration: 3000,
          });
        }
      };

      recognition.onresult = async (event: any) => {
        const { finalTranscript, fullTranscript } = extractTranscriptFromResults(event.results);
        if (fullTranscript) {
          setLastTranscript(fullTranscript);
        }

        const cleanFinal = finalTranscript.trim();
        if (!cleanFinal || cleanFinal === lastProcessedFinalRef.current) return;
        lastProcessedFinalRef.current = cleanFinal;
        rapidRestartCountRef.current = 0;

        const currentSettings = getSettings();
        const resolution = resolveHandsFreeVoiceTranscript(cleanFinal);

        if (resolution.kind === 'command') {
          const cmd = resolution.command;
          await executeAndLogVoiceCommand(cmd, {
            transcript: cleanFinal,
            source: 'voice_input',
          });

          toast.success(`${cmd.targetName}: ${cmd.feedbackSpeech}`, { duration: 3000 });
          speakCleanHumanVoice(cmd.feedbackSpeech, {
            volume: 1.0,
            voicePersona: currentSettings.voicePersona,
            rate: currentSettings.speechSpeed,
            pitch: currentSettings.voicePitch,
          });

          // Stop listening after initiating a task or explicit stop command so ambient audio won't re-trigger
          if (
            (cmd.action === 'workspace_task' && cmd.parameters?.taskAction === 'initiate_task') ||
            (cmd.action === 'workspace_ui' && cmd.parameters?.uiAction === 'stop_listening')
          ) {
            stopCommandListening();
          }
          return;
        }

        if (resolution.kind === 'initiate_task') {
          const prompt = resolution.prompt;
          stopCommandListening();
          logSuccessfulVoiceCommand(
            {
              action: 'workspace_task',
              targetName: 'Voice Task',
              transcript: cleanFinal,
            },
            { transcript: cleanFinal, source: 'voice_input' }
          );
          toast.success(`Starting task: ${prompt.slice(0, 60)}${prompt.length > 60 ? '...' : ''}`, {
            duration: 3000,
          });
          speakCleanHumanVoice('Starting task.', {
            volume: 1.0,
            voicePersona: currentSettings.voicePersona,
            rate: currentSettings.speechSpeed,
            pitch: currentSettings.voicePitch,
          });
          handlersRef.current.onClosePanel();
          void handlersRef.current.onStartTask(prompt, {});
        }
      };

      recognition.onerror = (event: any) => {
        if (event.error === 'no-speech' && !isExplicitStopRef.current && isListeningRef.current) {
          return;
        }
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          toast.error('Microphone permission is blocked in browser settings.');
        } else if (event.error === 'audio-capture') {
          toast.error('No microphone found or another app is using it.');
        } else if (event.error === 'network') {
          toast.error('Speech recognition requires an internet connection.');
        } else if (event.error !== 'aborted') {
          toast.error(`Voice command error: ${event.error}`);
        }
        stopCommandListening();
      };

      recognition.onend = () => {
        if (!isExplicitStopRef.current && isListeningRef.current) {
          const now = Date.now();
          if (now - lastRestartAtRef.current < 3000) {
            rapidRestartCountRef.current += 1;
          } else {
            rapidRestartCountRef.current = 1;
          }
          lastRestartAtRef.current = now;

          if (rapidRestartCountRef.current <= 5) {
            try {
              isRestartingRef.current = true;
              recognition.start();
              return;
            } catch {}
          }
        }
        stopCommandListening();
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch (err: any) {
      console.error('[VoiceCommandInterface] Failed to start:', err);
      toast.error('Could not start voice command listener.');
      stopCommandListening();
    }
  }, [emitStateEvent, stopCommandListening]);

  const toggleCommandListening = useCallback(async () => {
    if (isListeningRef.current) {
      stopCommandListening();
    } else {
      await startCommandListening();
    }
  }, [startCommandListening, stopCommandListening]);

  useEffect(() => {
    const handleWorkspaceCommandEvent = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceVoiceCommandEventDetail>).detail;
      if (!detail?.command) return;
      executeWorkspaceCommand(detail.command);
    };

    const handleToggleEvent = () => {
      void toggleCommandListening();
    };
    const handleStartEvent = () => {
      void startCommandListening();
    };
    const handleStopEvent = () => {
      if (isListeningRef.current) {
        stopCommandListening();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // Alt+Shift+V: Always toggles hands-free workspace voice-command mode from any screen
      if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        void toggleCommandListening();
        return;
      }

      // Alt+V fallback when no composer VoiceInputButton is mounted on the active route
      if (e.altKey && !e.shiftKey && e.key.toLowerCase() === 'v') {
        const hasComposerMic =
          typeof document !== 'undefined' &&
          Boolean(document.querySelector('[data-testid="voice-input-button"]'));
        if (!hasComposerMic) {
          e.preventDefault();
          void toggleCommandListening();
        }
        return;
      }

      if (e.key === 'Escape' && isListeningRef.current) {
        e.preventDefault();
        stopCommandListening();
      }
    };

    window.addEventListener(WORKSPACE_VOICE_COMMAND_EVENT, handleWorkspaceCommandEvent);
    window.addEventListener(VOICE_COMMAND_TOGGLE_EVENT, handleToggleEvent);
    window.addEventListener(VOICE_COMMAND_START_EVENT, handleStartEvent);
    window.addEventListener(VOICE_COMMAND_STOP_EVENT, handleStopEvent);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener(WORKSPACE_VOICE_COMMAND_EVENT, handleWorkspaceCommandEvent);
      window.removeEventListener(VOICE_COMMAND_TOGGLE_EVENT, handleToggleEvent);
      window.removeEventListener(VOICE_COMMAND_START_EVENT, handleStartEvent);
      window.removeEventListener(VOICE_COMMAND_STOP_EVENT, handleStopEvent);
      window.removeEventListener('keydown', handleKeyDown);
      isExplicitStopRef.current = true;
      isListeningRef.current = false;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {}
      }
    };
  }, [executeWorkspaceCommand, startCommandListening, stopCommandListening, toggleCommandListening]);

  return {
    isCommandListening,
    lastTranscript,
    lastCommand,
    isSupported,
    startCommandListening,
    stopCommandListening,
    toggleCommandListening,
    executeWorkspaceCommand,
  };
}
