import { classifyAndroidAppDirectRequest } from '@/lib/androidAppLaunchShortcut';
import React, { useState, useEffect, useRef } from 'react';
import { MicOff, ExternalLink, Phone, Camera, Smartphone } from 'lucide-react';
import { Mic } from 'pulsoicon-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { matchVoiceCommand, executeAndLogVoiceCommand, VoiceCommandResult } from '@/lib/voiceCommands';
import { speakCleanHumanVoice } from '@/lib/speechSynthesis';
import { getSettings, recordVoiceCommandHistory } from '@/lib/settingsStore';
import { emitRobotEvent } from '@/hooks/useRobotStateController';
import { emitRobotLifecycleEvent } from '@/lib/robotStateMachine';
import { robotVoiceSync } from '@/lib/robotVoiceSync';
import { MicrophonePermissionModal } from './MicrophonePermissionModal';
import { checkMicrophonePermissionState } from '@/lib/permissionsManager';
import {
  computeDynamicWaveformBars,
  isVoiceVideoSearchTriggerActive,
  normalizeVideoSearchSilenceTimeout,
  parseVoiceVideoSearchTrigger,
  setPendingVoiceVideoContext,
  type VoiceVideoSearchContext,
} from '@/lib/voiceVideoSearch';

interface VoiceInputButtonProps {
  onTranscript: (text: string) => void;
  onInterimChange?: (interim: string) => void;
  onListeningStateChange?: (isListening: boolean) => void;
  onAudioLevelChange?: (level: number) => void;
  onFrequencyDataChange?: (bands: number[]) => void;
  onWaveformBarsChange?: (bars: number[]) => void;
  onAutoSubmit?: (text: string) => void;
  onExecuteCommand?: (cmd: VoiceCommandResult) => void;
  onRequestApproval?: (cmd: VoiceCommandResult) => void;
  onVideoSearchTrigger?: (context: VoiceVideoSearchContext) => void;
  onVideoSearchTriggerActiveChange?: (active: boolean) => void;
  className?: string;
  size?: number;
  autoSubmitOnSpeech?: boolean;
  disabled?: boolean;
}

/**
 * Reduces raw Web Audio API FFT byte frequency bins into normalized visual equalizer bands [0..1].
 */
export function computeFrequencyBands(dataArray: ArrayLike<number>, bandCount = 5): number[] {
  const safeCount = Math.max(1, Math.floor(bandCount));
  const len = dataArray?.length ?? 0;
  if (len === 0) {
    return Array.from({ length: safeCount }, () => 0);
  }

  // Focus primarily on voice-active frequency bins (lower ~65% of spectrum)
  const usableBins = Math.max(safeCount, Math.min(len, Math.ceil(len * 0.65)));
  const binsPerBand = usableBins / safeCount;
  const bands: number[] = [];

  for (let b = 0; b < safeCount; b++) {
    const start = Math.floor(b * binsPerBand);
    const end = Math.max(start + 1, Math.min(len, Math.floor((b + 1) * binsPerBand)));
    let sum = 0;
    let peak = 0;
    for (let i = start; i < end; i++) {
      const value = Math.max(0, Math.min(255, Number(dataArray[i]) || 0));
      sum += value;
      if (value > peak) peak = value;
    }
    const avg = sum / (end - start);
    // Blend average and peak energy for crisp voice responsiveness
    const blended = (avg * 0.65 + peak * 0.35) / 255;
    // Slight speech-band gain + perceptual curve clamped to [0, 1]
    const normalized = blended <= 0.01 ? 0 : Math.min(1, Math.max(0, Math.pow(blended * 1.45, 0.85)));
    bands.push(Number(normalized.toFixed(3)));
  }

  return bands;
}

/**
 * Checks whether the browser supports the Web Speech API (SpeechRecognition / webkitSpeechRecognition).
 */
export function isSpeechRecognitionSupported(win: any = typeof window !== 'undefined' ? window : undefined): boolean {
  if (!win) return false;
  return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
}

/**
 * Automatically maps spoken punctuation commands into punctuation marks.
 * e.g. "question mark" -> "?", "comma" -> ",", "period" -> ".", "new line" -> "\n"
 */
export function formatSpokenPunctuation(text: string): string {
  if (!text) return '';
  return text
    .replace(/\b(?:question mark)\b/gi, '?')
    .replace(/\b(?:exclamation mark|exclamation point)\b/gi, '!')
    .replace(/\b(?:comma)\b/gi, ',')
    .replace(/\b(?:period|full stop)\b/gi, '.')
    .replace(/\b(?:colon)\b/gi, ':')
    .replace(/\b(?:semicolon)\b/gi, ';')
    .replace(/\b(?:new line|next line)\b/gi, '\n')
    .replace(/\b(?:new paragraph)\b/gi, '\n\n')
    // Clean up extra spaces before punctuation
    .replace(/\s+([,.:;?!])/g, '$1')
    // Capitalize letter after sentence enders
    .replace(/([.?!]\s+)([a-z])/g, (_, p1, p2) => p1 + p2.toUpperCase())
    .trim();
}

/**
 * Extracts and accumulates both final and interim transcripts from SpeechRecognition results.
 */
export function extractTranscriptFromResults(results: any): { finalTranscript: string; interimTranscript: string; fullTranscript: string } {
  let finalTranscript = '';
  let interimTranscript = '';

  if (!results || typeof results.length !== 'number') {
    return { finalTranscript: '', interimTranscript: '', fullTranscript: '' };
  }

  for (let i = 0; i < results.length; ++i) {
    const result = results[i];
    const text = (result?.[0]?.transcript || '').trim();
    if (!text) continue;
    if (result.isFinal) {
      finalTranscript += (finalTranscript ? ' ' : '') + text;
    } else {
      interimTranscript += (interimTranscript ? ' ' : '') + text;
    }
  }

  const rawFull = [finalTranscript, interimTranscript].filter(Boolean).join(' ').trim();
  const fullTranscript = formatSpokenPunctuation(rawFull);
  return { 
    finalTranscript: formatSpokenPunctuation(finalTranscript), 
    interimTranscript, 
    fullTranscript 
  };
}

/**
 * Combines previously typed text with newly dictated speech transcript.
 */
export function formatSpeechAutoFill(baseText: string, dictatedText: string): string {
  const base = (baseText || '').trim();
  const dictated = (dictatedText || '').trim();
  if (!base) return dictated;
  if (!dictated) return base;
  return `${base} ${dictated}`;
}

export function VoiceInputButton({
  onTranscript,
  onInterimChange,
  onListeningStateChange,
  onAudioLevelChange,
  onFrequencyDataChange,
  onWaveformBarsChange,
  onAutoSubmit,
  onExecuteCommand,
  onRequestApproval,
  onVideoSearchTrigger,
  onVideoSearchTriggerActiveChange,
  className,
  size = 18,
  autoSubmitOnSpeech = false,
  disabled = false,
}: VoiceInputButtonProps) {
  const [isListening, setIsListening] = useState(false);
  const [isVideoSearchActive, setIsVideoSearchActive] = useState(false);
  const [showPermissionModal, setShowPermissionModal] = useState(false);
  const [audioLevel, setAudioLevel] = useState<number>(0);
  const recognitionRef = useRef<any>(null);
  const isListeningRef = useRef<boolean>(false);
  const videoSearchActiveRef = useRef<boolean>(false);
  const isExplicitStopRef = useRef<boolean>(false);
  const isRestartingRef = useRef<boolean>(false);
  const rapidRestartCountRef = useRef<number>(0);
  const lastRestartAtRef = useRef<number>(0);
  const sessionCommittedTranscriptRef = useRef<string>('');
  const currentTurnFinalRef = useRef<string>('');
  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const silenceTimerRef = useRef<any>(null);
  const videoSearchSilenceTimerRef = useRef<any>(null);
  const lastVideoSearchSpeechResetRef = useRef<number>(0);
  const lastTranscriptRef = useRef<string>('');
  const speechSupported = isSpeechRecognitionSupported();

  // Keep latest callbacks in a ref so active SpeechRecognition handlers never invoke stale closures
  const callbacksRef = useRef({
    onTranscript,
    onInterimChange,
    onListeningStateChange,
    onAudioLevelChange,
    onFrequencyDataChange,
    onWaveformBarsChange,
    onAutoSubmit,
    onExecuteCommand,
    onRequestApproval,
    onVideoSearchTrigger,
    onVideoSearchTriggerActiveChange,
    autoSubmitOnSpeech,
  });
  callbacksRef.current = {
    onTranscript,
    onInterimChange,
    onListeningStateChange,
    onAudioLevelChange,
    onFrequencyDataChange,
    onWaveformBarsChange,
    onAutoSubmit,
    onExecuteCommand,
    onRequestApproval,
    onVideoSearchTrigger,
    onVideoSearchTriggerActiveChange,
    autoSubmitOnSpeech,
  };

  const clearVideoSearchSilenceTimer = () => {
    if (videoSearchSilenceTimerRef.current) {
      clearTimeout(videoSearchSilenceTimerRef.current);
      videoSearchSilenceTimerRef.current = null;
    }
  };

  const clearSilenceTimer = () => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    clearVideoSearchSilenceTimer();
  };

  const stopAudioMeter = () => {
    clearSilenceTimer();
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(t => t.stop());
      mediaStreamRef.current = null;
    }
    if (audioContextRef.current) {
      try {
        audioContextRef.current.close();
      } catch {}
      audioContextRef.current = null;
    }
    setAudioLevel(0);
    callbacksRef.current.onAudioLevelChange?.(0);
    callbacksRef.current.onFrequencyDataChange?.([0, 0, 0, 0, 0]);
    callbacksRef.current.onWaveformBarsChange?.([]);
  };

  const updateVideoSearchActive = (active: boolean) => {
    if (videoSearchActiveRef.current !== active) {
      videoSearchActiveRef.current = active;
      setIsVideoSearchActive(active);
      callbacksRef.current.onVideoSearchTriggerActiveChange?.(active);
    }
    if (!active) {
      clearVideoSearchSilenceTimer();
    }
  };

  const stopListening = () => {
    isExplicitStopRef.current = true;
    isListeningRef.current = false;
    isRestartingRef.current = false;
    rapidRestartCountRef.current = 0;
    sessionCommittedTranscriptRef.current = '';
    currentTurnFinalRef.current = '';
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {}
    }
    stopAudioMeter();
    setIsListening(false);
    updateVideoSearchActive(false);
    callbacksRef.current.onListeningStateChange?.(false);
    callbacksRef.current.onInterimChange?.('');
    robotVoiceSync.stopListening();
    emitRobotEvent('VOICE_LISTENING_STOPPED');
  };

  const scheduleVideoSearchSilenceTimeout = () => {
    clearVideoSearchSilenceTimer();
    if (!videoSearchActiveRef.current || !isListeningRef.current) return;
    const timeoutSec = normalizeVideoSearchSilenceTimeout(getSettings().videoSearchSilenceTimeout);
    videoSearchSilenceTimerRef.current = setTimeout(() => {
      if (isListeningRef.current && videoSearchActiveRef.current) {
        stopListening();
        toast.info(`Video search listening stopped after ${timeoutSec}s of silence`, {
          duration: 3000,
        });
      }
    }, timeoutSec * 1000);
  };

  const startAudioMeter = async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      audioContextRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.68;
      source.connect(analyser);
      const freqDataArray = new Uint8Array(analyser.frequencyBinCount);
      const timeDomainArray = new Uint8Array(analyser.fftSize);
      let lastEmitTimestamp = 0;

      const checkVolume = (frameTime = performance.now()) => {
        if (!analyser) return;
        analyser.getByteFrequencyData(freqDataArray);
        analyser.getByteTimeDomainData(timeDomainArray);
        let sum = 0;
        for (let i = 0; i < freqDataArray.length; i++) {
          sum += freqDataArray[i];
        }
        const avg = sum / freqDataArray.length;
        const normalized = Math.min(1.0, Math.max(0, (avg / 128) * 1.55));

        // Commit React updates at ~30fps (~33ms) while DynamicVoiceWaveform canvas interpolates at 60/90/120fps
        if (frameTime - lastEmitTimestamp >= 33) {
          lastEmitTimestamp = frameTime;
          setAudioLevel(normalized);
          robotVoiceSync.updateListeningLevel(normalized);
          callbacksRef.current.onAudioLevelChange?.(normalized);
          callbacksRef.current.onFrequencyDataChange?.(computeFrequencyBands(freqDataArray, 5));
          callbacksRef.current.onWaveformBarsChange?.(computeDynamicWaveformBars(freqDataArray, timeDomainArray, 24));
        }

        // Reset video-search silence timeout when active microphone speech is detected
        if (videoSearchActiveRef.current && normalized >= 0.08) {
          const now = Date.now();
          if (now - lastVideoSearchSpeechResetRef.current > 350) {
            lastVideoSearchSpeechResetRef.current = now;
            scheduleVideoSearchSilenceTimeout();
          }
        }

        animationFrameRef.current = requestAnimationFrame(checkVolume);
      };
      checkVolume();
    } catch {
      // Audio level meter is an enhancement; gracefully fallback
    }
  };

  const toggleListeningRef = useRef<() => void>(() => {});

  useEffect(() => {
    const handleStopEvent = () => {
      if (isListeningRef.current) {
        stopListening();
      }
    };
    const handleToggleEvent = () => {
      toggleListeningRef.current();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      // Alt+V shortcut to toggle voice typing
      if (e.altKey && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        toggleListeningRef.current();
      } else if (e.key === 'Escape' && isListeningRef.current) {
        e.preventDefault();
        stopListening();
      }
    };

    window.addEventListener('manus_stop_voice_input', handleStopEvent);
    window.addEventListener('manus_toggle_voice_input', handleToggleEvent);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('manus_stop_voice_input', handleStopEvent);
      window.removeEventListener('manus_toggle_voice_input', handleToggleEvent);
      window.removeEventListener('keydown', handleKeyDown);
      isExplicitStopRef.current = true;
      isListeningRef.current = false;
      stopAudioMeter();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {}
      }
    };
  }, []);

  // Automatically stop dictation if the composer becomes disabled (e.g. while assistant is streaming)
  useEffect(() => {
    if (disabled && isListeningRef.current) {
      stopListening();
    }
  }, [disabled]);

  const toggleListening = async () => {
    if (typeof window === 'undefined' || disabled) return;

    if (isListeningRef.current || isListening) {
      stopListening();
      return;
    }

    // Check secure context
    if (!window.isSecureContext) {
      toast.error('Microphone access requires HTTPS or localhost.');
      return;
    }

    // Check if permission is known to be denied
    try {
      const permState = await checkMicrophonePermissionState();
      if (permState === 'denied') {
        toast.error('Microphone permission is blocked in browser settings.');
        return;
      }
    } catch {}

    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      // If SpeechRecognition is missing, test getUserMedia or inform user
      if (!navigator.mediaDevices?.getUserMedia) {
        toast.error('Voice recognition is not supported in this browser. Please use Chrome, Edge, or Safari.');
        return;
      }

      // Check if getUserMedia can be requested
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
        toast.info('Audio recording is supported. For live speech dictation, Chrome or Edge is recommended.');
      } catch (e: any) {
        toast.error('Microphone permission is blocked in browser settings.');
      }
      return;
    }

    try {
      isExplicitStopRef.current = false;
      isRestartingRef.current = false;
      sessionCommittedTranscriptRef.current = '';
      currentTurnFinalRef.current = '';
      lastTranscriptRef.current = '';

      const recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      const settings = getSettings();
      const preferredLang = settings.voiceInputLanguage || 'en-US';
      const actualLang = preferredLang === 'auto'
        ? (typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US')
        : preferredLang;

      recognition.lang = actualLang;

      recognition.onstart = () => {
        const wasRestarting = isRestartingRef.current;
        isRestartingRef.current = false;
        isListeningRef.current = true;
        setIsListening(true);
        if (!wasRestarting) {
          rapidRestartCountRef.current = 0;
          callbacksRef.current.onListeningStateChange?.(true);
          robotVoiceSync.startListening();
          emitRobotEvent('VOICE_LISTENING_STARTED');
          startAudioMeter();
          toast.info('🎙️ Listening... Speak your prompt', { duration: 2500 });
        }
      };

      recognition.onresult = async (event: any) => {
        const { finalTranscript, interimTranscript, fullTranscript } = extractTranscriptFromResults(event.results);

        if (!fullTranscript && !interimTranscript) return;

        rapidRestartCountRef.current = 0;
        currentTurnFinalRef.current = finalTranscript;
        const combinedFullTranscript = [
          sessionCommittedTranscriptRef.current,
          fullTranscript,
        ]
          .filter(Boolean)
          .join(' ')
          .trim();

        const combinedFinalTranscript = [
          sessionCommittedTranscriptRef.current,
          finalTranscript,
        ]
          .filter(Boolean)
          .join(' ')
          .trim();

        // Provide real-time live transcription to input area (auto-filling)
        if (combinedFullTranscript) {
          callbacksRef.current.onTranscript(combinedFullTranscript);
          const videoTriggerActive = isVoiceVideoSearchTriggerActive(combinedFullTranscript);
          updateVideoSearchActive(videoTriggerActive);
          if (videoTriggerActive) {
            scheduleVideoSearchSilenceTimeout();
          }
        } else {
          updateVideoSearchActive(false);
        }
        if (callbacksRef.current.onInterimChange) {
          callbacksRef.current.onInterimChange(interimTranscript || combinedFullTranscript);
        }

        if (finalTranscript.trim()) {
          const transcript = combinedFinalTranscript || finalTranscript.trim();
          const currentSettings = getSettings();
          const policy = currentSettings.toolApprovalPolicy || 'ask_sensitive';

          // Check for voice-activated video search trigger first so spoken video queries
          // set the exact query context for RTIE `expandVideoSearchQuery` instead of
          // being hijacked into external popups or waiting 7s for silence.
          const videoSearchTrigger = parseVoiceVideoSearchTrigger(transcript);
          if (videoSearchTrigger.triggered && videoSearchTrigger.queryContext) {
            setPendingVoiceVideoContext(videoSearchTrigger);
            recordVoiceCommandHistory({
              transcript,
              action: 'video_search',
              targetName: videoSearchTrigger.rawTopic || videoSearchTrigger.queryContext,
              source: 'voice_input',
            });
            callbacksRef.current.onTranscript(videoSearchTrigger.queryContext);
            clearSilenceTimer();
            stopListening();
            toast.info(`Searching videos: ${videoSearchTrigger.rawTopic}`, { duration: 2500 });
            callbacksRef.current.onVideoSearchTrigger?.(videoSearchTrigger);
            if (callbacksRef.current.onAutoSubmit) {
              callbacksRef.current.onAutoSubmit(videoSearchTrigger.queryContext);
            }
            return;
          }

          // Check for workspace navigation, task initiation, and voice/device commands.
          // Android app launch / app-info requests must reach the local app launcher,
          // not a workspace command that happens to share the word "open".
          const isAndroidAppRequest = classifyAndroidAppDirectRequest(transcript) !== null;
          const cmd = isAndroidAppRequest ? null : matchVoiceCommand(finalTranscript.trim());
          if (cmd && cmd.matched) {
            const isWorkspaceCommand =
              cmd.action === 'workspace_navigate' ||
              cmd.action === 'workspace_task' ||
              cmd.action === 'workspace_ui';

            const needsApproval =
              !isWorkspaceCommand &&
              (policy === 'ask_all' ||
                (policy === 'ask_sensitive' && cmd.riskLevel === 'sensitive'));

            if (needsApproval && callbacksRef.current.onRequestApproval) {
              toast.info(`Approval required for ${cmd.targetName}`);
              callbacksRef.current.onRequestApproval(cmd);
              return;
            }

            if (isWorkspaceCommand) {
              clearSilenceTimer();
              lastTranscriptRef.current = '';
              callbacksRef.current.onTranscript('');
              stopListening();
            }

            await executeAndLogVoiceCommand(cmd, {
              transcript: finalTranscript.trim(),
              source: 'voice_input',
            });

            toast.success(`${cmd.targetName}: ${cmd.feedbackSpeech}`, {
              icon: cmd.action === 'phone_call' ? <Phone size={16} /> : <ExternalLink size={16} />,
              duration: 4000,
            });

            speakCleanHumanVoice(cmd.feedbackSpeech, {
              volume: 1.0,
              voicePersona: currentSettings.voicePersona,
              rate: currentSettings.speechSpeed,
              pitch: currentSettings.voicePitch,
            });

            callbacksRef.current.onExecuteCommand?.(cmd);
            return;
          }

          const shouldAutoSubmit = callbacksRef.current.autoSubmitOnSpeech || currentSettings.enableHandsFreeVoice;
          if (shouldAutoSubmit && callbacksRef.current.onAutoSubmit) {
            clearSilenceTimer();
            callbacksRef.current.onAutoSubmit(transcript);
            return;
          }

          // If auto-submit on silence is enabled, start silence timer (defaults to 7s)
          const autoSubmitAfterSilence = currentSettings.autoSubmitVoiceAfterSilence ?? true;
          const silenceDelaySeconds = currentSettings.autoSubmitSilenceDelay ?? 7;
          const silenceDelayMs = silenceDelaySeconds * 1000;
          lastTranscriptRef.current = transcript;

          if (autoSubmitAfterSilence && callbacksRef.current.onAutoSubmit && lastTranscriptRef.current.trim()) {
            clearSilenceTimer();
            silenceTimerRef.current = setTimeout(() => {
              const textToSend = lastTranscriptRef.current.trim();
              if (textToSend) {
                toast.info(`Auto-submitted prompt after ${silenceDelaySeconds}s of silence`);
                if (recognitionRef.current) {
                  isExplicitStopRef.current = true;
                  isListeningRef.current = false;
                  try {
                    recognitionRef.current.stop();
                  } catch {}
                }
                stopAudioMeter();
                setIsListening(false);
                callbacksRef.current.onListeningStateChange?.(false);
                callbacksRef.current.onAutoSubmit?.(textToSend);
              }
            }, silenceDelayMs);
          }
        }
      };

      recognition.onerror = (event: any) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          console.warn('[Voice Recognition] Permission blocked:', event.error);
          toast.error('Microphone permission is blocked in browser settings.');
          robotVoiceSync.stopListening();
          emitRobotLifecycleEvent({ type: 'TASK_FAILED', detail: 'Microphone permission blocked' });
        } else if (event.error === 'audio-capture') {
          console.warn('[Voice Recognition] Audio capture error:', event.error);
          toast.error('No microphone found or another app is using it.');
          robotVoiceSync.stopListening();
          emitRobotLifecycleEvent({ type: 'TASK_FAILED', detail: 'Audio capture error' });
        } else if (event.error === 'network') {
          console.warn('[Voice Recognition] Network error:', event.error);
          toast.error('Speech recognition requires an internet connection. Please try again.');
          robotVoiceSync.stopListening();
          emitRobotLifecycleEvent({ type: 'TASK_FAILED', detail: 'Speech recognition network error' });
        } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
          console.warn('[Voice Recognition]', event.error);
          toast.error(`Microphone error: ${event.error}`);
          robotVoiceSync.stopListening();
          emitRobotLifecycleEvent({ type: 'TASK_FAILED', detail: `Microphone error: ${event.error}` });
        } else {
          if (event.error === 'no-speech' && !isExplicitStopRef.current && isListeningRef.current) {
            // Keep session alive through brief silence
            return;
          }
          robotVoiceSync.stopListening();
        }
        isExplicitStopRef.current = true;
        isListeningRef.current = false;
        stopAudioMeter();
        setIsListening(false);
        updateVideoSearchActive(false);
        callbacksRef.current.onListeningStateChange?.(false);
        callbacksRef.current.onInterimChange?.('');
      };

      recognition.onend = () => {
        // If the user didn't explicitly stop listening, auto-restart to prevent silent pause cutoff
        if (!isExplicitStopRef.current && isListeningRef.current) {
          const now = Date.now();
          if (now - lastRestartAtRef.current < 3000) {
            rapidRestartCountRef.current += 1;
          } else {
            rapidRestartCountRef.current = 1;
          }
          lastRestartAtRef.current = now;

          if (currentTurnFinalRef.current.trim()) {
            sessionCommittedTranscriptRef.current = [
              sessionCommittedTranscriptRef.current,
              currentTurnFinalRef.current.trim(),
            ]
              .filter(Boolean)
              .join(' ')
              .trim();
            currentTurnFinalRef.current = '';
          }

          if (rapidRestartCountRef.current <= 5) {
            try {
              isRestartingRef.current = true;
              recognition.start();
              return;
            } catch {}
          }
        }

        isListeningRef.current = false;
        stopAudioMeter();
        setIsListening(false);
        updateVideoSearchActive(false);
        callbacksRef.current.onListeningStateChange?.(false);
        callbacksRef.current.onInterimChange?.('');
        robotVoiceSync.stopListening();
        emitRobotEvent('VOICE_LISTENING_STOPPED');
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch (err: any) {
      console.error('Speech recognition error:', err);
      if (err?.name === 'NotAllowedError' || err?.message?.includes('denied') || err?.message?.includes('not-allowed')) {
        toast.error('Microphone permission is blocked in browser settings.');
      } else {
        toast.error('Could not start microphone');
      }
      isListeningRef.current = false;
      stopAudioMeter();
      setIsListening(false);
      callbacksRef.current.onListeningStateChange?.(false);
      callbacksRef.current.onInterimChange?.('');
      robotVoiceSync.stopListening();
      emitRobotLifecycleEvent({ type: 'TASK_FAILED', detail: 'Could not start microphone' });
    }
  };

  toggleListeningRef.current = toggleListening;

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        data-testid="voice-input-button"
        data-listening={isListening ? 'true' : 'false'}
        data-speech-supported={speechSupported ? 'true' : 'false'}
        data-video-search-trigger={isListening && isVideoSearchActive ? 'true' : 'false'}
        onClick={toggleListening}
        aria-pressed={isListening}
        aria-label={isListening ? 'Stop voice recording' : 'Voice-to-text input (Speak your prompt)'}
        title={isListening ? 'Listening... click to stop (Esc)' : 'Voice-to-text input: Speak your prompt instead of typing (Alt+V)'}
        className={cn(
          "manus-mic-button relative flex items-center justify-center rounded-full transition-all cursor-pointer shrink-0 active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed",
          isListening
            ? "bg-[#000000] text-[#FFFFFF] dark:bg-[#FFFFFF] dark:text-[#000000] shadow-md ring-2 ring-[#333333] dark:ring-[#E0E0E0]"
            : "hover:bg-[#F2F2F2] dark:hover:bg-[#171717] text-[#000000] dark:text-[#FFFFFF]",
          className
        )}
      >
        {isListening && (
          <span 
            className="absolute inset-0 rounded-full bg-[#000000]/20 dark:bg-[#FFFFFF]/20 animate-ping pointer-events-none"
            style={{
              transform: `scale(${1 + audioLevel * 0.5})`,
              opacity: 0.3 + audioLevel * 0.7
            }}
          />
        )}
        {isListening ? (
          <MicOff size={size} className="shrink-0 relative z-10" />
        ) : (
          <Mic size={size} className="shrink-0 relative z-10" />
        )}
      </button>
    </>
  );
}

