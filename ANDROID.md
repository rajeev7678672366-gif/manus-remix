# Deku AI — Android App (Capacitor)

This repository has a Capacitor Android wrapper configuration and an automated debug-APK build workflow for **Deku AI**. The web UI remains the same; Android is a native WebView shell around the built app.

## Build an APK in GitHub Actions

1. Open the repository's **Actions** tab.
2. Run **Build Android APK**, or push a change to `main`.
3. Download the debug APK artifact from a successful run.
4. Install the debug APK on your Android phone. Android may ask you to allow installation from the browser/file manager you used.

The APK is a debug build for testing, not a Play Store release. A signed release needs a private signing key stored as GitHub Actions secrets; never commit signing keys.

## Build locally

Use Node.js 20.19+ (or a newer supported LTS), Java 21, and Android SDK / platform tools.

```bash
npm install
npm run android:add
npm run android:sync
npm run android:debug
```

The debug APK is generated at `android/app/build/outputs/apk/debug/app-debug.apk`.

`npm run android:add` and `npm run android:sync` both run `scripts/configure-android-launcher.mjs`, which copies the Kotlin engine from `android-native/` into the generated project, registers the plugin, adds the `<queries>` block, enables the Kotlin Gradle plugin, and copies the native unit tests into the Gradle test source set.

To run the native (JVM) unit tests after generating the Android project:

```bash
cd android && ./gradlew testDebugUnitTest
```

## Permissions and actions

The Android build workflow declares Android manifest permissions for camera, microphone, location, and notifications. Android and WebView still require runtime permission prompts; declaring a manifest permission does not grant it automatically. The user must approve access in Android's permission dialog and may revoke it later.

- Camera and microphone should only be requested when the user activates the related feature. Web camera/microphone use requires HTTPS in deployed web builds and a WebView permission handler that grants only the requested resource after Android permission approval.
- Location should be requested only when a location feature is used.
- Files should use Android's file picker / Storage Access Framework so the user chooses what to share; broad storage access is not requested.
- Native app/device actions are not automatically available to an AI model just because the APK exists. Each action needs an explicit native bridge, permission checks, user-visible confirmation for sensitive/destructive actions, and a safe allowlist. The app launcher exposes only explicit launcher activity requests; it does not grant access to other apps’ data, messages, contacts, or arbitrary phone controls.

## Backend requirement

Capacitor packages the frontend, not the server. Any AI/API endpoint must be reachable from the phone over HTTPS and must not depend on Vite's development-only middleware or localhost. Keep provider API keys on a trusted backend, never in the APK or frontend bundle.

## Android app launching engine

The launcher is a layered Kotlin engine under `android-native/`, surfaced to the existing web app through one Capacitor plugin (`AppLauncher`) and one agent tool (`launch_android_app`).

### Native layout (`android-native/`)

| File | Role |
| --- | --- |
| `launcher/AppLauncherService.kt` | Orchestrates discovery → resolution → duplicate guard → launch (`findInstalledApp`, `getInstalledLaunchableApps`, `launchApp`, `launchAppByPackage`, `isAppInstalled`). |
| `launcher/AppNameResolver.kt` | Pure-Kotlin name resolution: exact label, case-insensitive, alias, normalized, partial-prefix, typo-tolerant (Damerau-Levenshtein), Devanagari/Hinglish sound matching, confidence scoring, ambiguity detection. |
| `launcher/InstalledAppRepository.kt` | Cached catalog of launchable apps (`queryIntentActivities(MAIN/LAUNCHER)`), invalidated on package add/remove/replace broadcasts. |
| `launcher/AppLaunchExecutor.kt` + `launcher/AppLaunchDriver.kt` | Validates the target package, builds the launcher `Intent` via `getLaunchIntentForPackage`, adds `FLAG_ACTIVITY_NEW_TASK`, dispatches `startActivity` on the main thread with a timeout. |
| `launcher/AppLaunchResult.kt`, `AppLaunchError.kt`, `AppLogger.kt` | Models (`AppInfo`, `LaunchResult`) and stable error codes. |
| `launcher/AppLaunchIntentExtractor.kt` | Re-derives the requested app from the exact user command before anything is launched. |
| `agent/AppLaunchIntentHandler.kt` | Guard: accepts a launch only when the original user command explicitly names that app; rejects model-invented names and questions. |
| `integration/NativeAppLauncherBridge.kt` | Platform-neutral bridge returning plain maps (testable on the JVM). |
| `AppLauncherPlugin.kt` | Thin Capacitor wrapper exposing `open`, `launchByPackage`, `find`, `isInstalled`, `getLaunchableApps`. |
| `unit-tests/*.kt` | JVM unit tests for resolution, execution, duplicate guard, ambiguity, and the agent guard. |

### Web layer (`src/lib/androidAppLauncher.ts`)

Single source of truth for parsing explicit launch/info commands (English, Hindi, Hinglish, STT noise), translating the native result into the `launch_android_app` tool result, and a short-lived duplicate-command guard. The shared shortcut (`src/lib/androidAppLaunchShortcut.ts`) is called from `useAgentTask` (`sendMessage`, `editMessage`, `startTask`) and `VoiceCallModal` so simple commands are handled locally on-device without an AI round trip. `launch_android_app` is also whitelisted in the agent loop.

### Behaviour and safety

- Discovery uses the standard `MAIN`/`LAUNCHER` intent query and the manifest `<queries>` block. **`QUERY_ALL_PACKAGES` is never requested.** Apps without a visible launcher activity are not launched.
- Name resolution priority: exact package (only if Android confirms it is installed) → exact label → exact alias → normalized/compact → full-label typo tolerance → alias/partial matches with length-scaled confidence → sound skeleton for Devanagari/Hinglish. Ambiguous matches ask the user instead of guessing. Nothing launches from an unverified package name.
- Supported aliases include YouTube/YT/यूट्यूब, WhatsApp/Whats App/Watsapp/व्हाट्सएप, Instagram/Insta/इंस्टाग्राम, Chrome/Browser/क्रोम, Spotify/स्पॉटिफाई, Calculator/कैलकुलेटर, Settings/सेटिंग्स, Gmail, Maps, Phone, Camera, and others.
- The original user command is verified in **both** the web tool handler and the native bridge before an activity is started, so a model-supplied `app_name` alone can never trigger a launch.
- Simple launch commands are answered locally (no AI call). Failure results (`not_installed`, `not_launchable`, `ambiguous`, `unavailable`, timeout, invalid request) are returned honestly; the assistant never claims an app opened before the native result confirms it, and package names are not shown in normal user-facing text.
- Short-lived duplicate guard (2.5 s) prevents double launches from duplicate speech events or rapid repeated commands.
- Existing Deku commands keep priority: workspace navigation/task/UI commands ("open plugins", "open settings", "open history") and device commands ("open camera", "set a timer", "check battery") are never hijacked. A website shortcut (`open_url`) such as YouTube/WhatsApp/Chrome loses to an explicit app launch on Android, so "Open YouTube" opens the installed YouTube app rather than a browser tab.
- No Accessibility Service, no default-assistant privileges, no new UI screens. The existing chat/voice UI is unchanged.

### Status vocabulary

The native bridge reports both a legacy `status` (`launched`, `not_found`, `not_launchable`, `ambiguous`, `invalid_request`, `unavailable`) and a rich `richStatus` / `errorCode` (`NOT_INSTALLED`, `NOT_LAUNCHABLE`, `AMBIGUOUS_APP`, `LAUNCH_ACTIVITY_NOT_FOUND`, `ACTIVITY_NOT_FOUND`, `SECURITY_BLOCKED`, `DUPLICATE_COMMAND`, `TIMEOUT`, `CANCELLED`, `INTERNAL_ERROR`, `INVALID_REQUEST`, `UNTRUSTED_SOURCE`, `APP_NAME_MISMATCH`).

### Verification status and known limitations

- The Kotlin engine was compiled in this environment with the Kotlin 2.1.21 compiler against the Android 35 platform `android.jar` plus minimal Capacitor signature stubs, and its JVM unit tests were executed (`52 passed`). This is not a full Android/Gradle build.
- No Android SDK/Gradle/device was available here, so `./gradlew assembleDebug` and real on-device launches were **not** executed. `scripts/configure-android-launcher.mjs` was validated against the Capacitor Android template (files copied, plugin registered, manifest `<queries>` inserted, Kotlin Gradle plugin wired, unit tests copied into the test source set).
- The Capacitor plugin is declared in `android-native/AppLauncherPlugin.kt`; `MainActivity` registration and package visibility are applied by the configure script. If you change package names or add Kotlin files, keep the `package` declaration matching `android-native/<layer>/` so the script copies them to the right folder.
- Before release, build and install on a physical device and verify: English/Hindi/Hinglish text and speech; installed vs absent apps; duplicate labels; alias/typo resolution; YouTube, WhatsApp, Instagram, Chrome, Spotify, Calculator, and Settings; return-to-chat; duplicate speech events; and behavior across Android 10–15. Also confirm external web content cannot invoke the native launcher (the tool requires an explicit user command). No physical-device test has been performed in this environment.
