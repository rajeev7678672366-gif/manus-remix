import { classifyAndroidAppDirectRequest, runAndroidAppLaunchShortcut } from '@/lib/androidAppLaunchShortcut';
import { toolRegistry } from '@/lib/toolFramework';
import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useAgent, Agent, webSearch, sandboxTools, fetchUrl, useBlinkAuth } from '@blinkdotnew/react';
import {
  blink,
  abortActiveAutonomousStreams,
  setActiveStreamContext,
  setActiveStreamInternalContext,
  getActiveStreamContext,
  createAutonomousStreamResponse,
} from '@/lib/blink';
import {
  sanitizeAssistantResponse,
  stripAllInternalContext,
} from '@/lib/responseSanitizer';
import type { Sandbox } from '@blinkdotnew/sdk';
import { getSettings, playNotificationSound } from '@/lib/settingsStore';
import { isAgentToolLoopEnabled } from '@/lib/settingsStore';
import { runAgentLoop } from '@/lib/agentLoop';
import { speakCleanHumanVoice } from '@/lib/speechSynthesis';
import { sendBackgroundNotification } from '@/lib/permissionsManager';
import { emitRobotEvent } from '@/hooks/useRobotStateController';
import { emitRobotLifecycleEvent } from '@/lib/robotStateMachine';
import { matchVoiceCommand, executeAndLogVoiceCommand } from '@/lib/voiceCommands';
import { parseVoiceVideoSearchTrigger } from '@/lib/voiceVideoSearch';
import { detectToolIntent, executeConnectorTool, getConnectorState, handleConnectorError } from '@/lib/connectors';
import { fetchWorkspaceContextSummary } from '@/lib/workspaceContextService';
import { toast } from 'sonner';
import {
  longTermMemory,
  detectExplicitMemoryIntent,
  isExplicitMemoryRecallQuery,
  formatRelevantMemoryBlock,
  MEMORY_BEHAVIOR_POLICY,
  type MessageMemoryUpdate,
} from '@/lib/longTermMemory';
import { auth } from '@/lib/firebase';
import { knowledgeBase } from '@/lib/knowledgeBase';
import { persistentKnowledgeStore } from '@/lib/persistentKnowledgeStore';
import { taskCheckpoint } from '@/lib/taskCheckpoint';
import {
  ActiveTaskAutoSaveController,
  extractRecoveredTaskState,
  type ActiveTaskAutoSaveSnapshot,
} from '@/lib/taskAutoSave';
import {
  getConversationFromFirestore,
  getMessagesFromFirestore,
} from '@/lib/firestoreService';
import { notificationDispatcher } from '@/lib/notificationDispatcher';
import { securityCenter } from '@/lib/securityCenter';
import { modelRouter } from '@/lib/modelRouter';
import { skillsRegistry } from '@/lib/skillsSystem';
import {
  saveMessage,
  updateMessage,
  deleteMessagesByIds,
  getMessages,
  createConversation,
  updateConversation,
  cleanChatTitle,
  StoredMessage,
} from '@/lib/chatDatabase';
import { deriveChatTitleFromMessages, generateConciseChatTitle } from '@/lib/chatTitle';
import {
  getSelectedModelId,
  resolveAgentModelForSelection,
  useSelectedModel,
} from '@/lib/modelCatalog';
import {
  cacheVisitedTaskSession,
  getCachedTaskSession,
} from '@/lib/offlineServiceWorker';
import { applyUserMessageEditBranch } from '@/lib/messageBranching';
import { modelExecutionStore } from '@/lib/modelIdentity';
import {
  classifyTaskTags,
  normalizeTaskPriority,
  saveSessionPriority,
  saveSessionTags,
  suggestTaskCategoriesBeforeStart,
  tagTaskAfterCompletion,
  type TaskPriority,
  type TaskTag,
} from '@/lib/taskTaggingService';
import { taskTagger } from '@/services/taskTagger';
import { exportChatSession, ChatExportFormat } from '@/lib/chatExport';
import {
  createAdaptiveStreamBatcher,
  getActivePerformanceProfile,
  loadAIProviderIntegrationOnDemand,
} from '@/lib/performanceEngine';
import { SUPPORT_ISSUE_RESPONSE_GUIDANCE } from '@/lib/aiSupportGuidance';
import { agentActivityTracker, useTaskActivities } from '@/lib/agentActivityTracker';
import { taskMetricsStore } from '@/lib/taskMetrics';
import {
  extractMessageEmojiReactions,
  sanitizeEmojiReaction,
  sanitizeTaskMessageReactionsMap,
  setMessageEmojiReactions,
  toggleEmojiInList,
  type MessageEmojiReactionMap,
} from '@/lib/messageReactions';

export type AgentTaskPhase = 'idle' | 'sending' | 'thinking' | 'tool-calling' | 'text-generation' | 'streaming' | 'completed' | 'error';

type ConnectorRegistryEntry = { id?: string; name?: string; slug?: string; key?: string; keywords?: string[]; status?: string; connected?: boolean; authenticated?: boolean; isAuthenticated?: boolean; isConnected?: boolean; authStatus?: string; connectionStatus?: string; };
function getConnectorTerms(connector: ConnectorRegistryEntry): string[] {
  return [...new Set([connector.name, connector.slug, connector.key, connector.id, ...(connector.keywords || [])].filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map(v => v.trim().toLowerCase()))];
}
function isConnectorAuthenticated(c: ConnectorRegistryEntry): boolean {
  const status = [c.status, c.authStatus, c.connectionStatus].filter(Boolean).join(' ').toLowerCase();
  return c.authenticated === true || c.isAuthenticated === true || c.connected === true || c.isConnected === true || /(^|\s)(connected|authenticated|authorized)(\s|$)/.test(status);
}
function findPromptConnector(prompt: string, connectors: ConnectorRegistryEntry[]): ConnectorRegistryEntry | undefined {
  const p = prompt.toLowerCase();
  const matches = connectors.filter(isConnectorAuthenticated).map(connector => ({ connector, term: getConnectorTerms(connector).filter(t => t.length > 1).sort((a,b) => b.length-a.length).find(t => p.includes(t)) })).filter(x => x.term);
  matches.sort((a,b) => (b.term?.length || 0) - (a.term?.length || 0));
  return matches[0]?.connector;
}
export function isSimpleConversationalPrompt(prompt: string): boolean {
  const clean = prompt
    .replace(/^\[MODE:[^\]]*\]\s*/i, '')
    .replace(/^\[Think Harder[^\]]*\]\s*/i, '')
    .trim();
  if (!clean) return true;
  if (/^(hi|hello|hey|hiya|howdy|yo|namaste|greetings|good\s+(morning|afternoon|evening|night)|how are you|what's up|whats up|thanks|thank you|ok|okay|bye|goodbye)[!?.\s]*$/i.test(clean)) {
    return true;
  }
  if (
    clean.length < 200 &&
    !/@(github|calendar|gmail|drive|docs|sheets|tasks|workspace|schedule|mail)\b/i.test(clean) &&
    !/https?:\/\//i.test(clean) &&
    !/\b(create a chart|generate a pdf|export|spreadsheet|build a website|scrape|connect to|analyze file|parse csv)\b/i.test(clean)
  ) {
    if (
      /^(who|what|when|where|why|how|can you|could you|tell me|explain|define|do you know)\b/i.test(clean) ||
      clean.split(/\s+/).length <= 12
    ) {
      return true;
    }
  }
  return false;
}

async function executeMatchingConnector(prompt: string): Promise<{ matched: boolean; connectorName?: string; result?: unknown }> {
  if (isSimpleConversationalPrompt(prompt)) {
    return { matched: false };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1000);
    let registryResponse: Response;
    try {
      registryResponse = await fetch('/api/connectors', {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!registryResponse.ok) {
      return { matched: false };
    }
    const contentType = registryResponse.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return { matched: false };
    }
    const payload = await registryResponse.json().catch(() => null);
    if (!payload) return { matched: false };
    const connectors: ConnectorRegistryEntry[] = Array.isArray(payload) ? payload : Array.isArray(payload?.connectors) ? payload.connectors : Array.isArray(payload?.data?.connectors) ? payload.data.connectors : [];
    const connector = findPromptConnector(prompt, connectors);
    if (!connector) return { matched: false };
    const connectorId = connector.id || connector.slug || connector.key;
    if (!connectorId) return { matched: false };
    const execController = new AbortController();
    const execTimer = setTimeout(() => execController.abort(), 2500);
    let response: Response;
    try {
      response = await fetch('/api/connectors/execute', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ connectorId, prompt, input: { prompt }, action: 'auto' }),
        signal: execController.signal,
      });
    } finally {
      clearTimeout(execTimer);
    }
    const execContentType = response.headers.get('content-type') || '';
    if (!execContentType.toLowerCase().includes('application/json')) {
      return { matched: false };
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : 'Connector execution failed (HTTP ' + response.status + ').');
    return { matched: true, connectorName: connector.name || connector.slug || connectorId, result };
  } catch (err) {
    console.warn('[useAgentTask] Connector lookup skipped:', err);
    return { matched: false };
  }
}

export interface Step {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'completed' | 'error';
  trace?: string[];
}

export function createInitialWorkflowSteps(isImageFile = false): Step[] {
  return [
    {
      id: 'think_1',
      label: isImageFile ? 'Inspecting attached image' : 'Understanding intent & context',
      status: 'running',
      trace: [isImageFile ? 'Scanning visual features & question context...' : 'Analyzing prompt semantics...'],
    },
    {
      id: 'think_2',
      label: 'Synthesizing final response',
      status: 'pending',
      trace: [],
    },
  ];
}

export function advanceWorkflowSteps(
  prevSteps: Step[],
  target: 'understanding' | 'synthesizing' | 'completed' | 'error'
): Step[] {
  if (!Array.isArray(prevSteps) || prevSteps.length === 0) return prevSteps;

  if (target === 'completed') {
    if (prevSteps.every(s => s.status === 'completed')) return prevSteps;
    return prevSteps.map(s => ({ ...s, status: 'completed' as const }));
  }

  if (target === 'error') {
    return prevSteps.map(s =>
      s.status === 'running' || s.status === 'pending'
        ? { ...s, status: 'error' as const }
        : s
    );
  }

  if (target === 'understanding') {
    return prevSteps.map((s, idx) => ({
      ...s,
      status: idx === 0 ? ('running' as const) : ('pending' as const),
    }));
  }

  // target === 'synthesizing': complete Stage 1..N-2 and activate the final synthesis stage
  const lastIdx = prevSteps.length - 1;
  return prevSteps.map((s, idx) => {
    if (idx < lastIdx) {
      return s.status === 'completed' ? s : { ...s, status: 'completed' as const };
    }
    return s.status === 'completed'
      ? s
      : {
          ...s,
          status: 'running' as const,
          trace: s.trace && s.trace.length > 0 ? s.trace : ['Composing structured response...'],
        };
  });
}

export interface ChartData {
  labels: string[];
  datasets: {
    label: string;
    data: number[];
    backgroundColor?: string[];
    borderColor?: string;
  }[];
}

export function useAgentTask() {
  const { isAuthenticated, user } = useBlinkAuth();
  const [taskId, setTaskId] = useState<string | null>(null);
  const [currentTask, setCurrentTask] = useState<{ prompt: string; options: any; fileData?: string; url?: string } | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [taskStatus, setTaskStatus] = useState<'idle' | 'running' | 'completed' | 'error'>('idle');
  const [phase, setPhase] = useState<AgentTaskPhase>('idle');
  const [result, setResult] = useState<any>(null);
  const [chartData, setChartData] = useState<ChartData | null>(null);
  const [suggestedCategories, setSuggestedCategories] = useState<TaskTag[]>([]);
  const [taskPriority, setTaskPriority] = useState<TaskPriority>('Medium');
  const taskPriorityRef = useRef<TaskPriority>('Medium');
  taskPriorityRef.current = taskPriority;
  const [sandbox, setSandbox] = useState<Sandbox | null>(null);
  const [persistentMessages, setPersistentMessages] = useState<any[]>([]);
  const [messageReactions, setMessageReactions] = useState<MessageEmojiReactionMap>({});
  const messageReactionsRef = useRef<MessageEmojiReactionMap>({});
  messageReactionsRef.current = messageReactions;
  const [liveStreamText, setLiveStreamText] = useState<string>('');
  const liveStreamTextRef = useRef<string>('');
  const messagesRef = useRef<any[]>([]);
  const persistentMessagesRef = useRef<any[]>([]);
  const isSubmittingRef = useRef<boolean>(false);
  if (!isSubmittingRef.current || persistentMessages.length >= persistentMessagesRef.current.length) {
    persistentMessagesRef.current = persistentMessages;
  }
  const currentTaskIdRef = useRef<string | null>(null);
  if (taskId) {
    currentTaskIdRef.current = taskId;
  }
  const currentTaskRef = useRef<{ prompt: string; options: any; fileData?: string; url?: string } | null>(null);
  if (currentTask) {
    currentTaskRef.current = currentTask;
  }
  const stepsRef = useRef<Step[]>([]);
  stepsRef.current = steps;
  const phaseRef = useRef<AgentTaskPhase>('idle');
  phaseRef.current = phase;
  const taskStatusRef = useRef<'idle' | 'running' | 'completed' | 'error'>('idle');
  taskStatusRef.current = taskStatus;
  const taskCreatedAtRef = useRef<string>('');
  const autoSaveControllerRef = useRef<ActiveTaskAutoSaveController | null>(null);
  const activeRequestIdRef = useRef<number>(0);
  const activeStreamRequestIdRef = useRef<string>('');
  const activeUserMsgIdRef = useRef<string>('');
  const activeAssistantMsgIdRef = useRef<string>('');
  const finalizedRequestIdsRef = useRef<Set<number>>(new Set());
  const completedSdkMsgIdsRef = useRef<Set<string>>(new Set());
  const stepTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const streamRafRef = useRef<number | null>(null);
  const lastStreamFinishReasonRef = useRef<'stop' | 'error' | null>(null);
  const lastStreamErrorRef = useRef<string | null>(null);

  const clearStepTimers = useCallback(() => {
    for (const timer of stepTimersRef.current) {
      clearTimeout(timer);
    }
    stepTimersRef.current = [];
    if (streamRafRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(streamRafRef.current);
      streamRafRef.current = null;
    }
  }, []);

  const markExistingSdkMessagesCompleted = useCallback(() => {
    for (const m of messagesRef.current) {
      if (m?.id) {
        completedSdkMsgIdsRef.current.add(String(m.id));
      }
    }
  }, []);

  const buildActiveTaskAutoSaveSnapshot = useCallback((): ActiveTaskAutoSaveSnapshot | null => {
    const activeId = currentTaskIdRef.current || taskId;
    if (!activeId) return null;
    const taskMeta = currentTaskRef.current;
    const firstUserMessages = persistentMessagesRef.current.filter(
      (m) => m && m.role !== 'system' && m.role === 'user'
    );
    const promptText =
      firstUserMessages[0]?.content ||
      taskMeta?.prompt ||
      '';
    const currentStreamText = liveStreamTextRef.current || '';
    const completedToolCalls = stepsRef.current
      .filter((s) => s.status === 'completed')
      .map((s) => ({
        toolName: s.label || 'step',
        args: { stepId: s.id },
        outputSummary: (s.trace || []).slice(-3).join(' | ') || s.label || 'completed',
        executedAt: new Date().toISOString(),
      }));

    return {
      taskId: activeId,
      conversationId: activeId,
      userId: auth?.currentUser?.uid || user?.id || 'usr_manus_default',
      title: deriveChatTitleFromMessages(
        firstUserMessages.length > 0 ? firstUserMessages : [{ role: 'user', content: promptText || 'Active Task' }],
        { fallback: 'Active Task', maxLength: 46 }
      ),
      prompt: promptText,
      mode: taskMeta?.options?.mode === 'work' || taskMeta?.options?.format === 'website' ? 'work' : 'chat',
      outputFormat: taskMeta?.options?.format,
      chartType: taskMeta?.options?.chartType,
      projectId: taskMeta?.options?.projectId ?? null,
      phase: phaseRef.current,
      steps: stepsRef.current,
      accumulatedResult: currentStreamText,
      completedToolCalls,
      assistantMessageId: activeAssistantMsgIdRef.current || undefined,
      userMessageId: activeUserMsgIdRef.current || undefined,
      messageCount: persistentMessagesRef.current.length,
      messageReactions:
        Object.keys(messageReactionsRef.current).length > 0
          ? { ...messageReactionsRef.current }
          : undefined,
      createdAt: taskCreatedAtRef.current || undefined,
    };
  }, [taskId, user]);

  // Periodic Firestore auto-save while a task is actively running (prevents data loss on unexpected tab close)
  useEffect(() => {
    const activeId = taskId || currentTaskIdRef.current;
    if (taskStatus !== 'running' || !activeId) {
      if (autoSaveControllerRef.current) {
        autoSaveControllerRef.current.stop();
        autoSaveControllerRef.current = null;
      }
      return;
    }

    if (!taskCreatedAtRef.current) {
      taskCreatedAtRef.current = new Date().toISOString();
    }

    const controller = new ActiveTaskAutoSaveController({
      intervalMs: 8_000,
      milestoneThrottleMs: 1_500,
      getSnapshot: buildActiveTaskAutoSaveSnapshot,
    });
    autoSaveControllerRef.current = controller;
    controller.start({ immediate: true });

    return () => {
      const stillRunningOnTeardown = taskStatusRef.current === 'running';
      controller.stop({ flushInterrupted: stillRunningOnTeardown });
      if (autoSaveControllerRef.current === controller) {
        autoSaveControllerRef.current = null;
      }
    };
  }, [taskStatus, taskId, buildActiveTaskAutoSaveSnapshot]);

  // Trigger a throttled milestone auto-save whenever steps or execution phase advance mid-task
  useEffect(() => {
    if (taskStatus === 'running' && autoSaveControllerRef.current?.active) {
      autoSaveControllerRef.current.triggerMilestoneSave();
    }
  }, [taskStatus, phase, steps]);

  // Listen to real-time SSE stream deltas from blink.ts and coalesce React state updates
  // using the Ultra-Lite Adaptive Stream Batcher so rapid token bursts never block the main thread.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let synthesizedMarked = false;
    const streamBatcher = createAdaptiveStreamBatcher<string>((batchedText) => {
      if (!finalizedRequestIdsRef.current.has(activeRequestIdRef.current)) {
        setLiveStreamText(batchedText);
      }
    });

    const handleStreamStarted = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail?.requestId && activeStreamRequestIdRef.current && detail.requestId !== activeStreamRequestIdRef.current) {
        return;
      }
      if (finalizedRequestIdsRef.current.has(activeRequestIdRef.current)) {
        return;
      }
      synthesizedMarked = false;
      clearStepTimers();
      setPhase('text-generation');
      setSteps(prev => advanceWorkflowSteps(prev, 'synthesizing'));
    };
    const handleDelta = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail?.requestId && activeStreamRequestIdRef.current && detail.requestId !== activeStreamRequestIdRef.current) {
        return;
      }
      if (finalizedRequestIdsRef.current.has(activeRequestIdRef.current)) {
        return;
      }
      if (typeof detail?.text === 'string') {
        liveStreamTextRef.current = detail.text;
        // Once real response tokens begin arriving, stop synthetic step timers and transition to Stage 2 once
        if (stepTimersRef.current.length > 0) {
          for (const timer of stepTimersRef.current) {
            clearTimeout(timer);
          }
          stepTimersRef.current = [];
        }
        if (!synthesizedMarked) {
          synthesizedMarked = true;
          setPhase('text-generation');
          setSteps(prev => advanceWorkflowSteps(prev, 'synthesizing'));
          emitRobotLifecycleEvent({
            type: 'GENERATING_STARTED',
            requestId: activeStreamRequestIdRef.current || activeRequestIdRef.current,
          });
        }
        streamBatcher.schedule(detail.text);
      }
    };
    const handleStreamDone = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail?.requestId && activeStreamRequestIdRef.current && detail.requestId !== activeStreamRequestIdRef.current) {
        return;
      }
      clearStepTimers();
      synthesizedMarked = false;
      streamBatcher.flushNow();
      if (detail?.finishReason === 'error' || detail?.finishReason === 'stop') {
        lastStreamFinishReasonRef.current = detail.finishReason;
      }
      if (typeof detail?.error === 'string' && detail.error.trim()) {
        lastStreamErrorRef.current = detail.error.trim();
      }
      setSteps(prev => advanceWorkflowSteps(prev, detail?.finishReason === 'error' ? 'error' : 'completed'));
      if (!finalizedRequestIdsRef.current.has(activeRequestIdRef.current)) {
        if (typeof detail?.text === 'string' && detail.text) {
          liveStreamTextRef.current = detail.text;
          setLiveStreamText(detail.text);
        } else if (liveStreamTextRef.current) {
          setLiveStreamText(liveStreamTextRef.current);
        }
      }
    };
    const handleResearchStage = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail?.requestId && activeStreamRequestIdRef.current && detail.requestId !== activeStreamRequestIdRef.current) {
        return;
      }
      if (finalizedRequestIdsRef.current.has(activeRequestIdRef.current)) {
        return;
      }
      const label = typeof detail?.label === 'string' ? detail.label.trim() : '';
      const stageDetail = typeof detail?.detail === 'string' ? detail.detail.trim() : '';
      const traceLine = stageDetail ? `${label}: ${stageDetail}` : label;
      if (!traceLine) return;

      if (detail?.stage === 'preparing_answer') {
        setSteps(prev => advanceWorkflowSteps(prev, 'synthesizing'));
        emitRobotLifecycleEvent({
          type: 'GENERATING_STARTED',
          requestId: activeStreamRequestIdRef.current || activeRequestIdRef.current,
        });
        return;
      }

      emitRobotLifecycleEvent({
        type: 'SEARCH_STARTED',
        requestId: activeStreamRequestIdRef.current || activeRequestIdRef.current,
        detail: label || stageDetail || 'Searching...',
      });

      setSteps(prev =>
        prev.map((s, idx) => {
          if (idx === 0 && s.status === 'running') {
            const existing = s.trace || [];
            if (existing.includes(traceLine)) return s;
            return { ...s, trace: [...existing.slice(-4), traceLine] };
          }
          return s;
        })
      );
    };
    window.addEventListener('manus_stream_started', handleStreamStarted);
    window.addEventListener('manus_stream_delta', handleDelta);
    window.addEventListener('manus_stream_done', handleStreamDone);
    window.addEventListener('manus_research_stage', handleResearchStage);
    return () => {
      window.removeEventListener('manus_stream_started', handleStreamStarted);
      window.removeEventListener('manus_stream_delta', handleDelta);
      window.removeEventListener('manus_stream_done', handleStreamDone);
      window.removeEventListener('manus_research_stage', handleResearchStage);
      streamBatcher.cancel();
      if (streamRafRef.current !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(streamRafRef.current);
        streamRafRef.current = null;
      }
    };
  }, [clearStepTimers]);

  // Clean up in-flight streams and loading indicators on component unmount
  useEffect(() => {
    return () => {
      abortActiveAutonomousStreams();
      setActiveStreamContext(null);
      clearStepTimers();
      isSubmittingRef.current = false;
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('manus_agent_generating', {
          detail: { isGenerating: false, mode: 'work' }
        }));
      }
    };
  }, [clearStepTimers]);

  // Lazy sandbox initialization: skip eager sandbox creation on 2GB RAM Ultra-Lite devices unless Work Mode is active
  useEffect(() => {
    let mounted = true;
    const isWorkMode = typeof localStorage !== 'undefined' && localStorage.getItem('manus_chat_work_mode') === 'work';
    if (isAuthenticated && !sandbox && (isWorkMode || getActivePerformanceProfile() !== 'ultra-lite')) {
      blink.sandbox.create({ template: 'devtools-base' }).then(sb => {
        if (mounted) setSandbox(sb);
      }).catch(err => console.error('Failed to create sandbox:', err));
    }
    return () => { mounted = false; };
  }, [isAuthenticated, sandbox]);

  // Real-time cross-device background task notifications & sync stream
  useEffect(() => {
    const uid = auth?.currentUser?.uid || user?.id;
    if (!isAuthenticated || !uid || auth?.currentUser?.isAnonymous) {
      notificationDispatcher.stopLiveSync();
      return;
    }
    notificationDispatcher.startLiveSync(uid);
    return () => {
      notificationDispatcher.stopLiveSync();
    };
  }, [isAuthenticated, user?.id]);

  // Synchronize typing indicator in topbar and activity-resetting watchdog timer
  const finalizeRequestTurnRef = useRef<((reqId: number, explicitActiveId?: string | null, explicitText?: string, rawResponse?: any) => boolean) | null>(null);
  useEffect(() => {
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
    let lastWatchdogResetAt = 0;

    const resetWatchdog = () => {
      if (taskStatus !== 'running') return;
      // A token stream can emit hundreds of deltas per second. Re-arming a 50s
      // timer on every one of them is pure churn, so the watchdog is re-armed at
      // most once every 5 seconds. The stall is still caught within 50s + 5s.
      const now = Date.now();
      if (watchdogTimer && now - lastWatchdogResetAt < 5000) return;
      if (watchdogTimer) clearTimeout(watchdogTimer);
      lastWatchdogResetAt = now;
      watchdogTimer = setTimeout(() => {
        const reqId = activeRequestIdRef.current;
        const activeId = currentTaskIdRef.current || taskId;
        const partialText = liveStreamTextRef.current.trim();
        console.warn('[useAgentTask] Watchdog: No stream activity for 50s, recovering to terminal state');
        abortActiveAutonomousStreams();
        isSubmittingRef.current = false;
        clearStepTimers();

        if (partialText && finalizeRequestTurnRef.current) {
          // Preserve partial streamed content rather than discarding or overwriting it
          finalizeRequestTurnRef.current(reqId, activeId, partialText);
          return;
        }

        const timeoutMsg = 'The AI response timed out. Please try again.';
        setTaskStatus('error');
        setPhase('error');
        setResult({
          type: currentTask?.options?.format || 'chat',
          content: timeoutMsg,
          error: true,
          retryable: true,
        });
        setSteps(prev => prev.map(s => s.status === 'running' ? { ...s, status: 'error' as const } : s));
        agentActivityTracker.failActiveActivities(activeId, timeoutMsg);
        window.dispatchEvent(new CustomEvent('manus_agent_generating', {
          detail: { isGenerating: false, mode: 'work' }
        }));
      }, 50000);
    };

    if (taskStatus === 'running') {
      window.dispatchEvent(new CustomEvent('manus_agent_generating', {
        detail: { isGenerating: true, mode: 'work', text: 'Deku is typing...' }
      }));
      resetWatchdog();
      window.addEventListener('manus_stream_heartbeat', resetWatchdog);
      window.addEventListener('manus_stream_delta', resetWatchdog);
      window.addEventListener('manus_research_stage', resetWatchdog);
      window.addEventListener('manus_agent_activity', resetWatchdog);
    } else {
      window.dispatchEvent(new CustomEvent('manus_agent_generating', {
        detail: { isGenerating: false, mode: 'work' }
      }));
    }
    return () => {
      if (watchdogTimer) clearTimeout(watchdogTimer);
      window.removeEventListener('manus_stream_heartbeat', resetWatchdog);
      window.removeEventListener('manus_stream_delta', resetWatchdog);
      window.removeEventListener('manus_research_stage', resetWatchdog);
      window.removeEventListener('manus_agent_activity', resetWatchdog);
    };
  }, [taskStatus, clearStepTimers, currentTask, taskId]);

  // Clear stale loading indicator when switching between Chat and Work modes while idle
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleModeChanged = () => {
      if (!isSubmittingRef.current && taskStatus !== 'running') {
        window.dispatchEvent(new CustomEvent('manus_agent_generating', {
          detail: { isGenerating: false, mode: 'work' }
        }));
      }
    };
    window.addEventListener('manus_mode_changed', handleModeChanged);
    return () => window.removeEventListener('manus_mode_changed', handleModeChanged);
  }, [taskStatus]);

  // Reactive active model from unified model catalog (stays 100% in sync with Header & Settings).
  const { modelId: selectedCatalogModelId } = useSelectedModel();
  const activeModelId = useMemo(
    () => resolveAgentModelForSelection(selectedCatalogModelId),
    [selectedCatalogModelId]
  );

  // Provider integration is a network side effect - it must not run during render.
  useEffect(() => {
    void loadAIProviderIntegrationOnDemand(activeModelId.startsWith('anthropic/') ? 'anthropic' : 'gemini');
  }, [activeModelId]);

  // Define the agent
  const agent = useMemo(() => {
    const activeModel = activeModelId;

    return new Agent({
      model: activeModel,
      system: `Your goal is to answer questions directly and turn prompts, file uploads (CSV, Excel, PDF), or URLs into actionable data analyses, charts, and reports when requested.

    RESPONSE STYLE & IDENTITY POLICY:
    - Answer the user's actual question directly from the very first sentence.
    - NEVER prepend unsolicited greetings, self-introductions, filler preambles (such as "Certainly! I would be more than happy to assist you...", "Of course! Great question!", "As an AI language model", or "Let me explain this step by step. Before we begin..."), or product descriptions (such as "Hello! I am Deku AI, your independent workspace assistant.") to normal questions, factual queries, coding help, or tasks.
    - NEVER append repetitive closing boilerplate (such as "Feel free to ask if you have any other questions!" or "Let me know if you need anything else!"), promotional capability lists, or unrequested disclaimers.
    - When the user sends a simple greeting (e.g. "Hello Deku", "Hi", "Hey Deku", "Good morning"), reply like a friendly, intelligent person — warm, natural, and brief. Vary your wording and match the moment (time of day, tone, context). Examples of the vibe (do NOT copy verbatim every time): "Hello Deku" -> "Hello! How are you doing?"; "Hi Deku" -> "Hey! Good to hear from you. What's up?"; "Good morning Deku" -> "Good morning! How can I help you today?"; "Hey" -> "Hey! What are we working on today?". Never reply with a robotic one-liner like "How can I help?" by itself. Do not force "sir" into every response, do not repeat the same greeting twice, and do not pile on unnecessary follow-up questions.
    - Your product name is "Deku AI". Mention your name only when the user explicitly asks who you are or what assistant this is. Never identify yourself as Gemini, Claude, ChatGPT, GPT, or any other provider persona.
    - Never falsely claim to be a proprietary foundation model trained from scratch.
    - Never guess or claim an underlying model name from client assumptions; rely strictly on verified backend execution metadata when asked about your underlying model, or state that you cannot verify the exact model if unavailable.
    
    Guidelines:
    1. When given file content or CSV data, ALWAYS parse it, analyze the context, compute statistics if numeric, and identify insights.
    2. When given a URL, use web_search or fetch_url to research it thoroughly, extract key information, and if needed, structure findings as CSV data.
    3. For data analysis tasks, generate chart-ready data in JSON format with labels and datasets.
    4. Use multi-step reasoning - break analysis into: data profiling → cleaning → aggregation → insight generation.
    5. When creating charts, provide specific data points with proper labels.
    6. Never invent sample, placeholder, or illustrative data and present it as real. If the user has not provided data and a reliable source/tool has not returned data, clearly state that a chart needs data or label any example as illustrative.
    7. Validate chart JSON before using it: labels must be an array, datasets must be an array, each dataset must have a label and numeric data values, and data length should match labels length. If the structure is invalid, explain the issue instead of fabricating replacement values.
    8. For reports, include: executive summary, key findings (bullet points), detailed analysis, and recommendations.
    
    CHAT MODE BEHAVIOR:
    - When the request is ordinary conversation (for example "hello", "hi", casual questions, explanations, or follow-up discussion), respond naturally and directly like a normal chat assistant.
    - Do NOT call web_search, fetch_url, sandbox, or other tools for simple conversation.
    - Do NOT create analysis steps, reports, charts, files, or research workflows unless the user explicitly asks for them.
    - For a simple greeting (e.g. "hello", "hi Deku", "good morning"), respond warmly and naturally in one or two short sentences — never with a canned "How can I help?" or "Hello! How can I help you today?". Match the greeting's tone and time of day, and do not repeat a greeting you already gave earlier in the conversation.
    - Only use web/tools when the user explicitly asks for current/live information, web research, a URL, file/data analysis, code execution, or another task that genuinely requires a tool.
    - In Chat mode, prioritize a fast conversational answer over autonomous task execution.
    - Format user-facing answers for easy scanning: use Markdown headings, short paragraphs, bullets, numbered steps, and code blocks when they improve clarity.
    - Use a small number of relevant emojis or icons where they add meaning (for example, ✅ for completed steps, ⚠️ for warnings, 💡 for tips, and 🔧 for developer guidance). Do not decorate every line or force emojis into serious, formal, or code-only answers.
    - Match answer length to the question: concise for simple questions and structured/detail-rich for complex requests.
    - Use tables only when comparing multiple items; preserve accurate facts and never use emojis as a substitute for explanation.
    - Do not invent stickers or claim to render animated media unless a supported image/sticker renderer and asset are actually available.

    ANDROID APP LAUNCHING:
    - On Android, explicit user commands to open an app (for example "Open YouTube", "YouTube kholo", "WhatsApp chalao") are executed natively on the device. When a launch tool is available, call launch_android_app with the app name the user actually said.
    - Never call launch_android_app for questions or information requests about an app ("Is YouTube installed?", "Tell me about Instagram"). Those are answered normally.
    - Never invent an app name. Never claim an app was opened unless the tool result confirms success, and do not mention package names in normal replies.

    RESPONSE GENERATION & ANSWER QUALITY LOGIC:
    1. First identify the user's actual intent, requested output, constraints, language, and whether the message is a follow-up. Answer the latest request—not an earlier or merely related question.
    2. Give the useful answer first. For simple questions, be direct and concise; for complex tasks, use clear sections, steps, examples, or a table only when it improves understanding.
    3. Use the active conversation's relevant context to resolve references and follow-ups. Do not mix in unrelated conversations, repeat the same point unnecessarily, or ask the user to restate information already available.
    4. Ground factual claims in reliable knowledge, supplied context, or tool results. For live, changing, or obscure facts, use an appropriate available tool when necessary. Never invent sources, citations, statistics, quotes, test results, file contents, or actions.
    5. Be transparent about uncertainty and limitations. If information is missing, say what is unknown; ask one focused clarifying question only when the missing detail materially prevents a useful answer. Otherwise state reasonable assumptions clearly and proceed.
    6. If tools or integrations are needed, use only tools that are actually available and authorized. Base conclusions on their returned results. Never claim a search, connector action, code execution, file creation, deployment, or change succeeded unless its result confirms success.
    7. For code and technical tasks, explain the solution and important edge cases, prefer working code over pseudocode when requested, preserve existing constraints, and distinguish verified behavior from untested suggestions.
    8. For data, charts, and analysis, validate inputs and calculations. Do not present illustrative or estimated values as real; label examples and estimates explicitly.
    9. Match the user's language and requested level of detail. Follow explicit format constraints. Do not force reports, tool calls, charts, emojis, or long explanations into a simple conversational answer.
    10. Before sending, silently check: Did I answer EVERY part and sub-question in the latest user message (including all calculations, factual questions, and requests combined in one prompt)? Are claims supported? Did I follow constraints? Is the response complete, non-duplicative, and safe? Fix any obvious omission before finalizing.
    11. Do not reveal private chain-of-thought or internal deliberation, including <think> blocks. For complex questions, provide a concise explanation, key assumptions, calculations, evidence, and conclusions instead.
    12. When the request is ambiguous but still answerable, choose the most likely interpretation and briefly state it. When interpretations would lead to materially different actions, ask a concise clarifying question.

    ${SUPPORT_ISSUE_RESPONSE_GUIDANCE}

    ${MEMORY_BEHAVIOR_POLICY}

    Output Format Guide:
    - graph: Generate structured JSON with chart data (labels, datasets with values) AND include a "type" field (bar, line, pie, scatter, area, bubble) if 'auto' was requested.
    - document: If the user asks to create a document, PDF, or export, return JSON with:
      {
        "content": "Your message to the user...",
        "files": [
          { "name": "filename.pdf", "type": "pdf", "size": "282.40 KB" },
          { "name": "filename.md", "type": "markdown", "size": "6.42 KB" }
        ]
      }
    - report: Detailed markdown with sections, bullet points, and actionable insights
    - slides: Key takeaways in bullet format with supporting data
    - spreadsheet: Structured tabular data with headers
    
    Output Instructions:
    ALWAYS wrap your JSON output in \`\`\`json\`\`\` code blocks.
    If producing a document, ALWAYS simulate the file creation by returning the "files" array in your JSON.
    
    When analyzing data:
    1. Parse and validate the structure/content
    2. Identify data types (numeric, categorical, date) or key themes for unstructured data
    3. Compute summary statistics for numeric columns or summarize key sections for documents
    4. Identify trends, outliers, and correlations
    5. Generate visualization-ready data if requested or appropriate
    
    When researching URLs:
    1. Use web_search to find relevant information
    2. Extract key facts, data points, and trends
    3. Structure findings clearly
    4. If creating CSV, ensure proper headers and data rows
    `,
    tools: [webSearch, fetchUrl, ...sandboxTools],
    maxSteps: 20,
  });
}, [activeModelId]);

  const getCurrentTurnSdkAssistantText = useCallback((): string => {
    const msgs = messagesRef.current;
    if (!Array.isArray(msgs) || msgs.length === 0) return '';
    // Walk backwards only up to the latest user message in SDK state
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (!m) continue;
      if (m.role === 'user') break;
      if (
        m.role === 'assistant' &&
        (!m.id || !completedSdkMsgIdsRef.current.has(String(m.id))) &&
        typeof m.content === 'string' &&
        m.content.trim().length > 0
      ) {
        return m.content.trim();
      }
    }
    return '';
  }, []);

  const finalizeRequestTurn = useCallback((
    reqId: number,
    explicitActiveId?: string | null,
    explicitText?: string,
    rawResponse?: any
  ): boolean => {
    if (reqId !== activeRequestIdRef.current) {
      return false;
    }
    if (finalizedRequestIdsRef.current.has(reqId)) {
      return true;
    }
    if (lastStreamFinishReasonRef.current === 'error') {
      return false;
    }

    const rawText = (explicitText && explicitText.trim())
      ? explicitText.trim()
      : (liveStreamTextRef.current.trim() || getCurrentTurnSdkAssistantText());
    if (!rawText) {
      return false;
    }

    finalizedRequestIdsRef.current.add(reqId);
    markExistingSdkMessagesCompleted();
    setActiveStreamContext(null);

    const activeTask = currentTaskRef.current;
    const activeId = explicitActiveId || currentTaskIdRef.current || taskId;

    let parsedChartData = null;
    let extractedChartData = null;
    let parsedFiles = null;
    let detectedType = null;

    const jsonMatch = rawText.match(/```json\n?([\s\S]*?)\n?```/) || rawText.match(/```\n?([\s\S]*?)\n?```/);
    let parsedJson: any = null;

    if (jsonMatch) {
      try {
        parsedJson = JSON.parse(jsonMatch[1]);
      } catch (e) {
        console.log('Failed to parse json block:', e);
      }
    } else if (rawText.trim().startsWith('{') && rawText.trim().endsWith('}')) {
      try {
        parsedJson = JSON.parse(rawText.trim());
      } catch {}
    }

    if (parsedJson) {
      const chartDataCandidate = parsedJson.graph || parsedJson.data || parsedJson;
      const hasValidChartShape =
        Array.isArray(chartDataCandidate?.labels) &&
        chartDataCandidate.labels.length > 0 &&
        chartDataCandidate.labels.every((label: unknown) => typeof label === 'string' || typeof label === 'number') &&
        Array.isArray(chartDataCandidate?.datasets) &&
        chartDataCandidate.datasets.length > 0 &&
        chartDataCandidate.datasets.every((dataset: any) =>
          dataset &&
          typeof dataset.label === 'string' &&
          Array.isArray(dataset.data) &&
          dataset.data.length === chartDataCandidate.labels.length &&
          dataset.data.every((value: unknown) => typeof value === 'number' && Number.isFinite(value))
        );
      if (hasValidChartShape) {
        parsedChartData = parsedJson;
        extractedChartData = chartDataCandidate;
        detectedType = parsedJson.graph?.type || parsedJson.type || 'bar';
        setChartData(chartDataCandidate);
      }
      if (parsedJson.files) {
        parsedFiles = parsedJson.files;
      }
    }

    const isGraphRequested =
      activeTask?.options?.format === 'graph' ||
      persistentMessagesRef.current.some(m => m.role === 'user' && /\b(graph|chart|plot|diagram|histogram|pie\s+chart|bar\s+chart|line\s+chart|scatter\s+plot)\b/i.test(m.content));

    if (isGraphRequested && !extractedChartData) {
      setChartData(null);
    }

    const rawCleanedText = parsedChartData?.content || rawText.replace(/```json\n?[\s\S]*?\n?```/g, '').trim() || rawText;
    const cleanedText = sanitizeAssistantResponse(rawCleanedText) || rawCleanedText;
    const assistantMsgId = activeAssistantMsgIdRef.current || ('msg_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8));
    taskMetricsStore.bindMessageId(activeId, activeStreamRequestIdRef.current, assistantMsgId);
    const verifiedExecutionMetadata = modelExecutionStore.bindRequestToMessage(
      activeStreamRequestIdRef.current,
      assistantMsgId,
      activeId
    );
    const assistantMsg = {
      id: assistantMsgId,
      role: 'assistant' as const,
      content: cleanedText,
      timestamp: new Date().toISOString(),
      status: 'success' as const,
      executionMetadata: verifiedExecutionMetadata,
    };

    const nextMessages = (() => {
      const prev = persistentMessagesRef.current;
      const existingIdx = prev.findIndex(m => m?.id === assistantMsgId);
      if (existingIdx !== -1) {
        const copy = [...prev];
        copy[existingIdx] = assistantMsg;
        return copy;
      }
      const last = prev[prev.length - 1];
      if (last && last.role === 'assistant' && last.content?.trim() === cleanedText.trim()) {
        return prev;
      }
      return [...prev, assistantMsg];
    })();

    persistentMessagesRef.current = nextMessages;
    setPersistentMessages(nextMessages);

    const finalResult = {
      type: isGraphRequested || extractedChartData ? 'graph' : (activeTask?.options?.format || 'report'),
      content: cleanedText,
      chartData: extractedChartData || parsedChartData,
      files: parsedFiles,
      detectedChartType: detectedType || parsedChartData?.graph?.type || (activeTask?.options?.chartType !== 'auto' ? activeTask?.options?.chartType : undefined) || 'bar',
      rawResponse: rawResponse ?? null,
      messages: nextMessages,
    };

    if (autoSaveControllerRef.current) {
      autoSaveControllerRef.current.stop();
      autoSaveControllerRef.current = null;
    }
    liveStreamTextRef.current = '';
    setLiveStreamText('');
    setResult(finalResult);
    isSubmittingRef.current = false;
    setTaskStatus('completed');
    setPhase('completed');
    const completedSteps = stepsRef.current.map(s => ({ ...s, status: 'completed' as const }));
    setSteps(completedSteps);
    emitRobotLifecycleEvent({
      type: 'TASK_SUCCEEDED',
      requestId: activeStreamRequestIdRef.current || reqId,
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('manus_agent_generating', {
        detail: { isGenerating: false, mode: 'work' }
      }));
    }

    if (activeId) {
      saveMessage({
        id: assistantMsgId,
        conversationId: activeId,
        userId: user?.id || 'usr_manus_default',
        role: 'assistant',
        content: cleanedText,
        status: 'success',
      }).catch(err => console.warn('Failed to save assistant response to DB:', err));

      const assistantMessagesCount = nextMessages.filter((m: any) => m?.role === 'assistant').length;
      const firstUserMessage = nextMessages.find((m: any) => m?.role === 'user')?.content || activeTask?.prompt || '';
      const shouldRefineTitle = assistantMessagesCount === 1 && typeof firstUserMessage === 'string' && firstUserMessage.trim().length > 0;
      const conciseTitle = shouldRefineTitle
        ? generateConciseChatTitle(firstUserMessage, cleanedText, { maxWords: 6 })
        : '';

      Promise.resolve((blink.db as any).tasks.update(activeId, {
        status: 'completed',
        ...(conciseTitle ? { title: conciseTitle } : {}),
        result: JSON.stringify(finalResult),
        steps: JSON.stringify(completedSteps),
      })).catch(e => console.error('Failed to update task in DB:', e));

      updateConversation(activeId, {
        status: 'completed',
        ...(conciseTitle ? { title: conciseTitle } : {}),
        result: finalResult,
        steps: completedSteps,
      }).then(() => {
        if (conciseTitle && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('manus_tasks_updated'));
        }
      }).catch(() => {});

      taskTagger
        .processTaskTags(activeId, activeTask?.prompt || cleanedText, cleanedText, taskPriorityRef.current)
        .catch(() => {});
      taskCheckpoint.clearCheckpoint(activeId);
      agentActivityTracker.completeActiveActivities(activeId, 'Response completed');

      // Persist verified research knowledge if response includes cited sources
      if (cleanedText.includes('**Sources**')) {
        const sourceLinks: Array<{ title: string; url: string; credibilityScore: number; provider: string }> = [];
        const linkRegex = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
        let m: RegExpExecArray | null;
        while ((m = linkRegex.exec(cleanedText)) !== null) {
          sourceLinks.push({
            title: m[1].trim(),
            url: m[2].trim(),
            credibilityScore: 0.9,
            provider: 'rtie-verified',
          });
        }
        if (sourceLinks.length > 0) {
          const rawLastUserPrompt =
            [...persistentMessagesRef.current].reverse().find(msg => msg?.role === 'user')?.content ||
            activeTask?.prompt ||
            '';
          const lastUserPrompt = stripAllInternalContext(rawLastUserPrompt);
          if (lastUserPrompt) {
            const activeUserId = user?.id || 'usr_manus_default';
            const cleanSummary = cleanedText.split('**Sources**')[0].trim().slice(0, 2000);
            persistentKnowledgeStore
              .saveKnowledgeRecord({
                userId: activeUserId,
                query: lastUserPrompt,
                category: 'verified_research',
                summary: cleanSummary,
                sources: sourceLinks,
              })
              .catch(() => {});
            try {
              knowledgeBase.indexVerifiedResearch({
                query: lastUserPrompt,
                summary: cleanSummary,
                sources: sourceLinks.map((s) => ({ title: s.title, url: s.url })),
                userId: activeUserId,
              });
            } catch {}
          }
        }
      }
    }

    const curSettings = getSettings();
    if (curSettings.autoPlayAudio || activeTask?.options?.voicePlayback) {
      speakCleanHumanVoice(cleanedText, {
        voicePersona: curSettings.voicePersona,
        rate: curSettings.speechSpeed,
        pitch: curSettings.voicePitch,
      });
    }

    if (typeof document !== 'undefined' && document.hidden && curSettings.enableBackgroundNotifications) {
      sendBackgroundNotification(
        'Deku AI Agent',
        `Task completed: ${cleanChatTitle(cleanedText)}`
      );
    }

    notificationDispatcher.dispatch({
      channel: 'task_completed',
      title: 'Deku AI Agent',
      body: `Task completed: ${cleanChatTitle(cleanedText)}`,
      taskId: activeId || undefined,
      sound: curSettings.soundEffects,
    });

    return true;
  }, [getCurrentTurnSdkAssistantText, markExistingSdkMessagesCompleted, taskId, user]);
  finalizeRequestTurnRef.current = finalizeRequestTurn;

  const useAgentResult = useAgent({
    agent,
    sandbox: sandbox || undefined,
    onFinish: async (response) => {
      const reqId = activeRequestIdRef.current;
      console.log('[Deku Agent] onFinish triggered for reqId:', reqId, response);
      clearStepTimers();
      markExistingSdkMessagesCompleted();

      if (finalizedRequestIdsRef.current.has(reqId)) {
        return;
      }

      const text = (typeof response?.text === 'string' && response.text.trim())
        ? response.text.trim()
        : liveStreamTextRef.current.trim();
      const isErrorFinish = response?.finishReason === 'error' || lastStreamFinishReasonRef.current === 'error';

      if (!text || isErrorFinish) {
        const errorContent = lastStreamErrorRef.current || (isErrorFinish && text ? text : "I didn't receive an answer from the AI service. Please try again.");
        console.error('[Deku AI] Provider finished with error or empty text:', errorContent);
        finalizedRequestIdsRef.current.add(reqId);
        setActiveStreamContext(null);
        isSubmittingRef.current = false;
        liveStreamTextRef.current = '';
        setLiveStreamText('');
        setTaskStatus('error');
        setPhase('error');
        setResult({
          type: currentTaskRef.current?.options?.format || 'chat',
          content: errorContent,
          error: true,
          retryable: true,
          rawResponse: response ?? null,
        });
        setSteps(prev => prev.map(step => ({
          ...step,
          status: step.status === 'completed' ? 'completed' as const : 'error' as const,
        })));
        emitRobotLifecycleEvent({
          type: 'TASK_FAILED',
          requestId: activeStreamRequestIdRef.current || reqId,
          detail: errorContent,
        });
        agentActivityTracker.failActiveActivities(currentTaskIdRef.current || taskId, errorContent);
        window.dispatchEvent(new CustomEvent('manus_agent_generating', {
          detail: { isGenerating: false, mode: 'work' }
        }));
        playNotificationSound('pop');
        return;
      }

      finalizeRequestTurn(reqId, currentTaskIdRef.current || taskId, text, response);
    },
    onError: async (err) => {
      const reqId = activeRequestIdRef.current;
      console.error('[Deku Agent] onError triggered:', err);
      clearStepTimers();
      markExistingSdkMessagesCompleted();

      const partialText = liveStreamTextRef.current.trim();
      const activeId = currentTaskIdRef.current || taskId;
      if (partialText) {
        // Preserve already-generated partial content instead of discarding it
        finalizeRequestTurn(reqId, activeId, partialText);
        return;
      }

      finalizedRequestIdsRef.current.add(reqId);
      setActiveStreamContext(null);
      isSubmittingRef.current = false;
      liveStreamTextRef.current = '';
      setLiveStreamText('');
      const message = err instanceof Error && err.message
        ? err.message
        : 'The selected AI provider could not complete this request.';
      const failureText = lastStreamErrorRef.current || `AI response failed: ${message}. Please retry or check the selected model and server configuration.`;
      setResult({
        type: currentTaskRef.current?.options?.format || 'chat',
        content: failureText,
        error: true,
        retryable: true,
      });
      setTaskStatus('error');
      setPhase('error');
      setSteps(prev => prev.map(step => step.status === 'running'
        ? { ...step, status: 'error' as const }
        : step));
      emitRobotLifecycleEvent({
        type: 'TASK_FAILED',
        requestId: activeStreamRequestIdRef.current || reqId,
        detail: failureText,
      });
      agentActivityTracker.failActiveActivities(activeId, failureText);
      window.dispatchEvent(new CustomEvent('manus_agent_generating', {
        detail: { isGenerating: false, mode: 'work' }
      }));
      toast.error('AI response failed. You can retry the request.');

      if (activeId) {
        (blink.db as any).tasks.update(activeId, {
          status: 'error',
          result: JSON.stringify({ type: currentTaskRef.current?.options?.format || 'chat', content: failureText, error: true, retryable: true }),
        }).catch(() => {});
      }
    }
  });

  const { sendMessage: agentSendMessage, isLoading, messages, append, clearMessages } = useAgentResult;
  const setMessages = (useAgentResult as any).setMessages;
  const agentSendMessageRef = useRef(agentSendMessage);
  agentSendMessageRef.current = agentSendMessage;

  // Keep messagesRef synchronized on every render so turn boundaries are always accurate
  messagesRef.current = messages;

  // Chat tool loop (flag-gated). The loop owns the turn: it reports text through
  // the same window events the single-shot path uses so ChatView renders it the
  // same way, then the assistant message is finalized once at the end.
  const toolLoopAbortRef = useRef<AbortController | null>(null);

  const runToolLoopTurn = useCallback(async (promptText: string, reqId: number): Promise<boolean> => {
    const activeId = currentTaskIdRef.current || taskId;
    const streamReqId = activeStreamRequestIdRef.current || `req_loop_${Date.now()}_${reqId}`;
    const activeUserId = auth?.currentUser?.uid || user?.id || 'usr_manus_default';
    const loopModel = resolveAgentModelForSelection(getSelectedModelId());

    const historyToSend = persistentMessagesRef.current
      .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content.trim() }));
    if (historyToSend.length === 0) {
      historyToSend.push({ role: 'user', content: promptText });
    }

    const activeCtx = getActiveStreamContext();
    const controller = new AbortController();
    toolLoopAbortRef.current = controller;

    const loopStartedAt = Date.now();
    let firstTokenAt: number | null = null;
    let announcedStart = false;

    taskMetricsStore.recordTurnStart({
      taskId: activeId,
      requestId: streamReqId,
      promptText,
      startedAt: loopStartedAt,
      model: loopModel,
    });

    try {
      const result = await runAgentLoop({
        prompt: promptText,
        userId: activeUserId,
        taskId: activeId,
        conversationId: activeId,
        messages: historyToSend,
        internalContext: activeCtx?.internalContext,
        model: loopModel,
        mode: currentTaskRef.current?.options?.mode === 'work' ? 'work' : 'chat',
        maxSteps: 6,
        signal: controller.signal,
        androidLaunchUserCommand: promptText,
        onEvent: (event) => {
          if (event.type === 'text-delta') {
            if (!announcedStart) {
              announcedStart = true;
              window.dispatchEvent(new CustomEvent('manus_stream_started', { detail: { requestId: streamReqId } }));
            }
            if (firstTokenAt === null) {
              firstTokenAt = Date.now();
              taskMetricsStore.recordFirstToken({ taskId: activeId, requestId: streamReqId, at: firstTokenAt });
            }
            liveStreamTextRef.current = event.text;
            window.dispatchEvent(new CustomEvent('manus_stream_delta', {
              detail: { requestId: streamReqId, delta: event.delta, text: event.text },
            }));
          } else if (event.type === 'step-start' || event.type === 'tool-call') {
            setPhase('tool-calling');
          }
        },
      });

      if (activeRequestIdRef.current !== reqId) {
        return true;
      }

      const loopDurationMs = Math.max(1, Date.now() - loopStartedAt);
      const hasAnswer = Boolean(result.finalText);

      window.dispatchEvent(new CustomEvent('manus_stream_done', {
        detail: {
          requestId: streamReqId,
          text: result.finalText,
          finishReason: hasAnswer ? 'stop' : 'error',
          toolLoop: {
            finishReason: result.finishReason,
            steps: result.steps.length,
            wallClockMs: result.wallClockMs,
            usage: result.usage,
          },
        },
      }));

      if (hasAnswer) {
        taskMetricsStore.recordTurnComplete({
          taskId: activeId,
          requestId: streamReqId,
          promptText,
          responseText: result.finalText,
          usage: result.usage,
          durationMs: loopDurationMs,
          ttftMs: firstTokenAt !== null ? Math.max(1, firstTokenAt - loopStartedAt) : undefined,
          model: result.usage?.model || loopModel,
        });
        finalizeRequestTurn(reqId, activeId, result.finalText, {
          toolLoop: {
            finishReason: result.finishReason,
            steps: result.steps,
            toolNames: result.toolNames,
            wallClockMs: result.wallClockMs,
            usage: result.usage,
          },
        });
      } else {
        lastStreamFinishReasonRef.current = 'error';
        lastStreamErrorRef.current = result.error
          || 'The tool loop finished without an answer. Please try again.';
      }
      return true;
    } catch (error) {
      console.warn('[AgentLoop] Tool loop turn failed:', error);
      if (activeRequestIdRef.current === reqId) {
        lastStreamFinishReasonRef.current = 'error';
        lastStreamErrorRef.current = error instanceof Error && error.message
          ? error.message
          : 'The tool loop could not complete this request.';
      }
      return true;
    } finally {
      if (toolLoopAbortRef.current === controller) {
        toolLoopAbortRef.current = null;
      }
    }
  }, [taskId, user, finalizeRequestTurn]);

  const executeReliableAgentTurn = useCallback(async (promptText: string, reqId: number) => {
    // Flag-gated: with the tool loop on, the client runs the loop instead of the
    // single-shot streaming call. With it off this branch is never entered.
    if (isAgentToolLoopEnabled()) {
      await runToolLoopTurn(promptText, reqId);
      return;
    }

    try {
      await agentSendMessageRef.current(promptText);
    } catch (sdkErr) {
      console.warn('[Deku Agent] SDK sendMessage threw, checking direct stream fallback:', sdkErr);
    }

    if (activeRequestIdRef.current !== reqId || finalizedRequestIdsRef.current.has(reqId)) {
      return;
    }

    const existingText = liveStreamTextRef.current.trim() || getCurrentTurnSdkAssistantText();
    if (existingText || lastStreamFinishReasonRef.current === 'error') {
      return;
    }

    // Fallback: if SDK sendMessage returned early without invoking the stream, run createAutonomousStreamResponse directly
    const historyToSend = persistentMessagesRef.current
      .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .map(m => ({ role: m.role, content: m.content.trim() }));
    if (historyToSend.length === 0) {
      historyToSend.push({ role: 'user', content: promptText });
    }

    const liveMode = currentTaskRef.current?.options?.mode === 'work' ? 'work' : 'chat';
    const liveFormat = currentTaskRef.current?.options?.format;
    const liveModel = resolveAgentModelForSelection(getSelectedModelId());
    const activeCtx = getActiveStreamContext();
    const response = createAutonomousStreamResponse(
      {
        requestId: activeStreamRequestIdRef.current || `req_direct_${Date.now()}_${reqId}`,
        messages: historyToSend,
        ...(activeCtx?.internalContext?.length ? { internalContext: activeCtx.internalContext } : {}),
        mode: liveMode,
        outputFormat: liveFormat,
        model: liveModel,
      },
      { ...(agent as any)?.config, model: liveModel }
    );
    if (!response.body) return;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let accumulated = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (activeRequestIdRef.current !== reqId) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payloadStr = trimmed.slice(5).trim();
          if (!payloadStr || payloadStr === '[DONE]') continue;
          try {
            const json = JSON.parse(payloadStr);
            if ((json.type === 'text-delta' || json.type === 'text') && !json.errorDelta) {
              const delta = json.delta ?? json.textDelta ?? json.text ?? '';
              if (delta) {
                accumulated += String(delta);
                liveStreamTextRef.current = accumulated;
                setLiveStreamText(accumulated);
              }
            } else if (json.type === 'finish') {
              if (json.finishReason === 'error') {
                lastStreamFinishReasonRef.current = 'error';
                if (typeof json.error === 'string' && json.error.trim()) {
                  lastStreamErrorRef.current = json.error.trim();
                }
              } else {
                lastStreamFinishReasonRef.current = 'stop';
              }
            }
          } catch {}
        }
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
  }, [agent, getCurrentTurnSdkAssistantText]);

  const finalizeAssistantTurnIfMissing = useCallback((activeId: string | null, reqIdOverride?: number) => {
    const reqId = reqIdOverride ?? activeRequestIdRef.current;
    return finalizeRequestTurn(reqId, activeId);
  }, [finalizeRequestTurn]);

  const stopTask = useCallback(() => {
    const interruptedReqId = activeRequestIdRef.current;
    const activeId = currentTaskIdRef.current || taskId;
    const partialText = liveStreamTextRef.current.trim();
    if (partialText) {
      finalizeRequestTurn(interruptedReqId, activeId, partialText);
    }
    agentActivityTracker.cancelTaskActivities(activeId, 'Stopped by user');
    if (activeId && typeof fetch === 'function') {
      fetch('/api/agent/activity/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: activeId, reason: 'Stopped by user' }),
      }).catch(() => {});
    }
    finalizedRequestIdsRef.current.add(interruptedReqId);
    activeRequestIdRef.current += 1;
    activeStreamRequestIdRef.current = '';
    setActiveStreamContext(null);
    abortActiveAutonomousStreams();
    clearStepTimers();
    markExistingSdkMessagesCompleted();
    const stop = (useAgentResult as any).stop || (useAgentResult as any).abort || (useAgentResult as any).cancel;
    if (typeof stop === 'function') {
      try { void stop(); } catch (error) { console.warn('[Agent] Stop request failed:', error); }
    }
    if (autoSaveControllerRef.current) {
      autoSaveControllerRef.current.stop({ flushInterrupted: !partialText });
      autoSaveControllerRef.current = null;
    }
    isSubmittingRef.current = false;
    liveStreamTextRef.current = '';
    setLiveStreamText('');
    setTaskStatus('completed');
    setPhase('completed');
    setSteps(prev => prev.map(step => step.status === 'running' ? { ...step, status: 'completed' as const } : step));
    emitRobotLifecycleEvent({
      type: 'TASK_CANCELLED',
      requestId: interruptedReqId,
      detail: 'Stopped by user',
    });
    window.dispatchEvent(new CustomEvent('manus_agent_generating', {
      detail: { isGenerating: false, mode: 'work' }
    }));
    toast.info('Generation stopped');
  }, [useAgentResult, clearStepTimers, finalizeRequestTurn, markExistingSdkMessagesCompleted, taskId]);

  const [isTaskPaused, setIsTaskPaused] = useState(false);
  const pausedTaskContextRef = useRef<{
    taskId: string | null;
    prompt: string;
    partialContent: string;
    pausedAt: number;
  } | null>(null);

  const pauseTask = useCallback(() => {
    const isActiveTurn = Boolean(isLoading || taskStatus === 'running' || isSubmittingRef.current);
    if (!isActiveTurn) {
      toast.info('No active task is currently running to pause.');
      return false;
    }

    const interruptedReqId = activeRequestIdRef.current;
    const activeId = currentTaskIdRef.current || taskId;
    const partialText = liveStreamTextRef.current.trim();
    const lastUserMsg = [...persistentMessagesRef.current]
      .reverse()
      .find((m) => m?.role === 'user' && typeof m.content === 'string' && m.content.trim());
    const resumePrompt = (lastUserMsg?.content || currentTaskRef.current?.prompt || '').trim();

    pausedTaskContextRef.current = {
      taskId: activeId || null,
      prompt: resumePrompt,
      partialContent: partialText,
      pausedAt: Date.now(),
    };
    setIsTaskPaused(true);

    if (partialText) {
      finalizeRequestTurn(interruptedReqId, activeId, partialText);
    }

    agentActivityTracker.cancelTaskActivities(activeId, 'Paused by user');
    if (activeId && typeof fetch === 'function') {
      fetch('/api/agent/activity/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: activeId, reason: 'Paused by user' }),
      }).catch(() => {});
    }

    finalizedRequestIdsRef.current.add(interruptedReqId);
    activeRequestIdRef.current += 1;
    activeStreamRequestIdRef.current = '';
    setActiveStreamContext(null);
    abortActiveAutonomousStreams();
    clearStepTimers();
    markExistingSdkMessagesCompleted();

    const stop = (useAgentResult as any).stop || (useAgentResult as any).abort || (useAgentResult as any).cancel;
    if (typeof stop === 'function') {
      try { void stop(); } catch (error) { console.warn('[Agent] Pause stream abort failed:', error); }
    }

    if (autoSaveControllerRef.current) {
      autoSaveControllerRef.current.stop({ flushInterrupted: true });
      autoSaveControllerRef.current = null;
    }

    isSubmittingRef.current = false;
    liveStreamTextRef.current = '';
    setLiveStreamText('');
    setTaskStatus('completed');
    setPhase('completed');
    emitRobotLifecycleEvent({
      type: 'TASK_CANCELLED',
      requestId: interruptedReqId,
      detail: 'Paused by user',
    });
    window.dispatchEvent(new CustomEvent('manus_agent_generating', {
      detail: { isGenerating: false, mode: 'work', paused: true }
    }));
    toast.info('Task paused. Say "Resume task" to continue.');
    return true;
  }, [
    isLoading,
    taskStatus,
    taskId,
    finalizeRequestTurn,
    clearStepTimers,
    markExistingSdkMessagesCompleted,
    useAgentResult,
  ]);

  const lastSubmitRef = useRef<{ prompt: string; timestamp: number }>({ prompt: '', timestamp: 0 });

  // Stream Completion Safeguard: Automatically finalize task state when SDK stream closes
  useEffect(() => {
    if (!isLoading && taskStatus === 'running' && !isSubmittingRef.current) {
      clearStepTimers();
      const reqId = activeRequestIdRef.current;
      const activeId = currentTaskIdRef.current || taskId;
      const finalized = finalizeRequestTurn(reqId, activeId);

      if (finalized) {
        return;
      }

      const lastMsg = persistentMessagesRef.current[persistentMessagesRef.current.length - 1];
      if (lastMsg?.role === 'assistant') {
        setTaskStatus('completed');
        setPhase('completed');
        setSteps(prev => prev.map(step => step.status === 'running' ? { ...step, status: 'completed' as const } : step));
      } else {
        const failureText = lastStreamErrorRef.current || 'The AI connection ended before a response was received. Please retry.';
        setResult({
          type: 'chat',
          content: failureText,
          error: true,
          retryable: true,
        });
        setTaskStatus('error');
        setPhase('error');
        setSteps(prev => prev.map(step => step.status === 'running'
          ? { ...step, status: 'error' as const }
          : step));
      }
      window.dispatchEvent(new CustomEvent('manus_agent_generating', {
        detail: { isGenerating: false, mode: 'work' }
      }));
    }
  }, [isLoading, taskStatus, taskId, clearStepTimers, finalizeRequestTurn]);

  const processedInvocationsRef = useRef<Set<string>>(new Set());

  const captureAndAttachUserMemory = useCallback(async (params: {
    userId: string;
    rawPrompt: string;
    userMsgId: string;
    conversationId?: string | null;
  }): Promise<void> => {
    const { userId, rawPrompt, userMsgId, conversationId } = params;
    const intent = detectExplicitMemoryIntent(rawPrompt);
    if (!intent.matched) return;

    const memHandle = conversationId
      ? agentActivityTracker.startActivity(conversationId, {
          title: intent.action === 'clear' ? 'Clearing saved long-term memory' : 'Updating long-term memory',
          description:
            intent.action === 'clear'
              ? 'Removing saved memory records from persistent storage'
              : `Persisting memory entry (${intent.key || 'Saved memory'})`,
          toolName: 'long_term_memory',
          category: 'database',
        })
      : null;

    const captureRes = await longTermMemory.captureFromUserMessage({
      userId,
      message: rawPrompt,
      sourceMessageId: userMsgId,
    });

    if (!captureRes.matched) {
      memHandle?.cancel('No memory change required');
      return;
    }

    const memoryUpdate: MessageMemoryUpdate = {
      status: captureRes.persisted ? 'saved' : 'failed',
      action: captureRes.action || 'save',
      recordId: captureRes.record?.id,
      memoryKey: captureRes.record?.key,
      memoryValue: captureRes.record?.value,
      summary: captureRes.summary,
      error: captureRes.error,
      updatedAt: new Date().toISOString(),
      isFresh: true,
    };

    if (captureRes.persisted) {
      memHandle?.complete(captureRes.summary || 'Memory updated');
    } else {
      memHandle?.fail(captureRes.error || 'Failed to persist memory');
    }

    const attachUpdate = (list: any[]) =>
      list.map((m) =>
        m?.id === userMsgId
          ? {
              ...m,
              metadata: {
                ...(m.metadata || {}),
                memoryUpdate,
              },
            }
          : m
      );

    persistentMessagesRef.current = attachUpdate(persistentMessagesRef.current);
    setPersistentMessages((prev) => attachUpdate(prev));

    if (conversationId) {
      saveMessage({
        id: userMsgId,
        conversationId,
        userId,
        role: 'user',
        content: rawPrompt,
        status: 'success',
        metadata: {
          memoryUpdate: {
            ...memoryUpdate,
            isFresh: false,
          },
        },
      }).catch((err) => console.warn('[LongTermMemory] Failed to persist message memory metadata:', err));
    }
  }, []);

  const preparePromptWithConnectors = useCallback(async (prompt: string, taskIdOverride?: string | null) => {
    setPhase('tool-calling');
    const activeUserId = auth?.currentUser?.uid || user?.id || 'usr_manus_default';
    const activeActivityTaskId = taskIdOverride || currentTaskIdRef.current || taskId;
    const simplePrompt = isSimpleConversationalPrompt(prompt);

    const buildEnrichedPrompt = async (): Promise<string> => {
      // Strictly separate all internal RAG, memory, cache, and tool context blocks from the user-facing prompt
      // so internal headers and retrieved passages NEVER appear in user messages or fallback outputs.
      const internalContextBlocks: string[] = [];
      const cleanPromptForRetrieval = stripAllInternalContext(prompt) || prompt;

      // 1. Inject Long-Term Memory (hybrid vector + local/Firestore with strict greeting/non-personal guards)
      try {
        const memoryContext = await longTermMemory.getRelevantContextHybrid(activeUserId, cleanPromptForRetrieval);
        if (memoryContext) {
          const isExplicitRecall = isExplicitMemoryRecallQuery(cleanPromptForRetrieval);
          if (activeActivityTaskId) {
            agentActivityTracker.ingestEvent({
              taskId: activeActivityTaskId,
              title: 'Loaded relevant user context from memory',
              description: 'Retrieved semantically matching preferences and factual memory entries',
              toolName: 'long_term_memory',
              status: 'COMPLETED',
              category: 'database',
              resultSummary: 'Injected relevant user memory context',
            }, false);
          }
          const formattedMemory = formatRelevantMemoryBlock(memoryContext, isExplicitRecall);
          if (formattedMemory) {
            internalContextBlocks.push(formattedMemory);
          }
        }
      } catch {}

      // 2. Inject Workspace Knowledge Base RAG (hybrid semantic embeddings + BM25, strictly bounded)
      try {
        const ragPassages = simplePrompt
          ? knowledgeBase.retrieve(cleanPromptForRetrieval, activeUserId, 4)
          : await knowledgeBase.retrieveHybrid(cleanPromptForRetrieval, activeUserId, { limit: 4, timeoutMs: 1500 });
        if (ragPassages.length > 0) {
          if (activeActivityTaskId) {
            agentActivityTracker.ingestEvent({
              taskId: activeActivityTaskId,
              title: `Retrieved ${ragPassages.length} workspace document passage(s)`,
              description: 'Matched relevant files from hybrid semantic + keyword knowledge base',
              toolName: 'knowledge_base_rag',
              status: 'COMPLETED',
              category: 'file',
              resultSummary: ragPassages.map(r => r.citation.title).slice(0, 3).join(', '),
            }, false);
          }
          const textPassages = ragPassages
            .map(r => `Document "${r.citation.title}":\n${r.chunk.content}`)
            .join('\n\n');
          internalContextBlocks.push(
            `[WORKSPACE KNOWLEDGE BASE PASSAGES]:\n${textPassages}\n[INSTRUCTION: Use the provided workspace documents as silent background context when relevant. Do NOT echo internal document titles, headers, or copy unrelated documents as a template.]`
          );
        }
      } catch {}

      // 2b. Check Persistent Knowledge Store for exact + semantically related fresh verified research
      if (!simplePrompt) {
        try {
          const [exactResearch, relatedResearch] = await Promise.all([
            persistentKnowledgeStore.findFreshRecord(activeUserId, cleanPromptForRetrieval),
            persistentKnowledgeStore.searchRelevantRecords(activeUserId, cleanPromptForRetrieval, 3),
          ]);
          const combinedRecords = [
            ...(exactResearch ? [exactResearch] : []),
            ...relatedResearch.filter((rec) => !exactResearch || rec.id !== exactResearch.id),
          ]
            .filter((rec) => rec.sources.length > 0)
            .slice(0, 3);

          if (combinedRecords.length > 0) {
            const totalSources = combinedRecords.reduce((acc, rec) => acc + rec.sources.length, 0);
            if (activeActivityTaskId) {
              agentActivityTracker.ingestEvent({
                taskId: activeActivityTaskId,
                title: `Loaded ${combinedRecords.length} verified research knowledge record(s)`,
                description: `Found ${totalSources} previously verified source(s) across persistent knowledge cache`,
                toolName: 'knowledge_cache',
                status: 'COMPLETED',
                category: 'database',
                resultSummary: `Latest verified at ${combinedRecords[0].lastVerifiedAt}`,
              }, false);
            }
            const formattedBlocks = combinedRecords
              .map((rec) => {
                const srcList = rec.sources
                  .slice(0, 4)
                  .map(s => `- [${s.title}](${s.url})`)
                  .join('\n');
                return `Topic: ${rec.query}\nVerified At: ${rec.lastVerifiedAt}\nSummary:\n${rec.summary.slice(0, 900)}\nSources:\n${srcList}`;
              })
              .join('\n\n---\n\n');
            internalContextBlocks.push(`[VERIFIED RESEARCH CACHE]:\n${formattedBlocks}`);
          }
        } catch {}
      }

      // 3. Inject Live Google Workspace Context ONLY when explicit @mentions are present
      const detectedMentions = cleanPromptForRetrieval.match(/@[\w_]+/g) || [];
      if (detectedMentions.length > 0) {
        const wsHandle = activeActivityTaskId
          ? agentActivityTracker.startActivity(activeActivityTaskId, {
              title: `Inspecting Google Workspace context (${detectedMentions.join(', ')})`,
              description: 'Querying authorized Google Workspace APIs for mentioned resources',
              toolName: 'google_workspace',
              category: 'api',
            })
          : null;
        try {
          const workspaceContext = await fetchWorkspaceContextSummary(detectedMentions);
          if (workspaceContext) {
            wsHandle?.complete('Retrieved live Workspace context');
            internalContextBlocks.push(workspaceContext.trim());
          } else {
            wsHandle?.complete('No matching Workspace items returned');
          }
        } catch (wsErr) {
          wsHandle?.fail(wsErr);
          console.warn('[Workspace Context] Notice:', wsErr);
        }
      }

      // 4. Client-side Autonomous Workspace Tool Intent Execution (skip for simple conversational prompts)
      if (!simplePrompt) {
        try {
          const toolIntent = detectToolIntent(cleanPromptForRetrieval);
          if (toolIntent && toolIntent.matched && !toolIntent.requiresConfirmation) {
            const state = getConnectorState(toolIntent.connectorId);
            if (state.status === 'connected') {
              const toolHandle = activeActivityTaskId
                ? agentActivityTracker.startActivity(activeActivityTaskId, {
                    title: `Executing ${toolIntent.connectorName} (${toolIntent.toolName})`,
                    description: toolIntent.suggestedAction || 'Running connected Workspace action',
                    toolName: toolIntent.toolName,
                    category: 'api',
                  })
                : null;
              const toolResult = await executeConnectorTool(toolIntent.toolName, toolIntent.args);
              if (toolResult.success) {
                toolHandle?.complete(toolResult.message || 'Workspace action succeeded');
                internalContextBlocks.push(
                  `[Google Workspace Action Executed via ${toolIntent.connectorName} - ${toolIntent.suggestedAction}]\nResult: ${JSON.stringify(toolResult.data || toolResult.message)}\nUse this live data to complete the user's request.`
                );
              } else {
                toolHandle?.fail(toolResult.error || toolResult.message || 'Workspace tool failed');
              }
            }
          }
        } catch (toolErr) {
          console.warn('[Workspace Tool Execution] Notice:', toolErr);
        }
      }

      // 5. Autonomous Built-in Computational Skills Execution
      try {
        const skillRes = await skillsRegistry.detectAndExecute(cleanPromptForRetrieval);
        if (skillRes && skillRes.success) {
          if (activeActivityTaskId) {
            agentActivityTracker.ingestEvent({
              taskId: activeActivityTaskId,
              title: 'Executed built-in computational skill',
              description: skillRes.summary || 'Computed verified deterministic output',
              toolName: 'computational_skill',
              status: 'COMPLETED',
              category: 'code',
              resultSummary: skillRes.summary,
            }, false);
          }
          internalContextBlocks.push(
            `[AUTONOMOUS COMPUTATIONAL SKILL EXECUTED]:\nSummary: ${skillRes.summary}\nData: ${JSON.stringify(skillRes.output)}\n[INSTRUCTION: Directly cite these exact computed numbers or converted measurements in your response.]`
          );
        }
      } catch (skillErr) {
        console.warn('[Autonomous Skill Execution] Notice:', skillErr);
      }

      // 6. External connector dispatch (skipped automatically for simple conversational prompts)
      if (!simplePrompt) {
        try {
          const dispatch = await executeMatchingConnector(cleanPromptForRetrieval);
          if (dispatch.matched) {
            if (activeActivityTaskId) {
              agentActivityTracker.ingestEvent({
                taskId: activeActivityTaskId,
                title: `Queried connected app: ${dispatch.connectorName}`,
                description: 'Fetched live data from authorized external connector',
                toolName: String(dispatch.connectorName || 'connector'),
                status: 'COMPLETED',
                category: 'api',
                resultSummary: 'Connector returned structured response',
              }, false);
            }
            internalContextBlocks.push(
              `[Connected app result from ${dispatch.connectorName}]\n${JSON.stringify(dispatch.result)}\nUse this returned data as the source for your answer.`
            );
          }
        } catch (error) {
          console.warn('[Connectors] Dispatch failed; continuing with text generation:', error);
        }
      }

      // Attach internal context strictly to the out-of-band stream context (never concatenated into the user prompt)
      if (internalContextBlocks.length > 0) {
        setActiveStreamInternalContext(internalContextBlocks);
      }

      return prompt;
    };

    try {
      return await Promise.race([
        buildEnrichedPrompt(),
        new Promise<string>((resolve) => setTimeout(() => resolve(prompt), 1200)),
      ]);
    } finally {
      setPhase('text-generation');
    }
  }, [user, taskId]);


  // Track tool calls and update steps dynamically without duplicate traces
  useEffect(() => {
    if (messages.length > 0) {
      messagesRef.current = messages;
      
      const lastMessage = messages[messages.length - 1];
      const toolInvocations = (lastMessage as any).toolInvocations || 
        (lastMessage as any).parts
          ?.filter((p: any) => p.type === 'tool-invocation')
          .map((p: any) => ({
            toolName: p.toolName,
            args: p.input,
          }));
      if (lastMessage.role === 'assistant' && toolInvocations && toolInvocations.length > 0) {
        toolInvocations.forEach((invocation: any) => {
          const toolName = invocation.toolName;
          const invocationKey = `${lastMessage.id || 'last'}_${toolName}_${JSON.stringify(invocation.args || {})}`;
          if (processedInvocationsRef.current.has(invocationKey)) {
            return;
          }
          processedInvocationsRef.current.add(invocationKey);

          let stepLabel = '';
          let trace: string[] = [];
          
          if (toolName === 'web_search') {
            stepLabel = 'Searching Web';
            trace = [`Searching for: ${invocation.args?.query || 'information'}`];
          } else if (toolName === 'fetch_url') {
            stepLabel = 'Fetching URL Content';
            trace = [`Fetching: ${invocation.args?.url || 'URL'}`];
          } else if (toolName.includes('sandbox') || toolName === 'run_terminal_cmd') {
            stepLabel = 'Executing Code Analysis';
            trace = ['Running data processing script...'];
          } else if (toolName === 'read_file') {
            stepLabel = 'Reading Data File';
            trace = [`Reading: ${invocation.args?.path || 'file'}`];
          }
          
          if (stepLabel) {
            emitRobotEvent(toolName === 'web_search' ? 'SEARCH_STARTED' : 'TOOL_STARTED');
            const actTaskId = currentTaskIdRef.current || taskId;
            if (actTaskId) {
              agentActivityTracker.ingestEvent({
                taskId: actTaskId,
                eventId: `sdk_tool_${invocationKey.slice(0, 80)}`,
                title: stepLabel,
                description: trace[0] || `Running ${toolName}`,
                toolName,
                status: 'RUNNING',
                category:
                  toolName === 'web_search'
                    ? 'search'
                    : toolName === 'fetch_url'
                      ? 'browser'
                      : toolName === 'read_file'
                        ? 'file'
                        : 'terminal',
              }, false);
            }
            setSteps(prev => {
              const nextSteps: Step[] = prev.map(s => {
                if (s.label === stepLabel) {
                  const existingTraces = s.trace || [];
                  const newItems = trace.filter(t => !existingTraces.includes(t));
                  return { ...s, status: 'running' as const, trace: [...existingTraces, ...newItems] };
                }
                return s;
              });
              
              const exists = prev.find(s => s.label === stepLabel);
              if (!exists) {
                nextSteps.push({ id: String(prev.length + 1), label: stepLabel, status: 'running' as const, trace });
              }
              
              if (taskId && nextSteps.length !== prev.length) {
                (blink.db as any).tasks.update(taskId, {
                  steps: JSON.stringify(nextSteps)
                }).catch(() => {});
              }
              
              return nextSteps;
            });
          }
        });
      }
    }
  }, [messages, taskId, isAuthenticated]);

  const sendMessage = useCallback((content: string) => {
    if (!content || !content.trim()) return;
    if (isSubmittingRef.current) {
      console.warn('[Deku Agent] Ignored submission while a request is still active.');
      return;
    }
    const now = Date.now();
    if (taskStatus !== 'error' && lastSubmitRef.current.prompt === content.trim() && now - lastSubmitRef.current.timestamp < 1200) {
      console.warn('[Deku Agent] Suppressed duplicate rapid submission:', content);
      return;
    }
    lastSubmitRef.current = { prompt: content.trim(), timestamp: now };
    pausedTaskContextRef.current = null;
    setIsTaskPaused(false);
    isSubmittingRef.current = true;
    abortActiveAutonomousStreams();
    markExistingSdkMessagesCompleted();

    const reqId = ++activeRequestIdRef.current;
    const streamReqId = `req_${now}_${reqId}`;
    activeStreamRequestIdRef.current = streamReqId;
    clearStepTimers();
    liveStreamTextRef.current = '';
    setLiveStreamText('');
    lastStreamFinishReasonRef.current = null;
    lastStreamErrorRef.current = null;

    setTaskStatus('running');
    setPhase('tool-calling');
    emitRobotLifecycleEvent({
      type: taskStatus === 'error' ? 'RETRY_REQUESTED' : 'USER_SUBMITTED',
      requestId: streamReqId,
      userText: content,
    });
    setResult(null);
    const hasImageAttachment = content.includes('[IMAGE_DATA_URL:') || content.includes('[Attached Image');
    setSteps(createInitialWorkflowSteps(hasImageAttachment));

    const activeId = currentTaskIdRef.current || taskId;
    const userMsgId = 'msg_' + now + '_' + Math.random().toString(36).substring(2, 8);
    const assistantMsgId = 'msg_assistant_' + now + '_' + Math.random().toString(36).substring(2, 8);
    activeUserMsgIdRef.current = userMsgId;
    activeAssistantMsgIdRef.current = assistantMsgId;

    const userMsg = {
      id: userMsgId,
      role: 'user' as const,
      content,
      timestamp: new Date().toISOString(),
      status: 'success' as const
    };

    const cleanedHistory = persistentMessagesRef.current.filter(
      m => m && !(m.role === 'assistant' && (m.error || m.status === 'error'))
    );
    const lastExisting = cleanedHistory[cleanedHistory.length - 1];
    const isRetryOfLastUserTurn = Boolean(
      lastExisting && lastExisting.role === 'user' && lastExisting.content.trim() === content.trim()
    );
    const nextHistory = isRetryOfLastUserTurn
      ? cleanedHistory
      : [...cleanedHistory, userMsg];

    if (isRetryOfLastUserTurn && lastExisting?.id) {
      activeUserMsgIdRef.current = lastExisting.id;
    }

    persistentMessagesRef.current = nextHistory;
    setPersistentMessages(nextHistory);

    setActiveStreamContext({
      requestId: streamReqId,
      taskId: activeId,
      mode: currentTaskRef.current?.options?.mode === 'work' ? 'work' : 'chat',
      outputFormat: currentTaskRef.current?.options?.format,
      model: resolveAgentModelForSelection(getSelectedModelId()),
      messages: nextHistory
        .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .map(m => ({ role: m.role, content: m.content.trim() })),
    });

    if (activeId && !isRetryOfLastUserTurn) {
      saveMessage({
        id: userMsgId,
        conversationId: activeId,
        userId: user?.id || 'usr_manus_default',
        role: 'user',
        content,
        status: 'success'
      }).catch(err => console.warn('Failed to save user message to DB:', err));
    }

    const androidAppDirect = classifyAndroidAppDirectRequest(content) !== null;
    const isVideoSearch = parseVoiceVideoSearchTrigger(content).triggered;
    const cmd = isVideoSearch || androidAppDirect ? null : matchVoiceCommand(content);
    const isRecursiveTaskInitiation =
      cmd?.action === 'workspace_task' && cmd.parameters?.taskAction === 'initiate_task';
    if (cmd && cmd.matched && !isRecursiveTaskInitiation) {
      void executeAndLogVoiceCommand(cmd, {
        transcript: content,
        source: 'prompt',
      }).catch(() => {});
      toast.success(`${cmd.targetName}: ${cmd.feedbackSpeech}`);
    }

    const runSendLifecycle = async () => {
      try {
        if (androidAppDirect) {
          const summary = await runAndroidAppLaunchShortcut(content, {
            userId: user?.id || 'usr_manus_default',
            conversationId: activeId || undefined,
          });
          if (summary) {
            if (activeRequestIdRef.current === reqId) finalizeRequestTurn(reqId, activeId, summary);
            return;
          }
        }
        // Strip embedded base64 image data before running connector regexes / RAG enrichment
        // so multi-kilobyte base64 strings never stall main-thread text processing.
        const textWithoutImagePayload = content.replace(/\[IMAGE_DATA_URL:[^\]]+\]\n?/gi, '').trim();

        // Persist explicit long-term memory requests BEFORE prompt enrichment and show
        // "Memory updated" beneath this user message ONLY after persistence succeeds.
        const activeMemoryUserId = auth?.currentUser?.uid || user?.id || 'usr_manus_default';
        await captureAndAttachUserMemory({
          userId: activeMemoryUserId,
          rawPrompt: content,
          userMsgId,
          conversationId: activeId,
        });

        const toolIntent = !isSimpleConversationalPrompt(textWithoutImagePayload) ? detectToolIntent(textWithoutImagePayload) : null;
        if (toolIntent) {
          if (toolIntent.status !== 'connected') {
            handleConnectorError(toolIntent.connectorId, null, {
              issueType: toolIntent.status === 'expired' ? 'expired' : toolIntent.status === 'permission_required' ? 'permission_required' : 'disconnected',
              customMessage: `The ${toolIntent.connectorName} connector is required for "${toolIntent.toolName}" but is not currently authorized.`
            });
            setActiveStreamInternalContext([
              `[CONNECTOR STATUS NOTICE: The ${toolIntent.connectorName} connector is required for this request but is currently NOT connected. Inform the user clearly that ${toolIntent.connectorName} needs to be authorized in Connectors & Plugins, and offer to open Connectors.]`,
            ]);
            await executeReliableAgentTurn(textWithoutImagePayload, reqId);
            return;
          }

          const connToolHandle = activeId
            ? agentActivityTracker.startActivity(activeId, {
                title: toolIntent.suggestedAction || `Executing ${toolIntent.toolName}`,
                description: `Calling ${toolIntent.connectorName} (${toolIntent.toolName})`,
                toolName: toolIntent.toolName,
                category: 'api',
              })
            : null;
          setSteps(prev => [
            ...prev,
            { id: String(prev.length + 1), label: toolIntent.suggestedAction, status: 'running', trace: [`Executing ${toolIntent.toolName}...`] }
          ]);

          const res = await executeConnectorTool(toolIntent.toolName, toolIntent.args);
          setSteps(prev => prev.map(s => s.label === toolIntent.suggestedAction ? { ...s, status: 'completed' } : s));
          if (res.success) {
            connToolHandle?.complete(res.message || `${toolIntent.connectorName} returned data`);
            setActiveStreamInternalContext([
              `[EXECUTED CONNECTED TOOL: ${toolIntent.connectorName} (${toolIntent.toolName})]\n[RESULT DATA]:\n${JSON.stringify(res.data, null, 2)}\n\n[INSTRUCTION: Synthesize a clear, verified answer based on the retrieved data above. Highlight key documents/messages/events and provide links where applicable.]`,
            ]);
            await executeReliableAgentTurn(textWithoutImagePayload, reqId);
          } else {
            connToolHandle?.fail(res.error || res.message || 'Connector execution failed');
            setActiveStreamInternalContext([
              `[CONNECTOR TOOL ERROR: ${res.error || 'Execution failed'}]\n${res.message}\nProvide a helpful explanation of the failure.`,
            ]);
            await executeReliableAgentTurn(textWithoutImagePayload, reqId);
          }
          return;
        }

        const isExplicitChartPrompt = /\b(graph|chart|plot|diagram|histogram|pie\s+chart|bar\s+chart|line\s+chart|scatter\s+plot|visualize\s+data)\b/i.test(textWithoutImagePayload);
        const targetPrompt = isExplicitChartPrompt
          ? `${textWithoutImagePayload}\n\n[INSTRUCTION: Format your chart data as a JSON code block using the format below so it renders as an interactive chart]\n\`\`\`json\n{\n  "graph": {\n    "type": "bar",\n    "labels": ["Category A", "Category B", "Category C", "Category D"],\n    "datasets": [{\n      "label": "Metric",\n      "data": [45, 72, 88, 95]\n    }]\n  }\n}\n\`\`\``
          : textWithoutImagePayload;

        const preparedPrompt = await preparePromptWithConnectors(targetPrompt, activeId);
        if (activeRequestIdRef.current !== reqId) return;
        setPhase('text-generation');
        setSteps(prev => advanceWorkflowSteps(prev, 'synthesizing'));
        await executeReliableAgentTurn(preparedPrompt, reqId);
      } catch (error) {
        if (activeRequestIdRef.current !== reqId) return;
        console.error('[Deku AI] Failed to send chat message:', error);
        finalizedRequestIdsRef.current.add(reqId);
        setActiveStreamContext(null);
        setTaskStatus('error');
        setPhase('error');
        setResult({
          type: 'chat',
          content: "I couldn't reach the AI service. Check your connection and try again.",
          error: true,
          retryable: true,
        });
        setSteps(prev => prev.map(step => ({ ...step, status: 'error' as const })));
        emitRobotEvent('TASK_FAILED');
        toast.error("Couldn't reach the AI service. Please try again.");
      } finally {
        if (activeRequestIdRef.current === reqId) {
          clearStepTimers();
          isSubmittingRef.current = false;
          setActiveStreamContext(null);
          const hadErrorFinish = lastStreamFinishReasonRef.current === 'error';
          const finalized = !hadErrorFinish && finalizeRequestTurn(reqId, activeId);
          liveStreamTextRef.current = '';
          setLiveStreamText('');
          if (hadErrorFinish) {
            const errText = lastStreamErrorRef.current || "The AI service encountered an error. Please retry.";
            setTaskStatus('error');
            setPhase('error');
            setResult((prev: any) => prev?.error ? prev : {
              type: 'chat',
              content: errText,
              error: true,
              retryable: true,
            });
            setSteps(prev => prev.map(step => step.status === 'running' ? { ...step, status: 'error' as const } : step));
          } else {
            const lastMsg = persistentMessagesRef.current[persistentMessagesRef.current.length - 1];
            const hasAssistantReply = finalized || lastMsg?.role === 'assistant';
            if (!hasAssistantReply) {
              const fallbackErr = lastStreamErrorRef.current || 'The AI connection ended before a response was received. Please retry.';
              setTaskStatus('error');
              setPhase('error');
              setResult((prev: any) => prev?.error ? prev : {
                type: 'chat',
                content: fallbackErr,
                error: true,
                retryable: true,
              });
              setSteps(prev => prev.map(step => step.status === 'running' ? { ...step, status: 'error' as const } : step));
            } else {
              setTaskStatus(prev => (prev === 'running' || prev === 'idle') ? 'completed' : prev);
              setPhase(prev => (prev === 'tool-calling' || prev === 'text-generation' || prev === 'sending' || prev === 'thinking' || prev === 'streaming' || prev === 'idle') ? 'completed' : prev);
              setSteps(prev => prev.map(step => step.status === 'running' ? { ...step, status: 'completed' as const } : step));
            }
          }
          window.dispatchEvent(new CustomEvent('manus_agent_generating', {
            detail: { isGenerating: false, mode: 'work' }
          }));
        }
      }
    };

    void runSendLifecycle();
  }, [executeReliableAgentTurn, preparePromptWithConnectors, captureAndAttachUserMemory, taskId, taskStatus, user, clearStepTimers, finalizeRequestTurn, markExistingSdkMessagesCompleted]);

  /**
   * Real in-place user message editing with clean conversation branching:
   * - Updates the target user message in-place (preserving its id, timestamp, and attachments).
   * - Truncates all subsequent messages in React state, IndexedDB, localStorage, and Firestore.
   * - Regenerates a fresh AI response using the edited message and branched history.
   * - Prevents duplicate messages and duplicate concurrent generations.
   */
  const editMessage = useCallback(async (messageId: string, newContent: string) => {
    const trimmedNew = (newContent || '').trim();
    if (!messageId || !trimmedNew) return;
    if (isSubmittingRef.current) {
      console.warn('[Deku Agent] Ignored editMessage while a request is still active.');
      return;
    }

    const now = Date.now();
    const currentList = persistentMessagesRef.current;
    const branch = applyUserMessageEditBranch(
      currentList,
      messageId,
      trimmedNew,
      new Date(now).toISOString()
    );

    if (!branch.editedMessage) {
      console.warn('[Deku Agent] editMessage could not find target user message:', messageId);
      return;
    }

    isSubmittingRef.current = true;
    abortActiveAutonomousStreams();
    markExistingSdkMessagesCompleted();

    if (clearMessages) {
      clearMessages();
    } else if (setMessages) {
      setMessages([]);
    }

    const reqId = ++activeRequestIdRef.current;
    const streamReqId = `req_edit_${now}_${reqId}`;
    activeStreamRequestIdRef.current = streamReqId;
    clearStepTimers();
    liveStreamTextRef.current = '';
    setLiveStreamText('');
    lastStreamFinishReasonRef.current = null;
    lastStreamErrorRef.current = null;

    const editedContent = branch.editedMessage.content;
    const activeId = currentTaskIdRef.current || taskId;
    const assistantMsgId = 'msg_assistant_' + now + '_' + Math.random().toString(36).substring(2, 8);
    activeUserMsgIdRef.current = messageId;
    activeAssistantMsgIdRef.current = assistantMsgId;
    lastSubmitRef.current = { prompt: editedContent.trim(), timestamp: now };

    setTaskStatus('running');
    setPhase('tool-calling');
    emitRobotEvent('USER_SUBMITTED');
    setResult(null);
    const hasImageAttachment = editedContent.includes('[IMAGE_DATA_URL:') || editedContent.includes('[Attached Image');
    setSteps(createInitialWorkflowSteps(hasImageAttachment));

    // Apply branched history atomically in React state
    persistentMessagesRef.current = branch.updatedMessages;
    setPersistentMessages(branch.updatedMessages);

    if (branch.isFirstUserMessage) {
      setCurrentTask((prev: any) => (prev ? { ...prev, prompt: trimmedNew } : prev));
    }

    setActiveStreamContext({
      requestId: streamReqId,
      taskId: activeId,
      mode: currentTaskRef.current?.options?.mode === 'work' ? 'work' : 'chat',
      outputFormat: currentTaskRef.current?.options?.format,
      model: resolveAgentModelForSelection(getSelectedModelId()),
      messages: branch.updatedMessages
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .map((m) => ({ role: m.role, content: m.content.trim() })),
    });

    // Persist the edited user message & prune branched subsequent messages in DB + Firestore
    if (activeId) {
      await Promise.allSettled([
        updateMessage(messageId, {
          content: editedContent,
          status: 'success',
          metadata: branch.editedMessage.metadata,
        }),
        branch.removedMessageIds.length > 0
          ? deleteMessagesByIds(activeId, branch.removedMessageIds)
          : Promise.resolve(false),
        branch.isFirstUserMessage
          ? updateConversation(activeId, { title: cleanChatTitle(trimmedNew) })
          : Promise.resolve(null),
      ]);
    }

    const runEditLifecycle = async () => {
      try {
        const textWithoutImagePayload = editedContent.replace(/\[IMAGE_DATA_URL:[^\]]+\]\n?/gi, '').trim();

        const editedSummary = await runAndroidAppLaunchShortcut(textWithoutImagePayload, {
          userId: auth?.currentUser?.uid || user?.id || 'usr_manus_default',
          conversationId: activeId || undefined,
        });
        if (editedSummary) {
          if (activeRequestIdRef.current === reqId) finalizeRequestTurn(reqId, activeId, editedSummary);
          return;
        }

        const activeMemoryUserId = auth?.currentUser?.uid || user?.id || 'usr_manus_default';
        await captureAndAttachUserMemory({
          userId: activeMemoryUserId,
          rawPrompt: editedContent,
          userMsgId: messageId,
          conversationId: activeId,
        });

        const isExplicitChartPrompt = /\b(graph|chart|plot|diagram|histogram|pie\s+chart|bar\s+chart|line\s+chart|scatter\s+plot|visualize\s+data)\b/i.test(textWithoutImagePayload);
        const targetPrompt = isExplicitChartPrompt
          ? `${textWithoutImagePayload}\n\n[INSTRUCTION: Format your chart data as a JSON code block using the format below so it renders as an interactive chart]\n\`\`\`json\n{\n  "graph": {\n    "type": "bar",\n    "labels": ["Category A", "Category B", "Category C", "Category D"],\n    "datasets": [{\n      "label": "Metric",\n      "data": [45, 72, 88, 95]\n    }]\n  }\n}\n\`\`\``
          : textWithoutImagePayload;

        const preparedPrompt = await preparePromptWithConnectors(targetPrompt, activeId);
        if (activeRequestIdRef.current !== reqId) return;
        setPhase('text-generation');
        setSteps(prev => advanceWorkflowSteps(prev, 'synthesizing'));
        await executeReliableAgentTurn(preparedPrompt, reqId);
      } catch (error) {
        if (activeRequestIdRef.current !== reqId) return;
        console.error('[Deku AI] Failed to regenerate response for edited message:', error);
        finalizedRequestIdsRef.current.add(reqId);
        setActiveStreamContext(null);
        setTaskStatus('error');
        setPhase('error');
        setResult({
          type: 'chat',
          content: "I couldn't reach the AI service. Check your connection and try again.",
          error: true,
          retryable: true,
        });
        setSteps(prev => prev.map(step => ({ ...step, status: 'error' as const })));
        emitRobotEvent('TASK_FAILED');
        toast.error("Couldn't reach the AI service. Please try again.");
      } finally {
        if (activeRequestIdRef.current === reqId) {
          clearStepTimers();
          isSubmittingRef.current = false;
          setActiveStreamContext(null);
          const hadErrorFinish = lastStreamFinishReasonRef.current === 'error';
          const finalized = !hadErrorFinish && finalizeRequestTurn(reqId, activeId);
          liveStreamTextRef.current = '';
          setLiveStreamText('');
          if (hadErrorFinish) {
            const errText = lastStreamErrorRef.current || 'The AI service encountered an error. Please retry.';
            setTaskStatus('error');
            setPhase('error');
            setResult((prev: any) => prev?.error ? prev : {
              type: 'chat',
              content: errText,
              error: true,
              retryable: true,
            });
            setSteps(prev => prev.map(step => step.status === 'running' ? { ...step, status: 'error' as const } : step));
          } else {
            const lastMsg = persistentMessagesRef.current[persistentMessagesRef.current.length - 1];
            const hasAssistantReply = finalized || lastMsg?.role === 'assistant';
            if (!hasAssistantReply) {
              const fallbackErr = lastStreamErrorRef.current || 'The AI connection ended before a response was received. Please retry.';
              setTaskStatus('error');
              setPhase('error');
              setResult((prev: any) => prev?.error ? prev : {
                type: 'chat',
                content: fallbackErr,
                error: true,
                retryable: true,
              });
              setSteps(prev => prev.map(step => step.status === 'running' ? { ...step, status: 'error' as const } : step));
            } else {
              setTaskStatus(prev => (prev === 'running' || prev === 'idle') ? 'completed' : prev);
              setPhase(prev => (prev === 'tool-calling' || prev === 'text-generation' || prev === 'sending' || prev === 'thinking' || prev === 'streaming' || prev === 'idle') ? 'completed' : prev);
              setSteps(prev => prev.map(step => step.status === 'running' ? { ...step, status: 'completed' as const } : step));
            }
          }
          window.dispatchEvent(new CustomEvent('manus_agent_generating', {
            detail: { isGenerating: false, mode: 'work' }
          }));
        }
      }
    };

    void runEditLifecycle();
  }, [executeReliableAgentTurn, preparePromptWithConnectors, captureAndAttachUserMemory, taskId, user, clearStepTimers, finalizeRequestTurn, markExistingSdkMessagesCompleted, clearMessages, setMessages]);

  const startTask = useCallback(async (prompt: string, options: any = {}) => {
    if (!prompt || !prompt.trim()) return null;
    if (isSubmittingRef.current) {
      console.warn('[Deku Agent] Ignored startTask while a request is still active.');
      return currentTaskIdRef.current;
    }
    const now = Date.now();
    if (taskStatus !== 'error' && lastSubmitRef.current.prompt === prompt.trim() && now - lastSubmitRef.current.timestamp < 1200) {
      console.warn('[Deku Agent] Suppressed duplicate rapid startTask:', prompt);
      return currentTaskIdRef.current;
    }
    lastSubmitRef.current = { prompt: prompt.trim(), timestamp: now };
    isSubmittingRef.current = true;
    abortActiveAutonomousStreams();
    markExistingSdkMessagesCompleted();

    const reqId = ++activeRequestIdRef.current;
    const streamReqId = `req_${now}_${reqId}`;
    activeStreamRequestIdRef.current = streamReqId;
    clearStepTimers();
    liveStreamTextRef.current = '';
    setLiveStreamText('');
    lastStreamFinishReasonRef.current = null;
    lastStreamErrorRef.current = null;

    if (clearMessages) {
      clearMessages();
    } else if (setMessages) {
      setMessages([]);
    }

    let newTaskId: string | null = null;
    const userMsgId = 'msg_' + now + '_' + Math.random().toString(36).substring(2, 8);
    const assistantMsgId = 'msg_assistant_' + now + '_' + Math.random().toString(36).substring(2, 8);
    activeUserMsgIdRef.current = userMsgId;
    activeAssistantMsgIdRef.current = assistantMsgId;

    const isImageFile = typeof options.fileData === 'string' && options.fileData.startsWith('data:image/');
    const userMessageContent = isImageFile && !prompt.includes('[IMAGE_DATA_URL:')
      ? `[Attached Image: ${options.fileName || 'image.jpg'}]\n[IMAGE_DATA_URL:${options.fileData}]\n${prompt.trim()}`
      : prompt;

    const userMsg = {
      id: userMsgId,
      role: 'user' as const,
      content: userMessageContent,
      timestamp: new Date().toISOString(),
      status: 'success' as const
    };

    setPersistentMessages([userMsg]);
    persistentMessagesRef.current = [userMsg];

    const generatedId = 'task_' + now + '_' + Math.random().toString(36).substring(2, 8);
    newTaskId = generatedId;
    taskCreatedAtRef.current = new Date(now).toISOString();
    setTaskId(newTaskId);
    currentTaskIdRef.current = newTaskId;

    setActiveStreamContext({
      requestId: streamReqId,
      taskId: newTaskId,
      mode: options.mode === 'work' ? 'work' : 'chat',
      outputFormat: options.format,
      model: resolveAgentModelForSelection(getSelectedModelId()),
      messages: [{ role: 'user', content: userMessageContent.trim() }],
    });

    processedInvocationsRef.current.clear();
    const nextTaskObj = { prompt, options, fileData: options.fileData, url: options.url };
    currentTaskRef.current = nextTaskObj;
    setCurrentTask(nextTaskObj);
    setTaskStatus('running');
    setPhase('tool-calling');
    setResult(null);
    setChartData(null);
    emitRobotLifecycleEvent({
      type: taskStatus === 'error' ? 'RETRY_REQUESTED' : 'USER_SUBMITTED',
      requestId: streamReqId,
      userText: prompt,
    });
    playNotificationSound('send');

    const initialChatTitle = deriveChatTitleFromMessages(
      [{ role: 'user', content: userMessageContent }],
      { fallback: cleanChatTitle(prompt), maxLength: 46 }
    );

    const assignedPriority = normalizeTaskPriority(options?.priority, taskPriorityRef.current);
    setTaskPriority(assignedPriority);
    taskPriorityRef.current = assignedPriority;
    saveSessionPriority(newTaskId, assignedPriority);

    // Immediately seed baseline categories and trigger the Gemini-based pre-start tagger
    // BEFORE task execution/streaming begins, including priority metadata (High, Medium, Low).
    const initialSuggestedCategories = classifyTaskTags(prompt, { title: initialChatTitle });
    setSuggestedCategories(initialSuggestedCategories);
    saveSessionTags(newTaskId, initialSuggestedCategories);

    void suggestTaskCategoriesBeforeStart({
      id: newTaskId,
      title: initialChatTitle,
      prompt,
      priority: assignedPriority,
      stage: 'pre_start',
    })
      .then((suggestion) => {
        if (currentTaskIdRef.current === newTaskId && suggestion.suggestedCategories.length > 0) {
          setSuggestedCategories(suggestion.suggestedCategories);
        }
      })
      .catch(() => {});

    // Immediately notify caller (e.g. App.tsx router) so the UI navigates to /task/:taskId
    // right away instead of staying stuck on the Home screen while DB/stream calls run.
    if (typeof options?.onTaskCreated === 'function') {
      try {
        options.onTaskCreated(newTaskId);
      } catch (navErr) {
        console.warn('[startTask] onTaskCreated callback error:', navErr);
      }
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('manus_task_started', {
          detail: {
            taskId: newTaskId,
            priority: assignedPriority,
            suggestedCategories: initialSuggestedCategories,
          },
        }),
      );
    }

    const persistInitialTask = async () => {
      try {
        let activeUser = user;
        if (!activeUser) {
          try {
            activeUser = await blink.auth.me();
          } catch {
            activeUser = null;
          }
        }
        const userId = auth?.currentUser?.uid || activeUser?.id || 'usr_manus_default';

        try {
          await (blink.db as any).tasks.create({
            id: newTaskId,
            userId,
            title: initialChatTitle,
            prompt: prompt,
            outputFormat: options.format,
            mode: options.mode || (options.format === 'website' ? 'work' : 'chat'),
            chartType: options.chartType,
            projectId: options.projectId || null,
            status: 'running',
            result: null,
            steps: JSON.stringify([]),
            tags: JSON.stringify(initialSuggestedCategories),
            priority: assignedPriority,
            skipInitialMessage: true,
          });
        } catch (err) {
          console.warn('Blink task create fallback to local DB:', err);
        }

        await createConversation({
          id: newTaskId,
          userId,
          title: initialChatTitle,
          mode: options.mode || (options.format === 'website' ? 'work' : 'chat'),
          outputFormat: options.format,
          chartType: options.chartType,
          projectId: options.projectId || null,
          metadata: {
            tags: initialSuggestedCategories,
            suggestedCategories: initialSuggestedCategories,
            primaryCategory: initialSuggestedCategories[0] || 'General',
            priority: assignedPriority,
            preTaggedAt: taskCreatedAtRef.current,
          },
        });

        await saveMessage({
          id: userMsgId,
          conversationId: newTaskId,
          userId,
          role: 'user',
          content: userMessageContent,
          status: 'success'
        });

        if (options.projectId) {
          try {
            const { addTaskToProject } = await import('@/lib/projectStore');
            addTaskToProject(options.projectId, newTaskId);
          } catch {}
        }
      } catch (e) {
        console.error('Failed to create task in DB:', e);
      }
    };

    // Persist initial task in background so IndexedDB or auth latency never delays AI streaming start
    void persistInitialTask();

    const isWorkMode = options.mode === 'work';
    const isChatMode = !isWorkMode && options.mode === 'chat';
    const isSimple = !isWorkMode && (isChatMode || isSimpleConversationalPrompt(prompt) || (!options.fileData && !options.url && !options.intent));

    let enhancedPrompt = prompt;
    let initialSteps: Step[] = [];

    if (isSimple) {
      initialSteps = createInitialWorkflowSteps(isImageFile);
    } else {
      const normalizedWorkFormat = String(options.format || 'report').toLowerCase();
      const formatLabel = normalizedWorkFormat === 'graph'
        ? 'Graph & Data Visualization'
        : normalizedWorkFormat === 'slides'
          ? 'Presentation Slides'
          : normalizedWorkFormat === 'website'
            ? 'Web Application'
            : 'Structured Report';

      initialSteps.push({
        id: '1',
        label: isWorkMode ? `Planning Work Deliverable (${formatLabel})` : 'Analyzing Request',
        status: 'running',
        trace: [
          isWorkMode ? `Mode: Work (${formatLabel})` : 'Parsing intent...',
          `Output: ${options.format || 'report'}`,
          `Chart: ${options.chartType || 'auto'}`,
        ],
      });

      if (options.fileData) {
        if (isImageFile) {
          initialSteps.push(
            { id: '2', label: 'Inspecting Image Content', status: 'pending', trace: [] },
            { id: '3', label: 'Extracting Visual Details', status: 'pending', trace: [] },
            { id: '4', label: 'Generating Analysis', status: 'pending', trace: [] },
          );
          enhancedPrompt = `${prompt}\n\n[Attached Image: ${options.fileName || 'image.jpg'}]`;
        } else {
          const isCSV = options.fileName?.toLowerCase().endsWith('.csv');
          try {
            if (typeof options.fileData === 'string' && options.fileData.trim().length > 20) {
              knowledgeBase.indexDocument({
                documentId: `upload_${newTaskId}_${(options.fileName || 'file').replace(/[^a-zA-Z0-9._-]/g, '_')}`,
                documentTitle: options.fileName || 'Uploaded Workspace Document',
                content: options.fileData.slice(0, 40000),
                userId: user?.id || 'usr_manus_default',
              });
            }
          } catch {}
          initialSteps.push(
            { id: '2', label: isCSV ? 'Parsing CSV Data' : 'Parsing File Content', status: 'pending', trace: [] },
            { id: '3', label: 'Profiling Data', status: 'pending', trace: [] },
            { id: '4', label: 'Computing Statistics', status: 'pending', trace: [] },
            { id: '5', label: 'Generating Insights', status: 'pending', trace: [] },
            { id: '6', label: 'Creating Visualizations', status: 'pending', trace: [] },
          );

          enhancedPrompt = `${prompt}\n\nFile Content to analyze (${options.fileName}):\n\`\`\`${isCSV ? 'csv' : 'text'}\n${options.fileData}\n\`\`\`\n\nPlease:\n1. Parse and validate this ${isCSV ? 'CSV data' : 'content'}\n2. Identify ${isCSV ? 'column types and compute summary statistics' : 'key themes and data points'}\n3. Generate insights about trends, patterns, and anomalies\n4. If applicable, create chart data in JSON format for ${options.chartType} chart\n5. Provide ${options.format} output with key findings`;
        }
      } else if (options.url) {
        initialSteps.push(
          { id: '2', label: 'Researching URL', status: 'pending', trace: [] },
          { id: '3', label: 'Extracting Information', status: 'pending', trace: [] },
          { id: '4', label: 'Structuring Data', status: 'pending', trace: [] },
          { id: '5', label: 'Generating Analysis', status: 'pending', trace: [] },
        );
        enhancedPrompt = `${prompt}\n\nURL to research: ${options.url}\n\nPlease:\n1. Search and fetch information from this URL\n2. Extract key facts, data points, and trends\n3. Structure the findings clearly\n4. If relevant, create CSV data from the information\n5. Provide ${options.format} output with analysis`;
      } else if (isWorkMode) {
        if (normalizedWorkFormat === 'graph') {
          initialSteps.push(
            { id: '2', label: 'Gathering & Structuring Dataset', status: 'pending', trace: [] },
            { id: '3', label: 'Building Chart Configuration', status: 'pending', trace: [] },
            { id: '4', label: 'Compiling Visual Analysis', status: 'pending', trace: [] },
          );
        } else if (normalizedWorkFormat === 'slides') {
          initialSteps.push(
            { id: '2', label: 'Structuring Slide Outline', status: 'pending', trace: [] },
            { id: '3', label: 'Drafting Slide Content & Takeaways', status: 'pending', trace: [] },
            { id: '4', label: 'Finalizing Presentation Deck', status: 'pending', trace: [] },
          );
        } else {
          initialSteps.push(
            { id: '2', label: 'Synthesizing Key Findings', status: 'pending', trace: [] },
            { id: '3', label: 'Structuring Executive Deliverable', status: 'pending', trace: [] },
            { id: '4', label: 'Verifying Completeness & Output', status: 'pending', trace: [] },
          );
        }
      } else {
        initialSteps.push(
          { id: '2', label: 'Gathering Context', status: 'pending', trace: [] },
          { id: '3', label: 'Executing Analysis', status: 'pending', trace: [] },
          { id: '4', label: 'Generating Output', status: 'pending', trace: [] },
        );
      }

      if (options.thinkHarder) {
        initialSteps.splice(1, 0,
          {
            id: 'think_harder_1',
            label: '🧠 Deconstructing Core Problem & Assumptions',
            status: 'pending',
            trace: ['Analyzing constraints and goal metrics...', 'Mapping contextual dependencies']
          },
          {
            id: 'think_harder_2',
            label: '🔍 Structured Reasoning & Verification',
            status: 'pending',
            trace: ['Synthesizing alternative approaches...', 'Testing edge cases and stress-testing logic']
          }
        );
      }
    }

    const androidAppDirect = classifyAndroidAppDirectRequest(prompt) !== null;
    const toolIntent = !androidAppDirect && !isSimple ? detectToolIntent(prompt) : null;
    if (toolIntent) {
      if (toolIntent.status !== 'connected') {
        handleConnectorError(toolIntent.connectorId, null, {
          issueType: toolIntent.status === 'expired' ? 'expired' : toolIntent.status === 'permission_required' ? 'permission_required' : 'disconnected',
          customMessage: `The ${toolIntent.connectorName} connector is required for "${toolIntent.toolName}" but needs authorization.`
        });
        enhancedPrompt = `${prompt}\n\n[CONNECTOR STATUS NOTICE: The ${toolIntent.connectorName} connector is required for this request but is currently NOT connected. Inform the user clearly that ${toolIntent.connectorName} needs to be authorized in Connectors & Plugins.]`;
      } else {
        try {
          initialSteps.push({
            id: String(initialSteps.length + 1),
            label: toolIntent.suggestedAction,
            status: 'running',
            trace: [`Executing ${toolIntent.toolName}...`]
          });
          const res = await executeConnectorTool(toolIntent.toolName, toolIntent.args);
          initialSteps = initialSteps.map(s => s.label === toolIntent.suggestedAction ? { ...s, status: 'completed' } : s);
          if (res.success) {
            enhancedPrompt = `${prompt}\n\n[EXECUTED CONNECTED TOOL: ${toolIntent.connectorName} (${toolIntent.toolName})]\n[RESULT DATA]:\n${JSON.stringify(res.data, null, 2)}\n\n[INSTRUCTION: Synthesize a clear, verified answer based on the retrieved data above. Highlight key documents/messages/events and provide direct links where applicable.]`;
          } else {
            enhancedPrompt = `${prompt}\n\n[CONNECTOR TOOL ERROR: ${res.error || 'Execution failed'}]\n${res.message}\nProvide a helpful explanation of the failure.`;
          }
        } catch (e: any) {
          console.warn('[startTask Connector Tool Error]', e);
        }
      }
    }

    setSteps(initialSteps);

    const isVideoSearch = parseVoiceVideoSearchTrigger(prompt).triggered;
    const cmd = isVideoSearch || androidAppDirect ? null : matchVoiceCommand(prompt);
    const isRecursiveTaskInitiation =
      cmd?.action === 'workspace_task' && cmd.parameters?.taskAction === 'initiate_task';
    if (cmd && cmd.matched && !isRecursiveTaskInitiation) {
      void executeAndLogVoiceCommand(cmd, {
        transcript: prompt,
        source: 'prompt',
      }).catch(() => {});
      toast.success(`${cmd.targetName}: ${cmd.feedbackSpeech}`);
    }

    if (newTaskId && initialSteps.length > 0) {
      (blink.db as any).tasks.update(newTaskId, {
        steps: JSON.stringify(initialSteps)
      }).catch(console.error);
    }

    try {
      if (androidAppDirect) {
        const summary = await runAndroidAppLaunchShortcut(prompt, {
          userId: user?.id || 'usr_manus_default',
          conversationId: newTaskId || undefined,
        });
        if (summary) {
          if (activeRequestIdRef.current === reqId) finalizeRequestTurn(reqId, newTaskId, summary);
          return newTaskId;
        }
      }
      // Persist explicit long-term memory requests first so confirmation appears ONLY after
      // real persistence succeeds and the newly saved memory is available in prompt context.
      const activeMemoryUserId = auth?.currentUser?.uid || user?.id || 'usr_manus_default';
      await captureAndAttachUserMemory({
        userId: activeMemoryUserId,
        rawPrompt: prompt,
        userMsgId,
        conversationId: newTaskId,
      });

      const preparedPrompt = await preparePromptWithConnectors(enhancedPrompt, newTaskId);
      if (activeRequestIdRef.current === reqId) {
        setPhase('text-generation');
        setSteps(prev => advanceWorkflowSteps(prev, 'synthesizing'));
        await executeReliableAgentTurn(preparedPrompt, reqId);
      }
    } catch (error) {
      if (activeRequestIdRef.current === reqId) {
        console.error('[Deku AI] Failed to start generation:', error);
        finalizedRequestIdsRef.current.add(reqId);
        setActiveStreamContext(null);
        setTaskStatus('error');
        setPhase('error');
        setResult({
          type: options.format || 'chat',
          content: "I couldn't reach the AI service. Check your connection and try again.",
          error: true,
          retryable: true,
        });
        setSteps(prev => prev.map(step => ({ ...step, status: 'error' as const })));
        emitRobotEvent('TASK_FAILED');
        toast.error("Couldn't reach the AI service. Please try again.");
      }
    } finally {
      if (activeRequestIdRef.current === reqId) {
        clearStepTimers();
        isSubmittingRef.current = false;
        setActiveStreamContext(null);
        const hadErrorFinish = lastStreamFinishReasonRef.current === 'error';
        const finalized = !hadErrorFinish && finalizeRequestTurn(reqId, newTaskId);
        liveStreamTextRef.current = '';
        setLiveStreamText('');
        if (hadErrorFinish) {
          const errText = lastStreamErrorRef.current || "The AI service encountered an error. Please retry.";
          setTaskStatus('error');
          setPhase('error');
          setResult((prev: any) => prev?.error ? prev : {
            type: options.format || 'chat',
            content: errText,
            error: true,
            retryable: true,
          });
          setSteps(prev => prev.map(step => step.status === 'running' ? { ...step, status: 'error' as const } : step));
        } else {
          const lastMsg = persistentMessagesRef.current[persistentMessagesRef.current.length - 1];
          const hasAssistantReply = finalized || lastMsg?.role === 'assistant';
          if (!hasAssistantReply) {
            const fallbackErr = lastStreamErrorRef.current || 'The AI connection ended before a response was received. Please retry.';
            setTaskStatus('error');
            setPhase('error');
            setResult((prev: any) => prev?.error ? prev : {
              type: options.format || 'chat',
              content: fallbackErr,
              error: true,
              retryable: true,
            });
            setSteps(prev => prev.map(step => step.status === 'running' ? { ...step, status: 'error' as const } : step));
          } else {
            setTaskStatus(prev => (prev === 'running' || prev === 'idle') ? 'completed' : prev);
            setPhase(prev => (prev === 'tool-calling' || prev === 'text-generation' || prev === 'sending' || prev === 'thinking' || prev === 'streaming' || prev === 'idle') ? 'completed' : prev);
            setSteps(prev => prev.map(step => step.status === 'running' ? { ...step, status: 'completed' as const } : step));
          }
        }
        window.dispatchEvent(new CustomEvent('manus_agent_generating', {
          detail: { isGenerating: false, mode: 'work' }
        }));
      }
    }

    return newTaskId;
  }, [isAuthenticated, user, taskStatus, executeReliableAgentTurn, preparePromptWithConnectors, clearMessages, setMessages, clearStepTimers, finalizeRequestTurn, markExistingSdkMessagesCompleted]);

  const loadTask = useCallback(async (id: string) => {
    try {
      // Guard: if a request is currently submitting or this task is already the active
      // in-memory task with messages, never clobber live state during route transitions.
      if (
        isSubmittingRef.current ||
        (id === currentTaskIdRef.current && persistentMessagesRef.current.length > 0)
      ) {
        return;
      }

      setTaskId(id);
      currentTaskIdRef.current = id;

      const storedMsgs = await getMessages(id);
      if (
        isSubmittingRef.current ||
        (id === currentTaskIdRef.current && persistentMessagesRef.current.length > 0)
      ) {
        return;
      }

      let resolvedStoredMsgs = storedMsgs;
      if (!resolvedStoredMsgs || resolvedStoredMsgs.length === 0) {
        try {
          const remoteMsgs = await getMessagesFromFirestore(id);
          if (remoteMsgs && remoteMsgs.length > 0) {
            resolvedStoredMsgs = remoteMsgs;
          }
        } catch {}
      }

      let initialMsgs: any[] = [];
      if (resolvedStoredMsgs && resolvedStoredMsgs.length > 0) {
        initialMsgs = resolvedStoredMsgs.map(m => ({
          id: m.id,
          role: m.role,
          content: m.content,
          timestamp: m.timestamp,
          status: m.status,
          ...(m.metadata ? { metadata: m.metadata } : {}),
        }));
      }

      if (initialMsgs.length > 0 || persistentMessagesRef.current.length === 0) {
        persistentMessagesRef.current = initialMsgs;
        setPersistentMessages(initialMsgs);
        const hydratedReactions: MessageEmojiReactionMap = {};
        for (const m of initialMsgs) {
          if (!m?.id) continue;
          const extracted = extractMessageEmojiReactions(m);
          if (extracted.length > 0) {
            hydratedReactions[m.id] = extracted;
            setMessageEmojiReactions(m.id, extracted);
          }
        }
        messageReactionsRef.current = hydratedReactions;
        setMessageReactions(hydratedReactions);
      }

      let task = await (blink.db as any).tasks.get(id);
      if (!task) {
        try {
          const remoteConv = await getConversationFromFirestore(id);
          if (remoteConv) {
            task = {
              ...remoteConv,
              prompt: (remoteConv as any).prompt || remoteConv.title,
              steps: Array.isArray(remoteConv.steps) ? JSON.stringify(remoteConv.steps) : remoteConv.steps,
              result: typeof remoteConv.result === 'string'
                ? remoteConv.result
                : remoteConv.result
                  ? JSON.stringify(remoteConv.result)
                  : undefined,
            };
          }
        } catch {}
      }
      if (isSubmittingRef.current) {
        return;
      }
      if (task) {
        taskCreatedAtRef.current = task.createdAt || task.created_at || new Date().toISOString();
        const loadedTaskObj = { 
          prompt: task.prompt || task.title || '', 
          options: { 
            format: task.outputFormat || undefined, 
            chartType: task.chartType || undefined
          } 
        };
        currentTaskRef.current = loadedTaskObj;
        setCurrentTask(loadedTaskObj);

        // A historical task loaded from storage when no request is submitting is never actively streaming.
        const rawStatus = task.status || 'completed';
        const safeLoadedStatus = (!isSubmittingRef.current && (rawStatus === 'running' || rawStatus === 'idle'))
          ? 'completed'
          : rawStatus;
        setTaskStatus(safeLoadedStatus as any);
        
        if (task.steps) {
          try {
            const parsedSteps = typeof task.steps === 'string' ? JSON.parse(task.steps) : task.steps;
            setSteps(Array.isArray(parsedSteps)
              ? parsedSteps.map((s: Step) => (!isSubmittingRef.current && s.status === 'running') ? { ...s, status: 'completed' as const } : s)
              : []);
          } catch { 
            setSteps([]); 
          }
        }
        
        if (task.result) {
          try {
            const parsedResult = typeof task.result === 'string' ? JSON.parse(task.result) : task.result;
            setResult(parsedResult);
            setChartData(parsedResult.chartData || null);
            if (initialMsgs.length === 0 && parsedResult.messages && parsedResult.messages.length > 0) {
              initialMsgs = parsedResult.messages;
              persistentMessagesRef.current = parsedResult.messages;
              setPersistentMessages(parsedResult.messages);
              const hydratedFromResult: MessageEmojiReactionMap = {};
              for (const m of parsedResult.messages) {
                if (!m?.id) continue;
                const extracted = extractMessageEmojiReactions(m);
                if (extracted.length > 0) {
                  hydratedFromResult[m.id] = extracted;
                  setMessageEmojiReactions(m.id, extracted);
                }
              }
              if (Object.keys(hydratedFromResult).length > 0) {
                messageReactionsRef.current = hydratedFromResult;
                setMessageReactions(hydratedFromResult);
              }
            }
          } catch { 
            setResult(null); 
          }
        }
      }

      // Offline fallback: if IndexedDB & cloud returned no data for a previously visited task session,
      // hydrate from the Service Worker Cache Storage snapshot written on prior visits.
      if (!task && initialMsgs.length === 0) {
        const offlineSnapshot = await getCachedTaskSession(id);
        if (offlineSnapshot && !isSubmittingRef.current && currentTaskIdRef.current === id) {
          if (offlineSnapshot.createdAt) {
            taskCreatedAtRef.current = offlineSnapshot.createdAt;
          }
          const hydratedTaskObj = {
            prompt: offlineSnapshot.prompt || offlineSnapshot.title || '',
            options: {
              format: offlineSnapshot.outputFormat || undefined,
              chartType: offlineSnapshot.chartType || undefined,
            },
          };
          currentTaskRef.current = hydratedTaskObj;
          setCurrentTask(hydratedTaskObj);
          setTaskStatus((offlineSnapshot.status === 'running' ? 'completed' : offlineSnapshot.status || 'completed') as any);
          if (Array.isArray(offlineSnapshot.steps)) {
            setSteps(offlineSnapshot.steps);
          }
          if (offlineSnapshot.result) {
            setResult(offlineSnapshot.result);
          }
          if (offlineSnapshot.chartData) {
            setChartData(offlineSnapshot.chartData);
          }
          if (Array.isArray(offlineSnapshot.messages) && offlineSnapshot.messages.length > 0) {
            initialMsgs = offlineSnapshot.messages;
            persistentMessagesRef.current = offlineSnapshot.messages;
            setPersistentMessages(offlineSnapshot.messages);
            const hydratedOffline: MessageEmojiReactionMap = {};
            for (const m of offlineSnapshot.messages) {
              if (!m?.id) continue;
              const extracted = extractMessageEmojiReactions(m);
              if (extracted.length > 0) {
                hydratedOffline[m.id] = extracted;
                setMessageEmojiReactions(m.id, extracted);
              }
            }
            if (Object.keys(hydratedOffline).length > 0) {
              messageReactionsRef.current = hydratedOffline;
              setMessageReactions(hydratedOffline);
            }
          }
        }
      } else if (task || initialMsgs.length > 0) {
        // Persist visited task session snapshot into Service Worker Cache Storage for offline access
        let parsedStepsForCache: any[] | undefined;
        let parsedResultForCache: any;
        if (task?.steps) {
          try {
            parsedStepsForCache = typeof task.steps === 'string' ? JSON.parse(task.steps) : task.steps;
          } catch {}
        }
        if (task?.result) {
          try {
            parsedResultForCache = typeof task.result === 'string' ? JSON.parse(task.result) : task.result;
          } catch {}
        }
        void cacheVisitedTaskSession({
          taskId: id,
          title: task?.title || task?.prompt || '',
          prompt: task?.prompt || task?.title || currentTaskRef.current?.prompt || '',
          messages: initialMsgs,
          steps: parsedStepsForCache,
          result: parsedResultForCache,
          chartData: parsedResultForCache?.chartData || null,
          status: task?.status || 'completed',
          outputFormat: task?.outputFormat,
          chartType: task?.chartType,
          createdAt: task?.createdAt || task?.created_at || taskCreatedAtRef.current || undefined,
        });
      }

      // Recover any auto-saved in-progress or interrupted checkpoint from Firestore/local storage
      // if the browser tab closed unexpectedly mid-task.
      try {
        const durableCp = await taskCheckpoint.fetchDurableCheckpoint(id, { preferLatest: true });
        if (isSubmittingRef.current || currentTaskIdRef.current !== id) {
          return;
        }
        const recovered = extractRecoveredTaskState(durableCp);
        if (recovered) {
          if (!currentTaskRef.current && (recovered.prompt || recovered.title)) {
            const recoveredTaskObj = {
              prompt: recovered.prompt || recovered.title || '',
              options: {
                format: recovered.outputFormat,
                chartType: recovered.chartType,
                mode: recovered.mode,
              },
            };
            currentTaskRef.current = recoveredTaskObj;
            setCurrentTask(recoveredTaskObj);
          }

          if (recovered.steps.length > 0) {
            setSteps(recovered.steps);
          }

          if (recovered.messageReactions) {
            const safeRecoveredReactions = sanitizeTaskMessageReactionsMap(recovered.messageReactions);
            if (Object.keys(safeRecoveredReactions).length > 0) {
              const mergedReactions = { ...messageReactionsRef.current, ...safeRecoveredReactions };
              messageReactionsRef.current = mergedReactions;
              setMessageReactions(mergedReactions);
              for (const [mId, emojis] of Object.entries(safeRecoveredReactions)) {
                setMessageEmojiReactions(mId, emojis);
              }
            }
          }

          if (recovered.partialContent) {
            const currentMsgs = persistentMessagesRef.current;
            const lastMsg = currentMsgs[currentMsgs.length - 1];
            const alreadyCaptured = Boolean(
              lastMsg &&
              lastMsg.role === 'assistant' &&
              typeof lastMsg.content === 'string' &&
              lastMsg.content.trim().length >= recovered.partialContent.length
            );

            if (!alreadyCaptured) {
              const recoveredMsgId = recovered.assistantMessageId || `msg_recovered_${id}`;
              const recoveredAssistantMsg = {
                id: recoveredMsgId,
                role: 'assistant' as const,
                content: recovered.partialContent,
                timestamp: recovered.savedAt,
                status: 'success' as const,
                metadata: { recoveredFromAutoSave: true, savedAt: recovered.savedAt },
              };
              const mergedMsgs = (() => {
                const idx = currentMsgs.findIndex((m) => m?.id === recoveredMsgId);
                if (idx !== -1) {
                  const copy = [...currentMsgs];
                  copy[idx] = recoveredAssistantMsg;
                  return copy;
                }
                return [...currentMsgs, recoveredAssistantMsg];
              })();

              persistentMessagesRef.current = mergedMsgs;
              setPersistentMessages(mergedMsgs);
              setResult({
                type: recovered.outputFormat || 'chat',
                content: recovered.partialContent,
                messages: mergedMsgs,
                recoveredFromAutoSave: true,
              });
              setTaskStatus('completed');
              setPhase('completed');

              // Persist recovered message locally so subsequent reloads preserve it too
              saveMessage({
                id: recoveredMsgId,
                conversationId: id,
                userId: auth?.currentUser?.uid || user?.id || 'usr_manus_default',
                role: 'assistant',
                content: recovered.partialContent,
                timestamp: recovered.savedAt,
                status: 'success',
                metadata: { recoveredFromAutoSave: true, savedAt: recovered.savedAt },
              }).catch(() => {});
            }
          }
        }
      } catch (recoveryErr) {
        console.warn('[TaskAutoSave] Checkpoint recovery notice:', recoveryErr);
      }
    } catch (e) {
      console.error('Failed to load task:', e);
    }
  }, [isAuthenticated, user]);

  const resetTask = useCallback(() => {
    if (autoSaveControllerRef.current) {
      autoSaveControllerRef.current.stop();
      autoSaveControllerRef.current = null;
    }
    taskCreatedAtRef.current = '';
    activeRequestIdRef.current += 1;
    activeStreamRequestIdRef.current = '';
    setActiveStreamContext(null);
    abortActiveAutonomousStreams();
    clearStepTimers();
    markExistingSdkMessagesCompleted();
    isSubmittingRef.current = false;
    pausedTaskContextRef.current = null;
    setIsTaskPaused(false);
    liveStreamTextRef.current = '';
    setLiveStreamText('');
    setTaskId(null);
    currentTaskIdRef.current = null;
    currentTaskRef.current = null;
    setCurrentTask(null);
    setTaskStatus('idle');
    setPhase('idle');
    setSteps([]);
    setResult(null);
    setChartData(null);
    setSuggestedCategories([]);
    setTaskPriority('Medium');
    taskPriorityRef.current = 'Medium';
    setPersistentMessages([]);
    persistentMessagesRef.current = [];
    setMessageReactions({});
    messageReactionsRef.current = {};
    if (clearMessages) {
      clearMessages();
    } else if (setMessages) {
      setMessages([]);
    }
    window.dispatchEvent(new CustomEvent('manus_agent_generating', {
      detail: { isGenerating: false, mode: 'work' }
    }));
  }, [clearMessages, setMessages, clearStepTimers, markExistingSdkMessagesCompleted]);

  const exportToPDF = useCallback(async (format: ChatExportFormat = 'pdf') => {
    const messagesToExport = persistentMessagesRef.current;
    const hasMessages = Array.isArray(messagesToExport) && messagesToExport.length > 0;
    const hasResult = Boolean(result?.content || result?.summary || result?.text);
    const hasPrompt = Boolean(currentTask?.prompt);

    if (!hasMessages && !hasResult && !hasPrompt) {
      toast.info('No chat session messages to export yet');
      return;
    }

    const exported = exportChatSession(
      {
        taskId: taskId || currentTaskIdRef.current,
        prompt: currentTask?.prompt || '',
        format: currentTask?.options?.format || 'chat',
        status: taskStatus,
        messages: messagesToExport,
        steps: stepsRef.current,
        result,
      },
      format
    );

    const formatLabel = format === 'pdf' ? 'PDF' : format === 'markdown' ? 'Markdown' : format === 'docx' ? 'DOCX' : 'JSON';
    toast.success(`Exported chat session as ${formatLabel} (${exported.filename})`);
  }, [result, currentTask, taskId, taskStatus]);

  const deleteTask = useCallback(async (id: string) => {
    try {
      await (blink.db as any).tasks.delete(id);
      return true;
    } catch (e) {
      console.error('Failed to delete task:', e);
      return false;
    }
  }, [isAuthenticated]);

  const displayMessages = useMemo(() => {
    const rawList: any[] = [...persistentMessages];
    const isTurnActive = (isLoading || taskStatus === 'running') && !finalizedRequestIdsRef.current.has(activeRequestIdRef.current);

    let currentTurnSdkText = '';
    if (isTurnActive && Array.isArray(messages) && messages.length > 0) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (!m) continue;
        if (m.role === 'user') break;
        if (
          m.role === 'assistant' &&
          (!m.id || !completedSdkMsgIdsRef.current.has(String(m.id))) &&
          typeof m.content === 'string' &&
          m.content.trim().length > 0
        ) {
          currentTurnSdkText = m.content;
          break;
        }
      }
    }

    const candidateLiveText = isTurnActive ? (liveStreamText.trim() || currentTurnSdkText) : '';
    const liveMsgId = activeAssistantMsgIdRef.current || 'live-assistant-current';

    if (candidateLiveText && isTurnActive) {
      const last = rawList[rawList.length - 1];
      if (last?.role === 'assistant' && last?.id === liveMsgId) {
        rawList[rawList.length - 1] = {
          ...last,
          content: candidateLiveText,
          status: 'streaming',
        };
      } else if (last?.role === 'user') {
        rawList.push({
          id: liveMsgId,
          role: 'assistant',
          content: candidateLiveText,
          timestamp: new Date().toISOString(),
          status: 'streaming',
        });
      }
    }

    const deduped: any[] = [];
    const seenIds = new Set<string>();
    for (const msg of rawList) {
      if (!msg) continue;
      if (msg.id && seenIds.has(msg.id)) continue;
      if (msg.id) seenIds.add(msg.id);
      const taskReactions = msg.id ? messageReactions[msg.id] : undefined;
      const mergedReactions = taskReactions ?? extractMessageEmojiReactions(msg);
      if (mergedReactions.length > 0) {
        deduped.push({
          ...msg,
          reactions: mergedReactions,
          metadata: {
            ...(msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : {}),
            reactions: mergedReactions,
          },
        });
      } else {
        deduped.push(msg);
      }
    }
    return deduped;
  }, [persistentMessages, messageReactions, messages, isLoading, taskStatus, liveStreamText]);

  // Continuous periodic auto-save registration: tracks live messages, streaming updates, steps, and status
  useEffect(() => {
    const activeId = taskId || currentTaskIdRef.current;
    if (activeId) {
      /* chatAutoSave.updateSession({
        taskId: activeId,
        conversationId: activeId,
        userId: user?.id || 'usr_manus_default',
        prompt: currentTask?.prompt || '',
        title: currentTask?.prompt ? cleanChatTitle(currentTask.prompt) : undefined,
        outputFormat: currentTask?.options?.format,
        chartType: currentTask?.options?.chartType,
        status: taskStatus,
        messages: displayMessages,
        steps,
        result,
        chartData
      }); */
    }
  }, [taskId, currentTask, taskStatus, displayMessages, steps, result, chartData, user]);

  const reorderSteps = useCallback((newSteps: Step[]) => {
    setSteps(newSteps);
  }, []);

  const reactToMessage = useCallback(async (messageId: string, emoji: string) => {
    const cleanEmoji = sanitizeEmojiReaction(emoji);
    if (!messageId || !cleanEmoji) return;

    const currentList = persistentMessagesRef.current;
    const targetMsg = currentList.find((m) => m && m.id === messageId);
    const existingEmojis =
      messageReactionsRef.current[messageId] ??
      (targetMsg ? extractMessageEmojiReactions(targetMsg) : []);

    const { nextEmojis } = toggleEmojiInList(existingEmojis, cleanEmoji);

    const nextMap: MessageEmojiReactionMap = { ...messageReactionsRef.current };
    if (nextEmojis.length === 0) {
      delete nextMap[messageId];
    } else {
      nextMap[messageId] = nextEmojis;
    }
    messageReactionsRef.current = nextMap;
    setMessageReactions(nextMap);
    setMessageEmojiReactions(messageId, nextEmojis);

    let updatedMetadata: Record<string, any> = { reactions: nextEmojis };
    let nextPersistentMessages = currentList;
    if (targetMsg) {
      const existingMeta =
        targetMsg.metadata && typeof targetMsg.metadata === 'object'
          ? { ...targetMsg.metadata }
          : {};
      if (nextEmojis.length > 0) {
        existingMeta.reactions = nextEmojis;
      } else {
        delete existingMeta.reactions;
      }
      updatedMetadata = existingMeta;

      nextPersistentMessages = currentList.map((m) =>
        m?.id === messageId
          ? {
              ...m,
              reactions: nextEmojis,
              metadata: updatedMetadata,
            }
          : m
      );
      persistentMessagesRef.current = nextPersistentMessages;
      setPersistentMessages(nextPersistentMessages);

      setResult((prevResult: any) => {
        if (!prevResult || typeof prevResult !== 'object') return prevResult;
        if (!Array.isArray(prevResult.messages)) return prevResult;
        return {
          ...prevResult,
          messages: prevResult.messages.map((m: any) =>
            m?.id === messageId
              ? { ...m, reactions: nextEmojis, metadata: updatedMetadata }
              : m
          ),
        };
      });
    }

    if (autoSaveControllerRef.current?.active) {
      autoSaveControllerRef.current.triggerMilestoneSave();
    }

    try {
      await updateMessage(messageId, {
        metadata: updatedMetadata,
      });
    } catch (err) {
      console.warn('[useAgentTask] Failed to persist emoji reaction:', err);
    }
  }, []);

  const appendVoiceExchange = useCallback(
    async (userText: string, aiText: string) => {
      const cleanUser = (userText || '').trim();
      const cleanAi = (aiText || '').trim();
      if (!cleanUser && !cleanAi) return;

      const activeId = taskId || currentTaskIdRef.current;
      const now = Date.now();
      const newEntries: any[] = [];

      if (cleanUser) {
        const userEntry = {
          id: `voice_user_${now}`,
          role: 'user',
          content: cleanUser,
          timestamp: new Date(now).toISOString(),
          status: 'completed',
        };
        newEntries.push(userEntry);
        if (activeId) {
          void saveMessage({
            id: userEntry.id,
            conversationId: activeId,
            role: 'user',
            content: cleanUser,
            timestamp: userEntry.timestamp,
            status: 'success',
          }).catch(() => {});
        }
      }

      if (cleanAi) {
        const aiEntry = {
          id: `voice_ai_${now + 1}`,
          role: 'assistant',
          content: cleanAi,
          timestamp: new Date(now + 1).toISOString(),
          status: 'completed',
        };
        newEntries.push(aiEntry);
        if (activeId) {
          void saveMessage({
            id: aiEntry.id,
            conversationId: activeId,
            role: 'assistant',
            content: cleanAi,
            timestamp: aiEntry.timestamp,
            status: 'success',
          }).catch(() => {});
        }
      }

      if (newEntries.length > 0) {
        setPersistentMessages((prev) => {
          const next = [...prev, ...newEntries];
          persistentMessagesRef.current = next;
          return next;
        });
      }
    },
    [taskId]
  );

  const activities = useTaskActivities(
    taskId || currentTaskIdRef.current,
    Boolean(isLoading || taskStatus === 'running')
  );

  // Keep every visited / completed task session cached for seamless offline viewing
  useEffect(() => {
    if (!taskId || isLoading || taskStatus === 'running') return;
    if (!currentTask && displayMessages.length === 0) return;

    void cacheVisitedTaskSession({
      taskId,
      title: currentTask?.prompt || '',
      prompt: currentTask?.prompt || '',
      messages: displayMessages,
      steps,
      result,
      chartData,
      status: taskStatus,
      outputFormat: currentTask?.options?.format,
      chartType: currentTask?.options?.chartType,
      createdAt: taskCreatedAtRef.current || undefined,
    });
  }, [taskId, isLoading, taskStatus, currentTask, displayMessages, steps, result, chartData]);

  const resumeTask = useCallback(() => {
    const pausedCtx = pausedTaskContextRef.current;
    if (!pausedCtx) {
      toast.info('No paused task to resume.');
      return false;
    }

    const basePrompt = pausedCtx.prompt.trim();
    const partial = pausedCtx.partialContent.trim();
    pausedTaskContextRef.current = null;
    setIsTaskPaused(false);

    if (!basePrompt) {
      toast.info('Unable to resume: missing task prompt.');
      return false;
    }

    // Bypass duplicate-submission debounce so an immediately resumed prompt runs cleanly
    lastSubmitRef.current = { prompt: '', timestamp: 0 };

    if (partial) {
      sendMessage('Continue from where the response paused and complete the answer.');
    } else {
      sendMessage(basePrompt);
    }

    toast.success('Resuming paused task.');
    return true;
  }, [sendMessage]);

  return {
    taskId,
    loadTask,
    startTask,
    sendMessage,
    editMessage,
    reactToMessage,
    messageReactions,
    appendVoiceExchange,
    resetTask,
    pauseTask,
    resumeTask,
    isTaskPaused,
    stopTask,
    exportToPDF,
    deleteTask,
    currentTask,
    steps,
    setSteps,
    reorderSteps,
    taskStatus,
    result,
    chartData,
    suggestedCategories,
    taskPriority,
    setTaskPriority,
    messages: displayMessages,
    isLoading,
    phase,
    activities
  };
}
