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

## Permissions and actions

The Android build workflow declares Android manifest permissions for camera, microphone, location, and notifications. Android and WebView still require runtime permission prompts; declaring a manifest permission does not grant it automatically. The user must approve access in Android's permission dialog and may revoke it later.

- Camera and microphone should only be requested when the user activates the related feature. Web camera/microphone use requires HTTPS in deployed web builds and a WebView permission handler that grants only the requested resource after Android permission approval.
- Location should be requested only when a location feature is used.
- Files should use Android's file picker / Storage Access Framework so the user chooses what to share; broad storage access is not requested.
- Native app/device actions are not automatically available to an AI model just because the APK exists. Each action needs an explicit native bridge, permission checks, user-visible confirmation for sensitive/destructive actions, and a safe allowlist. The app launcher exposes only explicit launcher activity requests; it does not grant access to other apps’ data, messages, contacts, or arbitrary phone controls.

## Backend requirement

Capacitor packages the frontend, not the server. Any AI/API endpoint must be reachable from the phone over HTTPS and must not depend on Vite's development-only middleware or localhost. Keep provider API keys on a trusted backend, never in the APK or frontend bundle.

## Android app launcher (device validation required)

`npm run android:add` generates the Capacitor WebView shell and applies the checked-in Kotlin plugin and launcher-visibility query. `npm run android:sync` reapplies the configuration after syncing. The bridge accepts only a bounded app label or package ID; it does not accept arbitrary intents or URLs. Only exact, case-insensitive launcher labels or package IDs are matched. If labels collide, the response lists package IDs and the user can say or type `Open <package ID>`. Voice recognition uses the existing speech input; the recognized words must match the device's displayed app label (or package ID). Hindi command words are supported, but app names are not translated or guessed.

Android's package visibility query exposes launchable activities, not a complete inventory of every installed package. An app with no visible launcher activity cannot be distinguished from an uninstalled app by label; it is not launched. Disabled, hidden, work-profile-only, or non-launchable apps may therefore be reported as not installed. This avoids requesting broad `QUERY_ALL_PACKAGES` access. Opening an activity may also be blocked by device policy. A successful response means Android accepted the launch intent, not that the destination app finished loading.

Before release, build and install on a physical device and verify English/Hindi text and speech, installed and absent apps, duplicate labels, unavailable/disabled apps, Settings, return-to-chat, and behavior on multiple Android versions. Verify that external web content cannot run in the privileged app WebView. No physical-device test has been performed in this environment.
