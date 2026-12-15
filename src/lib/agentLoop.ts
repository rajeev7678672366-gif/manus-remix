/**
 * Client-owned agent tool loop for Deku AI.
 *
 * One step is: call the stateless agent endpoint with the whitelisted tool
 * declarations plus every tool result gathered so far, collect the
 * `tool-call` frames it emits, run each call through
 * `toolRegistry.executeTool`, feed the results back, and repeat until the
 * model answers with text or the step budget runs out.
 *
 * Approval, activity tracking and budgets all live here so the server stays
 * stateless and `useAgentTask` only has to render what this loop reports.
 */

import {
  toolRegistry,
  type ToolDefinition,
  type ToolExecutionContext,
  type ToolExecutionOutput,
  type ToolRiskLevel,
} from './toolFramework';
import { approvalManager, type ApprovalRiskLevel } from './approvalManager';
import { agentActivityTracker } from './agentActivityTracker';
import { postAgentToolTurn, registerStreamAbortHook, type AgentTurnToolDeclaration, type AgentTurnToolResult } from './blink';
import { getFirebaseAuthorizationHeader } from './firebaseAuthorization';

/**
 * First slice only. Anything that commits, pushes, deletes or clicks is
 * deliberately absent; the model never sees those declarations.
 */
export const AGENT_TOOL_LOOP_WHITELIST: readonly string[] = [
  'sandbox_create',
  'terminal_execute',
  'filesystem_read',
  'filesystem_write',
  'preview_start',
  'rag_semantic_search',
  // Android app launching: the handler itself re-verifies the original user
  // command before anything is opened, so exposing it to the model is safe.
  'launch_android_app',
];

export const AGENT_TOOL_LOOP_LIMITS = {
  /** Hard cap on model turns inside one chat turn. */
  maxSteps: 6,
  /** Per-step (one model call) timeout. */
  stepTimeoutMs: 45_000,
  /** Total wall clock cap for the whole loop. */
  totalTimeoutMs: 120_000,
  /** How much of a tool result is fed back to the model. */
  maxToolResultChars: 12_000,
  /** How long an approval card stays actionable (mirrors approvalManager). */
  approvalTimeoutMs: 5 * 60_000,
};

export type AgentLoopFinishReason = 'stop' | 'max-steps' | 'timeout' | 'aborted' | 'error';

export type AgentLoopEvent =
  | { type: 'step-start'; stepIndex: number; maxSteps: number }
  | { type: 'text-delta'; stepIndex: number; delta: string; text: string }
  | { type: 'tool-call'; stepIndex: number; callId: string; name: string; args: Record<string, unknown> }
  | { type: 'tool-result'; stepIndex: number; callId: string; name: string; success: boolean; summary: string }
  | { type: 'approval-required'; stepIndex: number; callId: string; name: string; actionId: string; riskLevel: ApprovalRiskLevel }
  | { type: 'approval-resolved'; stepIndex: number; callId: string; actionId: string; status: 'approved' | 'rejected' | 'expired' | 'aborted' }
  | { type: 'finish'; finishReason: AgentLoopFinishReason; steps: number; wallClockMs: number };

export interface AgentLoopStepRecord {
  index: number;
  toolName: string;
  argsSummary: string;
  status: 'completed' | 'failed' | 'declined' | 'skipped';
  summary: string;
  durationMs: number;
}

export interface AgentLoopUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  model?: string;
}

export interface AgentLoopResult {
  /** Model-authored text only. */
  text: string;
  /** What the assistant message carries: model text plus the compact step list. */
  finalText: string;
  steps: AgentLoopStepRecord[];
  toolNames: string[];
  finishReason: AgentLoopFinishReason;
  wallClockMs: number;
  usage: AgentLoopUsage;
  error?: string;
}

export interface RunAgentLoopParams {
  prompt: string;
  userId: string;
  taskId?: string;
  conversationId?: string;
  messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
  internalContext?: string[];
  model?: string;
  mode?: 'chat' | 'work';
  maxSteps?: number;
  signal?: AbortSignal;
  onEvent?: (event: AgentLoopEvent) => void;
  /**
   * Exact text of the current user turn. Required for tools that re-verify the
   * user's original request (launch_android_app) so a model-supplied argument
   * can never trigger a privileged action on its own.
   */
  androidLaunchUserCommand?: string;
}

interface PendingToolCall {
  callId: string;
  name: string;
  args: Record<string, unknown>;
}

/**
 * Tool declarations the model is allowed to see, straight from the registry
 * (so descriptions and schemas stay in one place).
 */
export function getWhitelistedToolDeclarations(): AgentTurnToolDeclaration[] {
  const allowed = new Set(AGENT_TOOL_LOOP_WHITELIST);
  return toolRegistry
    .getToolDefinitionsForLLM()
    .filter((definition) => allowed.has(definition.name))
    .map((definition) => ({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    }));
}

export function isToolWhitelisted(name: string): boolean {
  return AGENT_TOOL_LOOP_WHITELIST.includes(name);
}

/**
 * approvalManager only models moderate/sensitive/destructive, while the tool
 * registry also has read-only/safe. Privileged work is what the user must see
 * a card for, so it maps onto sensitive.
 */
export function mapToolRiskToApprovalLevel(riskLevel: ToolRiskLevel): ApprovalRiskLevel {
  switch (riskLevel) {
    case 'destructive':
      return 'destructive';
    case 'privileged':
    case 'sensitive':
      return 'sensitive';
    default:
      return 'moderate';
  }
}

function approvalConsequences(tool: ToolDefinition): string[] {
  const level = mapToolRiskToApprovalLevel(tool.riskLevel);
  if (level === 'destructive') {
    return [
      `Runs ${tool.displayName}, which can remove or overwrite data in your workspace.`,
      'This cannot be undone from the chat.',
    ];
  }
  if (level === 'sensitive') {
    return [
      `Runs ${tool.displayName} with elevated permissions.`,
      'It executes real commands or changes real state on your workspace.',
    ];
  }
  return [`Runs ${tool.displayName}, which changes state in your workspace.`];
}

function summarizeArgs(args: Record<string, unknown>): string {
  const preferred = ['path', 'command', 'query', 'sandboxId', 'projectId', 'port'];
  const parts: string[] = [];
  for (const key of preferred) {
    const value = args?.[key];
    if (typeof value === 'string' && value.trim()) {
      parts.push(`${key}=${value.trim().slice(0, 120)}`);
    } else if (typeof value === 'number') {
      parts.push(`${key}=${value}`);
    }
    if (parts.length >= 3) break;
  }
  if (parts.length === 0) {
    const keys = Object.keys(args || {}).slice(0, 4);
    return keys.length > 0 ? `args: ${keys.join(', ')}` : 'no arguments';
  }
  return parts.join(' · ');
}

function targetOf(tool: ToolDefinition, args: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'command', 'query', 'sandboxId', 'projectId']) {
    const value = args?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 160);
  }
  return tool.displayName;
}

function serializeToolResult(output: ToolExecutionOutput): string {
  const payload: Record<string, unknown> = {
    success: Boolean(output.success),
    summary: output.summary || '',
  };
  if (output.error) payload.error = String(output.error);
  if (output.data !== undefined) payload.data = output.data;

  let serialized = '';
  try {
    serialized = JSON.stringify(payload);
  } catch {
    serialized = JSON.stringify({ success: Boolean(output.success), summary: output.summary || '' });
  }
  if (serialized.length > AGENT_TOOL_LOOP_LIMITS.maxToolResultChars) {
    return `${serialized.slice(0, AGENT_TOOL_LOOP_LIMITS.maxToolResultChars)}…[truncated]`;
  }
  return serialized;
}

/**
 * The compact step list carried on the assistant message.
 */
export function formatAgentLoopStepSummary(
  steps: AgentLoopStepRecord[],
  finishReason: AgentLoopFinishReason,
  maxSteps: number
): string {
  if (steps.length === 0) return '';

  const lines = steps.map((step, index) => {
    const label = step.status === 'completed' ? '' : step.status === 'declined' ? ' (declined)' : ' (failed)';
    return `${index + 1}. ${step.toolName}${label} — ${step.summary || step.argsSummary}`;
  });

  const tools = Array.from(new Set(steps.map((step) => step.toolName)));
  const header = finishReason === 'timeout'
    ? `Stopped after ${steps.length} of ${maxSteps} steps: the tool loop hit its time budget. What ran:`
    : finishReason === 'max-steps'
      ? `Stopped at the ${maxSteps}-step limit. What ran:`
      : finishReason === 'aborted'
        ? 'Stopped on request. What ran before that:'
        : 'Steps taken:';

  return `${header}\n${lines.join('\n')}\nTools used: ${tools.join(', ')}`;
}

function waitForApproval(
  actionId: string,
  signal?: AbortSignal
): Promise<'approved' | 'rejected' | 'expired' | 'aborted'> {
  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe: () => void = () => {};
    let expiryTimer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = () => settle('aborted');

    const settle = (status: 'approved' | 'rejected' | 'expired' | 'aborted') => {
      if (settled) return;
      settled = true;
      try { unsubscribe(); } catch {}
      if (expiryTimer) clearTimeout(expiryTimer);
      signal?.removeEventListener('abort', onAbort);
      resolve(status);
    };

    const existing = approvalManager.getAction(actionId);
    if (!existing) {
      settle('expired');
      return;
    }
    if (existing.status === 'approved') {
      settle('approved');
      return;
    }
    if (existing.status === 'rejected') {
      settle('rejected');
      return;
    }
    if (existing.status === 'expired' || existing.status === 'cancelled') {
      settle('expired');
      return;
    }

    unsubscribe = approvalManager.subscribe((action) => {
      if (action.id !== actionId) return;
      if (action.status === 'approved') settle('approved');
      else if (action.status === 'rejected') settle('rejected');
      else if (action.status === 'expired' || action.status === 'cancelled') settle('expired');
    });

    const remainingMs = Math.max(0, existing.expiresAt - Date.now());
    expiryTimer = setTimeout(() => settle('expired'), Math.min(remainingMs, AGENT_TOOL_LOOP_LIMITS.approvalTimeoutMs));

    if (signal?.aborted) {
      settle('aborted');
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The sandbox/browser backends run their own server-side approval challenge.
 * After the user approved the same action in chat, mint that token so the
 * approved call is not blocked a second time.
 */
async function mintServerApprovalToken(challengeId: string): Promise<string | undefined> {
  try {
    const authHeader = await getFirebaseAuthorizationHeader().catch(() => null);
    const res = await fetch('/api/permissions/approve', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authHeader ? { Authorization: authHeader } : {}),
      },
      body: JSON.stringify({ challengeId, confirmed: true, reason: 'Approved by user in chat tool loop' }),
    });
    const payload = await res.json().catch(() => ({}));
    if (res.ok && typeof payload?.approvalToken === 'string' && payload.approvalToken) {
      return payload.approvalToken;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function runAgentLoop(params: RunAgentLoopParams): Promise<AgentLoopResult> {
  const startedAt = Date.now();
  const maxSteps = Math.max(1, Math.min(params.maxSteps ?? AGENT_TOOL_LOOP_LIMITS.maxSteps, AGENT_TOOL_LOOP_LIMITS.maxSteps));
  const emit = (event: AgentLoopEvent) => {
    try {
      params.onEvent?.(event);
    } catch (err) {
      console.warn('[AgentLoop] Event listener failed:', err);
    }
  };

  const declarations = getWhitelistedToolDeclarations();
  const toolResults: AgentTurnToolResult[] = [];
  const stepRecords: AgentLoopStepRecord[] = [];
  const toolNames = new Set<string>();
  const usage: AgentLoopUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const messages = Array.isArray(params.messages) && params.messages.length > 0
    ? params.messages
    : [{ role: 'user' as const, content: params.prompt }];

  let modelText = '';
  let finishReason: AgentLoopFinishReason = 'stop';
  let lastError: string | undefined;

  const totalController = new AbortController();
  let totalTimedOut = false;
  const totalTimer = setTimeout(() => {
    totalTimedOut = true;
    totalController.abort();
  }, AGENT_TOOL_LOOP_LIMITS.totalTimeoutMs);
  const onOuterAbort = () => totalController.abort();
  if (params.signal?.aborted) {
    totalController.abort();
  } else {
    params.signal?.addEventListener('abort', onOuterAbort, { once: true });
  }
  // Stop / Pause / a new send cancel the loop through the same call that cancels streams.
  const unregisterStreamAbortHook = registerStreamAbortHook(() => totalController.abort());

  try {
    for (let stepIndex = 0; stepIndex < maxSteps; stepIndex++) {
      if (totalController.signal.aborted) {
        finishReason = totalTimedOut ? 'timeout' : 'aborted';
        break;
      }

      emit({ type: 'step-start', stepIndex, maxSteps });

      const stepController = new AbortController();
      let stepTimedOut = false;
      const stepTimer = setTimeout(() => {
        stepTimedOut = true;
        stepController.abort();
      }, AGENT_TOOL_LOOP_LIMITS.stepTimeoutMs);
      const onTotalAbort = () => stepController.abort();
      totalController.signal.addEventListener('abort', onTotalAbort, { once: true });

      const calls: PendingToolCall[] = [];
      let stepText = '';
      let stepError: string | undefined;

      try {
        const outcome = await postAgentToolTurn(
          {
            requestId: `agent_loop_${startedAt}_${stepIndex}`,
            taskId: params.taskId,
            messages,
            prompt: params.prompt,
            internalContext: params.internalContext,
            model: params.model,
            mode: params.mode,
            tools: declarations,
            // Snapshot: the request is serialized per step, and the loop keeps appending.
            toolResults: toolResults.map((entry) => ({ ...entry })),
          },
          {
            signal: stepController.signal,
            onFrame: (frame: any) => {
              const type = String(frame?.type || '');
              if (type === 'text-delta') {
                const delta = typeof frame.delta === 'string'
                  ? frame.delta
                  : typeof frame.textDelta === 'string'
                    ? frame.textDelta
                    : '';
                if (delta) {
                  stepText += delta;
                  modelText += delta;
                  emit({ type: 'text-delta', stepIndex, delta, text: modelText });
                }
                return;
              }
              if (type === 'tool-call') {
                const name = typeof frame.name === 'string' ? frame.name.trim() : '';
                if (!name) return;
                calls.push({
                  callId: typeof frame.callId === 'string' && frame.callId.trim()
                    ? frame.callId.trim()
                    : `call_${stepIndex}_${calls.length + 1}`,
                  name,
                  args: frame.args && typeof frame.args === 'object' ? (frame.args as Record<string, unknown>) : {},
                });
                return;
              }
              if (type === 'finish') {
                const frameUsage = frame?.usage;
                if (frameUsage && typeof frameUsage === 'object') {
                  usage.promptTokens += Number(frameUsage.promptTokens) || 0;
                  usage.completionTokens += Number(frameUsage.completionTokens) || 0;
                  usage.totalTokens += Number(frameUsage.totalTokens) || 0;
                  if (typeof frameUsage.model === 'string' && frameUsage.model) usage.model = frameUsage.model;
                }
                return;
              }
              if (type === 'error') {
                stepError = String(frame.error || frame.message || 'The AI endpoint reported an error.');
              }
            },
          }
        );
        if (!outcome.ok) {
          stepError = outcome.error || `AI endpoint returned HTTP ${outcome.status}`;
        }
      } catch (err: any) {
        if (!stepTimedOut && !totalController.signal.aborted) {
          stepError = err?.message || 'The AI endpoint could not be reached.';
        }
      } finally {
        clearTimeout(stepTimer);
        totalController.signal.removeEventListener('abort', onTotalAbort);
      }

      if (stepTimedOut) {
        finishReason = 'timeout';
        lastError = lastError || 'A step exceeded its time budget.';
        break;
      }
      if (totalController.signal.aborted) {
        finishReason = totalTimedOut ? 'timeout' : 'aborted';
        break;
      }

      if (calls.length === 0) {
        if (!stepText && stepError) {
          finishReason = 'error';
          lastError = stepError;
        } else {
          finishReason = 'stop';
        }
        break;
      }

      for (const call of calls) {
        if (totalController.signal.aborted) break;
        await runToolCall(call, stepIndex);
      }

      if (stepIndex === maxSteps - 1) {
        finishReason = 'max-steps';
      }
    }
  } finally {
    clearTimeout(totalTimer);
    params.signal?.removeEventListener('abort', onOuterAbort);
    unregisterStreamAbortHook();
  }

  const wallClockMs = Date.now() - startedAt;
  const summary = formatAgentLoopStepSummary(stepRecords, finishReason, maxSteps);
  const finalText = [modelText.trim(), summary].filter(Boolean).join('\n\n');

  emit({ type: 'finish', finishReason, steps: stepRecords.length, wallClockMs });

  return {
    text: modelText.trim(),
    finalText,
    steps: stepRecords,
    toolNames: Array.from(toolNames),
    finishReason,
    wallClockMs,
    usage,
    ...(lastError ? { error: lastError } : {}),
  };

  async function runToolCall(call: PendingToolCall, stepIndex: number): Promise<void> {
    toolNames.add(call.name);
    const tool = toolRegistry.getTool(call.name);
    const displayName = tool?.displayName || call.name;
    const argsSummary = summarizeArgs(call.args);

    emit({ type: 'tool-call', stepIndex, callId: call.callId, name: call.name, args: call.args });

    const activity = params.taskId
      ? agentActivityTracker.startActivity(params.taskId, {
          title: `Running ${displayName}`,
          description: argsSummary,
          toolName: call.name,
          category: 'tool',
        })
      : null;

    const callStartedAt = Date.now();
    let output: ToolExecutionOutput;

    if (!tool) {
      output = {
        success: false,
        error: 'UNKNOWN_TOOL',
        summary: `Tool '${call.name}' is not registered.`,
      };
    } else if (!isToolWhitelisted(call.name)) {
      output = {
        success: false,
        error: 'TOOL_NOT_ALLOWED',
        summary: `Tool '${call.name}' is not allowed in chat.`,
      };
    } else {
      const context: ToolExecutionContext = {
        userId: params.userId,
        conversationId: params.conversationId,
        taskId: params.taskId,
        signal: totalController.signal,
        ...(params.androidLaunchUserCommand ? { androidLaunchUserCommand: params.androidLaunchUserCommand } : {}),
      };

      output = await toolRegistry.executeTool(call.name, call.args, context);

      if (output.error === 'APPROVAL_REQUIRED') {
        const approvalAction = approvalManager.proposeAction({
          toolName: call.name,
          title: `Run ${displayName}`,
          description: `${tool.description} (${argsSummary})`,
          target: targetOf(tool, call.args),
          parameters: call.args,
          riskLevel: mapToolRiskToApprovalLevel(tool.riskLevel),
          consequences: approvalConsequences(tool),
          userId: params.userId,
        });

        emit({
          type: 'approval-required',
          stepIndex,
          callId: call.callId,
          name: call.name,
          actionId: approvalAction.id,
          riskLevel: approvalAction.riskLevel,
        });
        activity?.update({
          title: `Waiting for approval: ${displayName}`,
          description: argsSummary,
          status: 'RUNNING',
        });

        const resolution = await waitForApproval(approvalAction.id, totalController.signal);
        emit({
          type: 'approval-resolved',
          stepIndex,
          callId: call.callId,
          actionId: approvalAction.id,
          status: resolution,
        });

        if (resolution === 'approved') {
          output = await toolRegistry.executeTool(call.name, call.args, {
            ...context,
            isApprovalGranted: true,
          });

          const challengeId = output?.data?.challenge?.challengeId;
          if (output.error === 'APPROVAL_REQUIRED' && typeof challengeId === 'string' && challengeId) {
            const approvalToken = await mintServerApprovalToken(challengeId);
            if (approvalToken) {
              output = await toolRegistry.executeTool(call.name, call.args, {
                ...context,
                isApprovalGranted: true,
                approvalToken,
              });
            }
          }
        } else if (resolution === 'aborted') {
          output = {
            success: false,
            error: 'ABORTED',
            summary: `Stopped before running ${displayName}.`,
          };
        } else {
          output = {
            success: false,
            error: 'USER_DECLINED',
            summary: `The user declined to run ${displayName}. Do not retry it; ask what they would prefer instead.`,
          };
        }
      }
    }

    const durationMs = Date.now() - callStartedAt;
    const stepStatus: AgentLoopStepRecord['status'] =
      output.success
        ? 'completed'
        : output.error === 'USER_DECLINED'
          ? 'declined'
          : output.error === 'ABORTED'
            ? 'skipped'
            : 'failed';

    stepRecords.push({
      index: stepIndex,
      toolName: call.name,
      argsSummary,
      status: stepStatus,
      summary: output.summary || argsSummary,
      durationMs,
    });

    if (output.success) {
      activity?.complete(output.summary || 'Tool completed');
    } else if (stepStatus === 'skipped') {
      activity?.cancel(output.summary || 'Stopped');
    } else {
      activity?.fail(output.error || output.summary || 'Tool failed');
    }

    emit({
      type: 'tool-result',
      stepIndex,
      callId: call.callId,
      name: call.name,
      success: Boolean(output.success),
      summary: output.summary || '',
    });

    toolResults.push({
      name: call.name,
      callId: call.callId,
      args: call.args,
      result: serializeToolResult(output),
      isError: !output.success,
    });
  }
}
