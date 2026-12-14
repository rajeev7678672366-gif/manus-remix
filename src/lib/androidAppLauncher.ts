import { Capacitor, registerPlugin } from '@capacitor/core';

type LaunchResult =
  | { status: 'launched'; label: string }
  | { status: 'not_found' | 'unavailable' }
  | { status: 'ambiguous'; matches: Array<{ label: string; packageName: string }> };

const launcher = registerPlugin<{ open(options: { name: string }): Promise<LaunchResult> }>('AppLauncher');

/** Deliberately accepts only complete, explicit launch requests, never arbitrary prose. */
export function parseAppLaunchCommand(text: string): string | null {
  const input = text.trim().replace(/[.!?।]+\s*$/, '').trim();
  const patterns = [
    /^(?:open|launch)\s+(.+?)\s+(?:करो|करें|करिए)$/iu,
    /^(?:please\s+)?(?:open|launch|start)\s+(.+?)(?:\s+(?:app|application))?$/iu,
    /^(?:कृपया\s+)?(.+?)(?:\s+ऐप)?\s+(?:खोलो|खोलें|खोलिए|खोल|चालू करो|चालू करें)$/u,
    /^(.+?)\s+(?:kholo|khol do|open karo|open kar do)$/iu,
  ];
  for (const pattern of patterns) {
    const name = input.match(pattern)?.[1]?.trim();
    if (name && name.length <= 100 && /^[\p{L}\p{M}\p{N} ._'&+()-]+$/u.test(name)) return name;
  }
  return null;
}

export async function launchAndroidApp(name: string): Promise<{ success: boolean; summary: string }> {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') {
    return { success: false, summary: 'Opening installed apps is only available in the Deku Android app.' };
  }
  try {
    const result = await launcher.open({ name });
    switch (result.status) {
      case 'launched': return { success: true, summary: `Opened ${result.label}.` };
      case 'not_found': return { success: false, summary: 'This app is not installed on your device.' };
      case 'ambiguous': return { success: false, summary: `Which app did you mean? Please say or type “Open” followed by its package ID: ${result.matches.map(m => `${m.label} (${m.packageName})`).join(', ')}.` };
      default: return { success: false, summary: 'This app could not be opened on your device.' };
    }
  } catch {
    return { success: false, summary: 'Unable to open the app on this device.' };
  }
}
