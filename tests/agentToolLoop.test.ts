import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Module mocks: the loop is exercised against fake tools, a fake approval
// manager and a fake transport, so these tests assert the loop's own contract.
// ---------------------------------------------------------------------------

vi.mock('../src/lib/blink', () => ({
  postAgentToolTurn: vi.fn(),
  registerStreamAbortHook: () => () => {},
}));

vi.mock('../src/lib/firebaseAuthorization', () => ({
  getFirebaseAuthorizationHeader: async () => null,
}));

vi.mock('../src/lib/agentActivityTracker', () => ({
  agentActivityTracker: {
    startActivity: () => ({
      eventId: 'evt',
      update: () => ({}),
      complete: () => ({}),
      fail: () => ({}),
      cancel: () => ({}),
    }),
  },
}));

vi.mock('../src/lib/toolFramework', () => {
  const tools: Record<string, any> = {
    sandbox_create: {
      name: 'sandbox_create',
      displayName: 'Create Isolated Sandbox',
      description: 'Provision an isolated sandbox.',
      category: 'coding',
      riskLevel: 'moderate',
      parameters: { projectId: { type: 'string', description: 'Project', required: true } },
    },
    terminal_execute: {
      name: 'terminal_execute',
      displayName: 'Execute Sandbox Terminal Command',
      description: 'Execute a command inside an isolated sandbox.',
      category: 'coding',
      riskLevel: 'privileged',
      parameters: {
        sandboxId: { type: 'string', description: 'Sandbox', required: true },
        command: { type: 'string', description: 'Command', required: true },
      },
    },
    filesystem_write: {
      name: 'filesystem_write',
      displayName: 'Write Sandbox File',
      description: 'Write a file.',
      category: 'filesystem',
      riskLevel: 'moderate',
      parameters: {
        sandboxId: { type: 'string', description: 'Sandbox', required: true },
        path: { type: 'string', description: 'Path', required: true },
        content: { type: 'string', description: 'Content', required: true },
      },
    },
    run_command: {
      name: 'run_command',
      displayName: 'Run Command',
      description: 'Local shell command.',
      category: 'system',
      riskLevel: 'privileged',
      parameters: { command: { type: 'string', description: 'Command', required: true } },
    },
    launch_android_app: {
      name: 'launch_android_app',
      displayName: 'Launch Android app',
      description: 'Open an installed Android app after an explicit user launch command.',
      category: 'android',
      riskLevel: 'moderate',
      parameters: { app_name: { type: 'string', description: 'App name', required: true } },
    },
  };
  const executeTool = vi.fn();
  return {
    toolRegistry: {
      getTool: (name: string) => tools[name],
      getAllTools: () => Object.values(tools),
      getToolDefinitionsForLLM: () =>
        Object.values(tools).map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: {
            type: 'object',
            properties: tool.parameters,
            required: Object.entries(tool.parameters)
              .filter(([, schema]: any) => schema.required)
              .map(([key]) => key),
          },
        })),
      executeTool,
    },
    __tools: tools,
  };
});

vi.mock('../src/lib/approvalManager', () => {
  const actions = new Map<string, any>();
  const listeners = new Set<(action: any) => void>();
  let counter = 0;
  const notify = (action: any) => {
    for (const listener of Array.from(listeners)) listener(action);
  };
  const approvalManager = {
    proposeAction: vi.fn((params: any) => {
      counter += 1;
      const action = {
        id: `act_${counter}`,
        status: 'pending',
        createdAt: Date.now(),
        expiresAt: Date.now() + 300_000,
        ...params,
      };
      actions.set(action.id, action);
      return action;
    }),
    approve: vi.fn((id: string) => {
      const action = actions.get(id);
      if (!action) return false;
      action.status = 'approved';
      notify(action);
      return true;
    }),
    reject: vi.fn((id: string) => {
      const action = actions.get(id);
      if (!action) return false;
      action.status = 'rejected';
      notify(action);
      return true;
    }),
    getAction: (id: string) => actions.get(id),
    getPendingActions: () => Array.from(actions.values()).filter((action) => action.status === 'pending'),
    subscribe: (listener: (action: any) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    __reset: () => {
      actions.clear();
      listeners.clear();
      counter = 0;
    },
  };
  return { approvalManager };
});

import { postAgentToolTurn } from '../src/lib/blink';
import { toolRegistry } from '../src/lib/toolFramework';
import { approvalManager } from '../src/lib/approvalManager';
import {
  AGENT_TOOL_LOOP_LIMITS,
  AGENT_TOOL_LOOP_WHITELIST,
  formatAgentLoopStepSummary,
  getWhitelistedToolDeclarations,
  mapToolRiskToApprovalLevel,
  runAgentLoop,
} from '../src/lib/agentLoop';
import { DEFAULT_SETTINGS, isAgentToolLoopEnabled } from '../src/lib/settingsStore';
import { buildClientFunctionDeclarations, buildClientToolResultContents } from '../netlify/functions/agent';

const postTurn = postAgentToolTurn as unknown as ReturnType<typeof vi.fn>;
const executeTool = (toolRegistry as any).executeTool as ReturnType<typeof vi.fn>;
const approval = approvalManager as any;

function toolCallFrame(name: string, args: Record<string, unknown>, callId = `call_${name}`) {
  return { type: 'tool-call', callId, name, args, requestId: 'req' };
}

function finishFrame(finishReason = 'tool_call') {
  return { type: 'finish', finishReason, requestId: 'req' };
}

function textTurn(text: string) {
  return (request: any, options: any) => {
    options.onFrame({ type: 'text-delta', delta: text, requestId: request.requestId });
    options.onFrame({ type: 'finish', finishReason: 'stop', requestId: request.requestId });
    return Promise.resolve({ ok: true, status: 200 });
  };
}

function toolTurn(calls: Array<{ name: string; args: Record<string, unknown>; callId?: string }>) {
  return (request: any, options: any) => {
    for (const call of calls) {
      options.onFrame(toolCallFrame(call.name, call.args, call.callId));
    }
    options.onFrame(finishFrame());
    return Promise.resolve({ ok: true, status: 200 });
  };
}

beforeEach(() => {
  postTurn.mockReset();
  executeTool.mockReset();
  approval.__reset();
  (approval.proposeAction as any).mockClear();
  (approval.approve as any).mockClear();
  (approval.reject as any).mockClear();
});

afterEach(() => {
  AGENT_TOOL_LOOP_LIMITS.stepTimeoutMs = 45_000;
  AGENT_TOOL_LOOP_LIMITS.totalTimeoutMs = 120_000;
  vi.restoreAllMocks();
});

describe('Agent tool loop: whitelist and risk mapping', () => {
  it('exposes only the first-slice whitelist to the model', () => {
    const names = getWhitelistedToolDeclarations().map((declaration) => declaration.name);
    expect(names).toContain('sandbox_create');
    expect(names).toContain('terminal_execute');
    expect(names).toContain('filesystem_write');
    expect(names).not.toContain('run_command');
    expect(names.every((name) => AGENT_TOOL_LOOP_WHITELIST.includes(name))).toBe(true);
  });

  it('never exposes commit or push tools', () => {
    const names = getWhitelistedToolDeclarations().map((declaration) => declaration.name);
    expect(names).not.toContain('commit_changes');
    expect(names).not.toContain('git_push');
    expect(names).not.toContain('filesystem_delete');
    expect(names).not.toContain('browser_click');
  });

  it('maps tool risk onto the approval levels the manager understands', () => {
    expect(mapToolRiskToApprovalLevel('privileged')).toBe('sensitive');
    expect(mapToolRiskToApprovalLevel('destructive')).toBe('destructive');
    expect(mapToolRiskToApprovalLevel('moderate')).toBe('moderate');
    expect(mapToolRiskToApprovalLevel('read-only')).toBe('moderate');
  });

  it('is off by default in settings', () => {
    expect(DEFAULT_SETTINGS.enableAgentToolLoop).toBe(false);
    expect(isAgentToolLoopEnabled()).toBe(false);
  });
});

describe('Agent tool loop: stepping', () => {
  it('runs each predicted tool, feeds the result back, and returns real output', async () => {
    const stdout = 'argv: [hello.py, alpha, beta]';
    executeTool.mockResolvedValue({
      success: true,
      summary: `Command exited with code 0.`,
      data: { execution: { exitCode: 0, stdout } },
    });

    postTurn
      .mockImplementationOnce(toolTurn([
        { name: 'sandbox_create', args: { projectId: 'demo' }, callId: 'call_1' },
      ]))
      .mockImplementationOnce(toolTurn([
        { name: 'filesystem_write', args: { sandboxId: 'sbx_1', path: 'hello.py', content: 'print(1)' }, callId: 'call_2' },
      ]))
      .mockImplementationOnce(toolTurn([
        { name: 'terminal_execute', args: { sandboxId: 'sbx_1', command: 'python hello.py alpha beta' }, callId: 'call_3' },
      ]))
      .mockImplementationOnce(textTurn(`It printed: ${stdout}`));

    const events: string[] = [];
    const result = await runAgentLoop({
      prompt: 'create a sandbox, write a file hello.py, run it, and show me the output',
      userId: 'usr_test',
      taskId: 'task_1',
      onEvent: (event) => events.push(event.type),
    });

    expect(postTurn).toHaveBeenCalledTimes(4);
    expect(executeTool).toHaveBeenCalledTimes(3);
    expect(result.finishReason).toBe('stop');
    expect(result.text).toBe(`It printed: ${stdout}`);
    expect(result.steps).toHaveLength(3);
    expect(result.toolNames).toEqual(['sandbox_create', 'filesystem_write', 'terminal_execute']);

    // The second model call must carry the first tool's result.
    const secondBody = postTurn.mock.calls[1][0];
    expect(secondBody.toolResults).toHaveLength(1);
    expect(secondBody.toolResults[0].name).toBe('sandbox_create');
    expect(secondBody.toolResults[0].callId).toBe('call_1');

    // The final call carries every result, including the real stdout.
    const finalBody = postTurn.mock.calls[3][0];
    expect(finalBody.toolResults).toHaveLength(3);
    expect(finalBody.toolResults[2].result).toContain(stdout);

    // The assistant message carries a compact step list and the tools used.
    expect(result.finalText).toContain('Steps taken:');
    expect(result.finalText).toContain('terminal_execute');
    expect(result.finalText).toContain('Tools used: sandbox_create, filesystem_write, terminal_execute');
    expect(events).toContain('tool-call');
    expect(events).toContain('tool-result');
  });

  it('stops at the step budget instead of looping forever', async () => {
    executeTool.mockResolvedValue({ success: true, summary: 'ok', data: {} });
    postTurn.mockImplementation(toolTurn([
      { name: 'sandbox_create', args: { projectId: 'demo' } },
    ]));

    const result = await runAgentLoop({
      prompt: 'keep going',
      userId: 'usr_test',
      maxSteps: 3,
    });

    expect(postTurn).toHaveBeenCalledTimes(3);
    expect(result.finishReason).toBe('max-steps');
    expect(result.finalText).toContain('Stopped at the 3-step limit.');
  });

  it('never exceeds the hard 6-step ceiling', async () => {
    executeTool.mockResolvedValue({ success: true, summary: 'ok', data: {} });
    postTurn.mockImplementation(toolTurn([{ name: 'sandbox_create', args: { projectId: 'demo' } }]));

    const result = await runAgentLoop({ prompt: 'go', userId: 'usr_test', maxSteps: 50 });

    expect(postTurn).toHaveBeenCalledTimes(6);
    expect(result.steps).toHaveLength(6);
  });

  it('refuses a tool that is not on the whitelist and tells the model', async () => {
    executeTool.mockResolvedValue({ success: true, summary: 'should not run', data: {} });
    postTurn
      .mockImplementationOnce(toolTurn([{ name: 'run_command', args: { command: 'rm -rf /' }, callId: 'call_x' }]))
      .mockImplementationOnce(textTurn('I cannot run that here.'));

    const result = await runAgentLoop({ prompt: 'run a shell command', userId: 'usr_test' });

    expect(executeTool).not.toHaveBeenCalled();
    const nextBody = postTurn.mock.calls[1][0];
    expect(nextBody.toolResults[0].name).toBe('run_command');
    expect(nextBody.toolResults[0].result).toContain('TOOL_NOT_ALLOWED');
    expect(result.steps[0].status).toBe('failed');
  });

  it('reports a step timeout instead of continuing silently', async () => {
    AGENT_TOOL_LOOP_LIMITS.stepTimeoutMs = 30;
    postTurn.mockImplementation((_request: any, options: any) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      })
    );

    const result = await runAgentLoop({ prompt: 'hang', userId: 'usr_test' });

    expect(result.finishReason).toBe('timeout');
    expect(result.error).toBeTruthy();
  });

  it('stops when the caller aborts', async () => {
    const controller = new AbortController();
    postTurn.mockImplementation((_request: any, options: any) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        controller.abort();
      })
    );

    const result = await runAgentLoop({ prompt: 'stop', userId: 'usr_test', signal: controller.signal });

    expect(result.finishReason).toBe('aborted');
    expect(postTurn).toHaveBeenCalledTimes(1);
  });
});

describe('Agent tool loop: approval', () => {
  it('does not run a privileged tool before approval, then runs it after', async () => {
    let executedBeforeApproval = false;

    executeTool
      .mockResolvedValueOnce({
        success: false,
        error: 'APPROVAL_REQUIRED',
        summary: 'requires explicit user confirmation',
      })
      .mockImplementationOnce(async () => {
        executedBeforeApproval = approval.approve.mock.calls.length > 0;
        return { success: true, summary: 'Command exited with code 0.', data: { execution: { exitCode: 0 } } };
      });

    postTurn
      .mockImplementationOnce(toolTurn([
        { name: 'terminal_execute', args: { sandboxId: 'sbx_1', command: 'python hello.py' }, callId: 'call_1' },
      ]))
      .mockImplementationOnce(textTurn('Done: exit code 0.'));

    const result = await runAgentLoop({
      prompt: 'run it',
      userId: 'usr_test',
      onEvent: (event) => {
        if (event.type === 'approval-required') {
          // The card is up and nothing has run yet.
          expect(executeTool).toHaveBeenCalledTimes(1);
          expect(approval.proposeAction).toHaveBeenCalledTimes(1);
          expect(approval.proposeAction.mock.calls[0][0].riskLevel).toBe('sensitive');
          approval.approve(event.actionId);
        }
      },
    });

    expect(executedBeforeApproval).toBe(true);
    expect(executeTool).toHaveBeenCalledTimes(2);
    expect(executeTool.mock.calls[1][2].isApprovalGranted).toBe(true);
    expect(result.steps[0].status).toBe('completed');
    expect(result.text).toBe('Done: exit code 0.');
  });

  it('feeds a declined result back so the model adapts instead of retrying', async () => {
    executeTool.mockResolvedValueOnce({
      success: false,
      error: 'APPROVAL_REQUIRED',
      summary: 'requires explicit user confirmation',
    });

    postTurn
      .mockImplementationOnce(toolTurn([
        { name: 'terminal_execute', args: { sandboxId: 'sbx_1', command: 'rm -rf build' }, callId: 'call_1' },
      ]))
      .mockImplementationOnce(textTurn('Understood, I will not delete anything.'));

    const result = await runAgentLoop({
      prompt: 'clean the build folder',
      userId: 'usr_test',
      onEvent: (event) => {
        if (event.type === 'approval-required') approval.reject(event.actionId);
      },
    });

    expect(executeTool).toHaveBeenCalledTimes(1);
    const nextBody = postTurn.mock.calls[1][0];
    expect(nextBody.toolResults[0].result).toContain('USER_DECLINED');
    expect(nextBody.toolResults[0].isError).toBe(true);
    expect(result.steps[0].status).toBe('declined');
    expect(result.finalText).toContain('(declined)');
  });
});

describe('Agent tool loop: server-side tool bridge', () => {
  it('maps client declarations onto Gemini functionDeclarations and drops unsupported keys', () => {
    const declarations = buildClientFunctionDeclarations([
      {
        name: 'filesystem_write',
        description: 'Write a file',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Path', default: '.' },
            content: { type: 'string', description: 'Content' },
            mode: { type: 'string', enum: ['append', 'overwrite'] },
          },
          required: ['path', 'content', 'missing'],
        },
      },
      { name: 'bad name!', description: 'nope', parameters: {} },
      { name: 'filesystem_write', description: 'duplicate', parameters: {} },
    ]);

    expect(declarations).toHaveLength(1);
    const declaration = declarations[0] as any;
    expect(declaration.name).toBe('filesystem_write');
    expect(declaration.parameters.type).toBe('object');
    expect(declaration.parameters.properties.path.default).toBeUndefined();
    expect(declaration.parameters.properties.mode.enum).toEqual(['append', 'overwrite']);
    expect(declaration.parameters.required).toEqual(['path', 'content']);
  });

  it('caps how many declarations a request can carry', () => {
    const many = Array.from({ length: 40 }, (_, index) => ({
      name: `tool_${index}`,
      description: 'x',
      parameters: { type: 'object', properties: {} },
    }));
    expect(buildClientFunctionDeclarations(many)).toHaveLength(24);
    expect(buildClientFunctionDeclarations('not-an-array')).toHaveLength(0);
  });

  it('replays tool results as paired functionCall + functionResponse parts', () => {
    const contents = buildClientToolResultContents([
      { name: 'terminal_execute', callId: 'call_1', args: { command: 'ls' }, result: '{"stdout":"a.py"}' },
      { name: 'filesystem_read', callId: 'call_2', args: { path: 'a.py' }, result: 'print(1)', isError: true },
    ]);

    expect(contents).toHaveLength(4);
    expect(contents[0].role).toBe('model');
    expect((contents[0].parts as any[])[0].functionCall.name).toBe('terminal_execute');
    expect((contents[0].parts as any[])[0].functionCall.id).toBe('call_1');
    expect(contents[1].role).toBe('user');
    expect((contents[1].parts as any[])[0].functionResponse.name).toBe('terminal_execute');
    expect((contents[1].parts as any[])[0].functionResponse.id).toBe('call_1');
    expect((contents[1].parts as any[])[0].functionResponse.response.result).toContain('a.py');
    expect((contents[3].parts as any[])[0].functionResponse.response.isError).toBe(true);
  });

  it('truncates oversized tool results before they reach the model', () => {
    const huge = 'x'.repeat(50_000);
    const contents = buildClientToolResultContents([{ name: 'terminal_execute', callId: 'c', result: huge }]);
    const result = (contents[1].parts as any[])[0].functionResponse.response.result as string;
    expect(result.length).toBe(12_000);
  });
});

describe('Agent tool loop: step summary', () => {
  it('is empty when nothing ran', () => {
    expect(formatAgentLoopStepSummary([], 'stop', 6)).toBe('');
  });

  it('names the tools used and the reason it stopped', () => {
    const summary = formatAgentLoopStepSummary(
      [
        { index: 0, toolName: 'sandbox_create', argsSummary: 'projectId=demo', status: 'completed', summary: 'Created sandbox', durationMs: 10 },
        { index: 1, toolName: 'terminal_execute', argsSummary: 'command=ls', status: 'failed', summary: 'Command failed', durationMs: 12 },
      ],
      'stop',
      6
    );
    expect(summary).toContain('1. sandbox_create — Created sandbox');
    expect(summary).toContain('2. terminal_execute (failed) — Command failed');
    expect(summary).toContain('Tools used: sandbox_create, terminal_execute');
  });
});


describe('Agent tool loop: Android app launch tool', () => {
  it('is whitelisted and exposed with its app_name schema', () => {
    expect(AGENT_TOOL_LOOP_WHITELIST).toContain('launch_android_app');
    const declaration = getWhitelistedToolDeclarations().find((d) => d.name === 'launch_android_app') as any;
    expect(declaration).toBeDefined();
    expect(declaration.parameters.properties.app_name).toBeDefined();
    expect(declaration.parameters.required).toContain('app_name');
  });

  it('passes the exact user command through to the tool context', async () => {
    executeTool.mockResolvedValue({
      success: true,
      summary: 'Opened YouTube.',
      data: {
        success: true,
        status: 'launched',
        app_name: 'YouTube',
        package_name: 'com.google.android.youtube',
        error: null,
      },
    });
    postTurn
      .mockImplementationOnce(toolTurn([
        { name: 'launch_android_app', args: { app_name: 'YouTube' }, callId: 'call_launch' },
      ]))
      .mockImplementationOnce(textTurn('YouTube is now open.'));

    const result = await runAgentLoop({
      prompt: 'Open YouTube',
      userId: 'usr_test',
      conversationId: 'conv_1',
      taskId: 'task_1',
      androidLaunchUserCommand: 'Open YouTube',
    });

    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(executeTool.mock.calls[0][0]).toBe('launch_android_app');
    expect(executeTool.mock.calls[0][1]).toEqual({ app_name: 'YouTube' });
    expect(executeTool.mock.calls[0][2].androidLaunchUserCommand).toBe('Open YouTube');

    // The real launch result is fed back to the model on the next step.
    const nextBody = postTurn.mock.calls[1][0];
    expect(nextBody.toolResults).toHaveLength(1);
    expect(nextBody.toolResults[0].name).toBe('launch_android_app');
    expect(nextBody.toolResults[0].result).toContain('com.google.android.youtube');
    expect(result.text).toBe('YouTube is now open.');
    expect(result.toolNames).toEqual(['launch_android_app']);
  });

  it('omits the user command when the caller did not provide one', async () => {
    executeTool.mockResolvedValue({ success: false, error: 'UNTRUSTED_SOURCE', summary: 'An explicit user app launch command is required.' });
    postTurn
      .mockImplementationOnce(toolTurn([
        { name: 'launch_android_app', args: { app_name: 'Settings' }, callId: 'call_x' },
      ]))
      .mockImplementationOnce(textTurn('I need you to ask me directly.'));

    const result = await runAgentLoop({ prompt: 'do the thing', userId: 'usr_test' });

    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(executeTool.mock.calls[0][2].androidLaunchUserCommand).toBeUndefined();
    const nextBody = postTurn.mock.calls[1][0];
    expect(nextBody.toolResults[0].result).toContain('UNTRUSTED_SOURCE');
    expect(result.steps[0].status).toBe('failed');
  });

  it('reports a failed launch result to the model instead of claiming success', async () => {
    executeTool.mockResolvedValue({
      success: false,
      error: 'NOT_INSTALLED',
      summary: "Snapchat isn't installed on this device. It was not opened.",
      data: { success: false, status: 'not_installed', app_name: null, package_name: null, error: 'NOT_INSTALLED' },
    });
    postTurn
      .mockImplementationOnce(toolTurn([
        { name: 'launch_android_app', args: { app_name: 'Snapchat' }, callId: 'call_snap' },
      ]))
      .mockImplementationOnce(textTurn("Snapchat isn't installed."));

    const result = await runAgentLoop({
      prompt: 'Open Snapchat',
      userId: 'usr_test',
      androidLaunchUserCommand: 'Open Snapchat',
    });

    const failedResult = postTurn.mock.calls[1][0].toolResults[0];
    expect(failedResult.isError).toBe(true);
    expect(failedResult.result).toContain('not_installed');
    expect(result.steps[0].status).toBe('failed');
  });
});
