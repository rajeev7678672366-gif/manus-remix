/**
 * Shared "open app" shortcut used by every chat/voice entry point.
 *
 * Simple, explicit app commands are answered locally on-device without an AI
 * round trip (and, critically, never claim success without the native result):
 *  - launch commands ("Open YouTube", "YouTube kholo") go through the
 *    `launch_android_app` tool, which re-verifies the user command and invokes
 *    the native launcher.
 *  - install-status questions ("Is YouTube installed?") are answered from the
 *    device's installed-app catalog.
 *
 * Returns the user-facing summary when handled, or null to continue normal
 * chat/agent handling.
 */
import { toolRegistry } from './toolFramework';
import { isAndroidNative } from './android-native';
import { answerAndroidAppInfoQuery, parseAppLaunchRequest } from './androidAppLauncher';
import { matchVoiceCommand } from './voiceCommands';

export interface AndroidAppShortcutContext {
  userId: string;
  conversationId?: string;
}

/**
 * Workspace commands that must keep their Deku meaning on Android even when
 * their wording looks like "open <app>".
 *  - `workspace_navigate` / `workspace_task` / `workspace_ui` and device
 *    commands (camera, timer, call, SMS, battery, weather…) always win.
 *  - `open_url` site shortcuts lose only when the same words are an explicit
 *    app launch ("Open YouTube", "Open WhatsApp", "Open Chrome"): the installed
 *    Android app is opened natively instead of a web URL.
 */
function isWorkspaceCommandThatWins(text: string): boolean {
  const command = matchVoiceCommand(text);
  if (!command || !command.matched) return false;
  // Workspace navigation/task/UI commands and device shortcuts (camera, timer,
  // call, SMS, battery, weather…) keep their existing behaviour on Android.
  if (command.action !== 'open_url') return true;
  // `open_url` entries are site shortcuts (YouTube, Chrome, WhatsApp…). When the
  // wording is also an explicit app launch, the installed Android app wins, so
  // "Open YouTube" opens the YouTube app rather than a browser tab.
  const appRequest = parseAppLaunchRequest(text);
  return appRequest.kind !== 'launch';
}

/**
 * Resolves what an Android text/voice command should do locally:
 *  - `{ kind: 'app' }` → run `runAndroidAppLaunchShortcut`
 *  - `{ kind: 'info' }` → answer the install-status question
 *  - null → let the normal chat/agent/workspace command path handle it
 */
export function classifyAndroidAppDirectRequest(text: string): 'launch' | 'info' | null {
  if (!isAndroidNative()) return null;
  const trimmed = (text || '').trim();
  if (!trimmed) return null;
  const request = parseAppLaunchRequest(trimmed);
  if (request.kind === 'none') return null;
  if (isWorkspaceCommandThatWins(trimmed)) return null;
  return request.kind === 'launch' ? 'launch' : 'info';
}

/** True when the text is a launch command or an install-status question on Android. */
export function isAndroidAppDirectRequest(text: string): boolean {
  return classifyAndroidAppDirectRequest(text) !== null;
}

/**
 * Runs the local app-launch shortcut for a text/voice command.
 * Returns a summary string if handled, or null to fall through to the agent.
 */
export async function runAndroidAppLaunchShortcut(
  userCommand: string,
  context: AndroidAppShortcutContext
): Promise<string | null> {
  if (!isAndroidNative()) return null;
  const trimmedCommand = (userCommand || '').trim();
  const request = parseAppLaunchRequest(trimmedCommand);
  if (request.kind === 'none') return null;
  if (isWorkspaceCommandThatWins(trimmedCommand)) {
    // Never hijack Deku workspace navigation or a site shortcut into an app launch.
    return null;
  }

  if (request.kind === 'info') {
    try {
      const info = await answerAndroidAppInfoQuery(request.appName);
      return info?.summary || null;
    } catch {
      return null;
    }
  }

  const output = await toolRegistry.executeTool(
    'launch_android_app',
    { app_name: request.appName },
    {
      userId: context.userId,
      conversationId: context.conversationId,
      androidLaunchUserCommand: userCommand,
    }
  );

  // Prefer the honest tool summary; never synthesize "Opened X".
  return typeof output?.summary === 'string' && output.summary.trim()
    ? output.summary.trim()
    : 'Unable to open the app on this device.';
}
