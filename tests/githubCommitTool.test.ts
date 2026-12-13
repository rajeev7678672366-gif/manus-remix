import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toolRegistry } from '../src/lib/toolFramework';
import { permissionsGateway } from '../server/permissionsGateway';

const COMMIT_ARGS = {
  owner: 'rajeevranjan4348-arch',
  repo: 'manus-remix',
  filePath: 'README.md',
  content: '# Deku AI\n',
  message: 'docs: refresh readme',
};

const APPROVED_CTX = { userId: 'usr_test', approvalToken: 'appr_test_token' };

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

interface FetchCall {
  url: string;
  method: string;
  body: any;
}

/**
 * Installs a fetch stub that answers the connector credential endpoint and GitHub's
 * contents API, recording every call so tests can assert what actually happened.
 */
function installFetchStub(options: {
  credential: string | null;
  githubResponse: (call: FetchCall) => Response;
}): FetchCall[] {
  const calls: FetchCall[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(typeof input === 'string' ? input : input?.url || '');
    const method = String(init?.method || 'GET').toUpperCase();
    const rawBody = init?.body;
    const parsedBody = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
    const call: FetchCall = { url, method, body: parsedBody };
    calls.push(call);

    if (url.includes('/api/connectors/token/refresh')) {
      return options.credential
        ? jsonResponse(200, { success: true, connectorId: 'github', accessToken: options.credential, refreshed: false })
        : jsonResponse(400, { success: false, connectorId: 'github', accessToken: null, error: 'GitHub is not connected' });
    }

    if (url.includes('api.github.com')) {
      return options.githubResponse(call);
    }

    return jsonResponse(404, { error: 'NOT_FOUND' });
  }) as any;

  const restore = () => {
    globalThis.fetch = originalFetch;
  };
  (calls as any).restore = restore;
  return calls;
}

describe('GitHub commit tool: real capability, no fabricated results', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('does not register the removed commit_changes or git_push tools', () => {
    expect(toolRegistry.getTool('commit_changes')).toBeUndefined();
    expect(toolRegistry.getTool('git_push')).toBeUndefined();

    const registeredNames = toolRegistry.getAllTools().map((tool) => tool.name);
    expect(registeredNames).not.toContain('commit_changes');
    expect(registeredNames).not.toContain('git_push');

    const llmNames = toolRegistry.getToolDefinitionsForLLM().map((tool: any) => tool.name);
    expect(llmNames).not.toContain('commit_changes');
    expect(llmNames).not.toContain('git_push');
  });

  it('registers github_commit_file as a privileged coding tool with the documented parameters', () => {
    const tool = toolRegistry.getTool('github_commit_file');
    expect(tool).toBeDefined();
    expect(tool!.category).toBe('coding');
    expect(tool!.riskLevel).toBe('privileged');

    expect(Object.keys(tool!.parameters).sort()).toEqual(
      ['branch', 'content', 'filePath', 'message', 'owner', 'repo'].sort()
    );
    for (const required of ['owner', 'repo', 'filePath', 'content', 'message']) {
      expect(tool!.parameters[required].required).toBe(true);
    }
    expect(tool!.parameters.branch.required).toBeUndefined();
    expect(tool!.parameters.branch.default).toBe('main');
  });

  it('keeps the getToolDefinitionsForLLM output shape unchanged', () => {
    const definition = toolRegistry
      .getToolDefinitionsForLLM()
      .find((tool: any) => tool.name === 'github_commit_file');

    expect(definition).toBeDefined();
    expect(Object.keys(definition).sort()).toEqual(['description', 'name', 'parameters']);
    expect(definition.parameters.type).toBe('object');
    expect(typeof definition.parameters.properties).toBe('object');
    expect(definition.parameters.required.sort()).toEqual(
      ['content', 'filePath', 'message', 'owner', 'repo'].sort()
    );
  });

  it('refuses to run without an approval token and never reaches GitHub', async () => {
    const calls = installFetchStub({
      credential: 'ghp_valid_credential',
      githubResponse: () => jsonResponse(200, {}),
    });

    const res = await toolRegistry.executeTool('github_commit_file', COMMIT_ARGS, {
      userId: 'usr_test',
      isApprovalGranted: false,
    });

    expect(res.success).toBe(false);
    expect(res.error).toBe('APPROVAL_REQUIRED');
    expect(res.data?.commitSha).toBeUndefined();
    expect(calls.filter((call) => call.url.includes('api.github.com'))).toHaveLength(0);

    (calls as any).restore();
  });

  it('reports a missing GitHub credential instead of inventing a commit', async () => {
    const calls = installFetchStub({
      credential: null,
      githubResponse: () => jsonResponse(200, {}),
    });

    const res = await toolRegistry.executeTool('github_commit_file', COMMIT_ARGS, APPROVED_CTX);

    expect(res.success).toBe(false);
    expect(res.error).toBe('GITHUB_CREDENTIAL_UNAVAILABLE');
    expect(res.data?.commitSha).toBeUndefined();
    expect(calls.filter((call) => call.url.includes('api.github.com'))).toHaveLength(0);

    (calls as any).restore();
  });

  it('returns the real GitHub error for an invalid GitHub token, never a fabricated SHA', async () => {
    const calls = installFetchStub({
      credential: 'ghp_invalid_credential',
      githubResponse: () => jsonResponse(401, { message: 'Bad credentials', documentation_url: 'https://docs.github.com/rest' }),
    });

    const res = await toolRegistry.executeTool('github_commit_file', COMMIT_ARGS, APPROVED_CTX);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Bad credentials');
    expect(res.data?.commitSha).toBeNull();
    expect(res.data?.verified).toBe(false);
    expect(res.summary).toContain('Bad credentials');
    expect(res.summary).not.toMatch(/sha_[0-9a-z]+/i);
    expect(String(res.data?.commitSha ?? '')).not.toMatch(/^sha_/);

    const githubCalls = calls.filter((call) => call.url.includes('api.github.com'));
    expect(githubCalls.length).toBeGreaterThan(0);
    expect(githubCalls.every((call) => call.url.startsWith('https://api.github.com/repos/rajeevranjan4348-arch/manus-remix/contents/README.md'))).toBe(true);

    (calls as any).restore();
  });

  it('returns success only with the commit SHA GitHub actually reported', async () => {
    const realSha = '9c1f4b7d2e8a6f03b5c7d9e1a2b3c4d5e6f70819';
    const calls = installFetchStub({
      credential: 'ghp_valid_credential',
      githubResponse: (call) => {
        if (call.method === 'PUT') {
          return jsonResponse(201, {
            content: { path: 'README.md' },
            commit: { sha: realSha, html_url: `https://github.com/rajeevranjan4348-arch/manus-remix/commit/${realSha}` },
          });
        }
        // The file does not exist yet, so the contents API answers 404.
        return jsonResponse(404, { message: 'Not Found' });
      },
    });

    const res = await toolRegistry.executeTool('github_commit_file', COMMIT_ARGS, APPROVED_CTX);

    expect(res.success).toBe(true);
    expect(res.data?.commitSha).toBe(realSha);
    expect(res.data?.verified).toBe(true);
    expect(res.data?.branch).toBe('main');
    expect(res.data?.commitUrl).toBe(`https://github.com/rajeevranjan4348-arch/manus-remix/commit/${realSha}`);
    expect(res.citations?.[0]?.url).toBe(res.data?.commitUrl);

    const putCall = calls.find((call) => call.method === 'PUT');
    expect(putCall).toBeDefined();
    expect(putCall!.body.branch).toBe('main');
    expect(putCall!.body.message).toBe(COMMIT_ARGS.message);
    expect(putCall!.body.content).toBe(Buffer.from(COMMIT_ARGS.content, 'utf8').toString('base64'));

    (calls as any).restore();
  });

  it('keeps the sandbox, filesystem and run_command tools working', async () => {
    for (const name of [
      'sandbox_create',
      'terminal_execute',
      'filesystem_read',
      'filesystem_write',
      'preview_start',
      'run_command',
    ]) {
      expect(toolRegistry.getTool(name)).toBeDefined();
    }

    // run_command still needs an approved sandbox instead of claiming it ran something.
    const res = await toolRegistry.executeTool('run_command', { command: 'ls -la' }, APPROVED_CTX);
    expect(res.success).toBe(false);
    expect(res.error).toBe('SANDBOX_REQUIRED');
  });

  it('registers the matching privileged policy and drops the removed ones', () => {
    const policy = permissionsGateway.getPolicy('github_commit_file');
    expect(policy).toBeDefined();
    expect(policy.riskLevel).toBe('privileged');
    expect(policy.requiresConfirmation).toBe(true);
    expect(policy.consequences.join(' ')).toMatch(/real commit/i);

    const evaluation = permissionsGateway.evaluateAction({
      toolName: 'github_commit_file',
      args: COMMIT_ARGS,
      userId: 'usr_test',
    });
    expect(evaluation.allowed).toBe(false);
    expect(evaluation.requiresApproval).toBe(true);
    expect(evaluation.challenge?.toolName).toBe('github_commit_file');

    // Removed tools now fall through to the gateway's safe-by-default "unregistered tool" policy
    // instead of carrying a policy entry that describes a capability the app does not have.
    for (const removed of ['commit_changes', 'git_push']) {
      const fallback = permissionsGateway.getPolicy(removed);
      expect(fallback.description).toContain('Unregistered tool');
      expect(permissionsGateway.getAllPolicies().map((policy) => policy.toolName)).not.toContain(removed);
    }
  });
});
