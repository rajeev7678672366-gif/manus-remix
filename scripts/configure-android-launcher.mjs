// Applied after `cap add android`; safe to run again after `cap sync`.
//
// Copies the Deku native app-launching engine (Kotlin sources under
// android-native/) into the generated Capacitor Android project, registers the
// AppLauncher Capacitor plugin, adds the package-visibility <queries> block and
// enables the Kotlin Gradle plugin + JVM unit tests.
import fs from 'node:fs';
import path from 'node:path';

const root = 'android/app/src/main';
const manifest = path.join(root, 'AndroidManifest.xml');
const sourceRoot = path.join(root, 'java/com/rajeevranjan/manusremix');
const activity = path.join(sourceRoot, 'MainActivity.java');
const testRoot = 'android/app/src/test/java/com/rajeevranjan/manusremix';

if (!fs.existsSync(activity)) throw new Error('Generate the Android project with cap add android first.');

// 1. Copy the Kotlin engine into the generated project, preserving package folders.
const nativeRoot = 'android-native';
const kotlinSources = [];
const collectKotlin = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'unit-tests') continue;
      collectKotlin(full);
    } else if (entry.name.endsWith('.kt')) {
      kotlinSources.push(full);
    }
  }
};
collectKotlin(nativeRoot);
if (!kotlinSources.some((file) => path.basename(file) === 'AppLauncherPlugin.kt')) {
  throw new Error('android-native/AppLauncherPlugin.kt is missing.');
}

// Package declaration → output directory (e.g. com.rajeevranjan.manusremix.launcher).
const packageDir = (file) => {
  const source = fs.readFileSync(file, 'utf8');
  const match = source.match(/^package\s+([\w.]+)/m);
  if (!match) throw new Error(`Missing package declaration in ${file}`);
  return match[1].split('.').join(path.sep);
};

// Clean previously generated engine folders so removed files do not linger.
for (const sub of ['launcher', 'agent', 'integration']) {
  fs.rmSync(path.join(sourceRoot, sub), { recursive: true, force: true });
}

let copied = 0;
for (const file of kotlinSources) {
  const baseName = path.basename(file);
  // Engine modules live under the app package in android-native/<layer>/<File>.kt;
  // the package declaration inside each file is the source of truth for its folder.
  const relativeDir = packageDir(file);
  const targetDir = path.join(sourceRoot, relativeDir.replace(/^com[\/\\]rajeevranjan[\/\\]manusremix[\/\\]?/, ''));
  fs.mkdirSync(targetDir, { recursive: true });
  fs.copyFileSync(file, path.join(targetDir, baseName));
  copied += 1;
}

// 2. Register the plugin in the generated MainActivity.
let java = fs.readFileSync(activity, 'utf8');
if (!java.includes('registerPlugin(AppLauncherPlugin.class)')) {
  java = java.replace('import com.getcapacitor.BridgeActivity;', 'import com.getcapacitor.BridgeActivity;\nimport android.os.Bundle;');
  java = java.replace(
    /public class MainActivity extends BridgeActivity\s*\{/,
    `public class MainActivity extends BridgeActivity {\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n        registerPlugin(AppLauncherPlugin.class);\n        super.onCreate(savedInstanceState);\n    }`
  );
  if (!java.includes('registerPlugin(AppLauncherPlugin.class)')) throw new Error('Could not register launcher plugin');
  fs.writeFileSync(activity, java);
}

// 3. Package visibility: MAIN/LAUNCHER intent query only. Never QUERY_ALL_PACKAGES.
let xml = fs.readFileSync(manifest, 'utf8');
if (!xml.includes('<!-- Deku launcher visibility -->')) {
  xml = xml.replace(
    '<application',
    `<!-- Deku launcher visibility -->\n    <queries>\n        <intent>\n            <action android:name="android.intent.action.MAIN" />\n            <category android:name="android.intent.category.LAUNCHER" />\n        </intent>\n    </queries>\n    <application`
  );
  fs.writeFileSync(manifest, xml);
}
if (xml.includes('QUERY_ALL_PACKAGES')) {
  throw new Error('QUERY_ALL_PACKAGES must never be requested by the app launcher.');
}

// 4. Capacitor's generated project is Java-only. Enable Kotlin without altering its generated files manually.
const build = 'android/app/build.gradle';
let gradle = fs.readFileSync(build, 'utf8');
if (!gradle.includes("apply plugin: 'org.jetbrains.kotlin.android'")) {
  gradle = "apply plugin: 'org.jetbrains.kotlin.android'\n" + gradle;
}
// JVM tests run the native resolver/executor suite (`./gradlew testDebugUnitTest`).
if (!gradle.includes('testOptions')) {
  gradle = gradle.replace(
    /android\s*\{/,
    `android {\n    testOptions {\n        unitTests.returnDefaultValues = true\n    }`
  );
}
fs.writeFileSync(build, gradle);

const project = 'android/build.gradle';
let projectGradle = fs.readFileSync(project, 'utf8');
if (!projectGradle.includes('org.jetbrains.kotlin:kotlin-gradle-plugin:')) {
  projectGradle = projectGradle.replace('dependencies {', "dependencies {\n        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.1.21'");
  fs.writeFileSync(project, projectGradle);
}

// 5. Copy the native unit tests into Gradle's unit-test source set.
const unitTestDir = path.join(nativeRoot, 'unit-tests');
let testCount = 0;
if (fs.existsSync(unitTestDir)) {
  fs.mkdirSync(path.join(testRoot, 'launcher'), { recursive: true });
  for (const entry of fs.readdirSync(unitTestDir)) {
    if (!entry.endsWith('.kt')) continue;
    fs.copyFileSync(path.join(unitTestDir, entry), path.join(testRoot, 'launcher', entry));
    testCount += 1;
  }
}

console.log(`Deku launcher: copied ${copied} Kotlin source(s), ${testCount} native test file(s).`);
