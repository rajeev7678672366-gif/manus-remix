// Applied after `cap add android`; safe to run again after `cap sync`.
import fs from 'node:fs';
import path from 'node:path';

const root = 'android/app/src/main';
const manifest = path.join(root, 'AndroidManifest.xml');
const sourceDir = path.join(root, 'java/com/rajeevranjan/manusremix');
const activity = path.join(sourceDir, 'MainActivity.java');
if (!fs.existsSync(activity)) throw new Error('Generate the Android project with cap add android first.');
fs.mkdirSync(sourceDir, { recursive: true });
fs.copyFileSync('android-native/AppLauncherPlugin.kt', path.join(sourceDir, 'AppLauncherPlugin.kt'));
let java = fs.readFileSync(activity, 'utf8');
if (!java.includes('registerPlugin(AppLauncherPlugin.class)')) {
  java = java.replace('import com.getcapacitor.BridgeActivity;', 'import com.getcapacitor.BridgeActivity;\nimport android.os.Bundle;');
  java = java.replace(/public class MainActivity extends BridgeActivity\s*\{/, `public class MainActivity extends BridgeActivity {\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n        registerPlugin(AppLauncherPlugin.class);\n        super.onCreate(savedInstanceState);\n    }`);
  if (!java.includes('registerPlugin(AppLauncherPlugin.class)')) throw new Error('Could not register launcher plugin');
  fs.writeFileSync(activity, java);
}
let xml = fs.readFileSync(manifest, 'utf8');
if (!xml.includes('<!-- Deku launcher visibility -->')) {
  xml = xml.replace('<application', `<!-- Deku launcher visibility -->\n    <queries>\n        <intent>\n            <action android:name="android.intent.action.MAIN" />\n            <category android:name="android.intent.category.LAUNCHER" />\n        </intent>\n    </queries>\n    <application`);
  fs.writeFileSync(manifest, xml);
}
// Capacitor's generated project is Java-only. Enable Kotlin without altering its generated files manually.
const build = 'android/app/build.gradle';
let gradle = fs.readFileSync(build, 'utf8');
if (!gradle.includes("apply plugin: 'org.jetbrains.kotlin.android'")) {
  gradle = "apply plugin: 'org.jetbrains.kotlin.android'\n" + gradle;
  fs.writeFileSync(build, gradle);
}
const project = 'android/build.gradle';
let projectGradle = fs.readFileSync(project, 'utf8');
if (!projectGradle.includes('org.jetbrains.kotlin:kotlin-gradle-plugin:')) {
  projectGradle = projectGradle.replace('dependencies {', "dependencies {\n        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.1.21'");
  fs.writeFileSync(project, projectGradle);
}
