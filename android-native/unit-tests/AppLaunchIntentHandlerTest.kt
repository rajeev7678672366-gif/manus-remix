package com.rajeevranjan.manusremix.launcher

import com.rajeevranjan.manusremix.agent.AppLaunchIntentHandler
import com.rajeevranjan.manusremix.integration.NativeAppLauncherBridge
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Tests for the user-command extractor and the agent-facing launch guard. */
class AppLaunchIntentHandlerTest {
    companion object {
        fun handler() = AppLaunchIntentHandler(
            extractRequestedApp = { AppLaunchIntentExtractor.extractLaunchTarget(it) },
            extractInfoTarget = { AppLaunchIntentExtractor.extractInfoTarget(it) },
            isQuestionOrInfoQuery = { AppLaunchIntentExtractor.isQuestionOrInfoQuery(it) }
        )
    }

    @Test
    fun extractsExplicitEnglishLaunchCommands() {
        assertEquals("YouTube", AppLaunchIntentExtractor.extractLaunchTarget("Open YouTube"))
        assertEquals("Instagram", AppLaunchIntentExtractor.extractLaunchTarget("Launch Instagram"))
        assertEquals("WhatsApp", AppLaunchIntentExtractor.extractLaunchTarget("please open WhatsApp app"))
        assertEquals("com.example.app", AppLaunchIntentExtractor.extractLaunchTarget("Open com.example.app"))
        assertEquals("YouTube", AppLaunchIntentExtractor.extractLaunchTarget("Hey Deku, open YouTube."))
        assertEquals("YouTube", AppLaunchIntentExtractor.extractLaunchTarget("Can you launch YouTube?"))
        assertEquals("Spotify", AppLaunchIntentExtractor.extractLaunchTarget("Start Spotify"))
    }

    @Test
    fun extractsExplicitHindiAndHinglishLaunchCommands() {
        assertEquals("यूट्यूब", AppLaunchIntentExtractor.extractLaunchTarget("यूट्यूब खोलो"))
        assertEquals("व्हाट्सएप", AppLaunchIntentExtractor.extractLaunchTarget("व्हाट्सएप ऐप खोलें"))
        assertEquals("Chrome", AppLaunchIntentExtractor.extractLaunchTarget("open Chrome करो"))
        assertEquals("Spotify", AppLaunchIntentExtractor.extractLaunchTarget("Spotify kholo"))
        assertEquals("YouTube", AppLaunchIntentExtractor.extractLaunchTarget("YouTube chalao"))
        assertEquals("YouTube", AppLaunchIntentExtractor.extractLaunchTarget("YouTube चलाओ"))
        assertEquals("WhatsApp", AppLaunchIntentExtractor.extractLaunchTarget("WhatsApp chalu karo"))
        assertEquals("Instagram", AppLaunchIntentExtractor.extractLaunchTarget("Instagram open kar do"))
        assertEquals("Instagram", AppLaunchIntentExtractor.extractLaunchTarget("Instagram launch karo"))
        assertEquals("Spotify", AppLaunchIntentExtractor.extractLaunchTarget("kripya Spotify khol do"))
    }

    @Test
    fun neverTreatsQuestionsAsLaunchCommands() {
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("What is YouTube?"))
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("Tell me to open YouTube"))
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("Is YouTube installed?"))
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("Is YouTube installed"))
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("Tell me about Instagram"))
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("Do I have Spotify on my phone?"))
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("How do I open Chrome"))
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("YouTube कैसे खोलें?"))
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("How do I open Chrome"))
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("Open https://example.com"))
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("uh, um, open YouTube"))
    }

    @Test
    fun fillerNoiseSurvivesThroughTheWebLayerContract() {
        // The web layer strips STT fillers before calling the tool; the native side
        // then verifies the cleaned explicit command.
        val extracted = AppLaunchIntentExtractor.extractLaunchTarget("open YouTube")
        assertEquals("YouTube", extracted)
        val decision = handler().evaluate("YouTube", "open YouTube")
        assertTrue(decision is AppLaunchIntentHandler.Decision.Launch)
    }

    @Test
    fun infoQueriesAreDetected() {
        assertTrue(AppLaunchIntentExtractor.isQuestionOrInfoQuery("What is YouTube?"))
        assertTrue(AppLaunchIntentExtractor.isQuestionOrInfoQuery("Tell me about Instagram"))
        assertTrue(AppLaunchIntentExtractor.isQuestionOrInfoQuery("Is YouTube installed"))
        assertTrue(AppLaunchIntentExtractor.isQuestionOrInfoQuery("Tell me about Instagram"))
        assertFalse(AppLaunchIntentExtractor.isQuestionOrInfoQuery("YouTube kholo"))
    }

    @Test
    fun extractsInfoTargets() {
        assertEquals("YouTube", AppLaunchIntentExtractor.extractInfoTarget("Is YouTube installed?"))
        assertEquals("WhatsApp", AppLaunchIntentExtractor.extractInfoTarget("Do I have WhatsApp?"))
        assertNull(AppLaunchIntentExtractor.extractInfoTarget("YouTube kholo"))
    }

    @Test
    fun compoundCommandWithSearchIsNotALaunch() {
        assertNull(AppLaunchIntentExtractor.extractLaunchTarget("Open YouTube and search for cricket highlights"))
    }

    @Test
    fun modelInventedAppIsRejected() {
        val decision = handler().evaluate("Settings", "Open YouTube")
        assertTrue(decision is AppLaunchIntentHandler.Decision.Reject)
        assertEquals(AppLaunchError.APP_NAME_MISMATCH.code, (decision as AppLaunchIntentHandler.Decision.Reject).errorCode)
    }

    @Test
    fun modelCallWithoutUserCommandIsRejected() {
        val decision = handler().evaluate("YouTube", null)
        assertTrue(decision is AppLaunchIntentHandler.Decision.Reject)
        assertEquals(AppLaunchError.UNTRUSTED_SOURCE.code, (decision as AppLaunchIntentHandler.Decision.Reject).errorCode)
    }

    @Test
    fun modelCallMatchingUserCommandIsAccepted() {
        val decision = handler().evaluate("YouTube", "Open YouTube")
        assertTrue(decision is AppLaunchIntentHandler.Decision.Launch)
        assertEquals("YouTube", (decision as AppLaunchIntentHandler.Decision.Launch).requestedAppName)

        val hindi = handler().evaluate("यूट्यूब", "यूट्यूब खोलो")
        assertTrue(hindi is AppLaunchIntentHandler.Decision.Launch)
    }

    @Test
    fun infoQuestionCannotLaunchEvenWhenModelAsks() {
        val decision = handler().evaluate("YouTube", "Is YouTube installed?")
        assertTrue(decision is AppLaunchIntentHandler.Decision.Reject)
    }

    // --- Bridge-level tests with fake provider/driver ---

    private class BridgeFixture {
        val launched = ArrayList<String>()
        val provider = object : InstalledAppsProvider {
            val apps = listOf(
                AppInfo("YouTube", "com.google.android.youtube"),
                AppInfo("WhatsApp", "com.whatsapp"),
                AppInfo("Chrome", "com.android.chrome")
            )
            override fun getInstalledApps(): List<AppInfo> = apps
            override fun isInstalled(packageName: String): Boolean = apps.any { it.packageName == packageName }
        }
        val driver = object : AppLaunchDriver {
            override fun hasLaunchIntent(packageName: String): Boolean = packageName != "com.broken.app"
            override fun isVisible(packageName: String): Boolean = true
            override fun labelOf(packageName: String): String? = when (packageName) {
                "com.google.android.youtube" -> "YouTube"
                "com.whatsapp" -> "WhatsApp"
                "com.android.chrome" -> "Chrome"
                else -> null
            }
            override fun launch(packageName: String): LaunchOutcome {
                launched.add(packageName)
                return LaunchOutcome.Launched
            }
        }
        val bridge = NativeAppLauncherBridge(
            service = AppLauncherService(
                logger = AppLogger.NOOP,
                clock = { 0L },
                appsProvider = provider,
                executor = AppLaunchExecutor(driver)
            ),
            intentHandler = AppLaunchIntentHandlerTest.handler()
        )
    }

    @Test
    fun bridgeOpenLaunchesRequestedAppAndExposesLegacyStatus() {
        val fixture = BridgeFixture()
        val payload = fixture.bridge.open("YouTube", "Open YouTube", null)
        assertEquals("launched", payload["status"])
        assertEquals("launched", payload["richStatus"])
        assertEquals(true, payload["success"])
        assertEquals("YouTube", payload["label"])
        assertEquals("com.google.android.youtube", payload["packageName"])
        assertEquals(listOf("com.google.android.youtube"), fixture.launched)
    }

    @Test
    fun bridgeOpenRejectsModelOnlyRequest() {
        val fixture = BridgeFixture()
        val payload = fixture.bridge.open("Chrome", "Open YouTube", null)
        assertEquals(false, payload["success"])
        assertEquals(AppLaunchError.APP_NAME_MISMATCH.code, payload["errorCode"])
        assertTrue(fixture.launched.isEmpty())
    }

    @Test
    fun bridgeOpenRejectsWithoutUserCommand() {
        val fixture = BridgeFixture()
        val payload = fixture.bridge.open("YouTube", null, null)
        assertEquals(false, payload["success"])
        assertEquals(AppLaunchError.UNTRUSTED_SOURCE.code, payload["errorCode"])
        assertTrue(fixture.launched.isEmpty())
    }

    @Test
    fun bridgeOpenHandlesNotInstalledAndLegacyNotFoundStatus() {
        val fixture = BridgeFixture()
        val payload = fixture.bridge.open("Snapchat", "Open Snapchat", null)
        assertEquals("not_found", payload["status"])
        assertEquals("not_installed", payload["richStatus"])
        assertEquals(false, payload["success"])
        assertEquals(AppLaunchError.NOT_INSTALLED.code, payload["errorCode"])
        assertTrue(fixture.launched.isEmpty())
    }

    @Test
    fun bridgeOpenRejectsEmptyOrControlCharacters() {
        val fixture = BridgeFixture()
        assertEquals(false, fixture.bridge.open("", "Open YouTube", null)["success"])
        assertEquals(false, fixture.bridge.open("You\u0000Tube", "Open YouTube", null)["success"])
        assertEquals(false, fixture.bridge.open("x".repeat(101), "Open YouTube", null)["success"])
        assertTrue(fixture.launched.isEmpty())
    }

    @Test
    fun bridgeLaunchByPackageOnlyLaunchesVerifiedInstalledPackages() {
        val fixture = BridgeFixture()
        val ok = fixture.bridge.launchByPackage("com.whatsapp", null)
        assertEquals(true, ok["success"])
        assertEquals("launched", ok["status"])

        val unknown = fixture.bridge.launchByPackage("com.evil.package", null)
        assertEquals(false, unknown["success"])
        assertEquals("not_found", unknown["status"])

        val invalid = fixture.bridge.launchByPackage("com.whatsapp; rm -rf /", null)
        assertEquals(false, invalid["success"])
        assertEquals("invalid_request", invalid["status"])
    }

    @Test
    fun bridgeFindAndListExposeCatalog() {
        val fixture = BridgeFixture()
        val found = fixture.bridge.find("यूट्यूब")
        assertEquals("installed", found["status"])
        assertEquals("YouTube", found["label"])
        assertEquals("com.google.android.youtube", found["packageName"])

        val missing = fixture.bridge.find("Snapchat")
        assertEquals("not_installed", missing["status"])

        assertTrue(fixture.bridge.isInstalled("YT"))
        assertFalse(fixture.bridge.isInstalled("Snapchat"))
        assertEquals(3, fixture.bridge.listLaunchableApps().size)
    }

    @Test
    fun bridgeSecondIdenticalLaunchIsIdempotent() {
        val fixture = BridgeFixture()
        val first = fixture.bridge.open("YouTube", "Open YouTube", "cmd-1")
        val second = fixture.bridge.open("YouTube", "Open YouTube", "cmd-1")
        assertEquals("launched", first["status"])
        assertTrue(second["alreadyLaunching"] == true || second["success"] == true)
        assertEquals(1, fixture.launched.size)
    }

    @Test
    fun payloadMatchesToolContract() {
        val result = LaunchResult(
            success = true,
            status = LaunchStatus.LAUNCHED,
            appName = "YouTube",
            packageName = "com.google.android.youtube"
        )
        val payload = result.toToolPayload()
        assertEquals(true, payload["success"])
        assertEquals("launched", payload["status"])
        assertEquals("YouTube", payload["app_name"])
        assertEquals("com.google.android.youtube", payload["package_name"])
        assertTrue(payload.containsKey("error"))
        assertNull(payload["error"])
    }
}
