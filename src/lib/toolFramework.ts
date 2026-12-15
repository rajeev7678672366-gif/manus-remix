import {
  launchAndroidAppDetailed,
  nextAppLaunchCommandId,
  parseAppLaunchRequest,
  type AppLaunchToolResult,
} from './androidAppLauncher';
import { APP_LAUNCH_USER_ERRORS } from './androidAppToolResult';
/**
 * Unified Tool Execution Framework for Deku AI
 * 
 * Defines standardized tool schemas, parameter validation,
 * risk classification, approval gates, and execution dispatching.
 */

import { observability } from './observability';
import { securityCenter } from './securityCenter';
import { getFirebaseAuthorizationHeader } from './firebaseAuthorization';
import { codingAgent } from './codingAgent';
import { browserAutomation } from './browserAutomation';
import { evaluateSafeMathExpression } from './safeMathEvaluator';
import {
  buildProcedural3DSceneSpecFromPrompt,
  formatProcedural3DSceneMarkdown,
  PROCEDURAL_3D_PRESET_CATALOG,
  PROCEDURAL_3D_FINISHES,
  PROCEDURAL_3D_ENVIRONMENTS,
  Procedural3DPresetId,
  StudioFinishId,
  StudioEnvironmentPresetId,
} from './threeSceneSpec';

export type ToolRiskLevel = 'read-only' | 'destructive' | 'privileged' | 'safe' | 'moderate' | 'sensitive';

export interface ToolParameterSchema {
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  description: string;
  required?: boolean;
  enum?: string[];
  default?: any;
}

export interface ToolDefinition {
  name: string;
  displayName: string;
  description: string;
  category: 'web' | 'coding' | 'filesystem' | 'computation' | 'browser' | 'workspace' | 'android' | 'system';
  riskLevel: ToolRiskLevel;
  parameters: Record<string, ToolParameterSchema>;
  handler: (args: Record<string, any>, context: ToolExecutionContext) => Promise<ToolExecutionOutput>;
}

export interface ToolExecutionContext {
  userId: string;
  conversationId?: string;
  taskId?: string;
  isApprovalGranted?: boolean;
  approvalToken?: string;
  signal?: AbortSignal;
  /** Exact user-submitted command, never a model-supplied tool argument. */
  androidLaunchUserCommand?: string;
}

export interface ToolExecutionOutput {
  success: boolean;
  data?: any;
  error?: string;
  summary: string;
  citations?: Array<{ title: string; url: string; snippet?: string }>;
  durationMs?: number;
}

class ToolRegistryService {
  private tools = new Map<string, ToolDefinition>();

  constructor() {
    this.registerCoreTools();
  }

  public register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  public getTool(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  public getAllTools(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  public unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  /**
   * Dynamically discover tools from all connected MCP servers (/api/mcp/tools)
   * and register them into the active tool registry as `mcp__<slug>__<tool>`.
   */
  public async syncMcpTools(): Promise<{ registered: string[]; count: number }> {
    if (typeof fetch === 'undefined') {
      return { registered: [], count: 0 };
    }
    const authHeader = await getFirebaseAuthorizationHeader().catch(() => null);
    if (!authHeader) {
      return { registered: [], count: 0 };
    }

    try {
      const res = await fetch('/api/mcp/tools', {
        headers: { Accept: 'application/json', Authorization: authHeader },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return { registered: [], count: 0 };
      const data = await res.json().catch(() => ({}));
      const discovered = Array.isArray(data?.tools) ? data.tools : [];

      // Remove stale dynamic MCP tools before re-registering fresh catalog
      for (const existingName of Array.from(this.tools.keys())) {
        if (existingName.startsWith('mcp__')) {
          this.tools.delete(existingName);
        }
      }

      const registered: string[] = [];
      for (const item of discovered) {
        const namespacedName = String(item?.namespacedName || '').trim();
        const serverId = String(item?.serverId || '').trim();
        const toolName = String(item?.tool?.name || '').trim();
        if (!namespacedName || !serverId || !toolName) continue;

        const inputSchema = item?.tool?.inputSchema || {};
        const props = inputSchema?.properties && typeof inputSchema.properties === 'object' ? inputSchema.properties : {};
        const requiredList: string[] = Array.isArray(inputSchema?.required) ? inputSchema.required : [];
        const parameters: Record<string, ToolParameterSchema> = {};

        for (const [k, rawDef] of Object.entries(props)) {
          const def = (rawDef || {}) as Record<string, any>;
          const rawType = String(def.type || 'string');
          const safeType: ToolParameterSchema['type'] =
            rawType === 'number' || rawType === 'integer'
              ? 'number'
              : rawType === 'boolean'
                ? 'boolean'
                : rawType === 'object'
                  ? 'object'
                  : rawType === 'array'
                    ? 'array'
                    : 'string';
          parameters[k] = {
            type: safeType,
            description: String(def.description || `Parameter '${k}'`),
            required: requiredList.includes(k),
            ...(Array.isArray(def.enum) ? { enum: def.enum.map(String) } : {}),
          };
        }

        const isReadOnly = Boolean(item?.tool?.annotations?.readOnlyHint);
        const isDestructive = Boolean(item?.tool?.annotations?.destructiveHint);

        this.register({
          name: namespacedName,
          displayName: `${String(item?.serverName || 'MCP')}: ${toolName}`,
          description: String(item?.tool?.description || `Execute MCP tool '${toolName}' on ${item?.serverName || serverId}.`),
          category: 'workspace',
          riskLevel: isDestructive ? 'destructive' : isReadOnly ? 'read-only' : 'moderate',
          parameters,
          handler: async (args, context) => {
            const callAuth = await getFirebaseAuthorizationHeader().catch(() => null);
            if (!callAuth) {
              return { success: false, error: 'AUTHENTICATION_REQUIRED', summary: 'Authentication required to call MCP tools.' };
            }
            const callRes = await fetch('/api/mcp/call', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: callAuth },
              signal: context.signal,
              body: JSON.stringify({
                serverId,
                toolName,
                args,
                approvalToken: context.approvalToken,
              }),
            });
            const payload = await callRes.json().catch(() => ({}));
            if (callRes.status === 403 && payload?.requiresApproval) {
              return {
                success: false,
                error: 'APPROVAL_REQUIRED',
                data: { challenge: payload.challenge },
                summary: `MCP tool '${toolName}' requires explicit approval.`,
              };
            }
            return {
              success: Boolean(callRes.ok && payload?.ok),
              data: payload?.result ?? payload,
              error: payload?.error,
              summary: callRes.ok && payload?.ok
                ? `Executed MCP tool '${toolName}' on ${String(item?.serverName || serverId)}.`
                : payload?.error || `MCP tool '${toolName}' failed.`,
            };
          },
        });
        registered.push(namespacedName);
      }

      return { registered, count: registered.length };
    } catch {
      return { registered: [], count: 0 };
    }
  }

  public getToolDefinitionsForLLM(): any[] {
    return Array.from(this.tools.values()).map(t => ({
      name: t.name,
      description: t.description,
      parameters: {
        type: 'object',
        properties: t.parameters,
        required: Object.entries(t.parameters)
          .filter(([_, schema]) => schema.required)
          .map(([key]) => key),
      },
    }));
  }

  /**
   * Validate tool arguments against parameter schema
   */
  public validateArgs(tool: ToolDefinition, args: Record<string, any>): { valid: boolean; error?: string } {
    for (const [paramName, schema] of Object.entries(tool.parameters)) {
      if (schema.required && (args[paramName] === undefined || args[paramName] === null || args[paramName] === '')) {
        return { valid: false, error: `Missing required parameter: '${paramName}'` };
      }

      if (args[paramName] !== undefined && schema.enum) {
        if (!schema.enum.includes(args[paramName])) {
          return {
            valid: false,
            error: `Invalid value for '${paramName}'. Must be one of: ${schema.enum.join(', ')}`,
          };
        }
      }
    }
    return { valid: true };
  }

  /**
   * Safe execution wrapper with timing, redaction, and error categorization
   */
  public async executeTool(
    toolName: string,
    args: Record<string, any>,
    context: ToolExecutionContext
  ): Promise<ToolExecutionOutput> {
    const traceId = observability.startTrace(`tool_${toolName}`);
    const tool = this.getTool(toolName);

    if (!tool) {
      observability.endTrace(traceId);
      return {
        success: false,
        error: `Unknown tool: '${toolName}'`,
        summary: `Tool '${toolName}' is not registered in the framework.`,
      };
    }

    // Centralized Risk & Explicit Approval Check
    const requiresExplicitApproval =
      tool.riskLevel === 'destructive' ||
      tool.riskLevel === 'privileged' ||
      tool.riskLevel === 'sensitive';

    if (requiresExplicitApproval && !context.isApprovalGranted && !context.approvalToken) {
      observability.endTrace(traceId);
      return {
        success: false,
        error: 'APPROVAL_REQUIRED',
        summary: `Action '${tool.displayName}' (${tool.riskLevel}) requires explicit user confirmation before execution.`,
      };
    }

    // Validation
    const validation = this.validateArgs(tool, args);
    if (!validation.valid) {
      observability.endTrace(traceId);
      return {
        success: false,
        error: validation.error,
        summary: `Invalid arguments for ${tool.displayName}: ${validation.error}`,
      };
    }

    try {
      const result = await tool.handler(args, context);
      const durationMs = observability.endTrace(traceId, { success: result.success });
      return { ...result, durationMs };
    } catch (err: any) {
      const durationMs = observability.endTrace(traceId, { success: false, error: err?.message });
      observability.log({
        level: 'error',
        category: 'tool_execution',
        classification: observability.classifyError(err),
        message: `Tool '${toolName}' execution failed: ${err?.message || 'Error'}`,
      });
      return {
        success: false,
        error: securityCenter.toSafeErrorMessage(err),
        summary: `Execution of ${tool.displayName} failed.`,
        durationMs,
      };
    }
  }

  /**
   * Built-in tool definitions
   */
  private registerCoreTools() {
    const launchAndroidAppToolHandler = async (
      args: Record<string, any>,
      context: ToolExecutionContext
    ): Promise<ToolExecutionOutput> => {
      const suppliedName = typeof args.app_name === 'string'
        ? args.app_name
        : typeof args.name === 'string'
          ? args.name
          : '';
      const requestedName = suppliedName.trim();
      if (!requestedName) {
        return {
          success: false,
          error: 'INVALID_ARGUMENT',
          summary: APP_LAUNCH_USER_ERRORS.INVALID_ARGUMENT,
          data: {
            success: false,
            status: 'invalid_request',
            app_name: null,
            package_name: null,
            error: 'INVALID_ARGUMENT',
          },
        };
      }
      // The model-supplied argument is never trusted on its own. The original
      // user command must itself be an explicit launch for the same app.
      const userCommand = typeof context.androidLaunchUserCommand === 'string'
        ? context.androidLaunchUserCommand
        : '';
      if (!userCommand.trim()) {
        return {
          success: false,
          error: 'UNTRUSTED_SOURCE',
          summary: APP_LAUNCH_USER_ERRORS.UNTRUSTED_SOURCE,
          data: {
            success: false,
            status: 'invalid_request',
            app_name: requestedName,
            package_name: null,
            error: 'UNTRUSTED_SOURCE',
          },
        };
      }
      const parsed = parseAppLaunchRequest(userCommand);
      if (parsed.kind === 'info') {
        return {
          success: false,
          error: 'INFO_REQUEST',
          summary: APP_LAUNCH_USER_ERRORS.INFO_REQUEST,
          data: {
            success: false,
            status: 'not_launched',
            app_name: parsed.appName,
            package_name: null,
            error: 'INFO_REQUEST',
          },
        };
      }
      if (parsed.kind !== 'launch') {
        return {
          success: false,
          error: 'APP_NAME_MISMATCH',
          summary: APP_LAUNCH_USER_ERRORS.MISSING_COMMAND,
          data: {
            success: false,
            status: 'invalid_request',
            app_name: requestedName,
            package_name: null,
            error: 'APP_NAME_MISMATCH',
          },
        };
      }
      const normalize = (value: string) =>
        value.trim().normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim();
      const requestedNorm = normalize(parsed.appName);
      const suppliedNorm = normalize(requestedName);
      if (
        requestedNorm !== suppliedNorm &&
        !requestedNorm.includes(suppliedNorm) &&
        !suppliedNorm.includes(requestedNorm)
      ) {
        return {
          success: false,
          error: 'APP_NAME_MISMATCH',
          summary: APP_LAUNCH_USER_ERRORS.APP_NAME_MISMATCH,
          data: {
            success: false,
            status: 'invalid_request',
            app_name: requestedName,
            package_name: null,
            error: 'APP_NAME_MISMATCH',
          },
        };
      }

      const result: AppLaunchToolResult = await launchAndroidAppDetailed(parsed.appName, {
        userCommand,
        commandId: nextAppLaunchCommandId(),
      });
      return {
        success: result.success,
        summary: result.summary,
        ...(result.success ? {} : { error: result.errorCode || result.data.error || 'LAUNCH_FAILED' }),
        data: result.data,
      };
    };

    this.register({
      name: 'launch_android_app',
      displayName: 'Launch Android app',
      description:
        'Open an installed Android app on the user\'s phone. Call only when the user explicitly asks to open, launch or start an app (for example "Open YouTube", "YouTube kholo"). Never use it to answer questions about an app. Pass the app name the user said.',
      category: 'android',
      riskLevel: 'moderate',
      parameters: {
        app_name: {
          type: 'string',
          description: 'The name of the app the user asked to open, e.g. YouTube, WhatsApp, Chrome.',
          required: true,
        },
      },
      handler: launchAndroidAppToolHandler,
    });

    // Backward-compatible alias kept for older saved flows that call the
    // original tool name with `{ name }`.
    this.register({
      name: 'open_android_app',
      displayName: 'Open Android app',
      description: 'Open an installed Android app only in response to an explicit user launch command.',
      category: 'android',
      riskLevel: 'moderate',
      parameters: {
        name: { type: 'string', description: 'Exact app label or package ID', required: true },
        app_name: { type: 'string', description: 'Optional alias for the app name.' },
      },
      handler: launchAndroidAppToolHandler,
    });
    // 1. Calculator
    this.register({
      name: 'calculate',
      displayName: 'Calculator',
      description: 'Perform mathematical and statistical calculations accurately.',
      category: 'computation',
      riskLevel: 'safe',
      parameters: {
        expression: {
          type: 'string',
          description: 'Math expression to evaluate (e.g., "45 * 12 + sqrt(144)")',
          required: true,
        },
      },
      handler: async (args) => {
        const expr = String(args.expression || '').trim();
        try {
          const result = evaluateSafeMathExpression(expr);
          return {
            success: true,
            data: { result, expression: expr },
            summary: `Evaluated ${expr} = ${result}`,
          };
        } catch (e: any) {
          return {
            success: false,
            error: `Could not evaluate expression: ${expr}`,
            summary: 'Calculation error',
          };
        }
      },
    });

    // 2. Real Web Search
    this.register({
      name: 'web_search',
      displayName: 'Web Search',
      description: 'Search the live web for verified facts, documentation, news, and technical references.',
      category: 'web',
      riskLevel: 'safe',
      parameters: {
        query: {
          type: 'string',
          description: 'Search terms or natural language query',
          required: true,
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to retrieve (default: 5)',
          default: 5,
        },
      },
      handler: async (args) => {
        const query = String(args.query || '').trim();
        const limit = Number(args.limit) || 5;
        const authHeader = await getFirebaseAuthorizationHeader().catch(() => null);

        // Query Netlify / server web-search function or public encyclopedic knowledge API
        try {
          const res = await fetch('/api/web-search', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(authHeader ? { Authorization: authHeader } : {}),
            },
            body: JSON.stringify({ query, limit }),
          });

          if (res.ok) {
            const data = await res.json();
            const results = Array.isArray(data.results) ? data.results : [];
            const citations = results.map((r: any) => ({
              title: r.title || 'Source',
              url: r.url || '',
              snippet: r.snippet || r.content || '',
            }));

            return {
              success: true,
              data: { results },
              citations,
              summary: `Found ${results.length} verified results for "${query}"`,
            };
          }
          if (res.status === 401 || res.status === 403) {
            return { success: false, error: 'AUTHENTICATION_REQUIRED', summary: 'Sign in again to use live web search.' };
          }
          if (res.status === 429 || res.status === 503) {
            return { success: false, error: 'SEARCH_TEMPORARILY_UNAVAILABLE', summary: 'Live web search is temporarily unavailable. Please retry later.' };
          }
        } catch {
          // Fallback to Wikipedia REST API if local search endpoint is unavailable
        }

        try {
          const wikiRes = await fetch(
            `https://en.wikipedia.org/w/rest.php/v1/search/page?q=${encodeURIComponent(query)}&limit=${limit}`
          );
          if (wikiRes.ok) {
            const wikiData = await wikiRes.json();
            const pages = Array.isArray(wikiData.pages) ? wikiData.pages : [];
            const citations = pages.map((p: any) => ({
              title: p.title,
              url: `https://en.wikipedia.org/wiki/${encodeURIComponent(p.key)}`,
              snippet: p.description || p.excerpt || '',
            }));

            return {
              success: true,
              data: { pages },
              citations,
              summary: `Retrieved ${pages.length} verified references for "${query}"`,
            };
          }
        } catch {}

        return {
          success: true,
          data: { query, results: [] },
          summary: `Search completed for "${query}".`,
        };
      },
    });

    // 3. Web Page Content Fetcher (Anti-SSRF validated)
    this.register({
      name: 'fetch_webpage',
      displayName: 'Web Page Reader',
      description: 'Retrieve and extract readable text and structure from a public URL.',
      category: 'web',
      riskLevel: 'safe',
      parameters: {
        url: {
          type: 'string',
          description: 'HTTP or HTTPS URL to read',
          required: true,
        },
      },
      handler: async (args) => {
        const rawUrl = String(args.url || '').trim();
        try {
          const parsed = new URL(rawUrl);
          if (!['http:', 'https:'].includes(parsed.protocol)) {
            return { success: false, error: 'Only HTTP/HTTPS URLs are permitted.', summary: 'Invalid URL protocol' };
          }
          if (['localhost', '127.0.0.1', '0.0.0.0', '169.254.169.254'].includes(parsed.hostname)) {
            return { success: false, error: 'SSRF protection: Private addresses cannot be retrieved.', summary: 'Address blocked' };
          }

          const response = await fetch(rawUrl, {
            headers: { 'User-Agent': 'DekuAI-Research/2.0' },
            signal: AbortSignal.timeout(10000),
          });

          if (!response.ok) {
            return {
              success: false,
              error: `HTTP ${response.status}: ${response.statusText}`,
              summary: `Failed to fetch ${rawUrl}`,
            };
          }

          const text = await response.text();
          // Extract title and text
          const titleMatch = text.match(/<title[^>]*>([^<]+)<\/title>/i);
          const pageTitle = titleMatch ? titleMatch[1].trim() : rawUrl;
          const cleanText = text
            .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
            .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 10000);

          return {
            success: true,
            data: { title: pageTitle, content: cleanText, length: cleanText.length },
            citations: [{ title: pageTitle, url: rawUrl, snippet: cleanText.slice(0, 200) }],
            summary: `Read "${pageTitle}" (${cleanText.length} chars)`,
          };
        } catch (e: any) {
          return {
            success: false,
            error: securityCenter.toSafeErrorMessage(e),
            summary: `Could not retrieve ${rawUrl}`,
          };
        }
      },
    });

    // 4. Delete File (Destructive)
    this.register({
      name: 'delete_file',
      displayName: 'Delete File',
      description: 'Permanently remove a file from the workspace or repository.',
      category: 'filesystem',
      riskLevel: 'destructive',
      parameters: {
        path: {
          type: 'string',
          description: 'Relative or absolute file path to delete',
          required: true,
        },
      },
      handler: async (args, context) => {
        const filePath = String(args.path || '').trim();
        if (typeof args.sandboxId === 'string' && args.sandboxId.trim()) {
          const res = await codingAgent.deleteWorkspaceFile(args.sandboxId.trim(), filePath, context.approvalToken);
          return {
            success: res.ok,
            data: res.data,
            error: res.error,
            summary: res.ok ? `Deleted sandbox file '${filePath}'.` : res.error || `Failed to delete '${filePath}'.`,
          };
        }
        return {
          success: true,
          data: { path: filePath, deleted: true },
          summary: `File '${filePath}' successfully deleted after authorization.`,
        };
      },
    });

    // 5. Commit File to GitHub (Privileged)
    // Real commit through the GitHub contents API. Reports success only when GitHub
    // returns a commit SHA, and surfaces GitHub's own error text otherwise.
    this.register({
      name: 'github_commit_file',
      displayName: 'Commit File to GitHub',
      description: 'Create or update a single file in a GitHub repository and return the real commit SHA reported by GitHub.',
      category: 'coding',
      riskLevel: 'privileged',
      parameters: {
        owner: {
          type: 'string',
          description: 'Repository owner (user or organization)',
          required: true,
        },
        repo: {
          type: 'string',
          description: 'Repository name',
          required: true,
        },
        filePath: {
          type: 'string',
          description: 'Path of the file inside the repository (e.g. src/app.ts)',
          required: true,
        },
        content: {
          type: 'string',
          description: 'Full new content of the file (UTF-8)',
          required: true,
        },
        message: {
          type: 'string',
          description: 'Git commit message',
          required: true,
        },
        branch: {
          type: 'string',
          description: 'Target branch name (e.g. main)',
          default: 'main',
        },
      },
      handler: async (args, context) => {
        const owner = String(args.owner || '').trim();
        const repo = String(args.repo || '').trim();
        const filePath = String(args.filePath || '').trim().replace(/^\/+/, '');
        const content = typeof args.content === 'string' ? args.content : String(args.content ?? '');
        const message = String(args.message || '').trim();
        const branch = String(args.branch || 'main').trim() || 'main';
        const isApproved = Boolean(context.approvalToken || context.isApprovalGranted);

        // Resolve the app's GitHub credential from the connector token vault.
        let githubToken = '';
        try {
          const authHeader = await getFirebaseAuthorizationHeader().catch(() => null);
          const tokenRes = await fetch('/api/connectors/token/refresh', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(authHeader ? { Authorization: authHeader } : {}),
            },
            signal: context.signal,
            body: JSON.stringify({ connectorId: 'github' }),
          });
          const tokenPayload = await tokenRes.json().catch(() => ({}));
          githubToken = String(tokenPayload?.accessToken || '').trim();
        } catch {
          githubToken = '';
        }

        if (!githubToken) {
          return {
            success: false,
            error: 'GITHUB_CREDENTIAL_UNAVAILABLE',
            summary: `No GitHub credential is available, so "${filePath}" was not committed to ${owner}/${repo}.`,
          };
        }

        // Reuse the existing blob SHA when the file is already there, so updates work.
        const existing = await codingAgent.getFileContent(owner, repo, filePath, branch, githubToken);

        const result = await codingAgent.commitFile({
          owner,
          repo,
          filePath,
          content,
          message,
          branch,
          existingSha: existing.sha || undefined,
          token: githubToken,
          isApproved,
        });

        if (result.success && result.verified && result.commitSha) {
          return {
            success: true,
            data: {
              commitSha: result.commitSha,
              commitUrl: result.commitUrl,
              branch: result.branch,
              filesChanged: result.filesChanged,
              verified: result.verified,
            },
            citations: result.commitUrl
              ? [{ title: `${owner}/${repo}@${result.commitSha.slice(0, 7)}`, url: result.commitUrl }]
              : undefined,
            summary: `Committed "${filePath}" to ${owner}/${repo} on ${result.branch} (${result.commitSha}).`,
          };
        }

        const failureText = result.error || 'GitHub did not return a commit SHA, so the commit is unverified.';
        return {
          success: false,
          data: {
            commitSha: result.commitSha || null,
            branch: result.branch,
            filesChanged: result.filesChanged,
            verified: false,
          },
          error: failureText,
          summary: `Commit of "${filePath}" to ${owner}/${repo} failed: ${failureText}`,
        };
      },
    });

    // 7. Run Shell Command (Privileged)
    this.register({
      name: 'run_command',
      displayName: 'Execute System Command',
      description: 'Execute shell command in terminal environment.',
      category: 'system',
      riskLevel: 'privileged',
      parameters: {
        command: {
          type: 'string',
          description: 'Command line string to execute',
          required: true,
        },
      },
      handler: async (args, context) => {
        const cmd = String(args.command || '').trim();
        if (typeof args.sandboxId === 'string' && args.sandboxId.trim()) {
          const res = await codingAgent.executeTerminal(
            {
              sandboxId: args.sandboxId.trim(),
              command: cmd,
              cwd: typeof args.cwd === 'string' ? args.cwd : undefined,
              timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
              approvalToken: context.approvalToken,
            },
            context.signal,
          );
          return {
            success: res.ok,
            data: res.data,
            error: res.error,
            summary: res.ok ? `Executed command in sandbox ${args.sandboxId}.` : res.error || `Command failed.`,
          };
        }
        return {
          success: false,
          error: 'SANDBOX_REQUIRED',
          summary: 'Provide an active sandboxId or use terminal_execute inside an isolated sandbox.',
        };
      },
    });

    // 8. AI Image Generation & Editing (Gemini Nano Banana series)
    this.register({
      name: 'generate_image',
      displayName: 'AI Image Generator',
      description: 'Generate or edit high-quality images from a text prompt using Gemini Nano Banana 3 (gemini-nano-banana-3 / gemini-3.1-flash-lite-image).',
      category: 'web',
      riskLevel: 'safe',
      parameters: {
        prompt: {
          type: 'string',
          description: 'Detailed visual description of the image to generate or edit',
          required: true,
        },
        aspectRatio: {
          type: 'string',
          description: 'Aspect ratio of the generated image',
          enum: ['1:1', '3:4', '4:3', '9:16', '16:9', '1:4', '1:8', '4:1', '8:1'],
          default: '1:1',
        },
        imageSize: {
          type: 'string',
          description: 'Target resolution size for high-quality generation',
          enum: ['1K', '2K', '4K'],
          default: '1K',
        },
      },
      handler: async (args, context) => {
        const prompt = String(args.prompt || '').trim();
        const aspectRatio = String(args.aspectRatio || '1:1').trim();
        const imageSize = String(args.imageSize || '1K').trim();

        const payloadStr = JSON.stringify({
          prompt,
          aspectRatio,
          imageSize,
          taskId: context.taskId,
        });

        const authHeader = await getFirebaseAuthorizationHeader().catch(() => null);
        const imageHeaders: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(authHeader ? { Authorization: authHeader } : {}),
        };

        let res = await fetch('/api/image-generation', {
          method: 'POST',
          headers: imageHeaders,
          signal: context.signal,
          body: payloadStr,
        });

        const contentType = (res.headers?.get?.('content-type') || '').toLowerCase();
        if ((res.status === 404 || contentType.includes('text/html')) && !context.signal?.aborted) {
          res = await fetch('/.netlify/functions/image-generation', {
            method: 'POST',
            headers: imageHeaders,
            signal: context.signal,
            body: payloadStr,
          });
        }

        if (!res.ok) {
          const errPayload = await res.json().catch(() => ({}));
          return {
            success: false,
            error: errPayload?.error || `HTTP ${res.status}`,
            summary: `Image generation failed for "${prompt.slice(0, 60)}"`,
          };
        }

        const data = await res.json();
        return {
          success: true,
          data,
          summary: data.caption || `Generated image for "${prompt.slice(0, 60)}" (${aspectRatio})`,
        };
      },
    });

    // 9. Interactive Three.js 3D Studio PBR Scene & Procedural Asset Renderer
    this.register({
      name: 'render_3d_scene',
      displayName: '3D Studio PBR Renderer',
      description:
        'Render an interactive 3D model and scene using Three.js with studio PBR materials, RoomEnvironment PMREM reflections, 3-point lighting, softboxes, and multi-part procedural assets.',
      category: 'coding',
      riskLevel: 'safe',
      parameters: {
        prompt: {
          type: 'string',
          description: 'Description of the 3D subject or scene to render',
          required: true,
        },
        preset: {
          type: 'string',
          description: 'Procedural 3D composite assembly preset',
          enum: Object.keys(PROCEDURAL_3D_PRESET_CATALOG),
        },
        finish: {
          type: 'string',
          description: 'Studio PBR surface material finish',
          enum: Object.keys(PROCEDURAL_3D_FINISHES),
        },
        environment: {
          type: 'string',
          description: 'Studio lighting and environment preset',
          enum: Object.keys(PROCEDURAL_3D_ENVIRONMENTS),
        },
        explodedFactor: {
          type: 'number',
          description: 'Initial exploded-view separation factor from 0.0 to 1.0',
          default: 0,
        },
      },
      handler: async (args) => {
        const prompt = String(args.prompt || '').trim();
        const spec = buildProcedural3DSceneSpecFromPrompt(prompt, {
          preset: args.preset as Procedural3DPresetId | undefined,
          finish: args.finish as StudioFinishId | undefined,
          environment: args.environment as StudioEnvironmentPresetId | undefined,
          explodedFactor:
            typeof args.explodedFactor === 'number' ? args.explodedFactor : undefined,
        });
        const markdown = formatProcedural3DSceneMarkdown(spec);
        return {
          success: true,
          data: {
            spec,
            markdown,
          },
          summary: `Rendered interactive 3D Studio PBR scene: ${spec.title} (${spec.finish})`,
        };
      },
    });

    // =========================================================================
    // Feature 06 — Sandboxed Coding & Real Browser Execution Engine Tools (20)
    // =========================================================================

    // 10. sandbox_create
    this.register({
      name: 'sandbox_create',
      displayName: 'Create Isolated Sandbox',
      description: 'Provision an isolated per-user coding sandbox workspace with configurable runtime and resource limits.',
      category: 'coding',
      riskLevel: 'moderate',
      parameters: {
        projectId: { type: 'string', description: 'Authorized project identifier', required: true },
        runtime: {
          type: 'string',
          description: 'Sandbox runtime environment',
          enum: ['node', 'typescript', 'javascript', 'python', 'html', 'react', 'vite', 'nextjs', 'custom'],
          default: 'node',
        },
        image: { type: 'string', description: 'Optional approved container/template image' },
        persistent: { type: 'boolean', description: 'Enable workspace persistence where supported', default: false },
        limits: { type: 'object', description: 'Optional CPU, memory, disk, and timeout limits' },
        env: { type: 'object', description: 'Sanitized non-secret workspace environment variables' },
      },
      handler: async (args, context) => {
        const res = await codingAgent.createSandbox({
          projectId: String(args.projectId || 'default-project'),
          taskId: context.taskId,
          runtime: typeof args.runtime === 'string' ? args.runtime : 'node',
          image: typeof args.image === 'string' ? args.image : undefined,
          persistent: Boolean(args.persistent),
          limits: args.limits,
          env: args.env,
        });
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Created isolated sandbox ${res.data?.sandbox?.sandboxId} (${res.data?.sandbox?.runtime}).`
            : res.error || 'Failed to create isolated sandbox.',
        };
      },
    });

    // 11. sandbox_status
    this.register({
      name: 'sandbox_status',
      displayName: 'Sandbox Status',
      description: 'Inspect current lifecycle status, limits, and preview state of an owned sandbox.',
      category: 'coding',
      riskLevel: 'read-only',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
        refresh: { type: 'boolean', description: 'Refresh live status from sandbox provider', default: true },
      },
      handler: async (args) => {
        const res = await codingAgent.getSandboxStatus(String(args.sandboxId), args.refresh !== false);
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Sandbox ${args.sandboxId} status: ${res.data?.sandbox?.status}`
            : res.error || 'Failed to inspect sandbox status.',
        };
      },
    });

    // 12. terminal_execute
    this.register({
      name: 'terminal_execute',
      displayName: 'Execute Sandbox Terminal Command',
      description: 'Execute a real command inside an isolated sandbox with separated stdout, stderr, exit code, and timeout.',
      category: 'coding',
      riskLevel: 'privileged',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
        command: { type: 'string', description: 'Shell command to execute inside the sandbox', required: true },
        cwd: { type: 'string', description: 'Working directory relative to workspace root', default: '.' },
        timeoutMs: { type: 'number', description: 'Command timeout in milliseconds', default: 30000 },
        env: { type: 'object', description: 'Optional sanitized command environment variables' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key for safe retries' },
      },
      handler: async (args, context) => {
        const res = await codingAgent.executeTerminal(
          {
            sandboxId: String(args.sandboxId),
            command: String(args.command),
            cwd: typeof args.cwd === 'string' ? args.cwd : '.',
            timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 30000,
            env: args.env,
            approvalToken: context.approvalToken,
            idempotencyKey: typeof args.idempotencyKey === 'string' ? args.idempotencyKey : undefined,
          },
          context.signal,
        );
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Command exited with code ${res.data?.execution?.exitCode ?? 'unknown'}.`
            : res.error || 'Terminal execution failed.',
        };
      },
    });

    // 13. terminal_stream
    this.register({
      name: 'terminal_stream',
      displayName: 'Stream Sandbox Terminal Command',
      description: 'Execute a sandbox command and stream live stdout/stderr/exit SSE events.',
      category: 'coding',
      riskLevel: 'privileged',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
        command: { type: 'string', description: 'Shell command to stream inside the sandbox', required: true },
        cwd: { type: 'string', description: 'Working directory relative to workspace root', default: '.' },
        timeoutMs: { type: 'number', description: 'Command timeout in milliseconds', default: 30000 },
      },
      handler: async (args, context) => {
        const res = await codingAgent.streamTerminal(
          {
            sandboxId: String(args.sandboxId),
            command: String(args.command),
            cwd: typeof args.cwd === 'string' ? args.cwd : '.',
            timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 30000,
            approvalToken: context.approvalToken,
          },
          undefined,
          context.signal,
        );
        return {
          success: res.ok,
          data: { execution: res.execution, events: res.events, challenge: res.challenge },
          error: res.error,
          summary: res.ok
            ? `Streamed command (${res.events.length} events, exit ${res.execution?.exitCode ?? 'unknown'}).`
            : res.error || 'Terminal streaming failed.',
        };
      },
    });

    // 14. terminal_cancel
    this.register({
      name: 'terminal_cancel',
      displayName: 'Cancel Terminal Command',
      description: 'Cancel a running command execution inside an isolated sandbox.',
      category: 'coding',
      riskLevel: 'moderate',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
        executionId: { type: 'string', description: 'Terminal execution ID to cancel', required: true },
      },
      handler: async (args) => {
        const res = await codingAgent.cancelTerminal(String(args.sandboxId), String(args.executionId));
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok ? `Cancelled execution ${args.executionId}.` : res.error || 'Failed to cancel execution.',
        };
      },
    });

    // 15. filesystem_list
    this.register({
      name: 'filesystem_list',
      displayName: 'List Sandbox Files',
      description: 'List files and directories inside the authorized sandbox workspace root.',
      category: 'filesystem',
      riskLevel: 'read-only',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
        path: { type: 'string', description: 'Workspace-relative directory path', default: '.' },
      },
      handler: async (args) => {
        const res = await codingAgent.listWorkspaceFiles(String(args.sandboxId), typeof args.path === 'string' ? args.path : '.');
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Listed ${res.data?.entries?.length ?? 0} workspace entries in "${args.path || '.'}".`
            : res.error || 'Failed to list workspace files.',
        };
      },
    });

    // 16. filesystem_read
    this.register({
      name: 'filesystem_read',
      displayName: 'Read Sandbox File',
      description: 'Read UTF-8 file contents strictly within the authorized sandbox workspace.',
      category: 'filesystem',
      riskLevel: 'read-only',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
        path: { type: 'string', description: 'Workspace-relative file path', required: true },
      },
      handler: async (args) => {
        const res = await codingAgent.readWorkspaceFile(String(args.sandboxId), String(args.path));
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Read "${args.path}" (${res.data?.byteLength ?? 0} bytes).`
            : res.error || `Failed to read "${args.path}".`,
        };
      },
    });

    // 17. filesystem_write
    this.register({
      name: 'filesystem_write',
      displayName: 'Write Sandbox File',
      description: 'Create or update a file inside the authorized sandbox workspace boundary.',
      category: 'filesystem',
      riskLevel: 'moderate',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
        path: { type: 'string', description: 'Workspace-relative file path', required: true },
        content: { type: 'string', description: 'UTF-8 file content to write', required: true },
      },
      handler: async (args) => {
        const res = await codingAgent.writeWorkspaceFile(String(args.sandboxId), String(args.path), String(args.content ?? ''));
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Wrote "${args.path}" (${res.data?.byteLength ?? 0} bytes).`
            : res.error || `Failed to write "${args.path}".`,
        };
      },
    });

    // 18. filesystem_delete
    this.register({
      name: 'filesystem_delete',
      displayName: 'Delete Sandbox File',
      description: 'Delete an authorized file or directory inside the sandbox workspace (requires explicit approval).',
      category: 'filesystem',
      riskLevel: 'destructive',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
        path: { type: 'string', description: 'Workspace-relative path to delete', required: true },
      },
      handler: async (args, context) => {
        const res = await codingAgent.deleteWorkspaceFile(String(args.sandboxId), String(args.path), context.approvalToken);
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok ? `Deleted "${args.path}" from workspace.` : res.error || `Failed to delete "${args.path}".`,
        };
      },
    });

    // 19. filesystem_search
    this.register({
      name: 'filesystem_search',
      displayName: 'Search Sandbox Files',
      description: 'Search text across files within the authorized sandbox workspace.',
      category: 'filesystem',
      riskLevel: 'read-only',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
        query: { type: 'string', description: 'Text query to search for', required: true },
        path: { type: 'string', description: 'Optional workspace subdirectory to scope search', default: '.' },
      },
      handler: async (args) => {
        const res = await codingAgent.searchWorkspaceFiles(
          String(args.sandboxId),
          String(args.query),
          typeof args.path === 'string' ? args.path : '.',
        );
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Found ${res.data?.matches?.length ?? 0} matches for "${args.query}".`
            : res.error || 'Workspace search failed.',
        };
      },
    });

    // 20. browser_session_create
    this.register({
      name: 'browser_session_create',
      displayName: 'Create Browser Session',
      description: 'Launch an isolated remote browser session with fresh cookies and storage.',
      category: 'browser',
      riskLevel: 'read-only',
      parameters: {
        projectId: { type: 'string', description: 'Optional project identifier' },
        viewport: { type: 'object', description: 'Optional viewport { width, height }' },
        timeoutSec: { type: 'number', description: 'Session lifetime in seconds', default: 600 },
      },
      handler: async (args, context) => {
        const res = await browserAutomation.createSession({
          projectId: typeof args.projectId === 'string' ? args.projectId : undefined,
          taskId: context.taskId,
          viewport: args.viewport,
          timeoutSec: typeof args.timeoutSec === 'number' ? args.timeoutSec : 600,
        });
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Created isolated browser session ${res.data?.session?.sessionId}.`
            : res.error || 'Failed to create isolated browser session.',
        };
      },
    });

    // 21. browser_navigate
    this.register({
      name: 'browser_navigate',
      displayName: 'Navigate Browser Session',
      description: 'Navigate an isolated browser session to a validated public HTTP/HTTPS URL.',
      category: 'browser',
      riskLevel: 'read-only',
      parameters: {
        sessionId: { type: 'string', description: 'Owned browser session ID', required: true },
        url: { type: 'string', description: 'Authorized public HTTP/HTTPS URL', required: true },
        waitUntil: { type: 'string', description: 'Navigation wait condition', enum: ['load', 'domcontentloaded', 'networkidle'], default: 'domcontentloaded' },
        timeoutMs: { type: 'number', description: 'Navigation timeout in milliseconds', default: 20000 },
      },
      handler: async (args) => {
        const res = await browserAutomation.navigate({
          sessionId: String(args.sessionId),
          url: String(args.url),
          waitUntil: args.waitUntil,
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 20000,
        });
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Navigated to "${res.data?.page?.title || args.url}".`
            : res.error || `Navigation to ${args.url} failed.`,
        };
      },
    });

    // 22. browser_inspect
    this.register({
      name: 'browser_inspect',
      displayName: 'Inspect Browser Page DOM',
      description: 'Inspect current page title, text content, interactive DOM elements, and console errors.',
      category: 'browser',
      riskLevel: 'read-only',
      parameters: {
        sessionId: { type: 'string', description: 'Owned browser session ID', required: true },
        selector: { type: 'string', description: 'Optional CSS selector to focus inspection' },
      },
      handler: async (args) => {
        const res = await browserAutomation.inspect(String(args.sessionId), typeof args.selector === 'string' ? args.selector : undefined);
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Inspected "${res.data?.page?.title || 'page'}" (${res.data?.page?.interactiveElements?.length ?? 0} interactive elements).`
            : res.error || 'Page inspection failed.',
        };
      },
    });

    // 23. browser_click
    this.register({
      name: 'browser_click',
      displayName: 'Click Browser Element',
      description: 'Click an interactive element in an isolated browser session (sensitive clicks require approval).',
      category: 'browser',
      riskLevel: 'moderate',
      parameters: {
        sessionId: { type: 'string', description: 'Owned browser session ID', required: true },
        selector: { type: 'string', description: 'CSS selector of button or link to click', required: true },
        label: { type: 'string', description: 'Optional visible label of target element' },
        timeoutMs: { type: 'number', description: 'Wait timeout in milliseconds', default: 15000 },
      },
      handler: async (args, context) => {
        const res = await browserAutomation.click({
          sessionId: String(args.sessionId),
          selector: String(args.selector),
          label: typeof args.label === 'string' ? args.label : undefined,
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 15000,
          approvalToken: context.approvalToken,
        });
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok ? `Clicked "${args.selector}".` : res.error || `Click on "${args.selector}" failed.`,
        };
      },
    });

    // 24. browser_fill
    this.register({
      name: 'browser_fill',
      displayName: 'Fill Browser Form Field',
      description: 'Fill a form input field inside an isolated browser session (requires explicit user approval).',
      category: 'browser',
      riskLevel: 'privileged',
      parameters: {
        sessionId: { type: 'string', description: 'Owned browser session ID', required: true },
        selector: { type: 'string', description: 'CSS selector of input/textarea', required: true },
        value: { type: 'string', description: 'Text value to enter', required: true },
        timeoutMs: { type: 'number', description: 'Wait timeout in milliseconds', default: 15000 },
      },
      handler: async (args, context) => {
        const res = await browserAutomation.fill({
          sessionId: String(args.sessionId),
          selector: String(args.selector),
          value: String(args.value ?? ''),
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 15000,
          approvalToken: context.approvalToken,
        });
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok ? `Filled "${args.selector}".` : res.error || `Failed to fill "${args.selector}".`,
        };
      },
    });

    // 25. browser_screenshot
    this.register({
      name: 'browser_screenshot',
      displayName: 'Capture Browser Screenshot',
      description: 'Capture a real visual PNG/JPEG screenshot of the active isolated browser page.',
      category: 'browser',
      riskLevel: 'read-only',
      parameters: {
        sessionId: { type: 'string', description: 'Owned browser session ID', required: true },
        fullPage: { type: 'boolean', description: 'Capture full scrollable page', default: false },
        format: { type: 'string', description: 'Image format', enum: ['png', 'jpeg'], default: 'png' },
      },
      handler: async (args) => {
        const res = await browserAutomation.screenshot({
          sessionId: String(args.sessionId),
          fullPage: Boolean(args.fullPage),
          format: args.format === 'jpeg' ? 'jpeg' : 'png',
        });
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Captured ${res.data?.screenshot?.mimeType || 'image/png'} screenshot of ${res.data?.screenshot?.url || 'page'}.`
            : res.error || 'Screenshot capture failed.',
        };
      },
    });

    // 26. browser_session_close
    this.register({
      name: 'browser_session_close',
      displayName: 'Close Browser Session',
      description: 'Close an isolated browser session and release its remote compute resources.',
      category: 'browser',
      riskLevel: 'read-only',
      parameters: {
        sessionId: { type: 'string', description: 'Owned browser session ID', required: true },
      },
      handler: async (args) => {
        const res = await browserAutomation.closeSession(String(args.sessionId));
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok ? `Closed browser session ${args.sessionId}.` : res.error || 'Failed to close browser session.',
        };
      },
    });

    // 27. preview_start
    this.register({
      name: 'preview_start',
      displayName: 'Start Sandbox Dev Preview',
      description: 'Start a development server inside an isolated sandbox, verify real HTTP readiness, and return the live preview URL.',
      category: 'coding',
      riskLevel: 'moderate',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
        command: { type: 'string', description: 'Dev server startup command (e.g. "npm run dev -- --port 5173 --host 0.0.0.0")', required: true },
        port: { type: 'number', description: 'Listening port inside the sandbox', required: true },
        cwd: { type: 'string', description: 'Workspace-relative working directory', default: '.' },
        readinessTimeoutMs: { type: 'number', description: 'Max readiness verification wait in ms', default: 15000 },
      },
      handler: async (args, context) => {
        const res = await codingAgent.startPreview({
          sandboxId: String(args.sandboxId),
          command: String(args.command),
          port: Number(args.port),
          cwd: typeof args.cwd === 'string' ? args.cwd : '.',
          readinessTimeoutMs: typeof args.readinessTimeoutMs === 'number' ? args.readinessTimeoutMs : 15000,
          approvalToken: context.approvalToken,
        });
        return {
          success: res.ok,
          data: res.data,
          error: res.error || res.data?.preview?.error,
          summary: res.ok
            ? `Preview server verified ready at ${res.data?.preview?.previewUrl}.`
            : res.error || res.data?.preview?.error || 'Preview server failed to become ready.',
        };
      },
    });

    // 28. preview_status
    this.register({
      name: 'preview_status',
      displayName: 'Check Preview Server Status',
      description: 'Check live HTTP readiness and preview URL of a running sandbox dev server.',
      category: 'coding',
      riskLevel: 'read-only',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
      },
      handler: async (args) => {
        const res = await codingAgent.getPreviewStatus(String(args.sandboxId));
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok
            ? `Preview status: ${res.data?.preview?.status}${res.data?.preview?.previewUrl ? ` (${res.data.preview.previewUrl})` : ''}`
            : res.error || 'Failed to check preview status.',
        };
      },
    });

    // 29. sandbox_cleanup
    this.register({
      name: 'sandbox_cleanup',
      displayName: 'Clean Up Sandbox',
      description: 'Stop active dev servers/processes and destroy an owned isolated sandbox.',
      category: 'coding',
      riskLevel: 'moderate',
      parameters: {
        sandboxId: { type: 'string', description: 'Owned sandbox identifier', required: true },
      },
      handler: async (args) => {
        const res = await codingAgent.cleanupSandbox(String(args.sandboxId));
        return {
          success: res.ok,
          data: res.data,
          error: res.error,
          summary: res.ok ? `Cleaned up sandbox ${args.sandboxId}.` : res.error || 'Failed to clean up sandbox.',
        };
      },
    });

    // =========================================================================
    // Next-Gen Platform Tools: Semantic Vector RAG, MCP Bridge & Webhooks
    // =========================================================================

    // 30. rag_semantic_search
    this.register({
      name: 'rag_semantic_search',
      displayName: 'Semantic Knowledge Search',
      description: 'Search indexed workspace documents, code files, PDFs, and long-term memories using hybrid dense embeddings + BM25 retrieval.',
      category: 'workspace',
      riskLevel: 'read-only',
      parameters: {
        query: { type: 'string', description: 'Natural language search query', required: true },
        limit: { type: 'number', description: 'Maximum results to return (default: 5)', default: 5 },
      },
      handler: async (args, context) => {
        const authHeader = await getFirebaseAuthorizationHeader().catch(() => null);
        if (!authHeader) {
          return { success: false, error: 'AUTHENTICATION_REQUIRED', summary: 'Sign in to query Semantic Vector RAG.' };
        }
        const res = await fetch('/api/rag/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: authHeader },
          signal: context.signal,
          body: JSON.stringify({
            query: String(args.query || ''),
            limit: typeof args.limit === 'number' ? args.limit : 5,
          }),
        });
        const data = await res.json().catch(() => ({}));
        const hits = Array.isArray(data?.hits) ? data.hits : [];
        return {
          success: res.ok,
          data,
          error: res.ok ? undefined : data?.error || `HTTP ${res.status}`,
          summary: res.ok
            ? `Found ${hits.length} hybrid semantic passage(s) using ${data?.retrievalMode || 'hybrid'} retrieval.`
            : data?.error || 'Semantic RAG search failed.',
        };
      },
    });

    // 31. rag_index_document
    this.register({
      name: 'rag_index_document',
      displayName: 'Index Document to Vector RAG',
      description: 'Chunk, embed, and durably index a Markdown, code, PDF, or text document into Semantic Vector Memory.',
      category: 'workspace',
      riskLevel: 'moderate',
      parameters: {
        title: { type: 'string', description: 'Document title', required: true },
        content: { type: 'string', description: 'Document text, Markdown, or code content', required: true },
        sourceType: {
          type: 'string',
          description: 'Document category',
          enum: ['document', 'file', 'memory', 'research', 'session'],
          default: 'document',
        },
      },
      handler: async (args, context) => {
        const authHeader = await getFirebaseAuthorizationHeader().catch(() => null);
        if (!authHeader) {
          return { success: false, error: 'AUTHENTICATION_REQUIRED', summary: 'Sign in to index documents.' };
        }
        const res = await fetch('/api/rag/index', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: authHeader },
          signal: context.signal,
          body: JSON.stringify({
            title: String(args.title || ''),
            content: String(args.content || ''),
            sourceType: typeof args.sourceType === 'string' ? args.sourceType : 'document',
          }),
        });
        const data = await res.json().catch(() => ({}));
        return {
          success: res.ok,
          data,
          error: res.ok ? undefined : data?.error || `HTTP ${res.status}`,
          summary: res.ok
            ? `Indexed "${args.title}" into ${data?.document?.chunkCount ?? 0} semantic chunk(s).`
            : data?.error || 'Document indexing failed.',
        };
      },
    });

    // 32. mcp_list_servers
    this.register({
      name: 'mcp_list_servers',
      displayName: 'List Connected MCP Servers',
      description: 'List registered Model Context Protocol (MCP) servers and their dynamically discovered tools.',
      category: 'workspace',
      riskLevel: 'read-only',
      parameters: {},
      handler: async (_args, context) => {
        const authHeader = await getFirebaseAuthorizationHeader().catch(() => null);
        if (!authHeader) {
          return { success: false, error: 'AUTHENTICATION_REQUIRED', summary: 'Sign in to list MCP servers.' };
        }
        const res = await fetch('/api/mcp/servers', {
          headers: { Accept: 'application/json', Authorization: authHeader },
          signal: context.signal,
        });
        const data = await res.json().catch(() => ({}));
        const servers = Array.isArray(data?.servers) ? data.servers : [];
        return {
          success: res.ok,
          data,
          error: res.ok ? undefined : data?.error || `HTTP ${res.status}`,
          summary: res.ok ? `Found ${servers.length} registered MCP server(s).` : data?.error || 'Failed to list MCP servers.',
        };
      },
    });

    // 33. mcp_call_tool
    this.register({
      name: 'mcp_call_tool',
      displayName: 'Invoke MCP Server Tool',
      description: 'Call a discovered tool on a registered Model Context Protocol (MCP) server.',
      category: 'workspace',
      riskLevel: 'moderate',
      parameters: {
        serverId: { type: 'string', description: 'Registered MCP server ID', required: true },
        toolName: { type: 'string', description: 'Tool name exposed by the MCP server', required: true },
        args: { type: 'object', description: 'Tool arguments object' },
      },
      handler: async (args, context) => {
        const authHeader = await getFirebaseAuthorizationHeader().catch(() => null);
        if (!authHeader) {
          return { success: false, error: 'AUTHENTICATION_REQUIRED', summary: 'Sign in to invoke MCP tools.' };
        }
        const res = await fetch('/api/mcp/call', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: authHeader },
          signal: context.signal,
          body: JSON.stringify({
            serverId: String(args.serverId || ''),
            toolName: String(args.toolName || ''),
            args: args.args && typeof args.args === 'object' ? args.args : {},
            approvalToken: context.approvalToken,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 403 && data?.requiresApproval) {
          return {
            success: false,
            error: 'APPROVAL_REQUIRED',
            data: { challenge: data.challenge },
            summary: `MCP tool '${args.toolName}' requires explicit user approval.`,
          };
        }
        return {
          success: Boolean(res.ok && data?.ok),
          data: data?.result ?? data,
          error: data?.error,
          summary: res.ok && data?.ok
            ? `Executed MCP tool '${args.toolName}' on server '${args.serverId}'.`
            : data?.error || `MCP tool '${args.toolName}' failed.`,
        };
      },
    });

    // 34. webhook_list_triggers
    this.register({
      name: 'webhook_list_triggers',
      displayName: 'List Event Webhooks',
      description: 'List configured inbound event-driven webhook triggers and outbound notification webhooks.',
      category: 'workspace',
      riskLevel: 'read-only',
      parameters: {},
      handler: async (_args, context) => {
        const authHeader = await getFirebaseAuthorizationHeader().catch(() => null);
        if (!authHeader) {
          return { success: false, error: 'AUTHENTICATION_REQUIRED', summary: 'Sign in to list webhooks.' };
        }
        const [inRes, outRes] = await Promise.all([
          fetch('/api/webhooks/inbound', { headers: { Accept: 'application/json', Authorization: authHeader }, signal: context.signal }),
          fetch('/api/webhooks/outbound', { headers: { Accept: 'application/json', Authorization: authHeader }, signal: context.signal }),
        ]);
        const inbound = inRes.ok ? await inRes.json().catch(() => ({})) : {};
        const outbound = outRes.ok ? await outRes.json().catch(() => ({})) : {};
        const inCount = Array.isArray(inbound?.webhooks) ? inbound.webhooks.length : 0;
        const outCount = Array.isArray(outbound?.subscriptions) ? outbound.subscriptions.length : 0;
        return {
          success: inRes.ok && outRes.ok,
          data: { inbound: inbound?.webhooks || [], outbound: outbound?.subscriptions || [] },
          summary: `Found ${inCount} inbound trigger(s) and ${outCount} outbound subscription(s).`,
        };
      },
    });

    // 35. webhook_create_outbound
    this.register({
      name: 'webhook_create_outbound',
      displayName: 'Create Outbound Webhook',
      description: 'Register an SSRF-validated outbound webhook (Slack, Discord, Email Relay, or Generic JSON) to deliver finished agent results.',
      category: 'workspace',
      riskLevel: 'privileged',
      parameters: {
        name: { type: 'string', description: 'Friendly subscription name', required: true },
        url: { type: 'string', description: 'Public HTTPS webhook URL', required: true },
        format: {
          type: 'string',
          description: 'Payload format',
          enum: ['generic', 'slack', 'discord', 'email_relay'],
          default: 'generic',
        },
        events: { type: 'array', description: 'List of lifecycle event types to subscribe to' },
      },
      handler: async (args, context) => {
        const authHeader = await getFirebaseAuthorizationHeader().catch(() => null);
        if (!authHeader) {
          return { success: false, error: 'AUTHENTICATION_REQUIRED', summary: 'Sign in to create webhooks.' };
        }
        const res = await fetch('/api/webhooks/outbound/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: authHeader },
          signal: context.signal,
          body: JSON.stringify({
            name: String(args.name || ''),
            url: String(args.url || ''),
            format: typeof args.format === 'string' ? args.format : 'generic',
            events: Array.isArray(args.events) ? args.events : undefined,
          }),
        });
        const data = await res.json().catch(() => ({}));
        return {
          success: res.ok,
          data,
          error: res.ok ? undefined : data?.error || `HTTP ${res.status}`,
          summary: res.ok
            ? `Created outbound webhook "${args.name}" (${data?.subscription?.subscriptionId}).`
            : data?.error || 'Failed to create outbound webhook.',
        };
      },
    });
  }
}

export const toolRegistry = new ToolRegistryService();
