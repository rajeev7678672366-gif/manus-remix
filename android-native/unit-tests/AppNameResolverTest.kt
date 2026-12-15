package com.rajeevranjan.manusremix.launcher

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * JVM unit tests for the pure-Kotlin name resolver. Runs without an Android
 * device because no android.* APIs are touched here.
 */
class AppNameResolverTest {
    private val installed = listOf(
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
        AppInfo("Paytm", "net.one97.paytm"),
        AppInfo("Hidden System App", "com.vendor.hidden", isLaunchable = false)
    )

    private fun resolve(query: String) = AppNameResolver.resolve(query, installed)

    private fun assertResolvesTo(query: String, packageName: String) {
        val result = resolve(query)
        assertEquals(
            "query '$query' should resolve to $packageName, got ${result.status} ${result.app?.packageName}",
            LaunchStatus.RESOLVED,
            result.status
        )
        assertEquals(packageName, result.app?.packageName)
    }

    @Test
    fun exactNameMatches() {
        assertResolvesTo("YouTube", "com.google.android.youtube")
        assertResolvesTo("WhatsApp", "com.whatsapp")
        assertResolvesTo("Instagram", "com.instagram.android")
    }

    @Test
    fun caseInsensitiveMatches() {
        assertResolvesTo("youtube", "com.google.android.youtube")
        assertResolvesTo("WHATSAPP", "com.whatsapp")
        assertResolvesTo("inStAgRaM", "com.instagram.android")
    }

    @Test
    fun aliasesMatch() {
        assertResolvesTo("YT", "com.google.android.youtube")
        assertResolvesTo("Youtube", "com.google.android.youtube")
        assertResolvesTo("Whats App", "com.whatsapp")
        assertResolvesTo("Watsapp", "com.whatsapp")
        assertResolvesTo("Insta", "com.instagram.android")
        assertResolvesTo("Google Chrome", "com.android.chrome")
        assertResolvesTo("Browser", "com.android.chrome")
    }

    @Test
    fun typoIsTolerated() {
        assertResolvesTo("YouTub", "com.google.android.youtube")
        assertResolvesTo("Whatsap", "com.whatsapp")
        assertResolvesTo("Spotfy", "com.spotify.music")
        assertResolvesTo("Instagrm", "com.instagram.android")
    }

    @Test
    fun partialNameMatchesWithHighConfidence() {
        val result = resolve("Calc")
        assertEquals(LaunchStatus.RESOLVED, result.status)
        assertEquals("com.google.android.calculator", result.app?.packageName)
        assertTrue(result.confidence >= 0.72)
        assertResolvesTo("Sett", "com.android.settings")
    }

    @Test
    fun hindiAndHinglishNamesMatch() {
        assertResolvesTo("यूट्यूब", "com.google.android.youtube")
        assertResolvesTo("व्हाट्सएप", "com.whatsapp")
        assertResolvesTo("इंस्टाग्राम", "com.instagram.android")
        assertResolvesTo("क्रोम", "com.android.chrome")
        assertResolvesTo("स्पॉटिफाई", "com.spotify.music")
        assertResolvesTo("कैलकुलेटर", "com.google.android.calculator")
        assertResolvesTo("सेटिंग्स", "com.android.settings")
        assertResolvesTo("watsapp", "com.whatsapp")
        assertResolvesTo("insta", "com.instagram.android")
    }

    @Test
    fun exactPackageNameMatches() {
        assertResolvesTo("com.spotify.music", "com.spotify.music")
        assertResolvesTo("com.whatsapp", "com.whatsapp")
    }

    @Test
    fun installationStatusIsDistinguished() {
        val missing = resolve("Snapchat")
        assertEquals(LaunchStatus.NOT_INSTALLED, missing.status)
        assertNull(missing.app)

        val nonLaunchable = resolve("Hidden System App")
        assertEquals(LaunchStatus.NOT_LAUNCHABLE, nonLaunchable.status)
        assertEquals("com.vendor.hidden", nonLaunchable.app?.packageName)

        val invalid = AppNameResolver.resolve("", installed)
        assertEquals(LaunchStatus.INVALID_REQUEST, invalid.status)
    }

    @Test
    fun suggestionsAreOfferedForNearMisses() {
        val result = resolve("Snapchatt")
        assertEquals(LaunchStatus.NOT_INSTALLED, result.status)
        assertNull(result.app)
    }

    @Test
    fun identicalLabelsAcrossPackagesAreAmbiguous() {
        val duplicates = listOf(
            AppInfo("Photos", "com.google.android.apps.photos"),
            AppInfo("Photos", "com.vendor.photos")
        )
        val result = AppNameResolver.resolve("Photos", duplicates)
        assertEquals(LaunchStatus.AMBIGUOUS, result.status)
        assertEquals(2, result.candidates.size)
        assertTrue(result.candidates.all { it.appName == "Photos" })
    }

    @Test
    fun prefixAmbiguityAsksInsteadOfGuessing() {
        val both = listOf(
            AppInfo("YouTube", "com.google.android.youtube"),
            AppInfo("YouTube Music", "com.google.android.apps.youtube.music")
        )
        // "You" is an equal prefix of both labels, so no random pick is allowed.
        val result = AppNameResolver.resolve("You", both)
        assertEquals(LaunchStatus.AMBIGUOUS, result.status)
        assertEquals(2, result.candidates.size)
    }

    @Test
    fun unrelatedNameNeverResolves() {
        val result = resolve("Random Notepad")
        assertEquals(LaunchStatus.NOT_INSTALLED, result.status)
        assertNull(result.app)
    }

    @Test
    fun soundSkeletonHandlesDevanagariPronunciation() {
        assertEquals(AppNameResolver.skeleton("यूट्यूब"), AppNameResolver.skeleton("YouTube"))
        assertNotNull(AppNameResolver.skeleton("व्हाट्सएप"))
    }

    @Test
    fun damerauDistanceHandlesTranspositions() {
        assertEquals(1, AppNameResolver.damerauDistance("youtube", "youtueb"))
        assertEquals(0, AppNameResolver.damerauDistance("chrome", "chrome"))
        assertEquals(1, AppNameResolver.damerauDistance("whatsapp", "whatsap"))
    }
}
