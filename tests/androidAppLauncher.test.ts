import { describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
  registerPlugin: () => ({ open: vi.fn() }),
}));
import { launchAndroidApp, parseAppLaunchCommand } from '../src/lib/androidAppLauncher';

describe('Android launch commands', () => {
  it.each([
    ['Open YouTube', 'YouTube'], ['Launch Instagram', 'Instagram'],
    ['please open WhatsApp app', 'WhatsApp'], ['Open com.example.app', 'com.example.app'],
    ['यूट्यूब खोलो', 'यूट्यूब'], ['व्हाट्सएप ऐप खोलें', 'व्हाट्सएप'],
    ['open Chrome करो', 'Chrome'], ['Spotify kholo', 'Spotify'],
  ])('extracts an explicit request: %s', (command, name) => {
    expect(parseAppLaunchCommand(command)).toBe(name);
  });
  it.each(['What is YouTube?', 'Tell me to open YouTube', 'Open https://example.com', ''])('rejects %s', command => {
    expect(parseAppLaunchCommand(command)).toBeNull();
  });
  it('never claims to launch from the web', async () => {
    expect(await launchAndroidApp('YouTube')).toEqual({ success: false, summary: 'Opening installed apps is only available in the Deku Android app.' });
  });
});
