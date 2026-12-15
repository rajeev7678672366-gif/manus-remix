package com.rajeevranjan.manusremix.launcher

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Fake catalog + fake driver so launch decisions are exercised without a device. */
class AppLauncherServiceTest {
    private class FakeProvider(var apps: List<AppInfo>) : InstalledAppsProvider {
        var refreshCount = 0
        override fun getInstalledApps(): List<AppInfo> {
            refreshCount += 1
            return apps
        }
        override fun isInstalled(packageName: String): Boolean = apps.any { it.packageName == packageName }
    }

    private class FakeDriver(
        var hasIntent: (String) -> Boolean = { true },
        var visible: (String) -> Boolean = { true },
        var label: (String) -> String? = { pkg -> pkg.substringAfterLast('.') },
        var outcome: (String) -> LaunchOutcome = { LaunchOutcome.Launched }
    ) : AppLaunchDriver {
        val launched = ArrayList<String>()
        var labelCalls = 0
        override fun hasLaunchIntent(packageName: String): Boolean = hasIntent(packageName)
        override fun isVisible(packageName: String): Boolean = visible(packageName)
        override fun labelOf(packageName: String): String? {
            labelCalls += 1
            return label(packageName)
        }
        override fun launch(packageName: String): LaunchOutcome {
            launched.add(packageName)
            return outcome(packageName)
        }
    }

    private val apps = listOf(
        AppInfo("YouTube", "com.google.android.youtube"),
        AppInfo("YouTube Music", "com.google.android.apps.youtube.music"),
        AppInfo("WhatsApp", "com.whatsapp"),
        AppInfo("Chrome", "com.android.chrome"),
        AppInfo("Hidden", "com.vendor.hidden", isLaunchable = false)
    )

    private fun service(
        provider: FakeProvider = FakeProvider(apps),
        driver: FakeDriver = FakeDriver(),
        clock: () -> Long = { 0L }
    ): Pair<AppLauncherService, FakeDriver> {
        val executor = AppLaunchExecutor(driver)
        val svc = AppLauncherService(
            logger = AppLogger.NOOP,
            clock = clock,
            appsProvider = provider,
            executor = executor
        )
        return svc to driver
    }

    @Test
    fun launchesResolvedAppAndReturnsVerifiedLabel() {
        val (svc, driver) = service(driver = FakeDriver(label = { "YouTube" }))
        val result = svc.launchApp("YouTube")
        assertTrue(result.success)
        assertEquals(LaunchStatus.LAUNCHED, result.status)
        assertEquals("YouTube", result.appName)
        assertEquals("com.google.android.youtube", result.packageName)
        assertNull(result.errorCode)
        assertEquals(listOf("com.google.android.youtube"), driver.launched)
    }

    @Test
    fun launchesAliasAndHindiName() {
        val (svc, driver) = service()
        assertTrue(svc.launchApp("YT").success)
        assertEquals("com.google.android.youtube", driver.launched.last())

        val (svc2, driver2) = service()
        assertTrue(svc2.launchApp("व्हाट्सएप").success)
        assertEquals("com.whatsapp", driver2.launched.last())
    }

    @Test
    fun reportsNotInstalledWithoutTouchingDriver() {
        val (svc, driver) = service()
        val result = svc.launchApp("Snapchat")
        assertFalse(result.success)
        assertEquals(LaunchStatus.NOT_INSTALLED, result.status)
        assertEquals(AppLaunchError.NOT_INSTALLED.code, result.errorCode)
        assertTrue(driver.launched.isEmpty())
    }

    @Test
    fun reportsNotLaunchableForInstalledNonLaunchableApp() {
        val (svc, driver) = service()
        val result = svc.launchApp("Hidden")
        assertFalse(result.success)
        assertEquals(LaunchStatus.NOT_LAUNCHABLE, result.status)
        assertEquals(AppLaunchError.NOT_LAUNCHABLE.code, result.errorCode)
        assertTrue(driver.launched.isEmpty())
    }

    @Test
    fun ambiguousRequestAsksForClarification() {
        val (svc, driver) = service()
        val result = svc.launchApp("You")
        assertFalse(result.success)
        assertEquals(LaunchStatus.AMBIGUOUS, result.status)
        assertEquals(AppLaunchError.AMBIGUOUS_APP.code, result.errorCode)
        assertEquals(2, result.candidates.size)
        assertTrue(driver.launched.isEmpty())
    }

    @Test
    fun invalidNamesAreRejected() {
        val (svc, driver) = service()
        assertEquals(LaunchStatus.INVALID_REQUEST, svc.launchApp("").status)
        assertEquals(LaunchStatus.INVALID_REQUEST, svc.launchApp("x".repeat(101)).status)
        assertTrue(driver.launched.isEmpty())
    }

    @Test
    fun invalidPackageIsRejected() {
        val (svc, driver) = service()
        val result = svc.launchAppByPackage("not a package")
        assertFalse(result.success)
        assertEquals(LaunchStatus.INVALID_REQUEST, result.status)
        assertEquals(AppLaunchError.INVALID_REQUEST.code, result.errorCode)
        assertTrue(driver.launched.isEmpty())
    }

    @Test
    fun missingLaunchIntentIsReported() {
        val driver = FakeDriver(hasIntent = { it != "com.google.android.youtube" }, label = { "YouTube" })
        val (svc, _) = service(driver = driver)
        val result = svc.launchApp("YouTube")
        assertFalse(result.success)
        assertEquals(LaunchStatus.NOT_LAUNCHABLE, result.status)
        assertEquals(AppLaunchError.NOT_LAUNCHABLE.code, result.errorCode)
        assertTrue(driver.launched.isEmpty())
    }

    @Test
    fun missingLaunchIntentForInvisiblePackageIsNotInstalled() {
        val driver = FakeDriver(hasIntent = { false }, visible = { false })
        val (svc, _) = service(driver = driver)
        val result = svc.launchAppByPackage("com.not.installed")
        assertFalse(result.success)
        assertEquals(LaunchStatus.NOT_INSTALLED, result.status)
        assertEquals(AppLaunchError.NOT_INSTALLED.code, result.errorCode)
    }

    @Test
    fun activityNotFoundIsReported() {
        val driver = FakeDriver(outcome = { LaunchOutcome.ActivityNotFound })
        val (svc, _) = service(driver = driver)
        val result = svc.launchApp("Chrome")
        assertFalse(result.success)
        assertEquals(LaunchStatus.UNAVAILABLE, result.status)
        assertEquals(AppLaunchError.ACTIVITY_NOT_FOUND.code, result.errorCode)
    }

    @Test
    fun securityBlockedIsReported() {
        val driver = FakeDriver(outcome = { LaunchOutcome.SecurityBlocked })
        val (svc, _) = service(driver = driver)
        val result = svc.launchApp("Chrome")
        assertFalse(result.success)
        assertEquals(AppLaunchError.SECURITY_BLOCKED.code, result.errorCode)
    }

    @Test
    fun timeoutAndCancellationAreReported() {
        val timedOut = FakeDriver(outcome = { LaunchOutcome.TimedOut })
        val (svc, _) = service(driver = timedOut)
        assertEquals(AppLaunchError.TIMEOUT.code, svc.launchApp("Chrome").errorCode)

        val cancelled = FakeDriver(outcome = { LaunchOutcome.Cancelled })
        val (svc2, _) = service(driver = cancelled)
        assertEquals(LaunchStatus.CANCELLED, svc2.launchApp("Chrome").status)
    }

    @Test
    fun exceptionInDriverBecomesStructuredError() {
        val driver = FakeDriver(outcome = { throw IllegalStateException("boom") })
        val (svc, _) = service(driver = driver)
        val result = svc.launchApp("Chrome")
        assertFalse(result.success)
        assertEquals(LaunchStatus.ERROR, result.status)
        assertEquals(AppLaunchError.INTERNAL_ERROR.code, result.errorCode)
    }

    @Test
    fun duplicateRapidLaunchIsSuppressed() {
        var now = 1000L
        val driver = FakeDriver()
        val (svc, _) = service(driver = driver, clock = { now })
        val first = svc.launchApp("WhatsApp", commandId = "cmd-1")
        assertTrue(first.success)
        assertEquals(LaunchStatus.LAUNCHED, first.status)

        now += 400
        val second = svc.launchApp("WhatsApp", commandId = "cmd-1")
        assertTrue(second.success)
        assertEquals(LaunchStatus.ALREADY_LAUNCHING, second.status)
        assertEquals(AppLaunchError.DUPLICATE_COMMAND.code, second.errorCode)
        assertEquals(1, driver.launched.size)

        // After the short window a real new launch is allowed again.
        now += AppLauncherService.DUPLICATE_WINDOW_MS + 100
        val third = svc.launchApp("WhatsApp", commandId = "cmd-2")
        assertEquals(LaunchStatus.LAUNCHED, third.status)
        assertEquals(2, driver.launched.size)
    }

    @Test
    fun launchingDifferentAppInsideWindowIsNotSuppressed() {
        var now = 1000L
        val driver = FakeDriver()
        val (svc, _) = service(driver = driver, clock = { now })
        svc.launchApp("WhatsApp")
        now += 500
        val result = svc.launchApp("Chrome")
        assertEquals(LaunchStatus.LAUNCHED, result.status)
        assertEquals(2, driver.launched.size)
    }

    @Test
    fun failedLaunchIsNotCachedAsSuccess() {
        var now = 1000L
        var shouldFail = true
        val driver = FakeDriver(outcome = { if (shouldFail) LaunchOutcome.ActivityNotFound else LaunchOutcome.Launched })
        val (svc, _) = service(driver = driver, clock = { now })
        assertFalse(svc.launchApp("Chrome").success)
        now += 200
        shouldFail = false
        val retried = svc.launchApp("Chrome")
        assertTrue(retried.success)
        assertEquals(LaunchStatus.LAUNCHED, retried.status)
    }

    @Test
    fun providerCanServeRealCatalogPlan() {
        val provider = FakeProvider(apps)
        val (svc, _) = service(provider = provider)
        assertEquals(4, svc.getInstalledLaunchableApps().size)
        assertTrue(svc.isAppInstalled("YT"))
        assertTrue(svc.isAppInstalled("com.whatsapp"))
        assertFalse(svc.isAppInstalled("Snapchat"))
    }

    // Snapshot of the 17-app plan requirement: default catalog from the task brief.
    private val productApps = listOf(
        AppInfo("YouTube", "com.google.android.youtube"),
        AppInfo("YouTube Music", "com.google.android.apps.youtube.music"),
        AppInfo("WhatsApp", "com.whatsapp"),
        AppInfo("Instagram", "com.instagram.android"),
        AppInfo("Chrome", "com.android.chrome"),
        AppInfo("Spotify", "com.spotify.music"),
        AppInfo("Calculator", "com.google.android.calculator"),
        AppInfo("Settings", "com.android.settings"),
        AppInfo("Google", "com.google.android.googlequicksearchbox"),
        AppInfo("Google Photos", "com.google.android.apps.photos"),
        AppInfo("Maps", "com.google.android.apps.maps"),
        AppInfo("Phone", "com.google.android.dialer"),
        AppInfo("Camera", "com.google.android.GoogleCamera"),
        AppInfo("Gmail", "com.google.android.gm"),
        AppInfo("Paytm", "net.one97.paytm")
    )

    @Test
    fun realProductCatalogResolvesEveryRequiredApp() {
        val driver = FakeDriver()
        val provider = FakeProvider(productApps)
        val (svc, _) = service(provider = provider, driver = driver)
        val expectations = mapOf(
            "YouTube" to "com.google.android.youtube",
            "यूट्यूब" to "com.google.android.youtube",
            "YT" to "com.google.android.youtube",
            "WhatsApp" to "com.whatsapp",
            "Watsapp" to "com.whatsapp",
            "Instagram" to "com.instagram.android",
            "Insta" to "com.instagram.android",
            "Chrome" to "com.android.chrome",
            "Browser" to "com.android.chrome",
            "Spotify" to "com.spotify.music",
            "स्पॉटिफाई" to "com.spotify.music",
            "Calculator" to "com.google.android.calculator",
            "कैलकुलेटर" to "com.google.android.calculator",
            "Settings" to "com.android.settings",
            "Gmail" to "com.google.android.gm",
            "Maps" to "com.google.android.apps.maps",
            "Camera" to "com.google.android.GoogleCamera",
            "Phone" to "com.google.android.dialer"
        )
        for ((query, pkg) in expectations) {
            val result = svc.launchApp(query)
            assertTrue("expected '$query' to launch $pkg but got ${result.status}", result.success)
            assertEquals(pkg, driver.launched.last())
        }
        assertFalse(svc.launchApp("Snapchat").success)
        assertFalse(svc.launchApp("Netflix").success)
    }
}
