import React, { useRef, useEffect, useState } from 'react';
import { emitRobotLifecycleEvent } from '@/lib/robotStateMachine';
import { 
  Mic, 
  Globe, 
  MousePointer2, 
  FileCode, 
  Check, 
  RotateCcw,
  Workflow,
  Gauge,
  Brain,
  X,
  FileText,
  Upload,
  AtSign,
  Plug,
  Settings,
  Zap,
  AlertCircle,
  RotateCw,
  MoreVertical,
  BookOpen,
  ChevronRight,
  Gamepad2,
  Image as ImageIcon,
  Telescope
} from 'lucide-react';
import { Plus, Search, ChevronUp, ChevronDown } from 'pulsoicon-react';
import { ConnectorsPopupMenu } from '../chat/ConnectorsPopupMenu';
import {
  ComposerAttachmentPreview,
  MessageAttachmentCards,
} from '../chat/ComposerAttachmentPreview';
import {
  buildAttachmentsMessagePayload,
  extractAllUserImageAttachments,
  extractMessageAttachmentsMeta,
  useComposerAttachments,
} from '@/hooks/useComposerAttachments';
import { StudyModeHeader } from '../study/StudyModeHeader';
import { sanitizeAssistantResponse } from '@/lib/responseSanitizer';
import { StudySourcePickerModal } from '../study/StudySourcePickerModal';
import {
  toggleConnectorEnabledOnBackend,
  useActiveConnectors,
  useEnabledConnectors,
  type ActiveConnector,
} from '@/lib/activeConnectors';
import {
  buildIsolatedStudyMessagePayload,
  createInitialToolStates,
  type ChatToolId,
  type ChatToolRuntimeState,
  type StudySelectedSource,
} from '@/lib/toolRegistry';
import { CONNECTOR_CATALOG } from '../connectors/ConnectorsStorePanel';
import { Virtuoso, VirtuosoHandle } from 'react-virtuoso';
import { saveSharedFileToLibrary } from '@/lib/libraryStore';
import { readFileForAI, formatFileSize } from '@/lib/fileValidation';
import { cn } from '@/lib/utils';
import { hasActiveTextSelection } from '@/lib/clipboard';
import { ManusLogo } from '../layout/Logo';
import { MarkdownRenderer } from './MarkdownRenderer';
import { AssistantEditorialVisuals } from './PremiumResponseVisuals';
import { FileAttachments } from './FileAttachments';
import { PlusMenu } from '../chat/PlusMenu';
import {
  INITIAL_COMPOSER_MENU_NAV_STATE,
  closeAllComposerMenusState,
  goBackComposerMenuState,
  hasPreviousComposerMenu,
  openConnectorsMenuState,
  setConnectorsMenuOpenState,
  setConnectorsStoreOpenState,
  setPlusMenuOpenState,
} from '@/lib/composerMenuNavigation';
import {
  DynamicComposerActionButton,
  claimLiveVoiceSession,
  releaseLiveVoiceSession,
} from '../chat/DynamicComposerActionButton';
import {
  isMessageNonWhitespace,
  sanitizeComposerMessage,
  validateComposerMessage,
} from '@/lib/messageValidation';
import { ConversationActionBar } from './ConversationActionBar';
import { extractMessageEmojiReactions } from '@/lib/messageReactions';
import { MessageContextMenu, SelectTextModal, ContextMenuAnchor, useMessageLongPressController } from './MessageContextMenu';
import { HighlightToNotesPopover } from './HighlightToNotesPopover';
import { MessageEditController } from './MessageEditController';
import { WritingBlock } from './WritingBlock';
import { detectWritingBlock } from '@/lib/writingDetector';
import { VoiceInputButton, formatSpeechAutoFill } from '../voice/VoiceInputButton';
import { VoiceTranscriptionIndicator } from '../voice/VoiceTranscriptionIndicator';
import { DynamicVoiceWaveform } from '../voice/DynamicVoiceWaveform';
import { normalizeVideoSearchSilenceTimeout } from '@/lib/voiceVideoSearch';
import { getSettings } from '@/lib/settingsStore';
import { SourceCitations, parseSourcesFromMarkdown, resolveMessageSourcesAndQueries } from './SourceCitations';
import { WeatherWidgetCard } from './WeatherWidgetCard';
import { ToolApprovalCard } from './ToolApprovalCard';
import { AgentToolApprovalPrompt } from './AgentToolApprovalPrompt';
import { extractWeatherQuery, fetchWeatherByCity, WeatherData } from '@/lib/weatherService';
import { executeAndLogVoiceCommand, VoiceCommandResult } from '@/lib/voiceCommands';
import { WorkspaceToolCard } from '../workspace/WorkspaceToolCard';
import { GoogleSheetsDataGridCard } from '../workspace/GoogleSheetsDataGridCard';
import { GmailRecentEmailsCard } from '../workspace/GmailRecentEmailsCard';
import { GoogleDriveSelectorCard } from '../workspace/GoogleDriveSelectorCard';
import { GoogleDriveFileItem } from '@/lib/workspaceTools';
import { WorkspaceMentionPicker, WORKSPACE_CONNECTOR_OPTIONS, WorkspaceConnectorOption } from '../chat/WorkspaceMentionPicker';
import { fetchWorkspaceContextSummary } from '@/lib/workspaceContextService';
import { Step } from '@/hooks/useAgentTask';
import { AgentActivityEvent } from '@/lib/agentActivityTracker';
import { MemoryUpdatedIndicator } from './MemoryUpdatedIndicator';
import { TaskSuccessCheckmark } from './TaskSuccessCheckmark';
import { gsap } from 'gsap';
import { useReducedMotion } from 'framer-motion';
import { toast } from 'sonner';
import {
  WORKSPACE_REDUCED_MOTION_VARIANTS,
} from '@/lib/panelMotion';
import {
  CHAT_VIEW_AUTOSAVE_INTERVAL_MS,
  getChatViewDraft,
  saveChatViewDraft,
  clearChatViewDraft,
} from '@/lib/draftStorage';
import { ChatExportFormat, exportChatSession } from '@/lib/chatExport';
import { WRITING_ASSISTANT_GUIDANCE } from '@/lib/writingAssistant';
import {
  BoundedLRUCache,
  deduplicateInFlightRequest,
  getActivePerformanceProfile,
  getVirtualizationBudget,
  recordScrollFrameDuration,
  scheduleDebouncedStorageWrite,
} from '@/lib/performanceEngine';
import { useUltraLiteImage } from '@/hooks/useUltraLiteImage';
import {
  deduplicateDisplayMessages,
} from '@/lib/messageGrouping';
import {
  useMessageGroups,
  type MessageGroupItemMeta,
} from '@/hooks/useMessageGroups';
import {
  formatExactTimestamp,
  formatRelativeTimestamp,
  toIsoTimestamp,
  useRelativeTimeNow,
} from '@/lib/relativeTime';
import {
  attachTapScrollDisambiguation,
  createActionTapGuard,
  getScreenScrollPosition,
  saveScreenScrollPosition,
} from '@/lib/touchOptimization';

// Lazy-load heavy chart, map, Drive picker, connector store, Sketch, and Game Studio modals
const SketchWorkspaceModal = React.lazy(() => import('../tools/SketchWorkspaceModal'));
const GameStudioWorkspace = React.lazy(() => import('../tools/GameStudioWorkspace'));
const VoiceCallModal = React.lazy(() =>
  import('../voice/VoiceCallModal').then((module) => ({ default: module.VoiceCallModal }))
);
const ChartResult = React.lazy(() =>
  import('./ChartResult').then((m) => ({ default: m.ChartResult }))
);
const GoogleDrivePickerModal = React.lazy(() =>
  import('../workspace/GoogleDrivePickerModal').then((m) => ({ default: m.GoogleDrivePickerModal }))
);
const ConnectorsStorePanel = React.lazy(() =>
  import('../connectors/ConnectorsStorePanel').then((m) => ({ default: m.ConnectorsStorePanel }))
);
const ConnectorConfigModal = React.lazy(() =>
  import('../connectors/ConnectorConfigModal').then((m) => ({ default: m.ConnectorConfigModal }))
);
const GoogleMapWidgetCard = React.lazy(() =>
  import('../maps/GoogleMapWidgetCard').then((m) => ({ default: m.GoogleMapWidgetCard }))
);
const RoutePlannerCard = React.lazy(() =>
  import('../maps/RoutePlannerCard').then((m) => ({ default: m.RoutePlannerCard }))
);

const boundedWeatherCache = new BoundedLRUCache<string, WeatherData>({
  maxSize: 15,
  ttlMs: 10 * 60 * 1000,
});

const UserAttachedImagePreview = React.memo(function UserAttachedImagePreview({
  imageUrl,
}: {
  imageUrl: string;
}) {
  const { src, isOptimized, isPlaceholder, loadFullResolution, imgProps } = useUltraLiteImage(
    imageUrl,
    { label: 'Attached Upload' }
  );
  if (!src) return null;
  return (
    <div className="rounded-xl overflow-hidden border border-white/15 max-w-[260px] sm:max-w-[320px]">
      <img
        {...imgProps}
        src={src}
        alt="Attached upload"
        onClick={() => {
          if (isOptimized) loadFullResolution();
        }}
        title={isOptimized ? 'Tap to load full resolution' : undefined}
        className={cn(
          'w-full max-h-[240px] object-cover block',
          isOptimized && 'cursor-pointer'
        )}
      />
      {isPlaceholder && (
        <button
          type="button"
          onClick={loadFullResolution}
          className="w-full py-1 px-2 text-[10px] font-mono bg-black/80 text-white hover:bg-black text-center cursor-pointer"
        >
          Tap to load full-res image
        </button>
      )}
    </div>
  );
});

/* From Uiverse.io by andrew-manzyk */
export const PegtopThinkingLoader = React.memo(function PegtopThinkingLoader({
  className,
}: {
  className?: string;
}) {
  return (
    <div
      data-testid="ai-thinking-pegtop-loader"
      className={cn('loader ai-thinking-pegtop-loader', className)}
      aria-hidden="true"
    >
      <svg
        id="pegtopone"
        xmlns="http://www.w3.org/2000/svg"
        xmlnsXlink="http://www.w3.org/1999/xlink"
        viewBox="0 0 100 100"
      >
        <defs>
          <filter id="shine">
            <feGaussianBlur stdDeviation="3"></feGaussianBlur>
          </filter>
          <mask id="mask">
            <path
              d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
              fill="white"
            ></path>
          </mask>
          <radialGradient
            id="gradient-1"
            cx="50"
            cy="66"
            fx="50"
            fy="66"
            r="30"
            gradientTransform="translate(0 35) scale(1 0.5)"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="black" stopOpacity="0.3"></stop>
            <stop offset="50%" stopColor="black" stopOpacity="0.1"></stop>
            <stop offset="100%" stopColor="black" stopOpacity="0"></stop>
          </radialGradient>
          <radialGradient
            id="gradient-2"
            cx="55"
            cy="20"
            fx="55"
            fy="20"
            r="30"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="white" stopOpacity="0.3"></stop>
            <stop offset="50%" stopColor="white" stopOpacity="0.1"></stop>
            <stop offset="100%" stopColor="white" stopOpacity="0"></stop>
          </radialGradient>
          <radialGradient
            id="gradient-3"
            cx="85"
            cy="50"
            fx="85"
            fy="50"
            xlinkHref="#gradient-2"
          ></radialGradient>
          <radialGradient
            id="gradient-4"
            cx="50"
            cy="58"
            fx="50"
            fy="58"
            r="60"
            gradientTransform="translate(0 47) scale(1 0.2)"
            xlinkHref="#gradient-3"
          ></radialGradient>
          <linearGradient
            id="gradient-5"
            x1="50"
            y1="90"
            x2="50"
            y2="10"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="black" stopOpacity="0.2"></stop>
            <stop offset="40%" stopColor="black" stopOpacity="0"></stop>
          </linearGradient>
        </defs>
        <g>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="currentColor"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-1)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="none"
            stroke="white"
            opacity="0.3"
            strokeWidth="3"
            filter="url(#shine)"
            mask="url(#mask)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-2)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-3)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-4)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-5)"
          ></path>
        </g>
      </svg>
      <svg
        id="pegtoptwo"
        xmlns="http://www.w3.org/2000/svg"
        xmlnsXlink="http://www.w3.org/1999/xlink"
        viewBox="0 0 100 100"
      >
        <defs>
          <filter id="shine">
            <feGaussianBlur stdDeviation="3"></feGaussianBlur>
          </filter>
          <mask id="mask">
            <path
              d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
              fill="white"
            ></path>
          </mask>
          <radialGradient
            id="gradient-1"
            cx="50"
            cy="66"
            fx="50"
            fy="66"
            r="30"
            gradientTransform="translate(0 35) scale(1 0.5)"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="black" stopOpacity="0.3"></stop>
            <stop offset="50%" stopColor="black" stopOpacity="0.1"></stop>
            <stop offset="100%" stopColor="black" stopOpacity="0"></stop>
          </radialGradient>
          <radialGradient
            id="gradient-2"
            cx="55"
            cy="20"
            fx="55"
            fy="20"
            r="30"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="white" stopOpacity="0.3"></stop>
            <stop offset="50%" stopColor="white" stopOpacity="0.1"></stop>
            <stop offset="100%" stopColor="white" stopOpacity="0"></stop>
          </radialGradient>
          <radialGradient
            id="gradient-3"
            cx="85"
            cy="50"
            fx="85"
            fy="50"
            xlinkHref="#gradient-2"
          ></radialGradient>
          <radialGradient
            id="gradient-4"
            cx="50"
            cy="58"
            fx="50"
            fy="58"
            r="60"
            gradientTransform="translate(0 47) scale(1 0.2)"
            xlinkHref="#gradient-3"
          ></radialGradient>
          <linearGradient
            id="gradient-5"
            x1="50"
            y1="90"
            x2="50"
            y2="10"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="black" stopOpacity="0.2"></stop>
            <stop offset="40%" stopColor="black" stopOpacity="0"></stop>
          </linearGradient>
        </defs>
        <g>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="currentColor"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-1)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="none"
            stroke="white"
            opacity="0.3"
            strokeWidth="3"
            filter="url(#shine)"
            mask="url(#mask)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-2)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-3)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-4)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-5)"
          ></path>
        </g>
      </svg>
      <svg
        id="pegtopthree"
        xmlns="http://www.w3.org/2000/svg"
        xmlnsXlink="http://www.w3.org/1999/xlink"
        viewBox="0 0 100 100"
      >
        <defs>
          <filter id="shine">
            <feGaussianBlur stdDeviation="3"></feGaussianBlur>
          </filter>
          <mask id="mask">
            <path
              d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
              fill="white"
            ></path>
          </mask>
          <radialGradient
            id="gradient-1"
            cx="50"
            cy="66"
            fx="50"
            fy="66"
            r="30"
            gradientTransform="translate(0 35) scale(1 0.5)"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="black" stopOpacity="0.3"></stop>
            <stop offset="50%" stopColor="black" stopOpacity="0.1"></stop>
            <stop offset="100%" stopColor="black" stopOpacity="0"></stop>
          </radialGradient>
          <radialGradient
            id="gradient-2"
            cx="55"
            cy="20"
            fx="55"
            fy="20"
            r="30"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="white" stopOpacity="0.3"></stop>
            <stop offset="50%" stopColor="white" stopOpacity="0.1"></stop>
            <stop offset="100%" stopColor="white" stopOpacity="0"></stop>
          </radialGradient>
          <radialGradient
            id="gradient-3"
            cx="85"
            cy="50"
            fx="85"
            fy="50"
            xlinkHref="#gradient-2"
          ></radialGradient>
          <radialGradient
            id="gradient-4"
            cx="50"
            cy="58"
            fx="50"
            fy="58"
            r="60"
            gradientTransform="translate(0 47) scale(1 0.2)"
            xlinkHref="#gradient-3"
          ></radialGradient>
          <linearGradient
            id="gradient-5"
            x1="50"
            y1="90"
            x2="50"
            y2="10"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="black" stopOpacity="0.2"></stop>
            <stop offset="40%" stopColor="black" stopOpacity="0"></stop>
          </linearGradient>
        </defs>
        <g>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="currentColor"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-1)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="none"
            stroke="white"
            opacity="0.3"
            strokeWidth="3"
            filter="url(#shine)"
            mask="url(#mask)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-2)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-3)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-4)"
          ></path>
          <path
            d="M63,37c-6.7-4-4-27-13-27s-6.3,23-13,27-27,4-27,13,20.3,9,27,13,4,27,13,27,6.3-23,13-27,27-4,27-13-20.3-9-27-13Z"
            fill="url(#gradient-5)"
          ></path>
        </g>
      </svg>
    </div>
  );
});

/* From Uiverse.io by JkHuger */
export const SquareMatrixThinkingLoader = React.memo(function SquareMatrixThinkingLoader({
  className,
  compact = false,
  matchTextColor = false,
}: {
  className?: string;
  compact?: boolean;
  matchTextColor?: boolean;
}) {
  return (
    <div
      data-testid="ai-thinking-square-loader"
      className={cn(
        'ai-thinking-square-loader',
        compact && 'ai-thinking-square-loader--compact',
        matchTextColor && 'ai-thinking-square-loader--match-text',
        className
      )}
      aria-hidden="true"
    >
      <div className="ai-thinking-square-loader-stage">
        <div className="square" id="sq1" />
        <div className="square" id="sq2" />
        <div className="square" id="sq3" />
        <div className="square" id="sq4" />
        <div className="square" id="sq5" />
        <div className="square" id="sq6" />
        <div className="square" id="sq7" />
        <div className="square" id="sq8" />
        <div className="square" id="sq9" />
      </div>
    </div>
  );
});


export type ManusMapRequest =
  | { kind: 'route'; origin: string; destination: string }
  | { kind: 'location'; location: string };

export function extractManusMapRequest(rawPrompt: string): ManusMapRequest | null {
  const text = String(rawPrompt || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const clean = (value: string) =>
    value
      .replace(/\b(?:please|on the map|on google maps|on map|google maps|google map)\b/gi, '')
      .replace(/^[,\s:;-]+|[?.!,;\s]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  const routePatterns = [
    /\bdistance\s+from\s+(.+?)\s+to\s+(.+?)(?:[?.!;]|$)/i,
    /\b(?:route|directions|navigate)\s+from\s+(.+?)\s+to\s+(.+?)(?:[?.!;]|$)/i,
    /\bhow\s+far\s+is\s+(.+?)\s+from\s+(.+?)(?:[?.!;]|$)/i,
    /\bdistance\s+between\s+(.+?)\s+and\s+(.+?)(?:[?.!;]|$)/i,
  ];
  for (let i = 0; i < routePatterns.length; i++) {
    const match = text.match(routePatterns[i]);
    if (match) {
      const from = clean(match[1]);
      const to = clean(match[2]);
      if (from && to) return { kind: 'route', origin: from, destination: to };
    }
  }

  const locationPatterns = [
    /\bwhere\s+(?:is|are)\s+(.+?)\s+(?:located|situated)(?:\s|$|[?.!;])/i,
    /\bwhere\s+(.+?)\s+located(?:\s|$|[?.!;])/i,
    /\bwhere\s+(.+?)\s+(?:is|are)\s+(?:located|situated)(?:\s|$|[?.!;])/i,
    /\b(?:show|display|open|locate|find|pin)\s+(?:me\s+)?(.+?)\s+on\s+(?:the\s+)?(?:google\s+)?maps?(?:[?.!;]|$)/i,
    /\b(?:show|display|open)\s+(?:me\s+)?(?:the\s+)?(?:google\s+)?maps?(?:\s+(?:of|for))?\s+(.+?)(?:[?.!;]|$)/i,
    /\b(?:google\s+)?map\s+(?:of|for)\s+(.+?)(?:[?.!;]|$)/i,
    /\blocation\s+(?:of|for)\s+(.+?)(?:[?.!;]|$)/i,
    /\bwhere\s+(?:is|are)\s+(.+?)(?:[?.!;]|$)/i,
    /^([A-Za-z][A-Za-z\s,.'-]{1,60}?)\s+(?:google\s+)?map(?:[?.!;]|$)/i,
  ];
  for (const pattern of locationPatterns) {
    const match = text.match(pattern);
    if (match) {
      const location = clean(match[1]);
      if (location && !/^(?:the|a|an|my|this|that|here|there)$/i.test(location)) {
        return { kind: 'location', location };
      }
    }
  }
  return null;
}

export interface ChatSuggestedAction {
  id: string;
  label: string;
  prompt: string;
  icon: 'summary' | 'sources' | 'code' | 'explain' | 'compare' | 'check';
}

export const CHAT_SUGGESTED_ACTIONS: ChatSuggestedAction[] = [
  {
    id: 'summarize-findings',
    label: 'Summarize findings',
    prompt: 'Summarize the key findings so far in concise bullet points.',
    icon: 'summary',
  },
  {
    id: 'find-more-sources',
    label: 'Find more sources',
    prompt: 'Find more authoritative, up-to-date sources and citations on this topic.',
    icon: 'sources',
  },
  {
    id: 'refine-code',
    label: 'Refine code',
    prompt: 'Refine and optimize the code above for clarity, edge cases, and performance.',
    icon: 'code',
  },
  {
    id: 'explain-steps',
    label: 'Explain step-by-step',
    prompt: 'Break this down step-by-step with clear examples.',
    icon: 'explain',
  },
  {
    id: 'compare-options',
    label: 'Compare options',
    prompt: 'Compare the pros, cons, and trade-offs of these options in a concise table.',
    icon: 'compare',
  },
  {
    id: 'check-edge-cases',
    label: 'Check edge cases',
    prompt: 'Review this for potential bugs, edge cases, or missing details.',
    icon: 'check',
  },
];

interface ChatViewProps {
  prompt: string;
  messages: any[];
  steps: Step[];
  result: any;
  chartData?: any;
  status: 'idle' | 'running' | 'completed' | 'error';
  phase?: string;
  onReset: () => void;
  onExport?: (format?: ChatExportFormat) => void;
  onSubmit: (prompt: string) => void;
  onEditMessage?: (messageId: string, newContent: string) => void | Promise<void>;
  onStop?: () => void;
  onReorderSteps?: (steps: Step[]) => void;
  isLoading: boolean;
  taskId?: string | null;
  activities?: AgentActivityEvent[];
  messageReactions?: Record<string, string[]>;
  onReactToMessage?: (messageId: string, emoji: string) => void | Promise<void>;
  onVoiceExchangeComplete?: (userText: string, aiText: string) => void;
  onSaveHighlightToNotes?: (highlightedText: string) => void | Promise<void>;
}

const CHAT_BUBBLE_STAGGER_STEP_MS = 45;
const CHAT_BUBBLE_MAX_STAGGER_STEPS = 8;

export function getChatBubbleStaggerDelayMs(index: number, windowStartIndex = 0): number {
  if (!Number.isFinite(index)) return 0;
  const normalizedStart = Number.isFinite(windowStartIndex) ? Math.max(0, Math.floor(windowStartIndex)) : 0;
  const relativeIndex = Math.max(0, Math.floor(index) - normalizedStart);
  if (relativeIndex <= 0) return 0;
  const boundedIndex = Math.min(relativeIndex, CHAT_BUBBLE_MAX_STAGGER_STEPS);
  return boundedIndex * CHAT_BUBBLE_STAGGER_STEP_MS;
}

export function getChatMessageStaggerStyle(index: number, windowStartIndex = 0): React.CSSProperties {
  const staggerDelayMs = getChatBubbleStaggerDelayMs(index, windowStartIndex);
  const normalizedStart = Number.isFinite(windowStartIndex) ? Math.max(0, Math.floor(windowStartIndex)) : 0;
  const relativeIndex = Number.isFinite(index) ? Math.max(0, Math.floor(index) - normalizedStart) : 0;
  return {
    animationDelay: `${staggerDelayMs}ms`,
    '--chat-stagger-delay': `${staggerDelayMs}ms`,
    '--manus-stagger-index': relativeIndex,
  } as React.CSSProperties;
}

export const AI_RESPONSE_PART_STAGGER_STEP_MS = 55;
export const AI_RESPONSE_PART_MAX_STAGGER_STEPS = 7;

/**
 * Computes a bounded progressive stagger delay for individual sections of a multi-part
 * AI response (header, visuals, prose/writing blocks, tool cards, citations, action bar).
 */
export function getAiResponsePartStaggerDelayMs(partIndex: number): number {
  if (!Number.isFinite(partIndex) || partIndex <= 0) return 0;
  const boundedIndex = Math.min(Math.floor(partIndex), AI_RESPONSE_PART_MAX_STAGGER_STEPS);
  return boundedIndex * AI_RESPONSE_PART_STAGGER_STEP_MS;
}

export function getAiResponsePartStaggerProps(
  partIndex: number,
  options: { enabled: boolean; partType: string }
): {
  className?: string;
  style?: React.CSSProperties;
  'data-ai-response-part': string;
  'data-ai-part-index': number;
  'data-ai-part-stagger-ms': number;
} {
  const normalizedIndex = Number.isFinite(partIndex) ? Math.max(0, Math.floor(partIndex)) : 0;
  const delayMs = options.enabled ? getAiResponsePartStaggerDelayMs(normalizedIndex) : 0;

  return {
    ...(options.enabled
      ? {
          className: 'chat-ai-part-stagger-enter',
          style: {
            '--ai-part-stagger-delay': `${delayMs}ms`,
            '--ai-part-index': normalizedIndex,
          } as React.CSSProperties,
        }
      : {}),
    'data-ai-response-part': options.partType,
    'data-ai-part-index': normalizedIndex,
    'data-ai-part-stagger-ms': delayMs,
  };
}

export type BubbleSpringState = 'enter' | 'settled';

/**
 * Determines whether a chat message bubble should play its subtle first-appearance
 * spring scale-up animation or stay settled (avoiding re-pop during virtual list scrolling).
 */
export function resolveBubbleSpringState(
  settledBubbleIds: ReadonlySet<string>,
  bubbleKey: string
): BubbleSpringState {
  if (!bubbleKey) return 'enter';
  return settledBubbleIds.has(bubbleKey) ? 'settled' : 'enter';
}

export function shouldShowComposingIndicator({
  isAssistantWorking,
  hasVisibleAssistantMessage,
  phase,
  steps,
}: {
  isAssistantWorking: boolean;
  hasVisibleAssistantMessage: boolean;
  phase?: string;
  steps?: { id?: string; label: string; status?: string }[];
}): boolean {
  if (!isAssistantWorking || hasVisibleAssistantMessage) return false;

  if (Array.isArray(steps) && steps.length > 0) {
    const synthesisStep =
      steps.find(s => /synthesiz|generating output|generating analysis|composing/i.test(s.label)) ||
      steps[steps.length - 1];

    // Never display "Composing response..." while the synthesis stage is still queued (pending)
    if (synthesisStep?.status === 'pending') {
      return false;
    }

    if (synthesisStep?.status === 'running') {
      return true;
    }
  }

  return phase === 'text-generation';
}

export function shouldShowChatThinkingIndicator({
  isAssistantWorking,
  hasCurrentUserMessage,
  hasVisibleAssistantMessage,
}: {
  isAssistantWorking: boolean;
  hasCurrentUserMessage: boolean;
  hasVisibleAssistantMessage: boolean;
}): boolean {
  return isAssistantWorking && hasCurrentUserMessage && !hasVisibleAssistantMessage;
}

const TERMINAL_AI_TASK_STATUSES = new Set([
  'completed',
  'error',
  'cancelled',
  'canceled',
  'aborted',
  'stopped',
  'failed',
]);

export function shouldShowAiTypingIndicator({
  status,
  isLoading,
  steps,
  lastMessage,
}: {
  status?: string;
  isLoading?: boolean;
  steps?: { status?: string }[];
  lastMessage?: { role?: string; status?: string; isStreaming?: boolean } | null;
}): boolean {
  const normalizedStatus = String(status || '').toLowerCase();
  if (TERMINAL_AI_TASK_STATUSES.has(normalizedStatus)) return false;
  if (normalizedStatus === 'idle' && !isLoading) return false;
  if (isLoading || normalizedStatus === 'running') return true;
  if (Array.isArray(steps) && steps.some((s) => s?.status === 'running')) return true;
  if (
    lastMessage?.role === 'assistant' &&
    (lastMessage.status === 'streaming' || Boolean(lastMessage.isStreaming))
  ) {
    return true;
  }
  return false;
}

export const TYPING_INDICATOR_MIN_VISIBLE_MS = 500;

export function computeRemainingTypingDebounceMs(
  shownAtMs: number | null,
  nowMs: number,
  minVisibleMs: number = TYPING_INDICATOR_MIN_VISIBLE_MS
): number {
  if (shownAtMs === null || minVisibleMs <= 0) return 0;
  const elapsed = Math.max(0, nowMs - shownAtMs);
  return Math.max(0, minVisibleMs - elapsed);
}

/**
 * Keeps the AI typing indicator visible for at least `minVisibleMs` (default 500ms)
 * once activated so ultra-fast or abruptly ended streams never cause jarring UI flickers.
 */
export function useDebouncedTypingIndicator(
  isActive: boolean,
  minVisibleMs: number = TYPING_INDICATOR_MIN_VISIBLE_MS,
  resetKey?: string | null
): boolean {
  const [debouncedVisible, setDebouncedVisible] = React.useState<boolean>(isActive);
  const shownAtRef = React.useRef<number | null>(isActive ? Date.now() : null);
  const hideTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevResetKeyRef = React.useRef<string | null | undefined>(resetKey);

  React.useEffect(() => {
    const clearPendingTimer = () => {
      if (hideTimerRef.current !== null) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };

    const prevResetKey = prevResetKeyRef.current;
    const switchedToDifferentSession = Boolean(prevResetKey) && prevResetKey !== resetKey;
    prevResetKeyRef.current = resetKey;

    if (switchedToDifferentSession && !isActive) {
      clearPendingTimer();
      shownAtRef.current = null;
      setDebouncedVisible(false);
      return;
    }

    if (isActive) {
      const wasPendingHide = hideTimerRef.current !== null;
      clearPendingTimer();
      if (shownAtRef.current === null || wasPendingHide) {
        shownAtRef.current = Date.now();
      }
      setDebouncedVisible(true);
      return;
    }

    if (shownAtRef.current === null) {
      setDebouncedVisible(false);
      return;
    }

    const remainingMs = computeRemainingTypingDebounceMs(
      shownAtRef.current,
      Date.now(),
      minVisibleMs
    );

    if (remainingMs <= 0) {
      clearPendingTimer();
      shownAtRef.current = null;
      setDebouncedVisible(false);
      return;
    }

    clearPendingTimer();
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      shownAtRef.current = null;
      setDebouncedVisible(false);
    }, remainingMs);

    return clearPendingTimer;
  }, [isActive, minVisibleMs, resetKey]);

  React.useEffect(() => {
    return () => {
      if (hideTimerRef.current !== null) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, []);

  return isActive || debouncedVisible;
}

const COMPLEX_REASONING_PROMPT_RE =
  /\[think\s+harder|\b(multi[\s-]?step|step[\s-]by[\s-]step|analyze|analysis|compare|architecture|debug|explain\s+why|algorithm|implement|design\s+system|prove|strategy|trade[\s-]?offs?|evaluate|investigate|refactor|optimize|derive|research)\b/i;

export function isComplexMultiStepReasoningTask({
  steps,
  activities,
  phase,
  isThinkHarder,
  promptText,
}: {
  steps?: { id?: string; label?: string; status?: string }[];
  activities?: { category?: string; status?: string }[];
  phase?: string;
  isThinkHarder?: boolean;
  promptText?: string;
}): boolean {
  if (isThinkHarder) return true;

  if (Array.isArray(steps) && steps.length >= 2) {
    return true;
  }

  if (Array.isArray(activities)) {
    if (activities.length >= 2) return true;
    const hasReasoningActivity = activities.some(
      (a) =>
        a?.status === 'running' &&
        (a.category === 'analysis' ||
          a.category === 'search' ||
          a.category === 'verification' ||
          a.category === 'browser')
    );
    if (hasReasoningActivity) return true;
  }

  if (
    phase &&
    /planning|reasoning|tool|research|analyz|verif/i.test(phase)
  ) {
    return true;
  }

  const trimmed = (promptText || '').trim();
  if (trimmed.length > 140 || COMPLEX_REASONING_PROMPT_RE.test(trimmed)) {
    return true;
  }

  return false;
}

// Extract embedded image Data URL from user message if present
export function extractUserImageAttachment(raw: any): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.match(/\[IMAGE_DATA_URL:(data:image\/[^\]]+)\]/i);
  return match ? match[1] : null;
}

// Helper to extract Study Mode metadata badge from isolated study messages
export function extractStudySourceBadge(raw: any): { name: string; connector: string; isPdf: boolean } | null {
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.match(/\[STUDY_MODE_ISOLATED_SOURCE:([^\]]+)\]/i);
  if (!match) return null;
  const fields = match[1];
  const nameMatch = fields.match(/name=([^|]+)/i);
  const connMatch = fields.match(/connector=([^|]+)/i);
  const name = (nameMatch?.[1] || 'Selected document').trim();
  const connector = (connMatch?.[1] || 'Study Source').trim();
  return {
    name,
    connector,
    isPdf: name.toLowerCase().endsWith('.pdf'),
  };
}

// Helper to strip internal prompt instructions or wrappers from user bubbles
export function cleanUserMessage(raw: any): string {
  if (raw === null || raw === undefined) return '';
  let text = '';
  if (typeof raw === 'string') {
    text = raw;
  } else if (typeof raw === 'object') {
    try {
      text = raw.content || raw.text || raw.message || JSON.stringify(raw);
    } catch {
      text = String(raw);
    }
  } else {
    text = String(raw);
  }

  // Strip embedded Study Mode isolated document wrappers, multi-attachment metadata & PDF payloads
  text = text.replace(/\[ATTACHED_FILES_META:[^\]]*\]\s*/gi, '');
  text = text.replace(/\[ATTACHED_FILE_CONTENT_START[^\]]*\][\s\S]*?\[ATTACHED_FILE_CONTENT_END\]\s*/gi, '');
  text = text.replace(/\[Attached PDF Document:[^\]]*\]\s*/gi, '');
  text = text.replace(/\[STUDY_MODE_ISOLATED_SOURCE:[^\]]*\]\s*/gi, '');
  text = text.replace(/\[PDF_DATA_URL:[^\]]*\]\s*/gi, '');
  text = text.replace(/\[STUDY_SOURCE_CONTENT_START\][\s\S]*?\[STUDY_SOURCE_CONTENT_END\]\s*/gi, '');
  text = text.replace(/\[MODE:DEEP_RESEARCH\]\s*/gi, '');
  text = text.replace(/\[MODE:GOOGLE_SEARCH_GROUNDING\]\s*/gi, '');
  text = text.replace(/\[GAME STUDIO(?: DEBUG & ITERATE)?\]\s*/gi, '');

  // Strip embedded image data URLs and image attachment metadata from visible text
  text = text.replace(/\[IMAGE_DATA_URL:[^\]]*\]\s*/gi, '');
  text = text.replace(/\[Attached Image Data URL:[^\]]*\]\s*/gi, '');
  text = text.replace(/\[Attached Image:[^\]]*\]\s*/gi, '');
  text = text.replace(/^Type:\s*Image\s*\([^\n]*\)\n?/gim, '');
  text = text.replace(/^The user attached an image file\.[^\n]*\n?/gim, '');

  // Strip [Think Harder ...] tags regardless of formatting
  text = text.replace(/^\[Think Harder[^\]]*\]\s*/gi, '');
  text = text.replace(/\[Think Harder[^\]]*\]\s*/gi, '');

  const writingReqMatch = text.match(/Writing request:\s*\n?([\s\S]+)$/i);
  if (writingReqMatch?.[1]?.trim()) {
    text = writingReqMatch[1].trim();
  } else if (text.startsWith(WRITING_ASSISTANT_GUIDANCE)) {
    text = text.slice(WRITING_ASSISTANT_GUIDANCE.length).trim();
  }

  const userMatch = text.match(/(?:User Prompt|User):\s*([\s\S]+)$/i);
  if (userMatch) {
    text = userMatch[1].trim();
  }

  text = text.replace(/\[(?:USER INSTRUCTIONS & PREFERENCES|MODE|USER PROFILE|TONE REQUIREMENT|PROJECT CONTEXT|INSTRUCTION|Attached File)[^\]]*\]\n*/gi, '').trim();

  // Strip any lingering Think Harder mode lines
  text = text.replace(/^\[(?:Think Harder|MODE:[^\]]*THINK HARDER)[^\]]*\]\s*/gim, '').trim();

  const fileHeaderMatch = text.match(/^([\s\S]*?)\n\n(?:File Content to analyze|URL to research):/i);
  if (fileHeaderMatch) {
    text = fileHeaderMatch[1].trim();
  }

  return text.trim() || (typeof raw === 'string' && !raw.includes('[IMAGE_DATA_URL:') && !raw.includes('[PDF_DATA_URL:') ? raw : '');
}

export function centerElementInContainer(
  container: HTMLElement,
  target: HTMLElement,
  behavior: ScrollBehavior = 'smooth'
): number {
  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const relativeTargetTop = (targetRect.top - containerRect.top) + container.scrollTop;
  const centeredTop = relativeTargetTop - (container.clientHeight / 2) + (targetRect.height / 2);
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const clampedTop = Math.max(0, Math.min(centeredTop, maxScroll));

  if (typeof container.scrollTo === 'function') {
    container.scrollTo({
      top: clampedTop,
      behavior,
    });
  } else {
    container.scrollTop = clampedTop;
  }

  return clampedTop;
}

export function findSearchContentElement(container: HTMLElement | null): HTMLElement | null {
  if (!container) return null;

  const prioritySelectors = [
    '[data-testid="search-citations"]',
    '.search-content-result',
    '[data-testid="task-result-content"]',
    '[data-search-step="true"]',
    '[data-search-trace="true"]',
    '[data-search-content="true"]',
    '[data-search-message="true"]',
  ];

  for (const selector of prioritySelectors) {
    const matches = container.querySelectorAll<HTMLElement>(selector);
    if (matches && matches.length > 0) {
      return matches[matches.length - 1];
    }
  }

  return null;
}

export interface AutoScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  previousScrollTop?: number;
  previousScrollHeight?: number;
  userScrolledUp?: boolean;
  resumeThreshold?: number;
}

export function evaluateAutoScrollState(metrics: AutoScrollMetrics): {
  shouldAutoScroll: boolean;
  userScrolledUp: boolean;
  distanceFromBottom: number;
  isAtBottom: boolean;
} {
  const resumeThreshold = metrics.resumeThreshold ?? 64;
  const distanceFromBottom = Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight);
  const isAtBottom = distanceFromBottom <= resumeThreshold;
  const scrolledUpward =
    typeof metrics.previousScrollTop === 'number' &&
    metrics.scrollTop < metrics.previousScrollTop - 4;
  const contentGrew =
    typeof metrics.previousScrollHeight === 'number' &&
    metrics.previousScrollHeight > 0 &&
    metrics.scrollHeight > metrics.previousScrollHeight;

  if (isAtBottom) {
    return {
      shouldAutoScroll: true,
      userScrolledUp: false,
      distanceFromBottom,
      isAtBottom: true,
    };
  }

  if (scrolledUpward || metrics.userScrolledUp) {
    return {
      shouldAutoScroll: false,
      userScrolledUp: true,
      distanceFromBottom,
      isAtBottom: false,
    };
  }

  // Keep auto-scroll pinned when newly added/streamed content expands scrollHeight
  // before the next frame aligns scrollTop to the bottom.
  if (contentGrew) {
    return {
      shouldAutoScroll: true,
      userScrolledUp: false,
      distanceFromBottom,
      isAtBottom: false,
    };
  }

  return {
    shouldAutoScroll: false,
    userScrolledUp: true,
    distanceFromBottom,
    isAtBottom: false,
  };
}

export function ChatView({ 
  prompt, 
  messages, 
  steps, 
  result, 
  chartData,
  status, 
  phase,
  onReset, 
  onExport, 
  onSubmit,
  onEditMessage,
  onStop,
  isLoading,
  taskId,
  activities = [],
  messageReactions,
  onReactToMessage,
  onVoiceExchangeComplete,
  onSaveHighlightToNotes,
}: ChatViewProps) {
  const prefersReducedMotion = useReducedMotion();
  const [input, setInput] = React.useState<string>(() => getChatViewDraft(taskId || undefined));
  const [perfProfile, setPerfProfile] = React.useState(() => getActivePerformanceProfile());

  React.useEffect(() => {
    const onPerfChange = () => setPerfProfile(getActivePerformanceProfile());
    window.addEventListener('manus_performance_profile_changed', onPerfChange);
    return () => window.removeEventListener('manus_performance_profile_changed', onPerfChange);
  }, []);

  const virtualizationBudget = React.useMemo(
    () => getVirtualizationBudget(perfProfile),
    [perfProfile]
  );

  const draftInputRef = React.useRef<string>(input);
  draftInputRef.current = input;
  const draftTaskIdRef = React.useRef<string | undefined>(taskId || undefined);
  draftTaskIdRef.current = taskId || undefined;
  const isEditingDraftRef = React.useRef<boolean>(false);

  // Non-blocking debounced draft persistence: prevents synchronous localStorage blocking on every keystroke
  React.useEffect(() => {
    if (isEditingDraftRef.current) return;
    scheduleDebouncedStorageWrite('chat_view_draft', () => saveChatViewDraft(input, taskId || undefined), 220);
  }, [input, taskId]);

  // Periodic auto-save mechanism: periodically saves the current draft message to localStorage
  // and flushes on page reload/unload/visibilitychange so drafts are never lost on page reloads.
  React.useEffect(() => {
    const persistCurrentDraft = () => {
      if (isEditingDraftRef.current) return;
      saveChatViewDraft(draftInputRef.current, draftTaskIdRef.current);
    };

    const intervalId = window.setInterval(persistCurrentDraft, CHAT_VIEW_AUTOSAVE_INTERVAL_MS);
    const handlePageUnload = () => persistCurrentDraft();
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        persistCurrentDraft();
      }
    };

    window.addEventListener('beforeunload', handlePageUnload);
    window.addEventListener('pagehide', handlePageUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('beforeunload', handlePageUnload);
      window.removeEventListener('pagehide', handlePageUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      persistCurrentDraft();
    };
  }, []);
  const [expandedSteps, setExpandedSteps] = React.useState<Record<string, boolean>>({});
  const [isThinkHarder, setIsThinkHarder] = useState(false);
  const [activeComposerTool, setActiveComposerTool] = useState<'create_image' | null>(null);
  const [imageAspectRatio, setImageAspectRatio] = useState<'1:1' | '16:9' | '9:16' | '4:3'>('1:1');
  const [isDeepResearchMode, setIsDeepResearchMode] = useState(false);
  const [isStudyMode, setIsStudyMode] = useState(false);
  const [studySource, setStudySource] = useState<StudySelectedSource | null>(null);
  const [isStudySourcePickerOpen, setIsStudySourcePickerOpen] = useState(false);
  const [isSketchModalOpen, setIsSketchModalOpen] = useState(false);
  const [isGameStudioOpen, setIsGameStudioOpen] = useState(false);
  const [isLiveVoiceOpen, setIsLiveVoiceOpen] = useState(false);

  const handleOpenLiveVoice = React.useCallback(() => {
    if (!claimLiveVoiceSession()) return;
    setIsLiveVoiceOpen(true);
  }, []);

  const handleCloseLiveVoice = React.useCallback(() => {
    setIsLiveVoiceOpen(false);
    releaseLiveVoiceSession();
  }, []);

  React.useEffect(() => {
    return () => {
      if (isLiveVoiceOpen) {
        releaseLiveVoiceSession();
      }
    };
  }, [isLiveVoiceOpen]);
  const [toolStates, setToolStates] = useState<Record<ChatToolId, ChatToolRuntimeState>>(() =>
    createInitialToolStates()
  );
  const {
    activeConnectors: backendActiveConnectors,
    activeStudyConnectors,
    refresh: refreshBackendConnectors,
  } = useActiveConnectors();
  const {
    attachments: composerAttachments,
    hasAttachments: hasComposerAttachments,
    hasUploading: hasUploadingAttachments,
    hasErrors: hasAttachmentErrors,
    addFiles: addComposerFiles,
    removeAttachment: removeComposerAttachment,
    retryAttachment: retryComposerAttachment,
    clearAttachments: clearComposerAttachments,
    restoreAttachments: restoreComposerAttachments,
  } = useComposerAttachments();
  const {
    enabledConnectors: activePlugins,
    toggleConnector: toggleSharedConnector,
  } = useEnabledConnectors();

  // Extract latest runnable HTML5 game code block from assistant replies for Game Studio Live Preview
  const latestGameHtml = React.useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role !== 'assistant' || typeof m.content !== 'string') continue;
      const htmlBlock = m.content.match(/```html\s*([\s\S]*?)```/i);
      if (htmlBlock && htmlBlock[1] && /<html|<canvas|<script/i.test(htmlBlock[1])) {
        return htmlBlock[1].trim();
      }
    }
    return null;
  }, [messages]);

  const handleSelectChatTool = React.useCallback((toolId: ChatToolId) => {
    setToolStates((prev) => ({
      ...prev,
      [toolId]: { ...prev[toolId], status: 'ready', error: null },
    }));

    switch (toolId) {
      case 'create_image':
        setActiveComposerTool((prev) => (prev === 'create_image' ? null : 'create_image'));
        setIsStudyMode(false);
        setIsDeepResearchMode(false);
        if (focusTimerRef.current) window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = window.setTimeout(() => {
          focusTimerRef.current = null;
          textareaRef.current?.focus();
        }, 40);
        break;
      case 'sketch':
        setIsSketchModalOpen(true);
        break;
      case 'thinking':
        setIsThinkHarder((prev) => {
          const next = !prev;
          toast.info(next ? 'Thinking mode enabled' : 'Thinking mode disabled');
          return next;
        });
        break;
      case 'deep_research':
        setIsDeepResearchMode((prev) => {
          const next = !prev;
          if (next) {
            setIsStudyMode(false);
            setActiveComposerTool(null);
            toast.info('Deep research mode enabled');
          } else {
            toast.info('Deep research mode disabled');
          }
          return next;
        });
        break;
      case 'study':
        setIsStudyMode(true);
        setActiveComposerTool(null);
        setIsDeepResearchMode(false);
        if (!studySource) {
          setIsStudySourcePickerOpen(true);
        }
        break;
      case 'game_studio':
        setIsGameStudioOpen(true);
        break;
    }
  }, [studySource]);

  const handleSelectPlusPlugin = React.useCallback((plugin: ActiveConnector) => {
    const normalizedId = plugin.id.toLowerCase().replace(/^google_/, '');
    if (normalizedId === 'drive') {
      setActiveConnectorTags((prev) => (prev.includes(plugin.id) ? prev : [...prev, plugin.id]));
      setIsDrivePickerOpen(true);
      return;
    }
    setActiveConnectorTags((prev) => {
      if (prev.includes(plugin.id)) {
        setSelectedConfigConnectorId(plugin.id);
        return prev;
      }
      toast.success(`${plugin.name} attached to prompt`);
      if (focusTimerRef.current) window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = window.setTimeout(() => {
        focusTimerRef.current = null;
        textareaRef.current?.focus();
      }, 40);
      return [...prev, plugin.id];
    });
  }, []);

  const handleSubmitSketchToChat = React.useCallback((payload: { dataUrl: string; prompt: string }) => {
    const sketchMessage = `[Attached Image: sketch.png]\n[IMAGE_DATA_URL:${payload.dataUrl}]\n${payload.prompt}`;
    setToolStates((prev) => ({
      ...prev,
      sketch: { status: 'completed', completedAt: Date.now(), error: null },
    }));
    onSubmit(sketchMessage);
    toast.success('Sketch submitted to conversation');
  }, [onSubmit]);

  const handleRunStudyQuickAction = React.useCallback(
    (quickPrompt: string) => {
      if (!studySource || !studySource.readable) {
        setIsStudySourcePickerOpen(true);
        return;
      }
      const isolatedPayload = buildIsolatedStudyMessagePayload(quickPrompt, studySource);
      onSubmit(isolatedPayload);
    },
    [studySource, onSubmit]
  );

  const [isDragging, setIsDragging] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<VoiceCommandResult | null>(null);
  const [weatherMap, setWeatherMap] = useState<Record<string, WeatherData>>(() => boundedWeatherCache.toRecord());
  // Prevent duplicate weather requests when streaming updates re-render the message list.
  const weatherRequestsRef = useRef<Set<string>>(new Set());
  const [completedTypewriters, setCompletedTypewriters] = useState<Record<string, boolean>>({});
  const [editingTarget, setEditingTarget] = useState<{
    id: string;
    originalText: string;
  } | null>(null);
  const savedDraftBeforeEditRef = useRef<string | null>(null);
  const [contextMenuState, setContextMenuState] = useState<{
    isOpen: boolean;
    anchor: ContextMenuAnchor | null;
    messageId: string;
    messageText: string;
    timestamp?: string | number | Date;
    role: 'user' | 'assistant';
  }>({
    isOpen: false,
    anchor: null,
    messageId: '',
    messageText: '',
    role: 'user',
  });
  const [selectTextModalContent, setSelectTextModalContent] = useState<string | null>(null);

  const openMessageContextMenu = React.useCallback(
    (payload: {
      anchor: ContextMenuAnchor;
      messageId: string;
      messageText: string;
      timestamp?: string | number | Date;
      role: 'user' | 'assistant';
    }) => {
      setContextMenuState({
        isOpen: true,
        anchor: payload.anchor,
        messageId: payload.messageId,
        messageText: payload.messageText,
        timestamp: payload.timestamp,
        role: payload.role,
      });
    },
    []
  );

  const closeMessageContextMenu = React.useCallback(() => {
    setContextMenuState((prev) => (prev.isOpen ? { ...prev, isOpen: false } : prev));
  }, []);

  const { pressedMessageId, getUserMessageGestureProps } = useMessageLongPressController({
    isMenuOpen: contextMenuState.isOpen,
    onOpenMenu: openMessageContextMenu,
  });

  const beginEditMessage = React.useCallback(
    (messageId: string, originalText: string) => {
      if (!messageId) return;
      if (savedDraftBeforeEditRef.current === null && !editingTarget) {
        savedDraftBeforeEditRef.current = input;
      }
      isEditingDraftRef.current = true;
      setEditingTarget({ id: messageId, originalText });
      setInput(originalText);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          const len = originalText.length;
          try {
            el.setSelectionRange(len, len);
          } catch {}
        }
      });
    },
    [editingTarget, input]
  );

  const cancelEditMessage = React.useCallback(() => {
    const previousDraft = savedDraftBeforeEditRef.current;
    savedDraftBeforeEditRef.current = null;
    isEditingDraftRef.current = false;
    setEditingTarget(null);
    const restored = previousDraft ?? '';
    draftInputRef.current = restored;
    setInput(restored);
  }, []);

  // Granular robot reaction sync with task status and active execution step (unified state machine)
  useEffect(() => {
    if (status === 'error') {
      emitRobotLifecycleEvent({ type: 'TASK_FAILED', detail: 'Task error' });
      return;
    }

    if (status === 'running' || isLoading) {
      const runningStep = steps.find(s => s.status === 'running');
      if (runningStep) {
        const label = runningStep.label.toLowerCase();
        if (label.includes('search') || label.includes('fetch') || label.includes('research') || label.includes('url')) {
          emitRobotLifecycleEvent({ type: 'SEARCH_STARTED', detail: runningStep.label });
        } else if (label.includes('code') || label.includes('data') || label.includes('chart') || label.includes('building') || label.includes('execut') || label.includes('script')) {
          emitRobotLifecycleEvent({ type: 'TOOL_STARTED', detail: runningStep.label });
        }
      }
      return;
    }
  }, [status, isLoading, steps]);
  const [isDrivePickerOpen, setIsDrivePickerOpen] = useState(false);
  const [composerMenuNav, setComposerMenuNav] = useState(INITIAL_COMPOSER_MENU_NAV_STATE);
  const isPlusMenuOpen = composerMenuNav.current === 'plus_menu';
  const isConnectorsMenuOpen = composerMenuNav.current === 'connectors_menu';
  const isConnectorsStoreOpen = composerMenuNav.current === 'connectors_store';
  const setIsConnectorsStoreOpen = React.useCallback((open: boolean) => {
    setComposerMenuNav((prev) => setConnectorsStoreOpenState(prev, open));
  }, []);
  const [selectedConfigConnectorId, setSelectedConfigConnectorId] = useState<string | null>(null);
  const [activeConnectorTags, setActiveConnectorTags] = useState<string[]>([]);
  const [showMentionPicker, setShowMentionPicker] = useState<boolean>(false);
  const [mentionQuery, setMentionQuery] = useState<string>('');
  const [mentionIndex, setMentionIndex] = useState<number>(0);
  const [isListening, setIsListening] = useState<boolean>(false);
  const [isVideoSearchTriggerActive, setIsVideoSearchTriggerActive] = useState<boolean>(false);
  const [interimSpeech, setInterimSpeech] = useState<string>('');
  const [voiceAudioLevel, setVoiceAudioLevel] = useState<number>(0);
  const [voiceFrequencyBands, setVoiceFrequencyBands] = useState<number[]>([0, 0, 0, 0, 0]);
  const [voiceWaveformBars, setVoiceWaveformBars] = useState<number[]>([]);
  const dragCounterRef = useRef(0);
  const bottomRef = useRef<HTMLDivElement>(null);
  const chatWrapperRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const touchStartYRef = useRef<number | null>(null);
  const speechBaseInputRef = useRef<string>('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const focusTimerRef = useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (focusTimerRef.current) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
    };
  }, []);
  const lastTextareaHeightRef = useRef<number>(22);

  // Ensure active Web Speech dictation stops cleanly when switching conversations
  React.useEffect(() => {
    window.dispatchEvent(new CustomEvent('manus_stop_voice_input'));
    speechBaseInputRef.current = '';
    setInterimSpeech('');
  }, [taskId]);

  // Auto-resize chat typing area smoothly on animation frame without layout thrashing
  React.useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (!input || (input.length < 44 && !input.includes('\n'))) {
      if (lastTextareaHeightRef.current !== 22) {
        lastTextareaHeightRef.current = 22;
        el.style.height = '22px';
      }
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.style.height = 'auto';
      const scrollHeight = node.scrollHeight;
      const targetHeight = Math.max(Math.min(scrollHeight, 90), 22);
      lastTextareaHeightRef.current = targetHeight;
      node.style.height = `${targetHeight}px`;
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [input]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setInput(val);

    const lastAt = val.lastIndexOf('@');
    if (lastAt !== -1 && (lastAt === 0 || val[lastAt - 1] === ' ')) {
      const queryAfterAt = val.slice(lastAt);
      if (queryAfterAt.includes(' ')) {
        const potentialTag = queryAfterAt.trim().toLowerCase();
        const matchedOpt = WORKSPACE_CONNECTOR_OPTIONS.find(o => o.tag.toLowerCase() === potentialTag);
        if (matchedOpt) {
          const prefix = val.slice(0, lastAt);
          const suffix = val.slice(lastAt + queryAfterAt.length);
          setInput((prefix + suffix).trimStart());
          setShowMentionPicker(false);
          if (!activeConnectorTags.includes(matchedOpt.id)) {
            setActiveConnectorTags(prev => [...prev, matchedOpt.id]);
            toast.success(`Attached ${matchedOpt.label} context`);
          }
          return;
        }
      } else {
        setShowMentionPicker(true);
        setMentionQuery(queryAfterAt);
        setMentionIndex(0);
        return;
      }
    }
    setShowMentionPicker(false);
  };

  const handleSelectConnectorOption = (option: WorkspaceConnectorOption) => {
    const lastAt = input.lastIndexOf('@');
    let newInput = input;
    if (lastAt !== -1) {
      newInput = input.slice(0, lastAt);
    }
    setInput(newInput.trimStart());
    setShowMentionPicker(false);

    if (!activeConnectorTags.includes(option.id)) {
      setActiveConnectorTags(prev => [...prev, option.id]);
      toast.success(`Attached ${option.label} context`);
    }
  };

  const removeConnectorTag = (tagId: string) => {
    setActiveConnectorTags(prev => prev.filter(t => t !== tagId));
  };

  const handleDriveFileSelect = (driveFile: GoogleDriveFileItem, contextString?: string) => {
    const textToSend = contextString || `[Selected Google Drive File: ${driveFile.name}]\nLink: ${driveFile.webViewLink || 'N/A'}\nType: ${driveFile.mimeType}`;
    onSubmit(textToSend);
    toast.success(`Sent "${driveFile.name}" as context to AI Agent`);
  };

  // Check only the latest messages for live weather data with bounded LRU cache & in-flight deduplication
  useEffect(() => {
    const recentSlice = messages.slice(-3);
    recentSlice.forEach(async (m) => {
      const msgKey = String(m?.id || m?.content || '');
      if (!msgKey || weatherRequestsRef.current.has(msgKey)) return;

      const query = extractWeatherQuery(m.content || '');
      if (!query.isWeather || !query.city) return;

      const cityKey = query.city.toLowerCase();
      const cachedCity = boundedWeatherCache.get(cityKey);
      if (cachedCity) {
        weatherRequestsRef.current.add(msgKey);
        boundedWeatherCache.set(msgKey, cachedCity);
        setWeatherMap(boundedWeatherCache.toRecord());
        return;
      }

      weatherRequestsRef.current.add(msgKey);
      try {
        const data = await deduplicateInFlightRequest(`weather_${cityKey}`, () =>
          fetchWeatherByCity(query.city!)
        );
        if (data) {
          boundedWeatherCache.set(msgKey, data);
          boundedWeatherCache.set(cityKey, data);
          boundedWeatherCache.set(data.locationName.toLowerCase(), data);
          setWeatherMap(boundedWeatherCache.toRecord());
        } else {
          weatherRequestsRef.current.delete(msgKey);
        }
      } catch {
        weatherRequestsRef.current.delete(msgKey);
      }
    });
  }, [messages.length]);

  const handleApproveTool = async () => {
    if (!pendingApproval) return;
    try {
      const execResult = await executeAndLogVoiceCommand(pendingApproval, {
        source: 'approval',
      });
      if (execResult.success) {
        toast.success(`Executed: ${pendingApproval.targetName}`);
      } else {
        toast.error(execResult.message || 'Failed to execute command');
      }
    } catch {
      toast.error('Failed to execute command');
    } finally {
      setPendingApproval(null);
    }
  };

  const handleRejectTool = () => {
    toast.info('Action cancelled');
    setPendingApproval(null);
  };

  // Prevent default browser behavior for global drag/drop to stop browser opening dropped files
  useEffect(() => {
    const preventDefaults = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('dragover', preventDefaults);
    window.addEventListener('drop', preventDefaults);
    return () => {
      window.removeEventListener('dragover', preventDefaults);
      window.removeEventListener('drop', preventDefaults);
    };
  }, []);

  const handleTogglePlugin = (pluginId: string) => {
    const { enabled } = toggleSharedConnector(pluginId);
    if (!enabled) {
      setActiveConnectorTags(tags => tags.filter(t => t !== pluginId));
    } else {
      setActiveConnectorTags(tags => tags.includes(pluginId) ? tags : [...tags, pluginId]);
    }
    void toggleConnectorEnabledOnBackend(pluginId, enabled);
  };

  const handleOpenPluginsStore = React.useCallback(() => {
    setComposerMenuNav(closeAllComposerMenusState());
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('manus_open_plugins'));
    } else {
      setIsConnectorsStoreOpen(true);
    }
  }, [setIsConnectorsStoreOpen]);

  const handleFileSelect = (file: File) => {
    addComposerFiles([file]);
  };

  const handleFilesSelect = (files: File[]) => {
    addComposerFiles(files);
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    if (e.dataTransfer && e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      setIsDragging(true);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      setIsDragging(false);
      dragCounterRef.current = 0;
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    dragCounterRef.current = 0;
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      addComposerFiles(files);
    }
  };

  const normalizedTaskStatus = String(status || '').toLowerCase();
  const isAssistantWorking =
    (Boolean(isLoading) || normalizedTaskStatus === 'running') &&
    !TERMINAL_AI_TASK_STATUSES.has(normalizedTaskStatus);

  const confirmEditMessage = React.useCallback(async () => {
    if (!editingTarget || isAssistantWorking) return;
    const updatedText = input.trim();
    if (!updatedText) return;
    const targetId = editingTarget.id;

    isEditingDraftRef.current = false;
    setEditingTarget(null);
    savedDraftBeforeEditRef.current = null;
    draftInputRef.current = '';
    clearChatViewDraft(taskId || undefined);
    setInput('');
    setShowMentionPicker(false);

    if (onEditMessage) {
      await onEditMessage(targetId, updatedText);
    } else {
      onSubmit(updatedText);
    }
  }, [editingTarget, isAssistantWorking, input, onEditMessage, onSubmit]);

  const isSendingRef = React.useRef(false);
  const sendTapGuardRef = React.useRef(createActionTapGuard(400));

  const handleSend = async () => {
    if (isAssistantWorking || isSendingRef.current) return;
    if (editingTarget) {
      if (!isMessageNonWhitespace(input)) return;
      if (!sendTapGuardRef.current.canFire()) return;
      isSendingRef.current = true;
      try {
        await confirmEditMessage();
      } finally {
        isSendingRef.current = false;
      }
      return;
    }
    const validation = validateComposerMessage({
      text: input,
      hasAttachments: hasComposerAttachments,
      isUploading: hasUploadingAttachments,
      hasAttachmentErrors,
    });
    if (!validation.canSend) {
      if (validation.reason === 'uploading_attachments') {
        toast.info('Please wait for attachments to finish uploading.');
      } else if (validation.reason === 'attachment_error') {
        toast.error('Remove or retry failed attachments before sending.');
      }
      return;
    }
    if (!sendTapGuardRef.current.canFire()) return;
    if (isListening) {
      window.dispatchEvent(new CustomEvent('manus_stop_voice_input'));
      speechBaseInputRef.current = '';
      setInterimSpeech('');
    }
    isSendingRef.current = true;
    const attachmentsSnapshot = [...composerAttachments];
    try {
      let message = validation.sanitizedText;

      // Check input or active tags for connectors (@calendar, @gmail, @drive, @workspace, @docs, @sheets, @tasks)
      const detectedTags = new Set<string>(activeConnectorTags);
      const mentions = message.match(/@(github|calendar|gmail|drive|docs|sheets|tasks|workspace|all|schedule|mail)/gi);
      if (mentions) {
        mentions.forEach(m => detectedTags.add(m.replace('@', '').toLowerCase()));
      }

      if (detectedTags.size > 0) {
        const tagsArray = Array.from(detectedTags);
        const workspaceTags = tagsArray.filter(tag =>
          ['calendar', 'gmail', 'drive', 'docs', 'sheets', 'tasks', 'workspace', 'all', 'schedule', 'mail'].includes(tag)
        );
        const appConnectorTags = tagsArray.filter(tag => !workspaceTags.includes(tag));
        if (workspaceTags.length > 0) {
          const toastId = toast.loading(`Fetching live ${workspaceTags.join(', ')} context...`);
          try {
            const workspaceContext = await fetchWorkspaceContextSummary(workspaceTags);
            if (workspaceContext) {
              message = `${message}\n${workspaceContext}`.trim();
              toast.success(`Connected Google Workspace context (${workspaceTags.join(', ')})`, { id: toastId });
            } else {
              toast.dismiss(toastId);
            }
          } catch (err: any) {
            toast.error(`Workspace Context Warning: ${err.message || 'Failed to pull Google context'}`, { id: toastId });
          }
        }

        // Keep non-Workspace connector selections attached to the request instead of
        // silently dropping them when there is no Google Workspace context to append.
        if (appConnectorTags.length > 0) {
          const connectorNames = appConnectorTags.map(tag => {
            const option = WORKSPACE_CONNECTOR_OPTIONS.find(item => item.id === tag) ||
              CONNECTOR_CATALOG.find(item => item.id === tag);
            return option && 'label' in option ? option.label : (option && 'name' in option ? option.name : tag);
          });
          message = `[Requested connectors: ${connectorNames.join(', ')}. Use only integrations/tools that are actually connected and available. If an integration is unavailable, say so clearly and do not claim to have accessed it.]\n${message}`.trim();
        }
      }

      if (attachmentsSnapshot.length > 0) {
        message = buildAttachmentsMessagePayload(message, attachmentsSnapshot);
      }

      // Study Mode strict source isolation enforcement
      if (isStudyMode) {
        if (!studySource) {
          toast.info('Select a PDF or connected document to study first.');
          setIsStudySourcePickerOpen(true);
          return;
        }
        if (!studySource.readable) {
          toast.error(
            studySource.errorMessage ||
              `Cannot study "${studySource.name}" because the document could not be read.`
          );
          return;
        }
        message = buildIsolatedStudyMessagePayload(message, studySource);
      } else if (activeComposerTool === 'create_image') {
        const aspectInstruction = `aspect ratio ${imageAspectRatio}`;
        if (!/\b(generate|create|draw|render|make)\b.*\b(image|picture|photo|art|illustration)\b/i.test(message)) {
          message = `Generate an image (${aspectInstruction}): ${message}`;
        } else if (!message.includes(imageAspectRatio)) {
          message = `${message} (${aspectInstruction})`;
        }
        setActiveComposerTool(null);
      } else if (isDeepResearchMode) {
        message = `[MODE:DEEP_RESEARCH]\n${message}`;
      }

      if (isThinkHarder) {
        message = `[Think Harder / Deep Reasoning Mode]\n${message}`;
      }
      await Promise.resolve(onSubmit(message));
      draftInputRef.current = '';
      clearChatViewDraft(taskId || undefined);
      setInput('');
      speechBaseInputRef.current = '';
      setInterimSpeech('');
      clearComposerAttachments(true);
      setActiveConnectorTags([]);
      setShowMentionPicker(false);
    } catch (err: any) {
      // Preserve attachments cleanly when submission fails so user can retry
      restoreComposerAttachments(attachmentsSnapshot);
      toast.error(err?.message || 'Message failed to send. Your attachments were preserved.');
    } finally {
      isSendingRef.current = false;
    }
  };

  // Smart auto-follow: follow streamed output while the reader stays near the bottom.
  // If they scroll upward to read earlier messages, pause auto-scroll immediately and
  // resume automatically when they scroll back to the bottom.
  const shouldAutoScrollRef = React.useRef(true);
  const userScrolledUpRef = React.useRef(false);
  const lastScrollTopRef = React.useRef(0);
  const lastScrollHeightRef = React.useRef(0);
  const isProgrammaticScrollRef = React.useRef(false);
  const programmaticScrollRafRef = React.useRef<number | null>(null);
  const scrollRafRef = React.useRef<number | null>(null);
  const [isAutoScrollPaused, setIsAutoScrollPaused] = useState(false);
  const thinkingStartRef = React.useRef<number>(Date.now());
  const thoughtDurationsRef = React.useRef<Record<string, number>>({});

  const pauseAutoScroll = React.useCallback(() => {
    isProgrammaticScrollRef.current = false;
    if (programmaticScrollRafRef.current !== null) {
      cancelAnimationFrame(programmaticScrollRafRef.current);
      programmaticScrollRafRef.current = null;
    }
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    userScrolledUpRef.current = true;
    shouldAutoScrollRef.current = false;
    setIsAutoScrollPaused(true);
  }, []);

  const resumeAutoScroll = React.useCallback(() => {
    userScrolledUpRef.current = false;
    shouldAutoScrollRef.current = true;
    setIsAutoScrollPaused(false);
  }, []);

  const displayMessages = React.useMemo(() => {
    const list = deduplicateDisplayMessages(messages, cleanUserMessage);
    if (!list.some((m) => m.role === 'assistant') && (result?.summary || result?.content || result?.text)) {
      list.push({
        id: 'result-assistant-fallback',
        role: 'assistant',
        content: String(result.summary || result.content || result.text),
        timestamp: (result as any)?.timestamp || (result as any)?.completedAt,
        metadata: result.responseModel ? { responseModel: result.responseModel } : undefined,
      });
    }
    return list;
  }, [messages, result]);

  // Determine if the agent is actively streaming a response
  const isStreamingResponse = React.useMemo(() => {
    const lastMsg = displayMessages[displayMessages.length - 1];
    return shouldShowAiTypingIndicator({
      status,
      isLoading,
      steps,
      lastMessage: lastMsg
        ? {
            role: lastMsg.role,
            status: lastMsg.status,
            isStreaming: Boolean((lastMsg as any).isStreaming),
          }
        : null,
    });
  }, [isLoading, status, steps, displayMessages]);

  const handleSaveAsPdf = React.useCallback(() => {
    if (onExport) {
      onExport('pdf');
      return;
    }
    if (displayMessages.length === 0 && !prompt?.trim()) {
      toast.info('No conversation messages to save as PDF yet');
      return;
    }
    const exported = exportChatSession(
      {
        taskId: taskId || undefined,
        prompt: prompt || '',
        format: 'chat',
        status,
        messages: displayMessages,
        steps,
        result,
      },
      'pdf'
    );
    toast.success(`Saved conversation as PDF (${exported.filename})`);
  }, [onExport, displayMessages, prompt, taskId, status, steps, result]);

  const lastScrollEventTimeRef = React.useRef<number>(0);
  const isUserTouchingScrollerRef = React.useRef<boolean>(false);
  const scrollerCleanupRef = React.useRef<(() => void) | null>(null);
  const taskIdRef = React.useRef<string | undefined>(taskId);
  taskIdRef.current = taskId;

  const pinToBottom = React.useCallback((options?: { force?: boolean }) => {
    const container = containerRef.current;
    if (!container) return;
    if (
      !options?.force &&
      (!shouldAutoScrollRef.current ||
        userScrolledUpRef.current ||
        isUserTouchingScrollerRef.current ||
        hasActiveTextSelection(container))
    ) {
      return;
    }

    isProgrammaticScrollRef.current = true;
    container.scrollTop = container.scrollHeight;
    lastScrollTopRef.current = container.scrollTop;
    lastScrollHeightRef.current = container.scrollHeight;
    if (taskIdRef.current && container.scrollTop > 0) {
      saveScreenScrollPosition(`chat:${taskIdRef.current}`, container.scrollTop);
    }

    if (programmaticScrollRafRef.current !== null) {
      cancelAnimationFrame(programmaticScrollRafRef.current);
    }
    programmaticScrollRafRef.current = requestAnimationFrame(() => {
      programmaticScrollRafRef.current = null;
      isProgrammaticScrollRef.current = false;
      if (containerRef.current) {
        lastScrollTopRef.current = containerRef.current.scrollTop;
        lastScrollHeightRef.current = containerRef.current.scrollHeight;
      }
    });
  }, []);

  const schedulePinToBottom = React.useCallback((options?: { force?: boolean }) => {
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      pinToBottom(options);
    });
  }, [pinToBottom]);

  const handleTypewriterTick = React.useCallback(() => {
    pinToBottom();
  }, [pinToBottom]);

  const handleTypewriterComplete = React.useCallback((msgKey: string) => {
    setCompletedTypewriters(prev => prev[msgKey] ? prev : { ...prev, [msgKey]: true });
    pinToBottom();
  }, [pinToBottom]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleVisualImageLoaded = () => {
      pinToBottom();
    };
    window.addEventListener('manus_visual_image_loaded', handleVisualImageLoaded);
    return () => {
      window.removeEventListener('manus_visual_image_loaded', handleVisualImageLoaded);
    };
  }, [pinToBottom]);

  const handleConversationScroll = React.useCallback(() => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (lastScrollEventTimeRef.current > 0) {
      const deltaMs = now - lastScrollEventTimeRef.current;
      if (deltaMs > 4 && deltaMs < 120) {
        recordScrollFrameDuration(deltaMs);
      }
    }
    lastScrollEventTimeRef.current = now;

    const container = containerRef.current;
    if (!container) return;
    if (taskIdRef.current) {
      saveScreenScrollPosition(`chat:${taskIdRef.current}`, container.scrollTop);
    }

    const userDraggedUpDuringPin =
      container.scrollTop < lastScrollTopRef.current - 4 &&
      container.scrollHeight >= lastScrollHeightRef.current;

    if (isProgrammaticScrollRef.current && !userDraggedUpDuringPin) {
      lastScrollTopRef.current = container.scrollTop;
      lastScrollHeightRef.current = container.scrollHeight;
      return;
    }

    if (userDraggedUpDuringPin) {
      isProgrammaticScrollRef.current = false;
    }

    const nextState = evaluateAutoScrollState({
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
      previousScrollTop: lastScrollTopRef.current,
      previousScrollHeight: lastScrollHeightRef.current,
      userScrolledUp: userScrolledUpRef.current,
      resumeThreshold: 64,
    });
    lastScrollTopRef.current = container.scrollTop;
    lastScrollHeightRef.current = container.scrollHeight;
    userScrolledUpRef.current = nextState.userScrolledUp;
    shouldAutoScrollRef.current = nextState.shouldAutoScroll;
    const nextPaused = !nextState.shouldAutoScroll;
    setIsAutoScrollPaused(prev => (prev === nextPaused ? prev : nextPaused));
  }, []);

  const handleScrollerRef = React.useCallback((el: HTMLElement | Window | null) => {
    const prevEl = containerRef.current;
    const nextEl = (el as HTMLDivElement | null);
    if (prevEl === nextEl) return;
    if (scrollerCleanupRef.current) {
      scrollerCleanupRef.current();
      scrollerCleanupRef.current = null;
    }
    containerRef.current = nextEl;
    if (nextEl) {
      lastScrollTopRef.current = nextEl.scrollTop;
      lastScrollHeightRef.current = nextEl.scrollHeight;

      // Suppress scroll-born synthetic clicks inside the chat scroller so scrolling
      // messages never accidentally triggers copy/menu/approval buttons.
      const detachTapGuard = attachTapScrollDisambiguation(nextEl, {
        allowSelectors: ['input', 'textarea', 'select', '[contenteditable="true"]'],
      });
      const onWheel = (e: WheelEvent) => {
        if (e.deltaY < -1 && nextEl.scrollHeight > nextEl.clientHeight + 8) {
          pauseAutoScroll();
        } else if (e.deltaY > 1) {
          handleConversationScroll();
        }
      };
      const onTouchStart = (e: TouchEvent) => {
        if (e.touches.length > 0) {
          isUserTouchingScrollerRef.current = true;
          touchStartYRef.current = e.touches[0].clientY;
        }
      };
      const onTouchMove = (e: TouchEvent) => {
        if (e.touches.length > 0 && touchStartYRef.current !== null) {
          const deltaY = e.touches[0].clientY - touchStartYRef.current;
          // Swiping finger down (scrolling upward to earlier content) pauses auto-scroll immediately
          if (deltaY > 8 && nextEl.scrollHeight > nextEl.clientHeight + 8) {
            pauseAutoScroll();
          } else if (deltaY < -8) {
            handleConversationScroll();
          }
        }
      };
      const onTouchEndOrCancel = () => {
        isUserTouchingScrollerRef.current = false;
        touchStartYRef.current = null;
        handleConversationScroll();
      };
      const onKeyDown = (e: KeyboardEvent) => {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.isContentEditable)
        ) {
          return;
        }
        const isUpwardKey =
          e.key === 'ArrowUp' ||
          e.key === 'PageUp' ||
          e.key === 'Home' ||
          (e.key === ' ' && e.shiftKey);
        if (isUpwardKey && nextEl.scrollHeight > nextEl.clientHeight + 8) {
          pauseAutoScroll();
        }
      };

      nextEl.addEventListener('scroll', handleConversationScroll, { passive: true });
      nextEl.addEventListener('wheel', onWheel, { passive: true });
      nextEl.addEventListener('touchstart', onTouchStart, { passive: true });
      nextEl.addEventListener('touchmove', onTouchMove, { passive: true });
      nextEl.addEventListener('touchend', onTouchEndOrCancel, { passive: true });
      nextEl.addEventListener('touchcancel', onTouchEndOrCancel, { passive: true });
      nextEl.addEventListener('keydown', onKeyDown);

      scrollerCleanupRef.current = () => {
        nextEl.removeEventListener('scroll', handleConversationScroll);
        nextEl.removeEventListener('wheel', onWheel);
        nextEl.removeEventListener('touchstart', onTouchStart);
        nextEl.removeEventListener('touchmove', onTouchMove);
        nextEl.removeEventListener('touchend', onTouchEndOrCancel);
        nextEl.removeEventListener('touchcancel', onTouchEndOrCancel);
        nextEl.removeEventListener('keydown', onKeyDown);
        detachTapGuard();
      };
    }
  }, [handleConversationScroll, pauseAutoScroll]);

  useEffect(() => {
    return () => {
      if (scrollerCleanupRef.current) {
        scrollerCleanupRef.current();
        scrollerCleanupRef.current = null;
      }
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      if (programmaticScrollRafRef.current !== null) {
        cancelAnimationFrame(programmaticScrollRafRef.current);
        programmaticScrollRafRef.current = null;
      }
    };
  }, []);

  // Restore saved scroll position when revisiting a conversation, or pin to bottom for a fresh open
  useEffect(() => {
    if (!taskId || isStreamingResponse) return;
    const saved = getScreenScrollPosition(`chat:${taskId}`);
    if (typeof saved === 'number' && saved > 0 && containerRef.current) {
      requestAnimationFrame(() => {
        const container = containerRef.current;
        if (container && !isStreamingResponse) {
          isProgrammaticScrollRef.current = true;
          container.scrollTop = saved;
          lastScrollTopRef.current = container.scrollTop;
          lastScrollHeightRef.current = container.scrollHeight;
          const restoredState = evaluateAutoScrollState({
            scrollTop: container.scrollTop,
            scrollHeight: container.scrollHeight,
            clientHeight: container.clientHeight,
            userScrolledUp: true,
            resumeThreshold: 64,
          });
          userScrolledUpRef.current = restoredState.userScrolledUp;
          shouldAutoScrollRef.current = restoredState.shouldAutoScroll;
          setIsAutoScrollPaused(!restoredState.shouldAutoScroll);
          requestAnimationFrame(() => {
            isProgrammaticScrollRef.current = false;
          });
        }
      });
    } else {
      resumeAutoScroll();
      schedulePinToBottom({ force: true });
    }
  }, [taskId, resumeAutoScroll, schedulePinToBottom]);

  // When a new user message is submitted, reset auto-scroll lock and align to bottom.
  // When any other new message arrives while pinned, smoothly stay pinned to the bottom.
  const prevStreamingRef = useRef(false);
  const prevMsgCountRef = useRef(displayMessages.length);
  useEffect(() => {
    const lastMsg = displayMessages[displayMessages.length - 1];
    const msgCountIncreased = displayMessages.length > prevMsgCountRef.current;
    const newTurnStarted = (!prevStreamingRef.current && isStreamingResponse) || (msgCountIncreased && lastMsg?.role === 'user');
    prevMsgCountRef.current = displayMessages.length;

    if (!prevStreamingRef.current && isStreamingResponse) {
      thinkingStartRef.current = Date.now();
    }

    if (newTurnStarted) {
      resumeAutoScroll();
      schedulePinToBottom({ force: true });
    } else if (msgCountIncreased && shouldAutoScrollRef.current && !userScrolledUpRef.current && !isUserTouchingScrollerRef.current) {
      schedulePinToBottom();
    }
    prevStreamingRef.current = isStreamingResponse;
  }, [isStreamingResponse, displayMessages, resumeAutoScroll, schedulePinToBottom]);

  // Keep scroll position pinned to the bottom whenever messages, typing indicator, or streamed
  // content grows — ONLY while the user hasn't manually scrolled up, touched the scroller, or selected text.
  const lastDisplayMessage = displayMessages[displayMessages.length - 1];
  const lastMessageScrollKey = lastDisplayMessage
    ? `${lastDisplayMessage.id ?? ''}:${String(lastDisplayMessage.content ?? '').length}:${lastDisplayMessage.status ?? ''}`
    : '';
  useEffect(() => {
    if (
      shouldAutoScrollRef.current &&
      !userScrolledUpRef.current &&
      !isUserTouchingScrollerRef.current &&
      containerRef.current &&
      !hasActiveTextSelection(containerRef.current)
    ) {
      schedulePinToBottom();
    }
  }, [displayMessages.length, lastMessageScrollKey, steps, result, isStreamingResponse, isAssistantWorking, schedulePinToBottom]);

  // Initial animation on outer wrapper (skipped in ultra-lite or reduced-motion mode)
  useEffect(() => {
    if (getActivePerformanceProfile() === 'ultra-lite' || prefersReducedMotion) return;
    if (chatWrapperRef.current) {
      const ctx = gsap.context(() => {
        gsap.fromTo(
          chatWrapperRef.current,
          { opacity: 0, y: 10 },
          { opacity: 1, y: 0, duration: 0.3, ease: 'expo.out', clearProps: 'transform,opacity' }
        );
      }, chatWrapperRef);
      return () => ctx.revert();
    }
  }, [prefersReducedMotion]);

  // Toggle step expansion
  const toggleStep = (id: string) => {
    setExpandedSteps(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const sanitized = sanitizeComposerMessage(input);
      if (sanitized) {
        onSubmit(sanitized);
        draftInputRef.current = '';
        clearChatViewDraft(taskId || undefined);
        setInput('');
      }
    }
  };

  // Helper to clean message content (hide raw JSON outputs that are rendered as UI)
  const cleanMessageContent = (content: any) => {
    if (!content) return '';
    let text = typeof content === 'string' ? content : (typeof content === 'object' ? JSON.stringify(content) : String(content));
    
    // Fast-path guards to avoid running multiline regexes on clean conversational messages
    if (text.includes('"step_index"')) {
      text = text.replace(/\{"step_index"[\s\S]*?\}/g, '');
    }
    if (text.includes('"source"')) {
      text = text.replace(/^\{.*?"source"\s*:\s*"(?:MODEL|PLANNER_RESPONSE)".*?\}$/gm, '');
    }
    if (text.includes('```')) {
      text = text.replace(/```(json)?\n[\s\S]*?\n```/g, (match) => {
        if (
          match.includes('"graph"') || 
          match.includes('"labels"') || 
          match.includes('"datasets"') ||
          match.includes('"files"')
        ) {
          return '';
        }
        return match;
      });
    }
    if (/powered by/i.test(text) && /deku ai/i.test(text)) {
      text = text.replace(
        /(?:\n|^)\s*(?:---+\s*\n\s*)?[*_~]*Note:\s*As\s+Deku\s+AI,\s*I\s+am\s+powered\s+by[^\n]*[*_~]*\s*$/gim,
        ''
      );
    }
    if (/grammar\s*(?:&|and)\s*hindi/i.test(text)) {
      text = text.replace(
        /(?:^|\n)\s*>?\s*[*_~]*Grammar\s*(?:&|and)\s*Hindi\s*:?[*_~]*[^\n]*(?:\n\s*>[^\n]*)*\n*/gi,
        '\n'
      );
    }
    if (/key\s+takeaway\s*:/i.test(text)) {
      text = text.replace(
        /(?:^|\n)\s*>+\s*[*_~]*Key\s+Takeaway\s*:?[*_~]*[^\n]*(?:\n\s*>[^\n]*)*\n*/gi,
        '\n'
      );
    }
    if (/source\s+references?\s*:/i.test(text)) {
      text = text.replace(
        /(?:^|\n)\s*(?:---+\s*\n\s*)?[*_~]*Source\s+references?\s*:[^\n]*(?:\n(?![#\n>-])[^\n]*)*[*_~]*\n*/gi,
        '\n'
      );
    }
    return sanitizeAssistantResponse(text).trim();
  };

  // Per-message parsed payload cache so completed messages never re-run regex/source extraction on input keystrokes or scroll events
  const messageParseCacheRef = useRef<Map<string, {
    raw: string;
    thought: string | null;
    cleanedContent: string;
    parsedSources: ReturnType<typeof parseSourcesFromMarkdown>;
  }>>(new Map());

  // Track bubbles that have already completed their first-appearance spring scale-up animation
  const settledBubbleIdsRef = useRef<Set<string>>(new Set());
  const messageFallbackTimestampRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    settledBubbleIdsRef.current.clear();
    messageFallbackTimestampRef.current.clear();
  }, [taskId]);

  const relativeTimeNow = useRelativeTimeNow(displayMessages.length > 0, 30000);

  // Helper to render each message item in the virtualized list (memoized so typing in composer doesn't re-render messages)
  /* Single backward pass that resolves, for every message index, the closest
     preceding user message. Previously this was recomputed with
     displayMessages.slice(0, index).reverse().find(...) for every assistant
     message on every render — O(n^2) with a fresh array allocation per message. */
  const prevUserMessageByIndex = React.useMemo(() => {
    const map = new Map<number, any>();
    let lastUser: any;
    for (let i = 0; i < displayMessages.length; i++) {
      if (displayMessages[i]?.role === 'user') lastUser = displayMessages[i];
      map.set(i, lastUser);
    }
    return map;
  }, [displayMessages]);

  const renderMessageItem = React.useCallback((index: number, msg: any, explicitWindowStartIndex?: number, groupMeta?: MessageGroupItemMeta) => {
    if (!msg) return null;
    const maxWindow = Math.max(24, virtualizationBudget.maxRenderedMessagesWindow || 60);
    const windowStartIndex = explicitWindowStartIndex ?? Math.max(0, displayMessages.length - maxWindow);
    const staggerDelayMs = getChatBubbleStaggerDelayMs(index, windowStartIndex);
    const staggerStyle = getChatMessageStaggerStyle(index, windowStartIndex);
    const isGroupedWithPrev = Boolean(groupMeta?.isGroupedWithPrev);
    const isGroupedWithNext = Boolean(groupMeta?.isGroupedWithNext);
    const showAvatar = groupMeta ? groupMeta.showAvatar : !isGroupedWithPrev;
    const isTightContinuation = groupMeta ? groupMeta.isTightContinuation : isGroupedWithPrev;

    const rawTimestamp = msg.timestamp ?? msg.createdAt ?? msg.created_at;
    const timestampCacheKey = `${msg.role}:${msg.id || index}`;
    let resolvedTimestamp: string | number | Date | undefined = rawTimestamp;
    if (resolvedTimestamp === undefined || resolvedTimestamp === null || resolvedTimestamp === '') {
      let fallbackMs = messageFallbackTimestampRef.current.get(timestampCacheKey);
      if (fallbackMs === undefined) {
        fallbackMs = Date.now();
        messageFallbackTimestampRef.current.set(timestampCacheKey, fallbackMs);
      }
      resolvedTimestamp = fallbackMs;
    }
    const relativeTimeLabel = formatRelativeTimestamp(resolvedTimestamp, relativeTimeNow);
    const exactTimeTitle = formatExactTimestamp(resolvedTimestamp);
    const isoTimestamp = toIsoTimestamp(resolvedTimestamp);

    if (msg.role === 'user') {
      const msgId = msg.id || String(index);
      const isEditingThis = editingTarget?.id === msgId;
      const isPressedThis = pressedMessageId === msgId;
      const isSelectedThis = contextMenuState.isOpen && contextMenuState.messageId === msgId;
      const cleanedText = cleanUserMessage(msg.content);
      const attachedImageUrl = extractUserImageAttachment(msg.content);
      const attachedImageUrls = extractAllUserImageAttachments(msg.content);
      const messageAttachmentsMeta = extractMessageAttachmentsMeta(msg.content);
      const studyBadge = extractStudySourceBadge(msg.content);
      const memoryUpdate = msg.metadata?.memoryUpdate;
      const isEdited = Boolean(msg.metadata?.edited);
      const userLongPressHandlers = getUserMessageGestureProps({
        messageId: msgId,
        messageText: cleanedText,
        timestamp: msg.timestamp,
      });

      const userBubbleKey = `user:${msgId}`;
      const userSpringState = resolveBubbleSpringState(settledBubbleIdsRef.current, userBubbleKey);

      return (
        <React.Fragment key={msgId}>
          <div
            data-message="user"
            data-bubble-spring={userSpringState}
            data-grouped-with-prev={isGroupedWithPrev ? 'true' : 'false'}
            data-grouped-with-next={isGroupedWithNext ? 'true' : 'false'}
            data-group-position={groupMeta?.groupPosition ?? 0}
            data-group-size={groupMeta?.groupSize ?? 1}
            data-stagger-index={index}
            data-stagger-delay-ms={staggerDelayMs}
            style={userSpringState === 'enter' ? staggerStyle : undefined}
            onAnimationEnd={(e) => {
              if (e.target === e.currentTarget) {
                settledBubbleIdsRef.current.add(userBubbleKey);
              }
            }}
            className={cn(
              "w-full max-w-3xl mx-auto px-4 sm:px-6 flex justify-end group relative",
              userSpringState === 'enter'
                ? "chat-message-enter chat-message-user-enter"
                : "chat-message-spring-settled",
              isTightContinuation ? "mt-0.5" : "mt-3",
              isGroupedWithNext ? "mb-0" : "mb-1.5"
            )}
          >
            <div className="relative flex items-center gap-1.5 max-w-[85%] sm:max-w-[75%]">
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  data-testid="user-message-menu-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    const bubbleColumn = e.currentTarget.parentElement?.nextElementSibling as HTMLElement | null;
                    const bubbleEl = (bubbleColumn?.querySelector('[data-testid="user-message-bubble"]') as HTMLElement | null) || bubbleColumn;
                    const rect = (bubbleEl || e.currentTarget).getBoundingClientRect();
                    openMessageContextMenu({
                      anchor: {
                        x: rect.right,
                        y: rect.bottom,
                        rect: {
                          top: rect.top,
                          bottom: rect.bottom,
                          left: rect.left,
                          right: rect.right,
                          width: rect.width,
                          height: rect.height,
                        },
                        align: 'right',
                      },
                      messageId: msgId,
                      messageText: cleanedText,
                      timestamp: msg.timestamp,
                      role: 'user',
                    });
                  }}
                  className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 sm:opacity-0 max-sm:opacity-70 transition-opacity p-1.5 rounded-full bg-card/80 hover:bg-card border border-border shadow-xs text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                  title="Message actions"
                  aria-label="Message actions"
                >
                  <MoreVertical size={14} />
                </button>
              </div>
              <div className="flex flex-col items-end min-w-0">
                {messageAttachmentsMeta.length > 0 && (
                  <MessageAttachmentCards
                    attachments={messageAttachmentsMeta}
                    imageUrls={attachedImageUrls}
                  />
                )}
                {studyBadge && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsStudyMode(true);
                      setIsStudySourcePickerOpen(true);
                    }}
                    className="mb-1.5 inline-flex max-w-full items-center gap-2 rounded-full border border-zinc-200 bg-zinc-100 px-3 py-1.5 text-[12.5px] font-semibold text-zinc-900 shadow-xs transition-colors hover:bg-zinc-200 dark:border-white/10 dark:bg-[#2A2B2F] dark:text-white dark:hover:bg-[#34363C]"
                  >
                    {studyBadge.isPdf ? (
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-rose-500/15 text-[8.5px] font-extrabold text-rose-500">
                        PDF
                      </span>
                    ) : (
                      <FileText className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                    )}
                    <span className="max-w-[200px] truncate sm:max-w-[260px]">{studyBadge.name}</span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  </button>
                )}
                <div
                  data-testid="user-message-bubble"
                  data-long-press-state={isSelectedThis ? 'selected' : isPressedThis ? 'pressed' : 'idle'}
                  style={{ WebkitTouchCallout: 'none' }}
                  {...userLongPressHandlers}
                  className={cn(
                    "chat-bubble-hover-user bg-[#000000] text-[#FFFFFF] dark:bg-[#FFFFFF] dark:text-[#000000] px-4 py-2.5 rounded-2xl text-sm font-medium tracking-[-0.005em] shadow-[0_2px_10px_-3px_rgba(0,0,0,0.18)] dark:shadow-[0_4px_16px_-4px_rgba(0,0,0,0.5)] leading-relaxed space-y-2 overflow-hidden max-sm:select-none sm:select-text transition-[transform,box-shadow,opacity] duration-150 ease-out",
                    isGroupedWithPrev ? "rounded-tr-md" : "rounded-tr-sm",
                    isGroupedWithNext && "rounded-br-md",
                    isPressedThis && "scale-[0.975] opacity-90",
                    isSelectedThis && "ring-2 ring-foreground/30 dark:ring-white/40 scale-[1.01]",
                    isEditingThis && "ring-2 ring-primary/50 dark:ring-white/40"
                  )}
                >
                  {attachedImageUrl && messageAttachmentsMeta.length === 0 && (
                    <UserAttachedImagePreview imageUrl={attachedImageUrl} />
                  )}
                  {cleanedText && (
                    <div className="whitespace-pre-wrap break-words max-sm:select-none sm:select-text">
                      {cleanedText}
                      {studyBadge && (
                        <span className="ml-2 inline-flex items-center gap-1 align-middle text-[12px] font-semibold text-sky-400 dark:text-indigo-600">
                          <BookOpen className="h-3.5 w-3.5" />
                          Study
                        </span>
                      )}
                    </div>
                  )}
                </div>
                {(isEdited || relativeTimeLabel) && (
                  <div className="mt-1 pr-1 flex items-center gap-1.5 text-[10.5px] leading-none text-muted-foreground/70 select-none">
                    {isEdited && (
                      <span data-testid="message-edited-badge">Edited</span>
                    )}
                    {isEdited && relativeTimeLabel && <span aria-hidden="true">·</span>}
                    {relativeTimeLabel && (
                      <time
                        data-testid="message-relative-timestamp"
                        dateTime={isoTimestamp}
                        title={exactTimeTitle}
                      >
                        {relativeTimeLabel}
                      </time>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
          {memoryUpdate && (
            <div className="w-full max-w-3xl mx-auto px-4 sm:px-6 mt-0.5 mb-1.5 flex justify-start">
              <MemoryUpdatedIndicator memoryUpdate={memoryUpdate} />
            </div>
          )}
        </React.Fragment>
      );
    }

    if (msg.role === 'assistant') {
      const raw = typeof msg.content === 'string' ? msg.content : String(msg.content || '');
      const cacheKey = msg.id || `idx_${index}`;
      let cached = messageParseCacheRef.current.get(cacheKey);
      if (!cached || cached.raw !== raw) {
        const { thought: extractedThought, content: extracted } = extractThoughtProcess(raw);
        const cleaned = cleanMessageContent(extracted || raw);
        const sources = parseSourcesFromMarkdown(cleaned);
        cached = {
          raw,
          thought: extractedThought,
          cleanedContent: cleaned,
          parsedSources: sources,
        };
        if (messageParseCacheRef.current.size >= virtualizationBudget.maxRenderedMessagesWindow) {
          const oldestKey = messageParseCacheRef.current.keys().next().value;
          if (oldestKey) messageParseCacheRef.current.delete(oldestKey);
        }
        messageParseCacheRef.current.set(cacheKey, cached);
      }
      const { cleanedContent, parsedSources } = cached;
      if (!cleanedContent && isAssistantWorking) return null;
      if (!cleanedContent && raw && (result || chartData)) return null;
      if (!cleanedContent) return null;

      const msgKey = msg.id || `msg-${index}`;
      const isCompleted = Boolean(completedTypewriters[msgKey]);
      const isLatestAssistant = index === displayMessages.length - 1 || (index === displayMessages.length - 2 && displayMessages[displayMessages.length - 1]?.role !== 'assistant');
      const isStreamingAssistant = isStreamingResponse && isLatestAssistant;
      const shouldAnimate = (!isCompleted && isLatestAssistant) || isStreamingAssistant;

      if (cleanedContent && !thoughtDurationsRef.current[msgKey]) {
        const elapsedSec = Math.max(0.8, Math.min(24, (Date.now() - thinkingStartRef.current) / 1000));
        thoughtDurationsRef.current[msgKey] = elapsedSec;
      }

      const prevUserMsg = prevUserMessageByIndex.get(index - 1);
      const prevUserPromptText = prevUserMsg ? cleanUserMessage(prevUserMsg.content) : cleanUserMessage(prompt);

      const writingDetection = detectWritingBlock(parsedSources.cleanedContent, prevUserPromptText);

      const assistantBubbleKey = `assistant:${msgKey}`;
      const assistantSpringState = resolveBubbleSpringState(settledBubbleIdsRef.current, assistantBubbleKey);
      const enableAiPartStagger = isStreamingAssistant || assistantSpringState === 'enter';

      let nextAiPartIndex = 0;
      const partStagger = (partType: string, extraClassName?: string) => {
        const props = getAiResponsePartStaggerProps(nextAiPartIndex++, {
          enabled: enableAiPartStagger,
          partType,
        });
        return {
          ...props,
          className: cn(extraClassName, props.className),
        };
      };

      return (
        <div
          key={msg.id || index}
          data-testid={`ai-message-${msgKey}`}
          data-message="assistant"
          data-bubble-spring={assistantSpringState}
          data-ai-streaming-stagger={enableAiPartStagger ? 'active' : 'settled'}
          data-streaming-state={isStreamingAssistant || shouldAnimate ? 'streaming' : 'settled'}
          data-grouped-with-prev={isGroupedWithPrev ? 'true' : 'false'}
          data-grouped-with-next={isGroupedWithNext ? 'true' : 'false'}
          data-group-position={groupMeta?.groupPosition ?? 0}
          data-group-size={groupMeta?.groupSize ?? 1}
          data-stagger-index={index}
          data-stagger-delay-ms={staggerDelayMs}
          style={assistantSpringState === 'enter' ? staggerStyle : undefined}
          onAnimationEnd={(e) => {
            if (e.target === e.currentTarget) {
              settledBubbleIdsRef.current.add(assistantBubbleKey);
            }
          }}
          className={cn(
            "w-full max-w-3xl mx-auto px-4 sm:px-6 group/ai-message relative flex",
            assistantSpringState === 'enter'
              ? "chat-message-enter chat-message-assistant-enter"
              : "chat-message-spring-settled",
            isTightContinuation ? "mt-0.5" : "mt-1.5",
            isGroupedWithNext ? "mb-0" : "mb-1.5"
          )}
        >
          <div
            className={cn(
              "chat-bubble-hover-assistant flex-1 min-w-0 -mx-2.5 px-2.5 -my-1 rounded-2xl caret-transparent",
              isTightContinuation ? "space-y-1.5 pt-0.5 pb-1" : "space-y-2 py-1"
            )}
          >
            {showAvatar && (
              <div {...partStagger('header', 'flex items-center justify-between gap-3')}>
                <div className="flex items-center gap-2 min-w-0">
                  <ManusLogo showBadge={false} />
                  {relativeTimeLabel && (
                    <time
                      data-testid="message-relative-timestamp"
                      dateTime={isoTimestamp}
                      title={exactTimeTitle}
                      className="text-[10.5px] leading-none text-muted-foreground/65 select-none whitespace-nowrap"
                    >
                      {relativeTimeLabel}
                    </time>
                  )}
                </div>
              </div>
            )}

            {cleanedContent ? (
              <>
                {writingDetection.isWritingBlock ? (
                  <div className="space-y-2.5 min-w-0">
                    {writingDetection.introText && (
                      <div {...partStagger('writing-intro', 'prose max-w-none text-foreground/95 font-medium chat-ai-stream-stagger')}>
                        <MarkdownRenderer content={writingDetection.introText} />
                      </div>
                    )}
                    <div {...partStagger('writing-block')}>
                      <WritingBlock
                        content={writingDetection.writingContent}
                        title={writingDetection.title}
                        animateTypewriter={shouldAnimate}
                        isStreaming={isStreamingAssistant}
                        onTypewriterComplete={() => handleTypewriterComplete(msgKey)}
                        onTypewriterTick={isLatestAssistant ? handleTypewriterTick : () => {}}
                      />
                    </div>
                    {writingDetection.outroText && (
                      <div {...partStagger('writing-outro', 'prose max-w-none text-foreground/90 chat-ai-stream-stagger')}>
                        <MarkdownRenderer content={writingDetection.outroText} />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="prose max-w-none text-foreground/90">
                    <div {...partStagger('editorial-visuals')}>
                      <AssistantEditorialVisuals
                        userPrompt={prevUserPromptText}
                        assistantContent={parsedSources.cleanedContent}
                        isStreaming={isStreamingAssistant}
                      />
                    </div>
                    <div {...partStagger('markdown-body', 'chat-ai-stream-stagger')}>
                      <MarkdownRenderer 
                        content={parsedSources.cleanedContent} 
                        animateTypewriter={shouldAnimate}
                        isStreaming={isStreamingAssistant}
                        onTypewriterComplete={() => handleTypewriterComplete(msgKey)}
                        onTypewriterTick={isLatestAssistant ? handleTypewriterTick : () => {}}
                      />
                    </div>
                  </div>
                )}
              </>
            ) : null}

            {/* Google Calendar Tool Card Detection */}
            {/(schedule|calendar event|meeting|add event to calendar)/i.test(cleanedContent || '') && (
              <div {...partStagger('tool-calendar')}>
                <WorkspaceToolCard
                  type="calendar_event"
                  data={{
                    summary: 'Team Sync & Project Discussion',
                    description: 'Scheduled via Deku Workspace AI Assistant',
                    startDateTime: new Date(Date.now() + 86400000).toISOString(),
                    endDateTime: new Date(Date.now() + 90000000).toISOString(),
                  }}
                />
              </div>
            )}

            {/* Gmail Draft Tool Card Detection */}
            {/(draft email|email draft|save draft|gmail draft)/i.test(cleanedContent || '') && (
              <div {...partStagger('tool-gmail-draft')}>
                <WorkspaceToolCard
                  type="gmail_draft"
                  data={{
                    subject: 'Project Status & Follow-up',
                    body: 'Hi Team,\n\nHere is the updated summary and action items discussed in our current session.\n\nBest regards,\nDeku AI',
                  }}
                />
              </div>
            )}

            {/* Google Doc Tool Card Detection */}
            {/(create google doc|new google doc|doc proposal|draft document)/i.test(cleanedContent || '') && (
              <div {...partStagger('tool-google-doc')}>
                <WorkspaceToolCard
                  type="google_doc"
                  data={{
                    title: 'Workspace Document',
                    content: cleanedContent.slice(0, 300) + '...',
                  }}
                />
              </div>
            )}

            {/* Google Sheet Tool Card Detection */}
            {/(create google sheet|spreadsheet proposal|new spreadsheet)/i.test(cleanedContent || '') && (
              <div {...partStagger('tool-google-sheet')}>
                <WorkspaceToolCard
                  type="google_sheet"
                  data={{
                    title: 'Workspace Spreadsheet',
                    values: [['Item', 'Category', 'Status', 'Date']],
                  }}
                />
              </div>
            )}

            {/* Google Slide Tool Card Detection */}
            {/(create presentation|slides presentation|new google slide)/i.test(cleanedContent || '') && (
              <div {...partStagger('tool-google-slide')}>
                <WorkspaceToolCard
                  type="google_slide"
                  data={{
                    title: 'Workspace Presentation Deck',
                  }}
                />
              </div>
            )}

            {/* Google Meet Tool Card Detection */}
            {/(google meet|instant meeting|video call link)/i.test(cleanedContent || '') && (
              <div {...partStagger('tool-google-meet')}>
                <WorkspaceToolCard
                  type="google_meet"
                  data={{
                    summary: 'Deku Video Meeting',
                    startDateTime: new Date().toISOString(),
                    endDateTime: new Date(Date.now() + 3600000).toISOString(),
                  }}
                />
              </div>
            )}

            {/* Google Task Tool Card Detection */}
            {/(add to-do|create task|new task list|google task)/i.test(cleanedContent || '') && (
              <div {...partStagger('tool-google-task')}>
                <WorkspaceToolCard
                  type="google_task"
                  data={{
                    title: 'Follow-up Task',
                    notes: 'Created via Deku Assistant',
                  }}
                />
              </div>
            )}

            {/* Google Sheets Read/Write Data Grid Component Detection */}
            {/(google sheet|spreadsheet|@sheets|read sheet|write to sheet|sheet data|data grid)/i.test(
              `${prevUserPromptText || ''} ${cleanedContent || ''}`
            ) && (
              <div {...partStagger('tool-sheets-grid')}>
                <GoogleSheetsDataGridCard
                  initialTitle="Workspace Spreadsheet"
                />
              </div>
            )}

            {/* Gmail Recent Emails Compact Card Detection */}
            {/(recent email|recent messages|gmail inbox|check gmail|check email|unread email|fetch email|@gmail)/i.test(
              `${prevUserPromptText || ''} ${cleanedContent || ''}`
            ) && (
              <div {...partStagger('tool-gmail-inbox')}>
                <GmailRecentEmailsCard />
              </div>
            )}

            {/* Google Drive File Browser & Selector Component Detection */}
            {/(google drive|drive files|list files|select file from drive|browse drive|my drive|@drive)/i.test(
              `${prevUserPromptText || ''} ${cleanedContent || ''}`
            ) && (
              <div {...partStagger('tool-drive-selector')}>
                <GoogleDriveSelectorCard
                  onSelectFile={(file, ctx) =>
                    handleDriveFileSelect(file, ctx?.formattedContext)
                  }
                />
              </div>
            )}

            {isLatestAssistant && (() => {
              const latestUserMessage = [...messages].reverse().find((message: any) => message?.role === 'user')?.content;
              const latestUserPrompt = typeof latestUserMessage === 'string' ? latestUserMessage : (latestUserMessage?.text || prompt || '');
              const mapRequest = extractManusMapRequest(String(latestUserPrompt));
              if (!mapRequest) return null;
              if (mapRequest.kind === 'route') {
                return (
                  <div {...partStagger('tool-route-planner')}>
                    <React.Suspense fallback={null}>
                      <RoutePlannerCard key={`route-${mapRequest.origin}-${mapRequest.destination}`} initialOrigin={mapRequest.origin} initialDestination={mapRequest.destination} autoCalculate />
                    </React.Suspense>
                  </div>
                );
              }
              return (
                <div {...partStagger('tool-google-map')}>
                  <React.Suspense fallback={null}>
                    <GoogleMapWidgetCard key={`location-${mapRequest.location}`} locationName={mapRequest.location} zoom={12} />
                  </React.Suspense>
                </div>
              );
            })()}

            {(() => {
              const prevUserMsg = index > 0 ? displayMessages[index - 1] : null;
              const wData = weatherMap[msg.id] || 
                weatherMap[msg.content] || 
                (prevUserMsg ? (weatherMap[prevUserMsg.id] || weatherMap[prevUserMsg.content]) : null) ||
                (Object.keys(weatherMap).length > 0 ? Object.values(weatherMap)[0] : null);
              
              const isWeatherContent = /(weather|temperature|forecast|humidity|celsius|fahrenheit|open-meteo|climate)/i.test(cleanedContent || '') ||
                (prevUserMsg && /(weather|temperature|forecast|delhi|mumbai|london|tokyo|city)/i.test(cleanUserMessage(prevUserMsg.content)));

              if (wData && isWeatherContent) {
                return (
                  <div {...partStagger('tool-weather')}>
                    <WeatherWidgetCard data={wData} className="my-3 animate-weather-card" />
                  </div>
                );
              }
              return null;
            })()}

            {cleanedContent && (() => {
              const resolvedSources = resolveMessageSourcesAndQueries({
                parsed: parsedSources,
                userPrompt: prevUserPromptText,
                assistantContent: parsedSources.cleanedContent || cleanedContent,
                steps: isLatestAssistant ? steps : undefined,
              });
              if (resolvedSources.sources.length === 0) {
                return null;
              }
              return (
                <div {...partStagger('sources')}>
                  <SourceCitations
                    sources={resolvedSources.sources}
                    searchQueries={resolvedSources.searchQueries}
                  />
                </div>
              );
            })()}

            {!showAvatar && relativeTimeLabel && cleanedContent && (
              <div className="pt-0.5 flex items-center">
                <time
                  data-testid="message-relative-timestamp"
                  dateTime={isoTimestamp}
                  title={exactTimeTitle}
                  className="text-[10.5px] leading-none text-muted-foreground/65 select-none"
                >
                  {relativeTimeLabel}
                </time>
              </div>
            )}

            {cleanedContent ? (
              <div {...partStagger('action-bar', isCompleted && isLatestAssistant ? 'chat-stream-settle-reveal' : undefined)}>
                <ConversationActionBar 
                  content={cleanedContent}
                  messageId={msgKey}
                  emojiReactions={messageReactions?.[msgKey] ?? extractMessageEmojiReactions(msg)}
                  onToggleEmojiReaction={
                    onReactToMessage
                      ? (emoji: string) => {
                          void onReactToMessage(msgKey, emoji);
                        }
                      : undefined
                  }
                  onSaveAsPdf={handleSaveAsPdf}
                  onRegenerate={() => {
                    const lastUser = displayMessages.slice(0, index).reverse().find((m: any) => m.role === 'user');
                    const promptToReRun = lastUser?.content ? cleanUserMessage(lastUser.content) : prompt;
                    if (promptToReRun) onSubmit(promptToReRun);
                  }}
                />
              </div>
            ) : null}
          </div>
        </div>
      );
    }
    return null;
  }, [
    editingTarget,
    pressedMessageId,
    contextMenuState.isOpen,
    contextMenuState.messageId,
    getUserMessageGestureProps,
    openMessageContextMenu,
    onSubmit,
    virtualizationBudget.maxRenderedMessagesWindow,
    isAssistantWorking,
    result,
    chartData,
    completedTypewriters,
    displayMessages,
    prompt,
    handleTypewriterComplete,
    handleSaveAsPdf,
    messageReactions,
    onReactToMessage,
    isStreamingResponse,
    messages,
    weatherMap,
    steps,
    prevUserMessageByIndex,
    relativeTimeNow,
  ]);

  // Helper to extract AI thought process (<think>...</think> or [THOUGHTS]...[/THOUGHTS])
  const extractThoughtProcess = (rawContent: any) => {
    if (!rawContent) return { thought: '', content: '' };
    const rawText = typeof rawContent === 'string' ? rawContent : (typeof rawContent === 'object' ? JSON.stringify(rawContent) : String(rawContent));
    if (!rawText) return { thought: '', content: '' };

    let thought = '';
    let content = rawText;

    // Match closed <think>...</think>
    const thinkMatch = rawText.match(/<think>([\s\S]*?)<\/think>/i);
    if (thinkMatch) {
      thought = thinkMatch[1].trim();
      content = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    } else {
      // Match unclosed <think> tag (e.g. streaming thoughts)
      const unclosedMatch = rawText.match(/<think>([\s\S]*)$/i);
      if (unclosedMatch) {
        thought = unclosedMatch[1].trim();
        content = rawText.replace(/<think>[\s\S]*$/i, '').trim();
      }
    }

    // Match [THOUGHTS]...[/THOUGHTS]
    if (!thought) {
      const thoughtsMatch = rawText.match(/\[THOUGHTS?\]([\s\S]*?)\[\/THOUGHTS?\]/i);
      if (thoughtsMatch) {
        thought = thoughtsMatch[1].trim();
        content = rawText.replace(/\[THOUGHTS?\][\s\S]*?\[\/THOUGHTS?\]/gi, '').trim();
      }
    }

    // Strip internal prompt headers if any
    content = content.replace(/^\[MODE:\s*THINK HARDER[^\]]*\]\s*/gi, '').trim();

    return { thought, content };
  };

  // Render a single step (Task Progress Item)
  const renderStep = (step: Step) => {
    const isCompleted = step.status === 'completed';
    const isRunning = step.status === 'running';
    const isExpanded = expandedSteps[step.id] || isRunning;

    return (
      <div key={step.id} className="border border-[#E5E5E5] dark:border-white/[0.09] rounded-xl bg-[#FFFFFF]/80 dark:bg-[#141414]/80 backdrop-blur-xs overflow-hidden my-2 shadow-[0_2px_8px_-4px_rgba(0,0,0,0.06)] dark:shadow-[0_4px_16px_-8px_rgba(0,0,0,0.45)] animate-in fade-in slide-in-from-bottom-2">
        <button 
          type="button"
          onClick={() => toggleStep(step.id)}
          className="w-full flex items-center justify-between p-3 hover:bg-manus-soft/60 dark:hover:bg-white/[0.04] transition-colors text-left cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            {isCompleted ? (
              <TaskSuccessCheckmark
                size="sm"
                showRing={true}
                testId={`step-success-${step.id}`}
              />
            ) : (
              <div className={cn(
                "flex items-center justify-center w-5 h-5 rounded-full border shrink-0 transition-colors",
                isRunning ? "border-[#000000] dark:border-[#FFFFFF] border-t-transparent animate-spin" : "border-[#E0E0E0] dark:border-[#333333] text-[#777777]"
              )} />
            )}
            <span className={cn(
              "text-sm font-medium truncate",
              isCompleted || isRunning ? "text-foreground" : "text-muted-foreground"
            )}>
              {step.label}
            </span>
          </div>
          <ChevronDown size={16} className={cn("text-muted-foreground shrink-0 transition-transform duration-200 ease-out", isExpanded && "rotate-180")} />
        </button>

        {isExpanded && step.trace && step.trace.length > 0 && (
          <div className="bg-manus-soft/30 p-3 pt-0 space-y-2 border-t border-border/30">
            <div className="h-2" /> {/* Spacer */}
            {step.trace.map((line, idx) => {
              // Parse trace lines for pills
              let icon = <Check size={12} />;
              let text = line;
              let type = 'default';

              if (line.startsWith('Searching for:')) {
                icon = <Search size={12} />;
                text = line.replace('Searching for:', '').trim();
                type = 'search';
              } else if (line.startsWith('Fetching:')) {
                icon = <Globe size={12} />;
                text = line.replace('Fetching:', '').trim();
                type = 'web';
              } else if (line.startsWith('Reading:')) {
                icon = <FileCode size={12} />;
                text = line.replace('Reading:', '').trim();
                type = 'file';
              } else if (line.includes('Clicking')) {
                icon = <MousePointer2 size={12} />;
                type = 'action';
              }

              return (
                <div
                  key={idx}
                  style={{ animationDelay: `${Math.min(idx * 35, 240)}ms` }}
                  className="manus-thought-step-enter flex items-center gap-2"
                >
                  <div className={cn(
                    "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border max-w-full truncate",
                    type !== 'default'
                      ? "bg-[#F2F2F2] dark:bg-[#171717] text-[#000000] dark:text-[#FFFFFF] border-[#E0E0E0] dark:border-[#333333]"
                      : "bg-[#FAFAFA] dark:bg-[#111111] border-[#E0E0E0] dark:border-[#333333] text-[#777777] dark:text-[#AAAAAA]"
                  )}>
                    {icon}
                    <span className="truncate">{text}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const footerRenderRef = useRef<() => React.ReactNode>(() => null);
  const footerSubscribersRef = useRef<Set<() => void>>(new Set());

  const shouldShowThinkingIndicator = React.useMemo(() => {
    let lastUserMessageIndex = -1;
    displayMessages.forEach((message, index) => {
      if (message?.role === 'user') lastUserMessageIndex = index;
    });

    const hasVisibleAssistantMessage = displayMessages
      .slice(lastUserMessageIndex + 1)
      .some((message) => {
        if (message?.role !== 'assistant') return false;
        const { content } = extractThoughtProcess(message.content);
        return Boolean(cleanMessageContent(content || message.content));
      });

    return shouldShowChatThinkingIndicator({
      isAssistantWorking,
      hasCurrentUserMessage: lastUserMessageIndex >= 0 || Boolean(prompt.trim()),
      hasVisibleAssistantMessage,
    });
  }, [displayMessages, isAssistantWorking, prompt]);

  const isTypingIndicatorActive = isAssistantWorking || isStreamingResponse;
  const showDebouncedTypingIndicator = useDebouncedTypingIndicator(
    isTypingIndicatorActive,
    TYPING_INDICATOR_MIN_VISIBLE_MS,
    taskId
  );

  /* The rendered message list is memoised so that typing in the composer — or
     any other unrelated state change — does not rebuild and re-render every
     message bubble in the conversation. */
  const maxRenderedWindow = Math.max(24, virtualizationBudget.maxRenderedMessagesWindow || 60);
  const startIdx = Math.max(0, displayMessages.length - maxRenderedWindow);

  const messageGroups = useMessageGroups(displayMessages, {
    startIndex: startIdx,
  });

  const renderedMessageGroups = React.useMemo(() => {
    return messageGroups.map((group) => (
      <div
        key={group.groupId}
        data-testid={`message-group-${group.role}`}
        data-message-group={group.role}
        data-group-size={group.messages.length}
        className="flex flex-col"
      >
        {group.messages.map((item) =>
          renderMessageItem(item.index, item.message, startIdx, item.meta)
        )}
      </div>
    ));
  }, [messageGroups, startIdx, renderMessageItem]);

  footerRenderRef.current = () => {
    let latestUserMsg: any;
    for (let i = displayMessages.length - 1; i >= 0; i--) {
      if (displayMessages[i]?.role === 'user') {
        latestUserMsg = displayMessages[i];
        break;
      }
    }
    const latestUserPromptText = latestUserMsg?.content
      ? cleanUserMessage(latestUserMsg.content)
      : cleanUserMessage(prompt);

    const isComplexMultiStepReasoning = shouldShowThinkingIndicator
      ? isComplexMultiStepReasoningTask({
          steps,
          activities,
          phase,
          isThinkHarder,
          promptText: latestUserMsg?.content || prompt,
        })
      : false;

    return (
      <div className="w-full max-w-3xl mx-auto px-4 sm:px-6 space-y-2 pb-48 sm:pb-52 pt-1">
        {shouldShowThinkingIndicator ? (
          <div
            data-testid="chat-thinking-indicator"
            data-reasoning-pulse={isComplexMultiStepReasoning ? 'true' : 'false'}
            role="status"
            aria-live="polite"
            aria-label={isComplexMultiStepReasoning ? 'AI is reasoning through multiple steps' : 'AI is thinking'}
            className="chat-thinking-row w-full"
          >
            <div
              className={cn(
                'chat-thinking-bubble',
                isComplexMultiStepReasoning && 'chat-thinking-bubble--reasoning'
              )}
            >
              <SquareMatrixThinkingLoader />
              <div
                data-testid="chat-ai-typing-indicator"
                className="chat-typing-status"
                aria-label="AI is typing"
              >
                <span className="chat-typing-dots" aria-hidden="true">
                  <span className="typing-dot" />
                  <span className="typing-dot" />
                  <span className="typing-dot" />
                </span>
                <span className="chat-typing-label">AI is typing...</span>
              </div>
            </div>
          </div>
        ) : showDebouncedTypingIndicator ? (
          <div
            data-testid="chat-ai-typing-indicator"
            role="status"
            aria-live="polite"
            aria-label="AI is typing"
            className="chat-thinking-row chat-typing-streaming-row w-full"
          >
            <div className="chat-typing-streaming-pill">
              <SquareMatrixThinkingLoader compact />
              <span className="chat-typing-dots" aria-hidden="true">
                <span className="typing-dot" />
                <span className="typing-dot" />
                <span className="typing-dot" />
              </span>
              <span className="chat-typing-label">AI is typing...</span>
            </div>
          </div>
        ) : null}

      {/* Final Result */}
      {(() => {
        const hasChart = Boolean(
          (result?.type === 'graph' || result?.chartData || chartData) &&
          ((result?.chartData?.labels && result.chartData.labels.length > 0) || (chartData?.labels && chartData.labels.length > 0))
        );
        const hasFiles = Boolean(result?.files && Array.isArray(result.files) && result.files.length > 0);

        if (!result || (!hasChart && !hasFiles)) return null;

        return (
          <div className="w-full my-2 animate-in fade-in slide-in-from-bottom-3 duration-300">
            <div className="w-full min-w-0">
              <div className="border border-border/70 dark:border-white/[0.10] rounded-2xl bg-white dark:bg-card overflow-hidden shadow-sm dark:shadow-[0_10px_28px_-14px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.04)] hover:shadow-md transition-shadow p-5">
                {hasChart && (
                  <div
                    {...getAiResponsePartStaggerProps(0, { enabled: true, partType: 'result-chart' })}
                    className={cn(
                      'space-y-3',
                      getAiResponsePartStaggerProps(0, { enabled: true, partType: 'result-chart' }).className
                    )}
                  >
                    <div className="flex items-center justify-between border-b border-border/40 pb-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-foreground/70 inline-block" />
                        {result.detectedChartType ? `${result.detectedChartType.toUpperCase()} CHART` : 'DATA VISUALIZATION'}
                      </span>
                    </div>
                    <div className="h-[320px] w-full pt-2">
                      <React.Suspense fallback={null}>
                        <ChartResult 
                          type={result.detectedChartType || result.type || 'bar'} 
                          data={result.chartData || chartData} 
                        />
                      </React.Suspense>
                    </div>
                  </div>
                )}
                
                {hasFiles && (
                  <div
                    {...getAiResponsePartStaggerProps(hasChart ? 1 : 0, { enabled: true, partType: 'result-files' })}
                    className={cn(
                      'pt-2',
                      hasChart && 'mt-4 pt-4 border-t border-border/40',
                      getAiResponsePartStaggerProps(hasChart ? 1 : 0, { enabled: true, partType: 'result-files' }).className
                    )}
                  >
                    <FileAttachments files={result.files} />
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Error State Card */}
      {status === 'error' && !isAssistantWorking && (
        <div className="flex gap-3 w-full my-2 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <div className="w-8 shrink-0 flex items-start pt-1">
            <div className="w-8 h-8 rounded-full bg-destructive/10 text-destructive flex items-center justify-center">
              <AlertCircle size={16} />
            </div>
          </div>
          <div className="flex-1 space-y-2.5 min-w-0">
            <div className="p-4 rounded-2xl bg-destructive/5 border border-destructive/20 text-sm">
              <p className="font-semibold text-destructive mb-1">Execution Interrupted</p>
              <p className="text-muted-foreground text-xs leading-relaxed">
                {result?.error && typeof result?.content === 'string' && result.content.trim()
                  ? result.content
                  : 'The stream was interrupted or the AI provider is temporarily unavailable. Check your connection and API key/provider settings, then select Retry.'}
              </p>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const lastUser = [...displayMessages].reverse().find((m: any) => m.role === 'user');
                    const promptToRetry = lastUser?.content ? cleanUserMessage(lastUser.content) : prompt;
                    if (promptToRetry) onSubmit(promptToRetry);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-destructive text-white hover:bg-destructive/90 active:scale-95 text-xs font-medium transition-all shadow-xs cursor-pointer"
                >
                  <RotateCw size={14} />
                  <span>Retry Request</span>
                </button>
                <button
                  type="button"
                  onClick={onReset}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-border bg-background hover:bg-muted active:scale-95 text-xs font-medium transition-all cursor-pointer text-muted-foreground hover:text-foreground"
                >
                  <span>Reset</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <div ref={bottomRef} className="h-4 shrink-0" />
    </div>
    );
  };

  const virtuosoContext = React.useMemo(() => ({
    isAssistantWorking,
    isStreamingResponse,
    showDebouncedTypingIndicator,
    status,
    result,
    chartData,
    messagesCount: displayMessages.length,
    activities,
  }), [
    isAssistantWorking,
    isStreamingResponse,
    showDebouncedTypingIndicator,
    status,
    result,
    chartData,
    displayMessages.length,
    activities,
  ]);

  useEffect(() => {
    footerSubscribersRef.current.forEach((notify) => {
      try { notify(); } catch {}
    });
  }, [virtuosoContext]);

  const virtuosoComponents = React.useMemo(() => ({
    Footer: function VirtuosoStableFooter(_props: { context?: typeof virtuosoContext }) {
      const [, setTick] = React.useState(0);
      React.useEffect(() => {
        const listener = () => setTick((t) => t + 1);
        footerSubscribersRef.current.add(listener);
        return () => {
          footerSubscribersRef.current.delete(listener);
        };
      }, []);
      return <>{footerRenderRef.current()}</>;
    }
  }), []);

  return (
    <div ref={chatWrapperRef} className="flex flex-col h-full bg-manus-cream dark:bg-background relative">
      {/* Embedded Connector-Aware Study Mode Header inside Chat */}
      {isStudyMode && (
        <StudyModeHeader
          selectedSource={studySource}
          onOpenSourcePicker={() => setIsStudySourcePickerOpen(true)}
          onQuickUploadClick={() => setIsStudySourcePickerOpen(true)}
          onRefreshConnectors={() => {
            void refreshBackendConnectors();
            toast.success('Refreshed connected Study sources');
          }}
          onClearSource={() => {
            setStudySource(null);
            toast.info('Cleared selected study source');
          }}
          onExitStudyMode={() => {
            setIsStudyMode(false);
            toast.info('Exited Study Mode');
          }}
          onOpenSettingsConnectors={() => setIsConnectorsStoreOpen(true)}
          onSelectQuickAction={handleRunStudyQuickAction}
          disableQuickActions={isAssistantWorking}
        />
      )}

      {/* Virtualized Chat Area Container */}
      <div className="flex-1 min-h-0 relative overflow-hidden">
        <div
          ref={handleScrollerRef}
          data-testid="virtuoso-scroller"
          data-virtuoso-scroller="true"
          data-autoscroll-paused={isAutoScrollPaused ? 'true' : 'false'}
          className="h-full w-full overflow-y-auto relative touch-pan-y custom-scrollbar overscroll-contain pt-2"
        >
          {renderedMessageGroups}
          {footerRenderRef.current()}
        </div>
      </div>

      {/* Input Area — cleanly anchored within ChatView column with soft fade scrim */}
      <div 
        className="absolute bottom-0 inset-x-0 px-4 pb-3 pt-7 flex flex-col items-center gap-2 z-30 bg-gradient-to-t from-manus-cream via-manus-cream/95 to-transparent dark:from-background dark:via-background/95 dark:to-transparent pointer-events-none"
        style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}
      >
        <AgentToolApprovalPrompt />
        {(isThinkHarder || activeComposerTool === 'create_image' || isDeepResearchMode || isStudyMode) && (
          <div className="pointer-events-auto flex items-center gap-2 flex-wrap max-w-3xl w-full px-2">
            {activeComposerTool === 'create_image' && (
              <div className="manus-tag-pop inline-flex items-center gap-2 px-3 py-1 bg-sky-600 text-white rounded-full text-xs font-semibold shadow-md">
                <ImageIcon size={14} />
                <span>Create image</span>
                <div className="inline-flex items-center gap-1 ml-1">
                  {(['1:1', '16:9', '9:16', '4:3'] as const).map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setImageAspectRatio(ratio)}
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-[10px] font-bold transition-colors',
                        imageAspectRatio === ratio ? 'bg-white text-sky-700' : 'bg-white/20 text-white hover:bg-white/30'
                      )}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setActiveComposerTool(null)}
                  className="p-0.5 hover:bg-white/20 rounded-full inline-flex items-center justify-center"
                  title="Exit Create image mode"
                  aria-label="Exit Create image mode"
                >
                  <X size={12} />
                </button>
              </div>
            )}
            {isThinkHarder && (
              <div className="manus-tag-pop inline-flex items-center gap-1.5 px-3 py-1 bg-[#000000] text-[#FFFFFF] dark:bg-[#FFFFFF] dark:text-[#000000] rounded-full text-xs font-semibold shadow-md">
                <Brain size={14} />
                <span>Thinking</span>
                <button
                  type="button"
                  onClick={() => setIsThinkHarder(false)}
                  className="manus-touch-target min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 -m-2 sm:m-0 p-0.5 hover:bg-white/20 dark:hover:bg-black/20 rounded-full ml-1 inline-flex items-center justify-center"
                  title="Remove Thinking mode"
                  aria-label="Remove Thinking mode"
                >
                  <X size={12} />
                </button>
              </div>
            )}
            {isDeepResearchMode && (
              <div className="manus-tag-pop inline-flex items-center gap-1.5 px-3 py-1 bg-indigo-600 text-white rounded-full text-xs font-semibold shadow-md">
                <Telescope size={14} />
                <span>Deep research</span>
                <button
                  type="button"
                  onClick={() => setIsDeepResearchMode(false)}
                  className="p-0.5 hover:bg-white/20 rounded-full ml-0.5 inline-flex items-center justify-center"
                  title="Disable Deep research"
                  aria-label="Disable Deep research"
                >
                  <X size={12} />
                </button>
              </div>
            )}
            {isStudyMode && (
              <div className="manus-tag-pop inline-flex items-center gap-1.5 px-3 py-1 bg-sky-500/15 text-sky-700 dark:bg-sky-400/20 dark:text-sky-300 border border-sky-400/40 rounded-full text-xs font-semibold shadow-sm">
                <BookOpen size={14} />
                <span className="max-w-[160px] truncate">
                  Study{studySource ? ` · ${studySource.name}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => setIsStudyMode(false)}
                  className="p-0.5 hover:bg-sky-500/20 rounded-full ml-0.5 inline-flex items-center justify-center"
                  title="Exit Study Mode"
                  aria-label="Exit Study Mode"
                >
                  <X size={12} />
                </button>
              </div>
            )}
          </div>
        )}
        <div 
          data-testid="manus-input-container"
          data-listening={isListening ? "true" : "false"}
          data-video-search-trigger={isListening && isVideoSearchTriggerActive ? "true" : "false"}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            "pointer-events-auto manus-input-container w-full max-w-3xl bg-[#FFFFFF] dark:bg-[#111111] border border-[#E4E4E4] dark:border-white/[0.12] px-3.5 py-2.5 sm:px-4.5 sm:py-3 flex flex-col gap-1.5 sm:gap-2 transition-[box-shadow,border-color,background-color,transform] duration-200 ease-out focus-within:ring-2 focus-within:ring-[#000000]/15 dark:focus-within:ring-[#FFFFFF]/15 relative gpu-accelerated ultra-smooth-composer",
            isDragging && "ring-2 ring-foreground border-foreground bg-[#FAFAFA] dark:bg-[#171717]",
            isListening && "ring-2 ring-[#000000]/30 dark:ring-[#FFFFFF]/30 border-[#000000] dark:border-[#FFFFFF] shadow-lg"
          )}
        >
          {showMentionPicker && (
            <WorkspaceMentionPicker
              query={mentionQuery}
              selectedIndex={mentionIndex}
              onSelect={handleSelectConnectorOption}
              activeConnectors={activePlugins}
            />
          )}

          {isDragging && (
            <div className="absolute inset-0 bg-slate-100/95 dark:bg-slate-900/95 border-2 border-dashed border-foreground rounded-[1.75rem] sm:rounded-[2rem] flex items-center justify-center gap-3 z-30 backdrop-blur-xs transition-all animate-in fade-in zoom-in duration-200 pointer-events-none">
              <Upload className="w-5 h-5 text-foreground animate-bounce" />
              <span className="font-semibold text-sm text-foreground">Drop files, images or datasets here</span>
            </div>
          )}

          {/* Visual Indicator for Speech Recognition Listening State */}
          <VoiceTranscriptionIndicator
            isListening={isListening}
            interimSpeech={interimSpeech}
            currentText={input}
            audioLevel={voiceAudioLevel}
            frequencyBands={voiceFrequencyBands}
            canSendNow={isMessageNonWhitespace(input) && status !== 'running'}
            onClear={() => {
              setInput('');
              speechBaseInputRef.current = '';
              setInterimSpeech('');
            }}
            onStop={() => window.dispatchEvent(new CustomEvent('manus_stop_voice_input'))}
            onSendNow={() => {
              window.dispatchEvent(new CustomEvent('manus_stop_voice_input'));
              handleSend();
            }}
          />
          <DynamicVoiceWaveform
            isListening={isListening}
            waveformBars={voiceWaveformBars}
            audioLevel={voiceAudioLevel}
            isVideoSearchTriggerActive={isVideoSearchTriggerActive}
            silenceTimeoutSeconds={normalizeVideoSearchSilenceTimeout(getSettings().videoSearchSilenceTimeout)}
          />

          {/* Composer Edit Mode Bar when editing a previous user message */}
          {editingTarget && (
            <MessageEditController
              originalText={editingTarget.originalText}
              currentValue={input}
              isSubmitting={isAssistantWorking}
              onCancel={cancelEditMessage}
              onSave={() => {
                void confirmEditMessage();
              }}
            />
          )}

          {/* ChatGPT-Style File & Image Attachment Preview inside Composer above Textarea */}
          <ComposerAttachmentPreview
            attachments={composerAttachments}
            onRemove={removeComposerAttachment}
            onRetry={retryComposerAttachment}
          />

          {/* Top Row: Textarea for typing message + Reactive Voice Frequency Visualizer when listening */}
          <div className="w-full flex items-center gap-2.5 min-h-[26px] sm:min-h-[28px]">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => handleInputChange(e as any)}
              onKeyDown={(e) => {
                if (showMentionPicker) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setMentionIndex(prev => prev + 1);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setMentionIndex(prev => Math.max(0, prev - 1));
                    return;
                  }
                  if (e.key === 'Tab' || e.key === 'Enter') {
                    e.preventDefault();
                    const searchTerm = mentionQuery.toLowerCase().replace('@', '');
                    const filteredOptions = WORKSPACE_CONNECTOR_OPTIONS.filter(opt => 
                      opt.tag.toLowerCase().includes(searchTerm) || 
                      opt.label.toLowerCase().includes(searchTerm) ||
                      opt.id.toLowerCase().includes(searchTerm)
                    );
                    if (filteredOptions.length > 0) {
                      const selected = filteredOptions[mentionIndex % filteredOptions.length];
                      handleSelectConnectorOption(selected);
                    }
                    return;
                  }
                  if (e.key === 'Escape') {
                    setShowMentionPicker(false);
                    return;
                  }
                }

                if (e.key === 'Escape' && isListening) {
                  e.preventDefault();
                  window.dispatchEvent(new CustomEvent('manus_stop_voice_input'));
                  return;
                }

                if (e.key === 'Escape' && editingTarget) {
                  e.preventDefault();
                  cancelEditMessage();
                  return;
                }

                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  const validation = validateComposerMessage({
                    text: input,
                    hasAttachments: hasComposerAttachments,
                    isUploading: hasUploadingAttachments,
                    hasAttachmentErrors,
                    isEditing: Boolean(editingTarget),
                  });
                  if (validation.canSend) {
                    handleSend();
                  }
                }
              }}
              rows={1}
              placeholder={
                editingTarget
                  ? "Edit your message..."
                  : isListening 
                    ? "Listening... speak now to auto-fill prompt..." 
                    : isStudyMode
                      ? studySource
                        ? `Ask about ${studySource.name}...`
                        : "Select a Study source to ask questions..."
                      : activeComposerTool === 'create_image'
                        ? "Describe the image you want to create..."
                        : isDeepResearchMode
                          ? "Enter a topic for multi-step deep research..."
                          : isThinkHarder 
                            ? "Ask with extended thinking..." 
                            : "Type a message or ask anything..."
              }
              className="flex-1 min-w-0 w-full bg-transparent border-none outline-none resize-none text-[#000000] dark:text-[#FFFFFF] placeholder:text-[#777777] dark:placeholder:text-[#AAAAAA] text-[14px] sm:text-[15px] leading-snug p-0 focus:ring-0 focus:outline-none min-h-[22px] sm:min-h-[24px] max-h-[90px] custom-scrollbar"
              disabled={isAssistantWorking}
            />
            {isListening && (
              <div
                data-testid="chat-input-frequency-visualizer"
                role="status"
                aria-label="Live microphone frequency visualizer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F2F2F2] dark:bg-[#171717] border border-[#E0E0E0] dark:border-[#333333] text-[#000000] dark:text-[#FFFFFF] shrink-0 select-none"
              >
                <div
                  className="manus-voice-equalizer manus-voice-equalizer--reactive text-[#000000] dark:text-[#FFFFFF]"
                  data-live-signal={voiceFrequencyBands.some((b) => b > 0.02) ? 'true' : 'false'}
                  aria-hidden="true"
                >
                  {voiceFrequencyBands.map((band, idx) => {
                    const hasLiveSignal = voiceFrequencyBands.some((b) => b > 0.02);
                    const clamped = Math.min(1, Math.max(0, band));
                    const barHeightPx = Math.round(4 + clamped * 16);
                    const opacity = Number((0.5 + clamped * 0.5).toFixed(2));
                    return (
                      <span
                        key={idx}
                        data-band-index={idx}
                        style={
                          hasLiveSignal
                            ? { height: `${barHeightPx}px`, opacity }
                            : undefined
                        }
                      />
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Row: Controls */}
          <div className="flex items-center justify-between gap-2 sm:gap-3 pt-1 border-t border-transparent min-w-0 w-full">
            {/* Left Controls: Circular + Button & Attached Connector Tags */}
            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap min-w-0 flex-1">
              <div className="relative inline-flex items-center shrink-0">
                <PlusMenu
                  open={isPlusMenuOpen}
                  onOpenChange={(open) =>
                    setComposerMenuNav((prev) => setPlusMenuOpenState(prev, open))
                  }
                  onFileSelect={handleFileSelect}
                  onFilesSelect={handleFilesSelect}
                  isThinkHarder={isThinkHarder}
                  onToggleThinkHarder={() => setIsThinkHarder(prev => !prev)}
                  activePlugins={activePlugins}
                  onTogglePlugin={handleTogglePlugin}
                  onSendMessageToChat={(text) => onSubmit(text)}
                  conversationMessages={messages}
                  activeTaskId={taskId}
                  onVoiceExchangeComplete={onVoiceExchangeComplete}
                  onOpenGoogleDrivePicker={() => setIsDrivePickerOpen(true)}
                  onOpenConnectors={() => {
                    setComposerMenuNav((prev) => openConnectorsMenuState(prev));
                  }}
                  onSelectTool={handleSelectChatTool}
                  activeToolId={
                    activeComposerTool
                      ? activeComposerTool
                      : isGameStudioOpen
                        ? 'game_studio'
                        : isSketchModalOpen
                          ? 'sketch'
                          : isStudyMode
                            ? 'study'
                            : isDeepResearchMode
                              ? 'deep_research'
                              : isThinkHarder
                                ? 'thinking'
                                : null
                  }
                  isDeepResearchMode={isDeepResearchMode}
                  isStudyMode={isStudyMode}
                  toolStates={toolStates}
                  connectedPlugins={backendActiveConnectors}
                  activeConnectorTags={activeConnectorTags}
                  onSelectPlugin={handleSelectPlusPlugin}
                  onOpenPluginStore={handleOpenPluginsStore}
                  onOpenVoiceCall={handleOpenLiveVoice}
                >
                  <button 
                    type="button"
                    data-testid="composer-plus-button"
                    className="manus-touch-target group w-11 h-11 sm:w-9 sm:h-9 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 rounded-full border border-[#E0E0E0] dark:border-[#333333] bg-[#F2F2F2] dark:bg-[#171717] hover:bg-[#E0E0E0] dark:hover:bg-[#333333] transition-colors flex items-center justify-center text-[#000000] dark:text-[#FFFFFF] shadow-2xs cursor-pointer active:scale-95 shrink-0"
                    title="Open features and options"
                    aria-label="Open features and options"
                  >
                    <Plus animated={false} size={18} strokeWidth={2.5} className="manus-plus-rotate text-[#000000] dark:text-[#FFFFFF] shrink-0" />
                  </button>
                </PlusMenu>

                {/* Dedicated Connectors Popup Menu — strictly separated from PlusMenu features */}
                <ConnectorsPopupMenu
                  isOpen={isConnectorsMenuOpen}
                  onOpenChange={(open) =>
                    setComposerMenuNav((prev) => setConnectorsMenuOpenState(prev, open))
                  }
                  activeConnectors={activePlugins}
                  activeConnectorRecords={backendActiveConnectors}
                  onToggleConnector={handleTogglePlugin}
                  onOpenStore={handleOpenPluginsStore}
                  onOpenConfigModal={(id) => setSelectedConfigConnectorId(id)}
                  onBack={
                    hasPreviousComposerMenu(composerMenuNav)
                      ? () => setComposerMenuNav((prev) => goBackComposerMenuState(prev))
                      : undefined
                  }
                >
                  <span
                    className="pointer-events-none absolute inset-0 opacity-0"
                    aria-hidden="true"
                  />
                </ConnectorsPopupMenu>
              </div>

              {/* Selected Connector Tags */}
              {activeConnectorTags.length > 0 && (
                <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 flex-wrap">
                  {activeConnectorTags.map((tagId) => {
                    const opt = WORKSPACE_CONNECTOR_OPTIONS.find(o => o.id === tagId) || CONNECTOR_CATALOG.find(c => c.id === tagId);
                    if (!opt) return null;
                    const IconComp = opt.icon;
                    const rawName = 'label' in opt ? opt.label : ('name' in opt ? opt.name : tagId);
                    const cleanName = rawName.replace(/^Google\s+/, '').replace(/^@/, '');
                    const displayName = cleanName.charAt(0).toUpperCase() + cleanName.slice(1);

                    return (
                      <div 
                        key={tagId} 
                        onClick={() => setSelectedConfigConnectorId(tagId)}
                        className="manus-tag-pop inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#F2F2F2] dark:bg-[#171717] border border-[#E0E0E0] dark:border-[#333333] text-[#000000] dark:text-[#FFFFFF] font-semibold text-xs rounded-full cursor-pointer hover:opacity-80 transition-opacity select-none shrink-0 whitespace-nowrap"
                        title="Click to view connector parameters or details"
                      >
                        <IconComp strokeWidth={2.4} className="w-3.5 h-3.5 shrink-0" />
                        <span className="shrink-0">{displayName}</span>
                        <button 
                          type="button" 
                          onClick={(e) => {
                            e.stopPropagation();
                            removeConnectorTag(tagId);
                          }}
                          className="manus-touch-target min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 -m-2 sm:m-0 p-0.5 hover:bg-black/10 dark:hover:bg-white/10 rounded-full opacity-70 hover:opacity-100 ml-0.5 shrink-0 inline-flex items-center justify-center"
                          title="Remove connector"
                          aria-label={`Remove ${displayName} connector`}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Right Controls: Mic & Circular Send Button */}
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 ml-auto">
              <VoiceInputButton
                disabled={isAssistantWorking}
                onListeningStateChange={(listening) => {
                  setIsListening(listening);
                  if (listening) {
                    speechBaseInputRef.current = input.trim();
                  } else {
                    setIsVideoSearchTriggerActive(false);
                    setInterimSpeech('');
                    setVoiceAudioLevel(0);
                    setVoiceFrequencyBands([0, 0, 0, 0, 0]);
                    setVoiceWaveformBars([]);
                  }
                }}
                onVideoSearchTriggerActiveChange={setIsVideoSearchTriggerActive}
                onInterimChange={(interim) => {
                  setInterimSpeech(interim);
                }}
                onAudioLevelChange={setVoiceAudioLevel}
                onFrequencyDataChange={setVoiceFrequencyBands}
                onWaveformBarsChange={setVoiceWaveformBars}
                onTranscript={(dictatedText) => {
                  const base = speechBaseInputRef.current;
                  setInput(formatSpeechAutoFill(base, dictatedText));
                }}
                onAutoSubmit={(finalText) => {
                  const combinedPrompt = formatSpeechAutoFill(speechBaseInputRef.current, finalText).trim();
                  if (combinedPrompt && !isAssistantWorking) {
                    window.dispatchEvent(new CustomEvent('manus_stop_voice_input'));
                    onSubmit(combinedPrompt);
                    clearChatViewDraft();
                    speechBaseInputRef.current = '';
                    setInput('');
                    setInterimSpeech('');
                  }
                }}
                className="manus-touch-target w-11 h-11 sm:w-9 sm:h-9 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 rounded-full hover:bg-[#F2F2F2] dark:hover:bg-[#171717] transition-colors flex items-center justify-center text-[#000000] dark:text-[#FFFFFF] cursor-pointer shrink-0"
                size={18}
              />
              <DynamicComposerActionButton
                text={input}
                hasAttachments={hasComposerAttachments}
                isStreaming={isAssistantWorking}
                isEditing={Boolean(editingTarget)}
                disabled={hasUploadingAttachments || hasAttachmentErrors}
                onSend={handleSend}
                onStop={() => {
                  if (onStop) {
                    onStop();
                    toast.info('Response stopped');
                  }
                }}
                onStartLiveVoice={handleOpenLiveVoice}
                testId="chat-dynamic-action-btn"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Message Long-Press / Three-Dot Contextual Action Menu */}
      <MessageContextMenu
        isOpen={contextMenuState.isOpen}
        anchor={contextMenuState.anchor}
        messageText={contextMenuState.messageText}
        timestamp={contextMenuState.timestamp}
        role={contextMenuState.role}
        canEdit={contextMenuState.role === 'user' && !isAssistantWorking}
        onClose={closeMessageContextMenu}
        onEdit={() => beginEditMessage(contextMenuState.messageId, contextMenuState.messageText)}
        onSelectText={() => setSelectTextModalContent(contextMenuState.messageText)}
      />

      {/* Accessible Select Text Modal for highlighting individual portions */}
      <SelectTextModal
        isOpen={selectTextModalContent !== null}
        text={selectTextModalContent || ''}
        onClose={() => setSelectTextModalContent(null)}
      />

      {/* Google Drive Picker Modal — lazy-mounted only when opened */}
      {isDrivePickerOpen && (
        <React.Suspense fallback={null}>
          <GoogleDrivePickerModal
            isOpen={isDrivePickerOpen}
            onClose={() => setIsDrivePickerOpen(false)}
            onSelectFile={handleDriveFileSelect}
          />
        </React.Suspense>
      )}

      {/* Connectors & Plugins Store Panel — lazy-mounted only when opened */}
      {isConnectorsStoreOpen && (
        <React.Suspense fallback={null}>
          <ConnectorsStorePanel
            isOpen={isConnectorsStoreOpen}
            onClose={() => setComposerMenuNav(closeAllComposerMenusState())}
            onBack={() => setComposerMenuNav((prev) => goBackComposerMenuState(prev))}
            activeConnectors={activePlugins}
            onToggleConnector={handleTogglePlugin}
          />
        </React.Suspense>
      )}

      {/* Interactive Connector Details & Configuration Modal — lazy-mounted only when opened */}
      {selectedConfigConnectorId && (
        <React.Suspense fallback={null}>
          <ConnectorConfigModal
            connectorId={selectedConfigConnectorId}
            isOpen={!!selectedConfigConnectorId}
            onClose={() => setSelectedConfigConnectorId(null)}
            onRemoveConnector={(id) => {
              removeConnectorTag(id);
              if (activePlugins.includes(id)) {
                handleTogglePlugin(id);
              }
            }}
            onInsertPrompt={(promptText) => {
              setInput(prev => prev ? `${prev} ${promptText}` : promptText);
            }}
          />
        </React.Suspense>
      )}
      {onSaveHighlightToNotes && (
        <HighlightToNotesPopover
          containerRef={chatWrapperRef}
          onSaveToNotes={onSaveHighlightToNotes}
        />
      )}

      {/* Study Mode Connector-Aware Source Picker */}
      <StudySourcePickerModal
        open={isStudySourcePickerOpen}
        onClose={() => setIsStudySourcePickerOpen(false)}
        activeStudyConnectors={activeStudyConnectors}
        selectedSource={studySource}
        onSourceLoaded={(loadedSource) => {
          setStudySource(loadedSource);
          setIsStudyMode(true);
          toast.success(`Study Mode isolated to "${loadedSource.name}" (${loadedSource.connectorName})`);
        }}
        onOpenSettingsConnectors={() => setIsConnectorsStoreOpen(true)}
      />

      {/* Lazy-Loaded Interactive Sketch Workspace */}
      {isSketchModalOpen && (
        <React.Suspense fallback={null}>
          <SketchWorkspaceModal
            open={isSketchModalOpen}
            onClose={() => setIsSketchModalOpen(false)}
            onSubmitSketch={handleSubmitSketchToChat}
          />
        </React.Suspense>
      )}

      {/* Lazy-Loaded Interactive Game Studio Workspace */}
      {isGameStudioOpen && (
        <React.Suspense fallback={null}>
          <GameStudioWorkspace
            open={isGameStudioOpen}
            onClose={() => setIsGameStudioOpen(false)}
            latestAssistantHtml={latestGameHtml}
            onSendGamePrompt={(gamePrompt) => {
              onSubmit(gamePrompt);
              toast.info('Generating game code in conversation...');
            }}
          />
        </React.Suspense>
      )}

      {/* Lazy-Loaded Real-Time Live Voice Conversation Modal */}
      {isLiveVoiceOpen && (
        <React.Suspense fallback={<div role="status" className="fixed inset-0 z-[100] flex items-center justify-center bg-black text-sm text-white">Opening voice call…</div>}>
          <VoiceCallModal
            isOpen
            onClose={handleCloseLiveVoice}
            onSendMessageToChat={(text) => onSubmit(text)}
            conversationMessages={messages}
            activeTaskId={taskId}
            onVoiceExchangeComplete={onVoiceExchangeComplete}
          />
        </React.Suspense>
      )}
    </div>
  );
}



