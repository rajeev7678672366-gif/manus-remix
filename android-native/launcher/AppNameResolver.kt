package com.rajeevranjan.manusremix.launcher

import java.text.Normalizer
import java.util.Locale

/** One resolution attempt. `status` uses the LaunchStatus constants. */
data class NameResolution(
    val status: String,
    val app: AppInfo? = null,
    val candidates: List<AppCandidate> = emptyList(),
    val confidence: Double = 0.0,
    val resolvedBy: String? = null,
    val suggestions: List<String> = emptyList()
)

/**
 * Pure-Kotlin app-name resolver: no Android dependencies so it can be unit
 * tested on a plain JVM.
 *
 * Priority order (highest confidence first):
 *  1. exact package name (verified against the installed catalog)
 *  2. exact display label
 *  3. exact alias (YouTube/YT, WhatsApp/Watsapp, Chrome/Browser, Hindi names…)
 *  4. normalized / compact match (ignores case, spaces, punctuation)
 *  5. high-confidence partial (prefix / word prefix / containment)
 *  6. fuzzy typo tolerance (Damerau-Levenshtein + cross-script sound skeleton)
 *
 * Anything below the fuzzy floor is reported as not installed; near-ties are
 * reported as ambiguous so the assistant can ask the user instead of guessing.
 */
object AppNameResolver {
    private val STOP_WORDS = setOf("app", "application", "ऐप", "ऐप्स", "the", "please", "जी")

    private const val MIN_MATCH_SCORE = 0.72
    private const val SUGGESTION_SCORE = 0.45
    private const val AMBIGUITY_MARGIN = 0.04

    private data class Alias(val canonical: String, val hints: List<String>, val aliases: List<String>)

    private val ALIAS_TABLE: List<Alias> = listOf(
        Alias("YouTube", listOf("youtube"), listOf("youtube", "you tube", "yt", "youtube go", "यूट्यूब", "युट्यूब", "यू ट्यूब", "यूट्युब")),
        Alias("WhatsApp", listOf("whatsapp", "whats.app"), listOf("whatsapp", "whats app", "watsapp", "whatsap", "whatsupp", "wa", "व्हाट्सएप", "व्हाट्सऐप", "व्हाट्स अप", "वाट्सएप", "वॉट्सऐप", "वाट्सऐप")),
        Alias("Instagram", listOf("instagram"), listOf("instagram", "insta", "instgram", "ig", "इंस्टाग्राम", "इन्स्टाग्राम", "इंस्टा")),
        Alias("Chrome", listOf("chrome", "browser"), listOf("chrome", "google chrome", "browser", "क्रोम", "गूगल क्रोम", "ब्राउज़र", "ब्राउजर")),
        Alias("Spotify", listOf("spotify"), listOf("spotify", "स्पॉटिफाई", "स्पोटिफाई", "स्पॉटिफ़ाई")),
        Alias("Gmail", listOf("gmail", "gm"), listOf("gmail", "google mail", "जीमेल", "जिमेल")),
        Alias("Google Maps", listOf("maps"), listOf("maps", "google maps", "map", "मैप्स", "गूगल मैप्स", "नक्शा")),
        Alias("Calculator", listOf("calculator", "calc"), listOf("calculator", "calc", "कैलकुलेटर", "कैल्कुलेटर", "कैलकुलेटर ऐप")),
        Alias("Settings", listOf("settings", "preferences"), listOf("settings", "setting", "सेटिंग्स", "सेटिंग")),
        Alias("Camera", listOf("camera"), listOf("camera", "कैमरा", "कैमेरा")),
        Alias("Phone", listOf("dialer", "phone", "telecom"), listOf("phone", "dialer", "फोन", "डायलर")),
        Alias("Messages", listOf("messaging", "mms", "sms"), listOf("messages", "messaging", "sms", "मैसेज", "मैसेजेस", "संदेश")),
        Alias("Google Play Store", listOf("vending", "play"), listOf("play store", "google play", "play", "प्ले स्टोर", "प्लेस्टोर")),
        Alias("Facebook", listOf("facebook", "katana"), listOf("facebook", "fb", "फेसबुक", "फ़ेसबुक")),
        Alias("Telegram", listOf("telegram"), listOf("telegram", "tg", "टेलीग्राम")),
        Alias("Snapchat", listOf("snapchat"), listOf("snapchat", "snap", "स्नैपचैट")),
        Alias("Netflix", listOf("netflix"), listOf("netflix", "नेटफ्लिक्स")),
        Alias("LinkedIn", listOf("linkedin"), listOf("linkedin", "लिंक्डइन")),
        Alias("Google Photos", listOf("photos"), listOf("photos", "google photos", "gallery", "गैलरी", "फोटो", "फ़ोटो")),
        Alias("Files", listOf("documentsui", "files"), listOf("files", "file manager", "फाइल्स", "फ़ाइल मैनेजर")),
        Alias("Clock", listOf("deskclock", "clock"), listOf("clock", "alarm", "घड़ी", "अलार्म")),
        Alias("Calendar", listOf("calendar"), listOf("calendar", "कैलेंडर")),
        Alias("Contacts", listOf("contacts"), listOf("contacts", "कॉन्टैक्ट्स", "संपर्क")),
        Alias("Google Pay", listOf("nbu", "gpay"), listOf("google pay", "gpay", "गूगल पे")),
        Alias("PhonePe", listOf("phonepe"), listOf("phonepe", "फोनपे")),
        Alias("Paytm", listOf("paytm"), listOf("paytm", "पेटीएम")),
        Alias("Uber", listOf("uber"), listOf("uber", "उबर")),
        Alias("Amazon", listOf("amazon"), listOf("amazon", "अमेज़न", "अमेजन")),
        Alias("Flipkart", listOf("flipkart"), listOf("flipkart", "फ्लिपकार्ट")),
        Alias("Swiggy", listOf("swiggy"), listOf("swiggy", "स्विगी")),
        Alias("Zomato", listOf("zomato"), listOf("zomato", "ज़ोमैटो", "जोमैटो")),
        Alias("Truecaller", listOf("truecaller"), listOf("truecaller", "ट्रूकॉलर")),
        Alias("Twitter", listOf("twitter"), listOf("twitter", "ट्विटर")),
        Alias("X", listOf("com.twitter.android"), listOf("x", "x app")),
        Alias("ChatGPT", listOf("openai", "chatgpt"), listOf("chatgpt", "chat gpt", "चैटजीपीटी")),
        Alias("Notes", listOf("notes"), listOf("notes", "नोट्स")),
    )

    private val ALIAS_LOOKUP: Map<String, List<Alias>> = buildMap {
        for (alias in ALIAS_TABLE) {
            for (name in alias.aliases) {
                val key = normalize(name)
                if (key.isNotEmpty()) {
                    put(key, (get(key) ?: emptyList()) + alias)
                }
                val compactKey = compact(name)
                if (compactKey.isNotEmpty() && compactKey != key) {
                    put("c:$compactKey", (get("c:$compactKey") ?: emptyList()) + alias)
                }
            }
        }
    }

    fun resolve(rawQuery: String, installed: List<AppInfo>): NameResolution {
        val query = rawQuery.trim()
        if (query.isEmpty() || query.length > MAX_APP_NAME_LENGTH || query.any { it.isISOControl() }) {
            return NameResolution(status = LaunchStatus.INVALID_REQUEST)
        }
        if (installed.isEmpty()) {
            return NameResolution(status = LaunchStatus.NOT_INSTALLED)
        }

        val launchable = installed.filter { it.isLaunchable }
        val queryNorm = normalize(query)
        val queryCompact = compact(query)
        if (queryNorm.isEmpty()) {
            return NameResolution(status = LaunchStatus.INVALID_REQUEST)
        }

        // 1. Exact package name (only if Android itself confirmed the package exists).
        if (PACKAGE_NAME_PATTERN.matches(query)) {
            val installedByPackage = installed.firstOrNull { it.packageName.equals(query, ignoreCase = true) }
            if (installedByPackage != null) {
                return if (installedByPackage.isLaunchable) {
                    NameResolution(
                        status = LaunchStatus.RESOLVED,
                        app = installedByPackage,
                        confidence = 1.0,
                        resolvedBy = "exact_package"
                    )
                } else {
                    NameResolution(
                        status = LaunchStatus.NOT_LAUNCHABLE,
                        app = installedByPackage,
                        confidence = 1.0,
                        resolvedBy = "exact_package"
                    )
                }
            }
        }

        // 2-6. Score every launchable app.
        val scored = launchable.map { app -> app to bestScore(query, queryNorm, queryCompact, app) }
            .filter { it.second.score >= MIN_MATCH_SCORE }
            .sortedWith(compareByDescending<Pair<AppInfo, Score>> { it.second.score }
                .thenBy { it.first.appName.lowercase(Locale.ROOT) })

        if (scored.isEmpty()) {
            val suggestions = launchable.map { app -> app to bestScore(query, queryNorm, queryCompact, app) }
                .filter { it.second.score >= SUGGESTION_SCORE }
                .sortedByDescending { it.second.score }
                .map { it.first.appName }
                .distinct()
                .take(3)
            val nonLaunchable = installed.firstOrNull { !it.isLaunchable && fuzzySaysSame(queryNorm, queryCompact, it) }
            if (nonLaunchable != null) {
                return NameResolution(
                    status = LaunchStatus.NOT_LAUNCHABLE,
                    app = nonLaunchable,
                    confidence = 0.8,
                    resolvedBy = "partial"
                )
            }
            return NameResolution(status = LaunchStatus.NOT_INSTALLED, suggestions = suggestions)
        }

        val best = scored.first()
        if (best.second.score >= 0.99) {
            // Exact label/alias/package match. If another package ties on the exact label, ask.
            val coBest = scored.drop(1).filter { it.second.score >= best.second.score - 0.005 }
            if (coBest.isNotEmpty() && best.second.strategy != "exact_package") {
                return ambiguous(listOf(best) + coBest)
            }
            return NameResolution(
                status = LaunchStatus.RESOLVED,
                app = best.first,
                confidence = best.second.score,
                resolvedBy = best.second.strategy
            )
        }

        // Ambiguity: another candidate within a small margin of the best score means
        // ask the user instead of guessing. Partial-prefix matches are inherently
        // ambiguous ("You" → YouTube / YouTube Music), so they use a wider margin.
        val margin = if (best.second.strategy.startsWith("partial") || best.second.strategy.startsWith("sound")) {
            AMBIGUITY_MARGIN
        } else {
            0.01
        }
        val runnersUp = scored.drop(1).filter {
            it.second.score >= best.second.score - margin && it.first.packageName != best.first.packageName
        }
        if (runnersUp.isNotEmpty()) {
            return ambiguous(listOf(best) + runnersUp)
        }

        return NameResolution(
            status = LaunchStatus.RESOLVED,
            app = best.first,
            confidence = best.second.score,
            resolvedBy = best.second.strategy
        )
    }

    private fun ambiguous(entries: List<Pair<AppInfo, Score>>): NameResolution =
        NameResolution(
            status = LaunchStatus.AMBIGUOUS,
            candidates = entries
                .sortedByDescending { it.second.score }
                .map { AppCandidate(it.first.appName, it.first.packageName, it.second.score) }
        )

    data class Score(val score: Double, val strategy: String)

    private fun bestScore(query: String, queryNorm: String, queryCompact: String, app: AppInfo): Score {
        var best = Score(0.0, "none")
        fun consider(score: Double, strategy: String) {
            if (score > best.score) best = Score(score, strategy)
        }

        val labelNorm = normalize(app.appName)
        val labelCompact = compact(app.appName)
        val packageNorm = app.packageName.lowercase(Locale.ROOT)
        val packageTail = packageNorm.substringAfterLast('.')

        // Exact label
        if (queryNorm == labelNorm || queryCompact == labelCompact) {
            consider(1.0, "exact_name")
        }

        // Aliases owned by this app: canonical label matches, or a package
        // hint matches the package tail / full package name. Substring hints are
        // deliberately rejected so "YouTube Music" never inherits YouTube aliases.
        val relevantAliases = ALIAS_TABLE.filter { alias ->
            normalize(alias.canonical) == labelNorm ||
                alias.hints.any { hint -> hint == packageTail || hint == packageNorm }
        }
        for (alias in relevantAliases) {
            for (name in alias.aliases) {
                val aliasNorm = normalize(name)
                if (aliasNorm.isEmpty()) continue
                if (queryNorm == aliasNorm || queryCompact == compact(name)) {
                    consider(0.99, "exact_alias")
                } else if (aliasNorm.length >= 4 && queryNorm.length >= 4 && (aliasNorm.startsWith(queryNorm) || queryNorm.startsWith(aliasNorm))) {
                    consider(0.84, "alias_partial")
                } else {
                    consider(fuzzyScore(queryNorm, aliasNorm), "alias_fuzzy")
                }
            }
        }

        // Package tail is useful for packages whose label differs (e.g. "com.google.android.youtube").
        if (queryNorm == packageTail && packageTail.length >= 3) {
            consider(0.95, "package_tail")
        }

        // Full-label typo tolerance. This outranks partial prefixes: "YouTub" is a
        // near-complete label (YouTube), not a prefix of "YouTube Music".
        val fullFuzzy = fuzzyScore(queryNorm, labelNorm)
        if (fullFuzzy > 0.0) {
            consider(0.88 + 0.10 * ((fullFuzzy - 0.5) / 0.4), "fuzzy")
        }

        // High-confidence partial matches against the label (only meaningful for 3+ chars).
        // Score scales with how much of the label the query covers, so a short query
        // stays ambiguous between "YouTube" and "YouTube Music".
        if (queryNorm.length >= 3) {
            if (labelNorm.startsWith(queryNorm) || labelCompact.startsWith(queryCompact)) {
                val ratio = (queryNorm.length.toDouble() / labelNorm.length.coerceAtLeast(1)).coerceIn(0.0, 1.0)
                consider(0.78 + 0.10 * ratio, "partial_prefix")
            } else if (labelNorm.split(' ').any { it.startsWith(queryNorm) }) {
                val ratio = (queryNorm.length.toDouble() / labelNorm.length.coerceAtLeast(1)).coerceIn(0.0, 1.0)
                consider(0.76 + 0.10 * ratio, "partial_word")
            } else if (labelNorm.length >= 3 && queryNorm.contains(labelNorm)) {
                consider(0.8, "partial_contains")
            } else if (labelNorm.contains(queryNorm) && queryNorm.length >= 4) {
                consider(0.78, "partial_contains")
            }
        }

        // Cross-script sound skeleton (Devanagari pronunciation vs Latin label, e.g. यूट्यूब → YouTube).
        val querySkeleton = skeleton(query)
        val labelSkeleton = skeleton(app.appName)
        if (querySkeleton.length >= 2 && labelSkeleton.length >= 2) {
            if (querySkeleton == labelSkeleton) {
                consider(0.9, "sound_match")
            } else if (querySkeleton.length >= 4) {
                val s = similarity(querySkeleton, labelSkeleton)
                if (s >= 0.75) consider(0.72 + 0.16 * s, "sound_fuzzy")
            }
        }
        return best
    }

    private fun fuzzySaysSame(queryNorm: String, queryCompact: String, app: AppInfo): Boolean =
        bestScore(queryNorm, queryNorm, queryCompact, app).score >= MIN_MATCH_SCORE

    private fun fuzzyScore(queryNorm: String, candidateNorm: String): Double {
        if (queryNorm.isEmpty() || candidateNorm.isEmpty()) return 0.0
        if (queryNorm.length < 4 || candidateNorm.length < 4) return 0.0
        val sim = similarity(queryNorm, candidateNorm)
        if (sim < 0.7) return 0.0
        return 0.5 + 0.4 * sim
    }

    /** 1 - (optimal-string-alignment edit distance / max length). */
    internal fun similarity(a: String, b: String): Double {
        if (a == b) return 1.0
        if (a.isEmpty() || b.isEmpty()) return 0.0
        val maxLen = maxOf(a.length, b.length)
        val dist = damerauDistance(a, b)
        return 1.0 - dist.toDouble() / maxLen
    }

    internal fun damerauDistance(a: String, b: String): Int {
        val n = a.length
        val m = b.length
        val d = Array(n + 1) { IntArray(m + 1) }
        for (i in 0..n) d[i][0] = i
        for (j in 0..m) d[0][j] = j
        for (i in 1..n) {
            for (j in 1..m) {
                val cost = if (a[i - 1] == b[j - 1]) 0 else 1
                var value = minOf(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
                if (i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1]) {
                    value = minOf(value, d[i - 2][j - 2] + 1)
                }
                d[i][j] = value
            }
        }
        return d[n][m]
    }

    /** NFKC, lowercase, strip Latin diacritics, collapse punctuation, drop filler words. */
    internal fun normalize(value: String): String {
        val nfkc = Normalizer.normalize(value.trim(), Normalizer.Form.NFKC)
        val lower = nfkc.lowercase(Locale.ROOT)
        val stripped = buildString(lower.length) {
            var previousWasSpace = true
            for (ch in lower) {
                when {
                    ch.isLetterOrDigit() || isCombiningMark(ch) -> {
                        append(ch)
                        previousWasSpace = false
                    }
                    ch == '.' || ch == '\'' || ch == '’' -> {
                        // keep dotted/contracted tokens glued together
                    }
                    else -> {
                        if (!previousWasSpace) {
                            append(' ')
                            previousWasSpace = true
                        }
                    }
                }
            }
        }.trim()
        val tokens = stripped.split(' ').filter { it.isNotEmpty() && it !in STOP_WORDS }
        return tokens.joinToString(" ")
    }

    private fun compact(value: String): String = normalize(value).replace(" ", "")

    /** Vowel signs (matras), nukta and other combining marks belong to their token. */
    private fun isCombiningMark(ch: Char): Boolean {
        return when (Character.getType(ch)) {
            Character.NON_SPACING_MARK.toInt(),
            Character.COMBINING_SPACING_MARK.toInt(),
            Character.ENCLOSING_MARK.toInt() -> true
            else -> false
        }
    }

    private val DEVANAGARI_MAP: Map<Char, String> = mapOf(
        'अ' to "a", 'आ' to "a", 'इ' to "i", 'ई' to "i", 'उ' to "u", 'ऊ' to "u", 'ऋ' to "ri",
        'ए' to "e", 'ऐ' to "ai", 'ओ' to "o", 'औ' to "au",
        'ा' to "a", 'ि' to "i", 'ी' to "i", 'ु' to "u", 'ू' to "u", 'ृ' to "ri",
        'े' to "e", 'ै' to "ai", 'ो' to "o", 'ौ' to "au", 'ं' to "n", 'ँ' to "n", 'ः' to "h", '्' to "",
        'क' to "k", 'ख' to "kh", 'ग' to "g", 'घ' to "gh", 'ङ' to "ng",
        'च' to "ch", 'छ' to "chh", 'ज' to "j", 'झ' to "jh", 'ञ' to "ny",
        'ट' to "t", 'ठ' to "th", 'ड' to "d", 'ढ' to "dh", 'ण' to "n",
        'त' to "t", 'थ' to "th", 'द' to "d", 'ध' to "dh", 'न' to "n",
        'प' to "p", 'फ' to "ph", 'ब' to "b", 'भ' to "bh", 'म' to "m",
        'य' to "y", 'र' to "r", 'ल' to "l", 'व' to "v", 'श' to "sh", 'ष' to "sh", 'स' to "s", 'ह' to "h",
        '\u093C' to "", // nukta
        '\u0958' to "k", '\u0959' to "kh", '\u095A' to "g", '\u095B' to "j",
        '\u095C' to "d", '\u095D' to "dh", '\u095E' to "ph", '\u095F' to "y",
        '०' to "0", '१' to "1", '२' to "2", '३' to "3", '४' to "4",
        '५' to "5", '६' to "6", '७' to "7", '८' to "8", '९' to "9"
    )

    /** Romanizes Devanagari, folds common English spelling variants, then keeps consonants only. */
    internal fun skeleton(value: String): String {
        val normalized = normalize(value)
        val romanized = buildString(normalized.length * 2) {
            for (ch in normalized) {
                when {
                    ch in DEVANAGARI_MAP -> append(DEVANAGARI_MAP[ch])
                    ch in '\u0900'..'\u097F' -> append(' ')
                    ch.isLetterOrDigit() -> append(ch)
                    else -> append(' ')
                }
            }
        }.lowercase(Locale.ROOT)
        val words = romanized.split(Regex("\\s+")).filter { it.isNotEmpty() }
        val folded = words.joinToString("") { word ->
            var w = word
            w = w.replace("chh", "k").replace("ch", "k").replace("ph", "f")
            w = w.replace("ck", "k").replace("c", "k").replace("q", "k").replace("x", "ks")
            w = w.replace("w", "v").replace("z", "j")
            val consonants = StringBuilder()
            var previousWasConsonant = false
            for (ch in w) {
                when {
                    ch.isDigit() -> {
                        consonants.append(ch)
                        previousWasConsonant = false
                    }
                    ch.isLetter() && ch !in "aeiou" -> {
                        // "y" after a consonant is a semivowel glide ("ट्य" → "ty" → "t").
                        if (ch == 'y' && previousWasConsonant) continue
                        consonants.append(ch)
                        previousWasConsonant = true
                    }
                    else -> previousWasConsonant = false
                }
            }
            consonants.toString()
        }
        if (folded.isEmpty()) return ""
        val collapsed = StringBuilder()
        for (ch in folded) {
            if (collapsed.isEmpty() || collapsed[collapsed.length - 1] != ch) collapsed.append(ch)
        }
        return collapsed.toString()
    }
}
