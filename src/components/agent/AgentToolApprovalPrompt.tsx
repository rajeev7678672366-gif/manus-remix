import React, { useEffect, useState } from 'react';
import { ToolApprovalCard } from './ToolApprovalCard';
import { approvalManager, type ProposedAction } from '@/lib/approvalManager';
import { VoiceCommandResult } from '@/lib/voiceCommands';

/**
 * Bridges the approval manager into the chat: any action the agent loop
 * proposed (for example a privileged tool call) shows the existing
 * ToolApprovalCard above the composer until the user approves or rejects it.
 */
function toApprovalCommand(action: ProposedAction): VoiceCommandResult {
  const isUrl = typeof action.target === 'string' && /^https?:\/\//i.test(action.target);
  return {
    matched: true,
    action: 'workspace_task',
    targetName: action.title,
    feedbackSpeech: '',
    riskLevel: action.riskLevel === 'moderate' ? 'moderate' : 'sensitive',
    parameters: action.parameters,
    transcript: action.description,
    ...(isUrl ? { url: action.target } : {}),
  };
}

export function AgentToolApprovalPrompt() {
  const [pending, setPending] = useState<ProposedAction[]>([]);

  useEffect(() => {
    const sync = () => {
      try {
        setPending(approvalManager.getPendingActions());
      } catch {
        setPending([]);
      }
    };

    sync();
    const unsubscribe = approvalManager.subscribe(() => sync());
    // Cards expire after 5 minutes; refresh so a stale card disappears.
    const timer = setInterval(sync, 2000);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, []);

  if (pending.length === 0) return null;
  const action = pending[0];

  return (
    <div className="pointer-events-auto w-full max-w-3xl px-2" data-testid="agent-tool-approval-prompt">
      <ToolApprovalCard
        command={toApprovalCommand(action)}
        onApprove={() => {
          approvalManager.approve(action.id);
          setPending((prev) => prev.filter((item) => item.id !== action.id));
        }}
        onReject={() => {
          approvalManager.reject(action.id);
          setPending((prev) => prev.filter((item) => item.id !== action.id));
        }}
      />
    </div>
  );
}

export default AgentToolApprovalPrompt;
