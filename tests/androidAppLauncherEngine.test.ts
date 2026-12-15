import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mock the Capacitor layer as an Android native shell whose AppLauncher plugin
// is a controllable spy, so launch → tool → summary wiring is exercised for real.
const nativeSpies = vi.hoisted(() => ({
  open: vi.fn(),
  find: vi.fn(),
  isInstalled: vi.fn(),
  getLaunchableApps: vi.fn(),
  isNative: true,
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => nativeSpies.isNative,
    getPlatform: () => (nativeSpies.isNative ? 'android' : 'web'),
  },
  registerPlugin: (name: string) => {
    if (name === 'AppLauncher') {
      return {
        open: nativeSpies.open,
        find: nativeSpies.find,
        isInstalled: nativeSpies.isInstalled,
        getLaunchableApps: nativeSpies.getLaunchableApps,
      };
    }
    return { open: vi.fn() };
  },
}));

vi.mock('../src/lib/firebaseAuthorization', () => ({
  getFirebaseAuthorizationHeader: async () => null,
}));

import {
  __resetAppLaunchHistoryForTests,
  answerAndroidAppInfoQuery,
  findAndroidApp,
  getInstalledAndroidApps,
  isAndroidAppInstalled,
  isAppInfoQuery,
  launchAndroidApp,
  launchAndroidAppDetailed,
  parseAppInfoRequest,
  parseAppLaunchCommand,
  parseAppLaunchRequest,
} from '../src/lib/androidAppLauncher';
import {
  classifyAndroidAppDirectRequest,
  isAndroidAppDirectRequest,
  runAndroidAppLaunchShortcut,
} from '../src/lib/androidAppLaunchShortcut';
import { toolRegistry } from '../src/lib/toolFramework';

const openMock = nativeSpies.open as unknown as ReturnType<typeof vi.fn>;
const findMock = nativeSpies.find as unknown as ReturnType<typeof vi.fn>;
const isInstalledMock = nativeSpies.isInstalled as unknown as ReturnType<typeof vi.fn>;
const launchableMock = nativeSpies.getLaunchableApps as unknown as ReturnType<typeof vi.fn>;

const LAUNCHED_YOUTUBE = {
  status: 'launched',
  richStatus: 'launched',
  success: true,
  label: 'YouTube',
  appName: 'YouTube',
  packageName: 'com.google.android.youtube',
  errorCode: null,
};

beforeEach(() => {
  nativeSpies.isNative = true;
  __resetAppLaunchHistoryForTests();
  openMock.mockReset();
  findMock.mockReset();
  isInstalledMock.mockReset();
  launchableMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('App launch command parsing — English, Hindi, Hinglish', () => {
  it.each([
    ['Open YouTube', 'YouTube'],
    ['open youtube', 'youtube'],
    ['Launch Instagram', 'Instagram'],
    ['Start Spotify', 'Spotify'],
    ['please open WhatsApp app', 'WhatsApp'],
    ['Hey Deku, open YouTube.', 'YouTube'],
    ['Can you open YouTube?', 'YouTube'],
    ['Open com.example.app', 'com.example.app'],
    ['Fire up Chrome', 'Chrome'],
  ])('parses English launch "%s"', (command, appName) => {
    expect(parseAppLaunchCommand(command)).toBe(appName);
  });

  it.each([
    ['यूट्यूब खोलो', 'यूट्यूब'],
    ['व्हाट्सएप ऐप खोलें', 'व्हाट्सएप'],
    ['कृपया स्पॉटिफाई चालू करो', 'स्पॉटिफाई'],
    ['इंस्टाग्राम ऐप खोल दो', 'इंस्टाग्राम'],
    ['open Chrome करो', 'Chrome'],
    ['Spotify kholo', 'Spotify'],
    ['YouTube chalao', 'YouTube'],
    ['YouTube चलाओ', 'YouTube'],
    ['WhatsApp chalu karo', 'WhatsApp'],
    ['Instagram open kar do', 'Instagram'],
    ['Instagram launch karo', 'Instagram'],
    ['kripya Spotify khol do', 'Spotify'],
  ])('parses Hindi/Hinglish launch "%s"', (command, appName) => {
    expect(parseAppLaunchCommand(command)).toBe(appName);
  });

  it.each([
    'What is YouTube?',
    'Tell me to open YouTube',
    'Is YouTube installed?',
    'Is YouTube installed',
    'Tell me about Instagram',
    'Do I have Spotify on my phone?',
    'How do I open Chrome',
    'YouTube कैसे खोलें?',
    'Open https://example.com',
    'Open YouTube and search for cricket highlights',
    '',
    '   ',
  ])('never treats "%s" as a launch command', (text) => {
    expect(parseAppLaunchCommand(text)).toBeNull();
  });

  it('classifies question forms as info or normal chat, never launch', () => {
    expect(parseAppLaunchRequest('Is YouTube installed?')).toEqual({ kind: 'info', appName: 'YouTube' });
    expect(parseAppLaunchRequest('Is YouTube installed')).toEqual({ kind: 'info', appName: 'YouTube' });
    expect(parseAppLaunchRequest('Do I have WhatsApp?')).toEqual({ kind: 'info', appName: 'WhatsApp' });
    // General knowledge question stays normal chat for the agent, not an app action.
    expect(parseAppLaunchRequest('Tell me about Instagram')).toEqual({ kind: 'none' });
    expect(parseAppLaunchRequest('What is YouTube?')).toEqual({ kind: 'none' });
    expect(isAppInfoQuery('Tell me about Instagram')).toBe(true);
    expect(isAppInfoQuery('YouTube kholo')).toBe(false);
    expect(parseAppInfoRequest('Is YouTube installed?')).toBe('YouTube');
  });

  it('accepts an STT-noisy transcript but ignores filler-only and empty transcripts', () => {
    expect(parseAppLaunchRequest('uh, um, open YouTube', { source: 'voice' })).toEqual({
      kind: 'launch',
      appName: 'YouTube',
      source: 'voice',
    });
    // Voice auto-submit reaches the chat path as plain text, so fillers are stripped there too.
    expect(parseAppLaunchRequest('uh, um, open YouTube')).toEqual({
      kind: 'launch',
      appName: 'YouTube',
      source: 'text',
    });
    expect(parseAppLaunchRequest('okay, hey Deku, YouTube kholo')).toEqual({
      kind: 'launch',
      appName: 'YouTube',
      source: 'text',
    });
    expect(parseAppLaunchRequest('', { source: 'voice' })).toEqual({ kind: 'none' });
    expect(parseAppLaunchRequest('   ', { source: 'voice' })).toEqual({ kind: 'none' });
    expect(parseAppLaunchRequest('uh um', { source: 'voice' })).toEqual({ kind: 'none' });
    expect(parseAppLaunchRequest('uh uh uh')).toEqual({ kind: 'none' });
  });

  it('rejects control characters and over-long names', () => {
    expect(parseAppLaunchCommand('Open You\u0000Tube')).toBeNull();
    expect(parseAppLaunchCommand(`Open ${'a'.repeat(120)}`)).toBeNull();
  });
});

describe('Native launch result mapping', () => {
  it('maps a real native launch to the tool contract', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    const result = await launchAndroidAppDetailed('YouTube', { userCommand: 'Open YouTube' });
    expect(result.success).toBe(true);
    expect(result.status).toBe('launched');
    expect(result.summary).toBe('Opened YouTube.');
    expect(result.data).toMatchObject({
      success: true,
      status: 'launched',
      app_name: 'YouTube',
      package_name: 'com.google.android.youtube',
      error: null,
    });
    expect(openMock).toHaveBeenCalledWith(expect.objectContaining({ name: 'YouTube', userCommand: 'Open YouTube' }));
  });

  it('maps not installed without ever claiming success', async () => {
    openMock.mockResolvedValue({ status: 'not_found', richStatus: 'not_installed', success: false, errorCode: 'NOT_INSTALLED' });
    const result = await launchAndroidAppDetailed('Snapchat', { userCommand: 'Open Snapchat' });
    expect(result.success).toBe(false);
    expect(result.status).toBe('not_installed');
    expect(result.summary).toContain("isn't installed");
    expect(result.data.error).toBe('NOT_INSTALLED');
  });

  it('maps ambiguous results to a clarifying question with candidates', async () => {
    openMock.mockResolvedValue({
      status: 'ambiguous',
      richStatus: 'ambiguous',
      success: false,
      errorCode: 'AMBIGUOUS_APP',
      matches: [
        { label: 'Photos', packageName: 'com.google.android.apps.photos' },
        { label: 'Photos', packageName: 'com.vendor.photos' },
      ],
    });
    const result = await launchAndroidAppDetailed('Photos', { userCommand: 'Open Photos' });
    expect(result.success).toBe(false);
    expect(result.status).toBe('ambiguous');
    expect(result.summary).toMatch(/Which one did you mean\?/);
    expect(result.data.candidates).toEqual(['Photos', 'Photos']);
  });

  it('maps installed-but-not-launchable and invalid requests', async () => {
    openMock.mockResolvedValueOnce({ status: 'not_launchable', richStatus: 'not_launchable', label: 'Hidden App', success: false });
    const notLaunchable = await launchAndroidAppDetailed('Hidden App', { userCommand: 'Open Hidden App' });
    expect(notLaunchable.status).toBe('not_launchable');
    expect(notLaunchable.success).toBe(false);
    expect(notLaunchable.summary).toContain('cannot be opened');

    const invalid = await launchAndroidAppDetailed('   ', { userCommand: 'Open X' });
    expect(invalid.status).toBe('invalid_request');
    expect(openMock).toHaveBeenCalledTimes(1);
  });

  it('maps native exceptions to an honest failure', async () => {
    openMock.mockRejectedValue(new Error('bridge down'));
    const result = await launchAndroidAppDetailed('Chrome', { userCommand: 'Open Chrome' });
    expect(result.success).toBe(false);
    expect(result.status).toBe('error');
    expect(result.summary).not.toMatch(/Opened/);
  });

  it('keeps the legacy { success, summary } export shape', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    const legacy = await launchAndroidApp('YouTube');
    expect(legacy).toEqual({ success: true, summary: 'Opened YouTube.' });
  });

  it('suppresses duplicate rapid launch commands and reports already_launching', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    const first = await launchAndroidAppDetailed('YouTube', { userCommand: 'Open YouTube', commandId: 'same-1' });
    const second = await launchAndroidAppDetailed('YouTube', { userCommand: 'Open YouTube', commandId: 'same-1' });
    expect(first.status).toBe('launched');
    expect(second.success).toBe(true);
    expect(second.status).toBe('already_launching');
    expect(second.summary).toContain('already opening');
    expect(openMock).toHaveBeenCalledTimes(1);
  });

  it('allows launching another app right after a different one', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    await launchAndroidAppDetailed('YouTube');
    const other = await launchAndroidAppDetailed('WhatsApp');
    expect(other.status).toBe('launched');
    expect(openMock).toHaveBeenCalledTimes(2);
  });

  it('reports a timeout instead of hanging forever', async () => {
    vi.useFakeTimers();
    openMock.mockImplementation(() => new Promise(() => {}));
    const promise = launchAndroidAppDetailed('Chrome', { userCommand: 'Open Chrome' });
    await vi.advanceTimersByTimeAsync(8500);
    const result = await promise;
    expect(result.success).toBe(false);
    expect(result.status).toBe('error');
    expect(result.data.error).toBe('TIMEOUT');
  });
});

describe('Web platform honesty', () => {
  it('never claims to launch from the web', async () => {
    nativeSpies.isNative = false;
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    expect(await launchAndroidApp('YouTube')).toEqual({
      success: false,
      summary: 'Opening installed apps is only available in the Deku Android app.',
    });
    expect(openMock).not.toHaveBeenCalled();
    const detailed = await launchAndroidAppDetailed('YouTube');
    expect(detailed.status).toBe('unavailable');
    expect(detailed.success).toBe(false);
  });

  it('returns safe empty values for lookups on web', async () => {
    nativeSpies.isNative = false;
    expect(await isAndroidAppInstalled('YouTube')).toBe(false);
    expect(await findAndroidApp('YouTube')).toBeNull();
    expect(await getInstalledAndroidApps()).toEqual([]);
  });
});

describe('Internal app-info functions', () => {
  it('answers install-status questions from the device catalog', async () => {
    findMock.mockResolvedValue({
      status: 'installed',
      success: true,
      label: 'YouTube',
      packageName: 'com.google.android.youtube',
    });
    const answer = await answerAndroidAppInfoQuery('YouTube');
    expect(answer?.summary).toBe('YouTube is installed on this device.');
    expect(findMock).toHaveBeenCalledWith({ name: 'YouTube' });

    findMock.mockResolvedValue({ status: 'not_installed', success: false });
    const missing = await answerAndroidAppInfoQuery('Snapchat');
    expect(missing?.summary).toBe("Snapchat isn't installed on this device.");
  });

  it('lists launchable apps and checks installation status', async () => {
    launchableMock.mockResolvedValue({
      apps: [
        { label: 'YouTube', packageName: 'com.google.android.youtube' },
        { label: 'WhatsApp', packageName: 'com.whatsapp' },
        { label: '', packageName: 'broken' },
      ],
    });
    isInstalledMock.mockResolvedValue({ installed: true });
    expect(await getInstalledAndroidApps()).toEqual([
      { label: 'YouTube', packageName: 'com.google.android.youtube' },
      { label: 'WhatsApp', packageName: 'com.whatsapp' },
    ]);
    expect(await isAndroidAppInstalled('YouTube')).toBe(true);
    isInstalledMock.mockResolvedValue({ installed: false });
    expect(await isAndroidAppInstalled('Snapchat')).toBe(false);
    expect(await isAndroidAppInstalled('')).toBe(false);
  });
});

describe('launch_android_app tool', () => {
  const context = (userCommand?: string) => ({
    userId: 'usr_test',
    conversationId: 'task_1',
    ...(userCommand !== undefined ? { androidLaunchUserCommand: userCommand } : {}),
  });

  it('is registered with an app_name parameter and keeps the legacy alias', () => {
    const tool = toolRegistry.getTool('launch_android_app');
    expect(tool).toBeDefined();
    expect(tool?.category).toBe('android');
    expect(tool?.riskLevel).toBe('moderate');
    expect(tool?.parameters.app_name?.required).toBe(true);
    expect(tool?.parameters.name).toBeUndefined();
    expect(toolRegistry.getTool('open_android_app')).toBeDefined();
  });

  it('launches only after verifying the original user command', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    const output = await toolRegistry.executeTool(
      'launch_android_app',
      { app_name: 'YouTube' },
      context('Open YouTube'),
    );
    expect(output.success).toBe(true);
    expect(output.summary).toBe('Opened YouTube.');
    expect(output.data).toMatchObject({
      success: true,
      status: 'launched',
      app_name: 'YouTube',
      package_name: 'com.google.android.youtube',
      error: null,
    });
    expect(openMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a model-invented app name that the user did not ask for', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    const output = await toolRegistry.executeTool(
      'launch_android_app',
      { app_name: 'Settings' },
      context('Open YouTube'),
    );
    expect(output.success).toBe(false);
    expect(output.error).toBe('APP_NAME_MISMATCH');
    expect(output.data?.status).toBe('invalid_request');
    expect(openMock).not.toHaveBeenCalled();
  });

  it('rejects tool calls with no user command (untrusted source)', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    const output = await toolRegistry.executeTool('launch_android_app', { app_name: 'YouTube' }, context());
    expect(output.success).toBe(false);
    expect(output.error).toBe('UNTRUSTED_SOURCE');
    expect(openMock).not.toHaveBeenCalled();
  });

  it('refuses to launch when the user asked a question', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    const output = await toolRegistry.executeTool(
      'launch_android_app',
      { app_name: 'YouTube' },
      context('Is YouTube installed?'),
    );
    expect(output.success).toBe(false);
    expect(output.error).toBe('INFO_REQUEST');
    expect(openMock).not.toHaveBeenCalled();
  });

  it('requires an app name argument', async () => {
    const missing = await toolRegistry.executeTool('launch_android_app', {}, context('Open YouTube'));
    expect(missing.success).toBe(false);
    expect(String(missing.error)).toMatch(/app_name/);
    const blank = await toolRegistry.executeTool('launch_android_app', { app_name: '   ' }, context('Open YouTube'));
    expect(blank.success).toBe(false);
    expect(blank.summary).toMatch(/app name is required/i);
    expect(openMock).not.toHaveBeenCalled();
  });

  it('surfaces honest native failures through the tool result', async () => {
    openMock.mockResolvedValue({ status: 'not_found', richStatus: 'not_installed', success: false, errorCode: 'NOT_INSTALLED' });
    const output = await toolRegistry.executeTool(
      'launch_android_app',
      { app_name: 'Snapchat' },
      context('Open Snapchat'),
    );
    expect(output.success).toBe(false);
    expect(output.summary).toContain("isn't installed");
    expect(output.data).toMatchObject({ status: 'not_installed', error: 'NOT_INSTALLED', app_name: null });
  });

  it('works through the legacy open_android_app {name} shape', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    const output = await toolRegistry.executeTool(
      'open_android_app',
      { name: 'YouTube' },
      context('Open YouTube'),
    );
    expect(output.success).toBe(true);
    expect(openMock).toHaveBeenCalledTimes(1);
  });

  it('treats devanagari query and latin argument as the same app', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    // User command is romanized "YouTube", model passes "YouTube" — same app.
    const output = await toolRegistry.executeTool(
      'launch_android_app',
      { app_name: 'YouTube' },
      context('YouTube kholo'),
    );
    expect(output.success).toBe(true);
    expect(openMock).toHaveBeenCalledWith(expect.objectContaining({ name: 'YouTube', userCommand: 'YouTube kholo' }));
  });
});

describe('Shared chat/voice shortcut', () => {
  it('routes launch commands to the launch_android_app tool and returns its summary', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    const summary = await runAndroidAppLaunchShortcut('YouTube kholo', { userId: 'usr_test', conversationId: 'c1' });
    expect(summary).toBe('Opened YouTube.');
    expect(openMock).toHaveBeenCalledWith(expect.objectContaining({ name: 'YouTube', userCommand: 'YouTube kholo' }));
  });

  it('answers install-status questions from the catalog without launching', async () => {
    findMock.mockResolvedValue({ status: 'installed', label: 'YouTube', packageName: 'com.google.android.youtube' });
    const summary = await runAndroidAppLaunchShortcut('Is YouTube installed?', { userId: 'usr_test' });
    expect(summary).toBe('YouTube is installed on this device.');
    expect(openMock).not.toHaveBeenCalled();
  });

  it('returns null for normal chat so the agent answers', async () => {
    const summary = await runAndroidAppLaunchShortcut('Tell me about Instagram', { userId: 'usr_test' });
    expect(summary).toBeNull();
    expect(openMock).not.toHaveBeenCalled();
    expect(findMock).not.toHaveBeenCalled();
  });

  it('returns null on web where the shortcut is disabled', async () => {
    nativeSpies.isNative = false;
    expect(await runAndroidAppLaunchShortcut('Open YouTube', { userId: 'usr_test' })).toBeNull();
    expect(classifyAndroidAppDirectRequest('Open YouTube')).toBeNull();
  });

  it('lets Deku workspace and device commands keep priority on Android', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    // "open plugins" / "open settings" / "open history" are workspace navigation.
    for (const text of ['open plugins', 'open settings', 'open history', 'open sidebar', 'export chat as pdf']) {
      expect(classifyAndroidAppDirectRequest(text)).toBeNull();
      expect(isAndroidAppDirectRequest(text)).toBe(false);
      expect(await runAndroidAppLaunchShortcut(text, { userId: 'usr_test' })).toBeNull();
    }
    // "open camera" stays the existing camera command.
    expect(classifyAndroidAppDirectRequest('open camera')).toBeNull();
    expect(openMock).not.toHaveBeenCalled();
  });

  it('prefers the installed app over a website shortcut for explicit app launches', async () => {
    openMock.mockResolvedValue(LAUNCHED_YOUTUBE);
    expect(classifyAndroidAppDirectRequest('Open YouTube')).toBe('launch');
    expect(classifyAndroidAppDirectRequest('WhatsApp kholo')).toBe('launch');
    const summary = await runAndroidAppLaunchShortcut('Open YouTube', { userId: 'usr_test' });
    expect(summary).toBe('Opened YouTube.');
    expect(openMock).toHaveBeenCalledTimes(1);
  });

  it('routes install questions to info classification', () => {
    expect(classifyAndroidAppDirectRequest('Is YouTube installed?')).toBe('info');
    expect(classifyAndroidAppDirectRequest('Tell me about Instagram')).toBeNull();
  });
});
