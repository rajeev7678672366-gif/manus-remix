package com.rajeevranjan.manusremix.launcher

import java.text.Normalizer
import java.util.Locale

/**
 * Pure-Kotlin mirror of the web layer's `parseAppLaunchCommand`.
 *
 * Used server-side (on-device) to re-derive the requested app name from the
 * exact user command before anything is launched, so a model-supplied app
 * name can never trigger a launch the user did not ask for.
 */
object AppLaunchIntentExtractor {
    private const val MAX_TARGET_LENGTH = 100

    private val ALLOWED_TARGET = Regex("^[\\p{L}\\p{M}\\p{N} ._'&+()\\-]+$")

    private val QUESTION_PREFIX = Regex(
        "^(?:is|are|was|were|do|does|did|should|what|which|where|when|who|whom|whose|why|how)\\b",
        RegexOption.IGNORE_CASE
    )

    private val POLITE_REQUEST_PREFIX = Regex(
        "^(?:hey\\s+deku[\\s,:!]*|ok\\s+deku[\\s,:!]*|deku[\\s,:!]*)?(?:please\\s+|pls\\s+)?(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?(?:open|launch|start|run|fire\\s+up|bring\\s+up|kholo|chalao|chalu\\s+karo|खोलो|खोल\\s+दो|खोलें|चलाओ|चालू\\s+करो)\\b",
        RegexOption.IGNORE_CASE
    )

    private val HOW_QUESTION = Regex("(?:\\bhow\\b|\\bkaise\\b|कैसे|कैसे\\s)", RegexOption.IGNORE_CASE)

    /** Installation-status questions ("Is YouTube installed?"): answered from device state, never launched. */
    private val INSTALL_INFO_PATTERNS = listOf(
        Regex("^(?:is|are)\\s+(.+?)\\s+(?:installed|available|present|there|on\\s+this\\s+(?:phone|device))$", RegexOption.IGNORE_CASE),
        Regex("^(?:do\\s+i\\s+have|have\\s+i\\s+got)\\s+(.+?)(?:\\s+(?:installed|on\\s+my\\s+phone|on\\s+this\\s+phone|on\\s+this\\s+device))?$", RegexOption.IGNORE_CASE),
        Regex("^(.+?)\\s+(?:इंस्टॉल\\s+है\\s+क्या|इंस्टॉल\\.?\\s+है\\s+क्या|इन्स्टॉल\\s+है\\s+क्या)$", RegexOption.IGNORE_CASE),
        Regex("^(.+?)\\s+(?:installed\\s+hai\\s+kya|install\\s+hai\\s+kya)$", RegexOption.IGNORE_CASE)
    )

    /** General knowledge questions ("Tell me about Instagram", "What is YouTube?"): normal chat, not a launch. */
    private val GENERAL_QUESTION_PATTERNS = listOf(
        Regex("^(?:what\\s+is|what's|whats|tell\\s+me\\s+about|tell\\s+me\\s+regarding|describe|explain|who\\s+owns)\\s+(.+)$", RegexOption.IGNORE_CASE),
        Regex("^(.+?)\\s+(?:के\\s+बारे\\s+में\\s+बताओ|ke\\s+baare\\s+mein\\s+batao|ke\\s+bare\\s+me\\s+batao)$", RegexOption.IGNORE_CASE)
    )

    private val TRAILING_ACTION = Regex(
        "(?:\\s+(?:app|application|कृपया|जरा|ज़रा|ऐप|ऐप्स))*\\s+(?:खोलो|खोलें|खोलिए|खोल\\s+दो|खोल\\s+दूँ|खोल\\s+दूं|चालू\\s+करो|चालू\\s+कर\\s+दो|चालू\\s+कर\\s+दें|चालू\\s+कर\\s+दूँ|चलाओ|चलाएं|चलाएँ|ओपन\\s+करो|ओपन\\s+कर\\s+दो|स्टार्ट\\s+करो|open\\s+करो|open\\s+कर\\s+दो|kholo|khol\\s+do|khol\\s+de|khol\\s+dein|chalao|chala\\s+do|chalu\\s+karo|chalu\\s+kar\\s+do|open\\s+karo|open\\s+kar\\s+do|start\\s+karo|start\\s+kar\\s+do|launch\\s+karo|launch\\s+kar\\s+do|on\\s+karo)$",
        RegexOption.IGNORE_CASE
    )

    private val LEADING_ACTION = Regex(
        "^(?:hey[\\s,:!]+deku[\\s,:!]+|ok[\\s,:!]+deku[\\s,:!]+|deku[\\s,:!]+)?(?:please[\\s,]+|pls[\\s,]+|kindly[\\s,]+)?(?:can[\\s,]+you[\\s,]+|could[\\s,]+you[\\s,]+|would[\\s,]+you[\\s,]+)?(?:please[\\s,]+)?(?:open|launch|start|run|fire\\s+up|bring\\s+up|switch\\s+to|go\\s+to|kholo|khol\\s+do|chalao|chalu\\s+karo|open\\s+karo|launch\\s+karo|खोलो|खोल\\s+दो|खोलें|चलाओ|चालू\\s+करो|ओपन\\s+करो)[\\s,]+(?:the\\s+|my\\s+)?",
        RegexOption.IGNORE_CASE
    )

    private val MIDDLE_ACTION = Regex(
        "^(.+?)\\s+(?:करो|करें|करिए)$",
        RegexOption.IGNORE_CASE
    )

    private val OPEN_VERB = Regex("^(?:open|launch|start|run|fire\\s+up|bring\\s+up|kholo|chalao|chalu\\s+karo)\\s", RegexOption.IGNORE_CASE)

    private val NON_LAUNCH_DOMAIN = Regex("^(?:https?://|www\\.)", RegexOption.IGNORE_CASE)

    private val INDIAN_LAUNCH_WORDS = Regex("(?:खोलो|खोलें|खोलिए|खोल|चालू|चलाओ|चलाएं|kholo|khol\\s+do|chalao|chalu\\s+karo|open\\s+karo|open\\s+kar\\s+do|launch\\s+karo|start\\s+karo)", RegexOption.IGNORE_CASE)

    /** True when the transcript is a question or an information request about an app, not a launch. */
    fun isQuestionOrInfoQuery(raw: String): Boolean {
        val original = raw.trim()
        if (original.isEmpty()) return false
        val text = stripTrailingPunctuation(original)
        if (text.isEmpty()) return false
        // "Can you open YouTube?" is a polite launch request, not an information question.
        if (POLITE_REQUEST_PREFIX.containsMatchIn(text)) return false
        if (HOW_QUESTION.containsMatchIn(text)) return true
        if (INSTALL_INFO_PATTERNS.any { it.matches(text) || it.matches(original) }) return true
        if (GENERAL_QUESTION_PATTERNS.any { it.matches(text) || it.matches(original) }) return true
        if (hasTrailingLaunchVerb(text)) return false
        if (LEADING_ACTION.containsMatchIn(text)) return false
        if (original.endsWith("?") || original.endsWith("？")) return true
        if (QUESTION_PREFIX.containsMatchIn(text)) return true
        return false
    }

    private fun stripTrailingPunctuation(value: String): String =
        value.replace(Regex("[.!?।？]+$"), "").trim()

    private fun hasTrailingLaunchVerb(text: String): Boolean {
        val cleaned = text.replace(Regex("[.!?।？]+$"), "").trim()
        return TRAILING_ACTION.containsMatchIn(cleaned)
    }

    /** Returns the app name the user explicitly asked to launch, or null. */
    fun extractLaunchTarget(raw: String): String? {
        val text = raw.trim()
        if (text.isEmpty()) return null
        if (isQuestionOrInfoQuery(text)) return null

        val cleaned = stripTrailingPunctuation(text)
        if (cleaned.isEmpty()) return null
        if (NON_LAUNCH_DOMAIN.containsMatchIn(cleaned)) return null

        // Reject clauses that carry extra instruction: "open YouTube and search ..."
        if (Regex("\\b(?:and|then|aur|फिर|और)\\b", RegexOption.IGNORE_CASE).containsMatchIn(cleaned) &&
            Regex("\\b(?:search|play|find|send|call|message|type|watch|download|install|buy|scroll|click)\\b", RegexOption.IGNORE_CASE)
                .containsMatchIn(cleaned)
        ) {
            return null
        }

        // 1. Trailing-verb forms: "YouTube kholo", "YouTube खोलो", "YouTube chalao".
        val trailing = TRAILING_ACTION.find(cleaned)
        if (trailing != null && trailing.range.first > 0) {
            var prefix = cleaned.substring(0, trailing.range.first).trim()
            prefix = stripLeadingPolitePrefix(prefix)
            // "open Chrome करो" → the verb was already spoken before the app name.
            val nestedLeading = LEADING_ACTION.find(prefix)
            if (nestedLeading != null) {
                prefix = prefix.substring(nestedLeading.range.last + 1).trim()
            }
            return sanitizeTarget(prefix)
        }

        // 2. "open Chrome करो" / "launch Spotify कर दो": Hindi helper verb after a leading verb.
        val middle = MIDDLE_ACTION.find(cleaned)
        if (middle != null) {
            val body = middle.groupValues[1].trim()
            val leading = LEADING_ACTION.find(body)
            if (leading != null) {
                return sanitizeTarget(body.substring(leading.range.last + 1).trim())
            }
        }

        // 3. Leading-verb forms: "open YouTube", "launch Instagram", "open WhatsApp app".
        val leading = LEADING_ACTION.find(cleaned)
        if (leading != null) {
            var rest = cleaned.substring(leading.range.last + 1).trim()
            rest = stripHindiHelperSuffix(rest)
            rest = stripTrailingSuffix(rest)
            return sanitizeTarget(rest)
        }

        return null
    }

    private fun stripHindiHelperSuffix(value: String): String {
        var result = value.trim()
        val helper = Regex("\\s+(?:करो|करें|करिए|कर\\s+दो|कर\\s+दें|kar\\s+do|karo|kro|kro\\s+na)$", RegexOption.IGNORE_CASE)
        while (helper.containsMatchIn(result)) {
            result = result.replaceFirst(helper, "").trim()
        }
        return result
    }

    /** Returns the app name an information request refers to, if any. */
    fun extractInfoTarget(raw: String): String? {
        val text = raw.trim()
        if (text.isEmpty()) return null
        val normalized = text.replace(Regex("[.!?।？]+$"), "").trim()
        for (pattern in INSTALL_INFO_PATTERNS) {
            val m = pattern.find(normalized) ?: continue
            val target = m.groupValues.getOrNull(1)?.trim() ?: continue
            sanitizeTarget(stripLeadingPolitePrefix(target))?.let { return it }
        }
        return null
    }

    private fun stripLeadingPolitePrefix(value: String): String {
        var result = value.trim()
        val prefix = Regex(
            "^(?:(?:hey|ok|okay|hi|hello)[\\s,:!]+deku[\\s,:!]+|deku[\\s,:!]+)?(?:please|pls|kindly|kripya|kirpya|krupya|कृपया|जरा|ज़रा|zara|thoda|थोड़ा|थोडा)[\\s,]+",
            RegexOption.IGNORE_CASE
        )
        while (prefix.containsMatchIn(result)) {
            result = result.replaceFirst(prefix, "").trim()
        }
        return result
    }

    private fun stripTrailingSuffix(value: String): String {
        var result = value.trim()
        result = result.replace(Regex("\\s+(?:app|application|ऐप|ऐप्स)$", RegexOption.IGNORE_CASE), "").trim()
        return result
    }

    private fun sanitizeTarget(candidate: String): String? {
        var name = candidate.trim()
        name = name.replace(Regex("^(?:the|my|our)\\s+", RegexOption.IGNORE_CASE), "").trim()
        name = stripTrailingSuffix(name)
        if (name.isEmpty() || name.length > MAX_TARGET_LENGTH) return null
        if (name.any { it.isISOControl() }) return null
        if (!ALLOWED_TARGET.matches(name)) return null
        if (INDIAN_LAUNCH_WORDS.containsMatchIn(name)) return null
        // Never accept a whole sentence as an app name.
        if (name.split(Regex("\\s+")).size > 6) return null
        return name
    }

    internal fun normalize(value: String): String = Normalizer.normalize(value.trim(), Normalizer.Form.NFKC)
        .lowercase(Locale.ROOT)
        .replace(Regex("\\s+"), " ")
}
