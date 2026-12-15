/**
 * Deku AI — Android app launching engine (web layer).
 *
 * This module is the single source of truth for:
 *  - parsing explicit launch / info commands (English, Hindi, Hinglish, STT noise)
 *  - normalizing app names and aliases
 *  - duplicate-command suppression
 *  - translating the native `AppLauncher` plugin result into a safe result
 *
 * The native side (`android-native/launcher/*`) performs the real discovery,
 * resolution and Intent launch. This layer never pretends an app opened: if the
 * platform is not Android native, or the plugin does not answer, it returns an
 * honest failure. `parseAppLaunchCommand`, `launchAndroidApp` and
 * `parseAppLaunchRequest` keep their existing export contracts.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import { isAndroidNative } from './android-native';

/** Wire shape returned by the native AppLauncher plugin. */
export interface NativeLaunchResult {
  status?: 'launched' | 'not_found' | 'not_launchable' | 'ambiguous' | 'unavailable' | 'invalid_request' | string;
  richStatus?: string;
  success?: boolean;
  alreadyLaunching?: boolean;
  label?: string | null;
  appName?: string | null;
  packageName?: string | null;
  errorCode?: string | null;
  message?: string | null;
  confidence?: number | null;
  resolvedBy?: string | null;
  matches?: Array<{ label: string; packageName: string; confidence?: number }>;
  suggestions?: string[];
}

export interface NativeAppInfoResult {
  status?: 'installed' | 'not_installed' | 'not_launchable' | 'ambiguous' | string;
  success?: boolean;
  label?: string | null;
  appName?: string | null;
  packageName?: string | null;
  confidence?: number | null;
  resolvedBy?: string | null;
  errorCode?: string | null;
  message?: string | null;
  matches?: Array<{ label: string; packageName: string }>;
}

interface AppLauncherPlugin {
  open(options: { name: string; userCommand?: string; commandId?: string }): Promise<NativeLaunchResult>;
  find(options: { name: string }): Promise<NativeAppInfoResult>;
  isInstalled(options: { name: string }): Promise<{ installed: boolean }>;
  getLaunchableApps(): Promise<{ apps: Array<{ label: string; packageName: string }> }>;
}

// Reuse one plugin proxy object. When the app runs in a browser the proxy is
// inert, and every caller checks `isAndroidNative()` before invoking it.
const launcher = registerPlugin<AppLauncherPlugin>('AppLauncher');

/** Structured result the agent tool and chat shortcut both consume. */
export interface AppLaunchToolResult {
  success: boolean;
  status:
    | 'launched'
    | 'already_launching'
    | 'installed'
    | 'not_installed'
    | 'not_launchable'
    | 'ambiguous'
    | 'invalid_request'
    | 'unavailable'
    | 'cancelled'
    | 'timeout'
    | 'error';
  summary: string;
  appName?: string;
  packageName?: string;
  errorCode?: string;
  candidates?: Array<{ label: string; packageName: string }>;
  suggestions?: string[];
  data: {
    success: boolean;
    status: string;
    app_name: string | null;
    package_name: string | null;
    error: string | null;
    candidates?: string[];
    suggestions?: string[];
  };
}

export const APP_LAUNCH_NOT_ANDROID_SUMMARY =
  'Opening installed apps is only available in the Deku Android app.';

const WEB_UNAVAILABLE_RESULT = Object.freeze({
  success: false,
  summary: APP_LAUNCH_NOT_ANDROID_SUMMARY,
});

// ---------------------------------------------------------------------------
// Command parsing (text + voice)
// ---------------------------------------------------------------------------

const MAX_APP_NAME_LENGTH = 100;
const ALLOWED_TARGET_PATTERN = /^[\p{L}\p{M}\p{N} ._'&+()-]+$/u;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f-\u009f]/;

const QUESTION_PREFIX = /^(?:is|are|was|were|do|does|did|should|what|which|where|when|who|whom|whose|why|how)\b/i;
const POLITE_REQUEST_PREFIX =
  /^(?:hey[\s,:!]+deku[\s,:!]+|ok[\s,:!]+deku[\s,:!]+|deku[\s,:!]+)?(?:please[\s,]+|pls[\s,]+)?(?:can|could|would|will)[\s,]+you[\s,]+(?:please[\s,]+)?(?:open|launch|start|run|fire\s+up|bring\s+up|kholo|chalao|chalu\s+karo|खोलो|खोल\s+दो|खोलें|चलाओ|चालू\s+करो)\b/i;
const HOW_QUESTION = /(?:\bhow\b|\bkaise\b|कैसे)/i;

/** Installation-status questions ("Is YouTube installed?") — answered from device state, never launched. */
const INSTALL_INFO_PATTERNS: RegExp[] = [
  /^(?:is|are)\s+(.+?)\s+(?:installed|available|present|there|on\s+this\s+(?:phone|device))$/i,
  /^(?:do\s+i\s+have|have\s+i\s+got)\s+(.+?)(?:\s+(?:installed|on\s+my\s+phone|on\s+this\s+phone|on\s+this\s+device))?$/i,
  /^(.+?)\s+(?:इंस्टॉल\s+है\s+क्या|इंस्टॉल\.?\s+है\s+क्या|इन्स्टॉल\s+है\s+क्या)$/i,
  /^(.+?)\s+(?:installed\s+hai\s+kya|install\s+hai\s+kya)$/i,
];

/** General knowledge questions ("Tell me about Instagram", "What is YouTube?") — normal chat, never launched. */
const GENERAL_QUESTION_PATTERNS: RegExp[] = [
  /^(?:what\s+is|what's|whats|tell\s+me\s+about|tell\s+me\s+regarding|describe|explain|who\s+owns)\s+(.+)$/i,
  /^(.+?)\s+(?:के\s+बारे\s+में\s+बताओ|ke\s+baare\s+mein\s+batao|ke\s+bare\s+me\s+batao)$/i,
];

const TRAILING_ACTION = new RegExp(
  '(?:\\s+(?:app|application|कृपया|जरा|ज़रा|ऐप|ऐप्स))*\\s+(?:खोलो|खोलें|खोलिए|खोल\\s+दो|खोल\\s+दूँ|खोल\\s+दूं|चालू\\s+करो|चालू\\s+कर\\s+दो|चालू\\s+कर\\s+दें|चालू\\s+कर\\s+दूँ|चलाओ|चलाएं|चलाएँ|ओपन\\s+करो|ओपन\\s+कर\\s+दो|स्टार्ट\\s+करो|open\\s+करो|open\\s+कर\\s+दो|kholo|khol\\s+do|khol\\s+de|khol\\s+dein|chalao|chala\\s+do|chalu\\s+karo|chalu\\s+kar\\s+do|open\\s+karo|open\\s+kar\\s+do|start\\s+karo|start\\s+kar\\s+do|launch\\s+karo|launch\\s+kar\\s+do|on\\s+karo)$',
  'iu'
);

const LEADING_ACTION = new RegExp(
  '^(?:hey[\\s,:!]+deku[\\s,:!]+|ok[\\s,:!]+deku[\\s,:!]+|deku[\\s,:!]+)?(?:please[\\s,]+|pls[\\s,]+|kindly[\\s,]+)?(?:can[\\s,]+you[\\s,]+|could[\\s,]+you[\\s,]+|would[\\s,]+you[\\s,]+)?(?:please[\\s,]+)?(?:open|launch|start|run|fire\\s+up|bring\\s+up|switch\\s+to|go\\s+to|kholo|khol\\s+do|chalao|chalu\\s+karo|open\\s+karo|launch\\s+karo|खोलो|खोल\\s+दो|खोलें|चलाओ|चालू\\s+करो|ओपन\\s+करो)[\\s,]+(?:the\\s+|my\\s+)?',
  'iu'
);

const MIDDLE_HELPER = /^(.+?)\s+(?:करो|करें|करिए)$/u;
const HINDI_HELPER_SUFFIX = /\s+(?:करो|करें|करिए|कर\s+दो|कर\s+दें|kar\s+do|karo|kro|kro\s+na)$/iu;
const LEADING_POLITE_PREFIX =
  /^(?:(?:hey|ok|okay|hi|hello)[\s,:!]+deku[\s,:!]+|deku[\s,:!]+)?(?:please|pls|kindly|kripya|kirpya|krupya|कृपया|जरा|ज़रा|zara|thoda|थोड़ा|थोडा)[\s,]+/iu;
const LEADING_THE_PREFIX = /^(?:the|my|our)\s+/i;
const TRAILING_APP_SUFFIX = /\s+(?:app|application|ऐप|ऐप्स)$/iu;
const URL_SCHEME_PATTERN = /^(?:https?:\/\/|www\.)/i;
const NON_LAUNCH_CLAUSE = /\b(?:and|then|aur|फिर|और)\b/i;
const EXTRA_INSTRUCTION_WORDS = /\b(?:search|play|find|send|call|message|type|watch|download|install|buy|scroll|click)\b/i;
const LAUNCH_VERB_REMAINDER = /(?:खोलो|खोलें|खोलिए|खोल|चालू|चलाओ|चलाएं|kholo|khol\s+do|chalao|chalu\s+karo|open\s+karo|open\s+kar\s+do|launch\s+karo|start\s+karo)/i;

const STT_LEADING_FILLERS = /^(?:uh|um|umm|hmm|ok|okay|so|now|hey|hi|hello|deku)[\s,.:!]+/i;

function stripTrailingPunctuation(value: string): string {
  return value.replace(/[.!?।？]+$/g, '').trim();
}

function cleanAppName(raw: string): string | null {
  if (!raw) return null;
  let name = raw.trim();
  // Collapse internal whitespace.
  name = name.replace(/\s+/g, ' ');
  name = name.replace(LEADING_THE_PREFIX, '').trim();
  name = name.replace(TRAILING_APP_SUFFIX, '').trim();
  if (!name || name.length > MAX_APP_NAME_LENGTH) return null;
  if (CONTROL_CHAR_PATTERN.test(name)) return null;
  if (!ALLOWED_TARGET_PATTERN.test(name)) return null;
  if (LAUNCH_VERB_REMAINDER.test(name)) return null;
  // A whole sentence is never an app name.
  if (name.split(/\s+/).length > 6) return null;
  return name;
}

/**
 * True when the text is a question / info request about an app rather than a
 * launch command ("Is YouTube installed?", "Tell me about Instagram").
 */
export function isAppInfoQuery(text: string): boolean {
  const original = (text || '').trim();
  if (!original) return false;
  const stripped = stripTrailingPunctuation(original);
  if (!stripped) return false;
  // "Can you open YouTube?" is a polite launch request, not an information question.
  if (POLITE_REQUEST_PREFIX.test(stripped)) return false;
  // "How do I open Chrome" / "YouTube कैसे खोलें?" are questions even though they
  // end with a launch verb.
  if (HOW_QUESTION.test(stripped)) return true;
  // Explicit launch verbs always win, even if the transcript ended with "?" due to STT.
  if (TRAILING_ACTION.test(stripped) || LEADING_ACTION.test(stripped)) return false;
  if (INSTALL_INFO_PATTERNS.some((p) => p.test(stripped) || p.test(original))) return true;
  if (GENERAL_QUESTION_PATTERNS.some((p) => p.test(stripped) || p.test(original))) return true;
  if (/[?？]$/.test(original)) return true;
  if (QUESTION_PREFIX.test(stripped)) return true;
  return false;
}

/** App name an installation-status request refers to ("Is YouTube installed?" → "YouTube"). */
export function parseAppInfoRequest(text: string): string | null {
  const original = (text || '').trim();
  if (!original) return null;
  const stripped = stripTrailingPunctuation(original);
  for (const pattern of INSTALL_INFO_PATTERNS) {
    const match = stripped.match(pattern);
    if (match?.[1]) {
      const name = cleanAppName(match[1].replace(LEADING_POLITE_PREFIX, ''));
      if (name) return name;
    }
  }
  return null;
}

/**
 * Deliberately accepts only complete, explicit launch requests, never arbitrary
 * prose. Keeps the original contract: returns the app name or null.
 */
export function parseAppLaunchCommand(text: string): string | null {
  const request = parseAppLaunchRequest(text);
  return request.kind === 'launch' ? request.appName : null;
}

export type AppLaunchRequest =
  | { kind: 'launch'; appName: string; source: 'text' | 'voice' }
  | { kind: 'info'; appName: string }
  | { kind: 'none' };

/**
 * Parses a text or voice transcript into a launch request, an info request, or
 * nothing. Launch parsing deliberately rejects questions and multi-step
 * commands such as "Open YouTube and search for cricket highlights".
 */
export function parseAppLaunchRequest(text: string, options: { source?: 'text' | 'voice' } = {}): AppLaunchRequest {
  const original = (text || '').trim();
  if (!original || CONTROL_CHAR_PATTERN.test(original)) return { kind: 'none' };
  const source = options.source || 'text';

  const evaluate = (input: string): AppLaunchRequest => {
    if (isAppInfoQuery(input)) {
      // Only installation-status questions become info requests; general questions
      // ("Tell me about Instagram") stay normal agent chat.
      const infoName = parseAppInfoRequest(input);
      return infoName ? { kind: 'info', appName: infoName } : { kind: 'none' };
    }
    const launchName = parseLaunchNameFromText(input);
    if (launchName) return { kind: 'launch', appName: launchName, source };
    return { kind: 'none' };
  };

  const direct = evaluate(original);
  if (direct.kind !== 'none') return direct;

  // Speech-to-text often prefixes fillers ("uh, um, okay, hey Deku"). Strip them
  // and retry once so spoken launch commands survive transcription noise.
  let stripped = original;
  for (let i = 0; i < 3; i++) {
    const next = stripped.replace(STT_LEADING_FILLERS, '').trim();
    if (!next || next === stripped) break;
    stripped = next;
  }
  if (stripped !== original) {
    const retry = evaluate(stripped);
    if (retry.kind !== 'none') return retry;
  }
  return direct;
}

function parseLaunchNameFromText(text: string): string | null {
  const cleaned = stripTrailingPunctuation(text);
  if (!cleaned) return null;
  if (URL_SCHEME_PATTERN.test(cleaned)) return null;
  if (NON_LAUNCH_CLAUSE.test(cleaned) && EXTRA_INSTRUCTION_WORDS.test(cleaned)) return null;

  // 1. Trailing-verb forms: "YouTube kholo", "YouTube खोलो", "YouTube chalao".
  const trailing = cleaned.match(TRAILING_ACTION);
  if (trailing && trailing.index !== undefined && trailing.index > 0) {
    let prefix = cleaned.slice(0, trailing.index).trim();
    prefix = prefix.replace(new RegExp(LEADING_POLITE_PREFIX.source, 'giu'), '').trim();
    const nestedLeading = prefix.match(LEADING_ACTION);
    if (nestedLeading) {
      prefix = prefix.slice(nestedLeading[0].length).trim();
    }
    const candidate = cleanAppName(prefix);
    if (candidate) return candidate;
  }

  // 2. "open Chrome करो" / "launch Spotify कर दो".
  const middle = cleaned.match(MIDDLE_HELPER);
  if (middle?.[1]) {
    const body = middle[1].trim();
    const leading = body.match(LEADING_ACTION);
    if (leading) {
      const candidate = cleanAppName(body.slice(leading[0].length).trim());
      if (candidate) return candidate;
    }
  }

  // 3. Leading-verb forms: "open YouTube", "launch Instagram", "please open WhatsApp app".
  const leading = cleaned.match(LEADING_ACTION);
  if (leading) {
    let rest = cleaned.slice(leading[0].length).trim();
    rest = rest.replace(new RegExp(HINDI_HELPER_SUFFIX.source, 'giu'), '').trim();
    rest = rest.replace(TRAILING_APP_SUFFIX, '').trim();
    const candidate = cleanAppName(rest);
    if (candidate) return candidate;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Duplicate-command guard (short-lived, per web page)
// ---------------------------------------------------------------------------

interface RecentLaunch {
  key: string;
  at: number;
}

const recentLaunches: RecentLaunch[] = [];
const DUPLICATE_WINDOW_MS = 2500;
const MAX_RECENT = 8;

function recentKey(appName: string): string {
  return appName.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Returns true when the same app was requested within the short window. */
function isRecentDuplicate(appName: string, commandId?: string): boolean {
  const now = Date.now();
  const key = recentKey(appName);
  const withinWindow = (entry: RecentLaunch) => now - entry.at >= 0 && now - entry.at < DUPLICATE_WINDOW_MS;
  if (commandId && recentLaunches.some((entry) => entry.key === `id:${commandId}` && withinWindow(entry))) {
    return true;
  }
  return recentLaunches.some((entry) => entry.key === key && withinWindow(entry));
}

function rememberLaunch(appName: string, commandId?: string): void {
  const now = Date.now();
  const key = recentKey(appName);
  if (commandId) recentLaunches.push({ key: `id:${commandId}`, at: now });
  recentLaunches.push({ key, at: now });
  while (recentLaunches.length > MAX_RECENT) recentLaunches.shift();
}

/** Test seam: clears the in-memory duplicate window. */
export function __resetAppLaunchHistoryForTests(): void {
  recentLaunches.length = 0;
}

// ---------------------------------------------------------------------------
// Native result mapping
// ---------------------------------------------------------------------------

function buildToolResult(
  status: AppLaunchToolResult['status'],
  summary: string,
  extra: Partial<Omit<AppLaunchToolResult, 'success' | 'status' | 'summary' | 'data'>> = {},
  dataOverrides: Partial<AppLaunchToolResult['data']> = {}
): AppLaunchToolResult {
  const success = status === 'launched' || status === 'already_launching' || status === 'installed';
  const data = {
    success,
    status,
    app_name: extra.appName ?? null,
    package_name: extra.packageName ?? null,
    error: extra.errorCode ?? null,
    ...(extra.candidates?.length ? { candidates: extra.candidates.map((c) => c.label) } : {}),
    ...(extra.suggestions?.length ? { suggestions: extra.suggestions } : {}),
    ...dataOverrides,
  };
  return { success, status, summary, ...extra, data };
}

function mapNativeLaunchResult(output: NativeLaunchResult, requestedAppName: string): AppLaunchToolResult {
  const status = output.richStatus || output.status || 'unavailable';
  const label = (output.label || output.appName || '').trim();
  const packageName = output.packageName || undefined;
  const candidates = output.matches?.map((m) => ({ label: m.label, packageName: m.packageName }));

  // "launched" / "already_launching" both mean the OS accepted a launch intent.
  if (status === 'launched' || status === 'already_launching' || (output.status === 'launched' && output.success !== false)) {
    const isDuplicate = status === 'already_launching' || output.alreadyLaunching === true;
    const name = label || requestedAppName;
    return buildToolResult(
      isDuplicate ? 'already_launching' : 'launched',
      isDuplicate ? `${name} is already opening.` : `Opened ${name}.`,
      { appName: name, packageName },
    );
  }

  if (status === 'ambiguous' || output.status === 'ambiguous') {
    const labels = candidates?.map((c) => c.label) || [];
    return buildToolResult(
      'ambiguous',
      labels.length > 0
        ? `More than one installed app matches “${requestedAppName}”: ${labels.join(', ')}. Which one did you mean?`
        : `More than one installed app matches “${requestedAppName}”. Which one did you mean?`,
      { candidates, errorCode: output.errorCode || 'AMBIGUOUS_APP' },
    );
  }

  if (status === 'not_launchable' || output.status === 'not_launchable') {
    const name = label || requestedAppName;
    return buildToolResult(
      'not_launchable',
      `${name} is installed but cannot be opened because it has no launch screen.`,
      { appName: name, packageName, errorCode: output.errorCode || 'NOT_LAUNCHABLE' },
    );
  }

  if (status === 'invalid_request' || output.status === 'invalid_request') {
    return buildToolResult('invalid_request', `“${requestedAppName}” is not a valid app name.`, {
      errorCode: output.errorCode || 'INVALID_REQUEST',
    });
  }

  if (status === 'timeout') {
    return buildToolResult('timeout', `Opening ${label || requestedAppName} timed out. Please try again.`, {
      errorCode: output.errorCode || 'TIMEOUT',
    });
  }

  if (status === 'cancelled') {
    return buildToolResult('cancelled', `Opening ${label || requestedAppName} was cancelled.`, {
      errorCode: output.errorCode || 'CANCELLED',
    });
  }

  if (output.status === 'not_found' || status === 'not_installed') {
    const suggestions = output.suggestions && output.suggestions.length > 0 ? output.suggestions : undefined;
    return buildToolResult(
      'not_installed',
      `${requestedAppName} isn't installed on this device. It was not opened.`,
      { errorCode: output.errorCode || 'NOT_INSTALLED', suggestions },
    );
  }

  if (status === 'error' || output.errorCode === 'INTERNAL_ERROR') {
    return buildToolResult('error', `Unable to open ${requestedAppName} on this device.`, {
      errorCode: output.errorCode || 'INTERNAL_ERROR',
    });
  }

  return buildToolResult('unavailable', `${requestedAppName} could not be opened on this device.`, {
    errorCode: output.errorCode || 'UNAVAILABLE',
  });
}

// ---------------------------------------------------------------------------
// Public API (used by toolFramework, useAgentTask and the voice pipeline)
// ---------------------------------------------------------------------------

/**
 * Launch an installed Android app by name through the native bridge.
 * Preserves the original `{ success, summary }` contract for callers that only
 * need a short user-facing summary.
 */
export async function launchAndroidApp(
  name: string,
  context: { userCommand?: string; commandId?: string } = {}
): Promise<{ success: boolean; summary: string }> {
  const result = await launchAndroidAppDetailed(name, context);
  return { success: result.success, summary: result.summary };
}

/** Same as `launchAndroidApp` but returns the structured tool result. */
export async function launchAndroidAppDetailed(
  name: string,
  context: { userCommand?: string; commandId?: string } = {}
): Promise<AppLaunchToolResult> {
  if (!isAndroidNative()) {
    return buildToolResult('unavailable', WEB_UNAVAILABLE_RESULT.summary, { errorCode: 'UNSUPPORTED_PLATFORM' });
  }
  const requestedAppName = (name || '').trim();
  if (!requestedAppName || requestedAppName.length > MAX_APP_NAME_LENGTH || CONTROL_CHAR_PATTERN.test(requestedAppName)) {
    return buildToolResult('invalid_request', 'That app name is not valid.', { errorCode: 'INVALID_REQUEST' });
  }

  if (isRecentDuplicate(requestedAppName, context.commandId)) {
    return buildToolResult('already_launching', `${requestedAppName} is already opening.`, {
      appName: requestedAppName,
      errorCode: 'DUPLICATE_COMMAND',
    });
  }

  const timeoutMs = 8000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = await Promise.race([
      launcher.open({
        name: requestedAppName,
        ...(context.userCommand ? { userCommand: context.userCommand } : {}),
        ...(context.commandId ? { commandId: context.commandId } : {}),
      }),
      new Promise<NativeLaunchResult>((resolve) => {
        timer = setTimeout(() => resolve({ status: 'error', errorCode: 'TIMEOUT', message: 'timeout' }), timeoutMs);
      }),
    ]);
    const mapped = mapNativeLaunchResult(result || {}, requestedAppName);
    if (mapped.success) {
      rememberLaunch(requestedAppName, context.commandId);
    }
    return mapped;
  } catch {
    return buildToolResult('error', 'Unable to open the app on this device.', { errorCode: 'NATIVE_ERROR' });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Internal lookup: is the named app installed? Never launches anything. */
export async function isAndroidAppInstalled(name: string): Promise<boolean> {
  if (!isAndroidNative() || !name?.trim()) return false;
  try {
    const result = await launcher.isInstalled({ name: name.trim() });
    return Boolean(result?.installed);
  } catch {
    return false;
  }
}

/** Internal lookup: resolve an app name to installed metadata without launching. */
export async function findAndroidApp(name: string): Promise<NativeAppInfoResult | null> {
  if (!isAndroidNative() || !name?.trim()) return null;
  try {
    const result = await launcher.find({ name: name.trim() });
    return result || null;
  } catch {
    return null;
  }
}

/** Internal lookup: list launchable apps visible to Deku. No new UI screen. */
export async function getInstalledAndroidApps(): Promise<Array<{ label: string; packageName: string }>> {
  if (!isAndroidNative()) return [];
  try {
    const result = await launcher.getLaunchableApps();
    const apps = Array.isArray(result?.apps) ? result.apps : [];
    return apps.filter(
      (a) => a && typeof a.label === 'string' && a.label.trim().length > 0 && typeof a.packageName === 'string' && a.packageName.trim().length > 0
    );
  } catch {
    return [];
  }
}

/** User-facing answer for an information request such as "Is YouTube installed?". */
export async function answerAndroidAppInfoQuery(appName: string): Promise<AppLaunchToolResult | null> {
  const result = await findAndroidApp(appName);
  if (!result) return null;
  const label = (result.label || result.appName || appName).trim();
  if (result.status === 'installed') {
    return buildToolResult('installed', `${label} is installed on this device.`, {
      appName: label,
      packageName: result.packageName || undefined,
    });
  }
  if (result.status === 'not_launchable') {
    return buildToolResult('not_launchable', `${label} is installed but has no launch screen.`, {
      appName: label,
      packageName: result.packageName || undefined,
    });
  }
  if (result.status === 'ambiguous') {
    const labels = (result.matches || []).map((m) => m.label);
    return buildToolResult('ambiguous', `More than one installed app matches “${appName}”: ${labels.join(', ')}.`, {
      candidates: result.matches?.map((m) => ({ label: m.label, packageName: m.packageName })),
    });
  }
  return buildToolResult('not_installed', `${label} isn't installed on this device.`);
}

let launchSequence = 0;
/** Unique id for a single launch attempt (used by the duplicate guard). */
export function nextAppLaunchCommandId(): string {
  launchSequence += 1;
  return `applaunch_${Date.now()}_${launchSequence}`;
}
