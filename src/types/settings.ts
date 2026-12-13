export type AppTheme = 'light' | 'dark' | 'system';
export type ViewDensity = 'compact' | 'spacious';
export type AppMode = 'chat' | 'work';
export type AppLanguage = 'en' | 'hi' | 'es' | 'fr' | 'de' | 'ja' | 'zh';
export type ResponseTone = 'balanced' | 'concise' | 'professional' | 'creative' | 'academic';
export type VoicePersona = 'alloy' | 'echo' | 'fable' | 'onyx' | 'nova' | 'shimmer' | 'marcus' | 'tintin' | 'guy';

export interface VoiceCommandHistoryEntry {
  id: string;
  transcript: string;
  action: string;
  targetName: string;
  url?: string;
  executedAt: string;
  source?: 'voice_input' | 'voice_call' | 'approval' | 'prompt';
}

export interface UserSettings {
  // General
  theme: AppTheme;
  viewDensity?: ViewDensity;
  defaultMode: AppMode;
  language: AppLanguage;
  soundEffects: boolean;
  reducedMotion: boolean;
  autoScrollToResults?: boolean;

  // Robot appearance and animation
  robotState: string;
  robotShape: string;
  robotTheme: number;
  robotSpeed: number;
  robotSeed: number;
  robotPaused: boolean;
  robotInteractive: boolean;
  robotAntenna: boolean;
  robotFloorShadow: boolean;
  robotCloudSync: boolean;

  // AI & Intelligence
  defaultModel: string;
  temperature: number; // 0.0 to 1.0
  enableWebSearch: boolean;
  enableCodeSandbox: boolean;
  deepResearchMode: boolean;
  streamingSpeed: 'normal' | 'fast' | 'instant';
  openRouterApiKey?: string;
  workModeApiKey?: string;

  // Personalization
  userName: string;
  userRole: string;
  aboutUser: string;
  customInstructions: string;
  responseTone: ResponseTone;

  // Voice & Audio
  voicePersona: VoicePersona;
  voiceInputLanguage?: string; // BCP-47 language tag for voice-to-text input (e.g., 'en-US', 'hi-IN', 'es-ES', 'fr-FR', 'auto')
  speechSpeed: number; // 0.75, 1.0, 1.25, 1.5
  voicePitch: number; // 0.5 to 1.5 (default: 1.0)
  enableAudioFilter: boolean; // audio processing filter for noise reduction & clarity
  autoPlayAudio: boolean; // Auto-play audio playback on Gemini responses
  enableHandsFreeVoice?: boolean; // Mic input immediately sends to Gemini and plays audio
  autoSubmitVoiceAfterSilence?: boolean; // Automatically submit speech to AI if user remains silent for > 7s
  autoSubmitSilenceDelay?: number; // Inactivity delay in seconds (default: 7)
  videoSearchSilenceTimeout?: number; // Automatically stop video search listening mode after N seconds of silence (default: 5)
  voiceCommandHistory?: VoiceCommandHistoryEntry[]; // Last 5 successful voice commands for user review

  // Security, Authorization & Permissions
  toolApprovalPolicy?: 'ask_all' | 'ask_sensitive' | 'auto_approve';
  /** Experimental: let the chat model call tools in a client-owned loop (default off). */
  enableAgentToolLoop?: boolean;
  enableBackgroundNotifications?: boolean;
  enablePhoneCommands?: boolean;

  // Performance & Rendering
  ultraLiteMode?: boolean; // Manual toggle for 2GB RAM Android Ultra-Lite Performance Engine
  performanceProfile?: 'auto' | 'ultra-lite' | 'saver' | 'balanced'; // Automatic or manual profile selection
  experimentalFrameRateBoost?: boolean; // Unlocks 120 FPS+ high refresh rate WebGL rendering and canvas visualizers
  frameRateTarget?: number; // Target frame rate (e.g., 60, 90, 120, 144)

  // System / Updated
  lastUpdated?: string;
}
