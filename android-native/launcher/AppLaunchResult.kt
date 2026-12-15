package com.rajeevranjan.manusremix.launcher

/** Minimal model of an installed app that Deku may launch. */
data class AppInfo(
    val appName: String,
    val packageName: String,
    val isLaunchable: Boolean = true,
    val activityName: String? = null
)

/** One possible app when a request is ambiguous. */
data class AppCandidate(
    val appName: String,
    val packageName: String,
    val confidence: Double = 0.0
)

/** Status values shared by native, bridge and the TypeScript tool result. */
object LaunchStatus {
    /** Name resolution only: exactly one launchable app was identified. */
    const val RESOLVED = "resolved"
    const val LAUNCHED = "launched"
    const val ALREADY_LAUNCHING = "already_launching"
    const val NOT_INSTALLED = "not_installed"
    const val NOT_LAUNCHABLE = "not_launchable"
    const val AMBIGUOUS = "ambiguous"
    const val INVALID_REQUEST = "invalid_request"
    const val CANCELLED = "cancelled"
    const val TIMEOUT = "timeout"
    const val UNAVAILABLE = "unavailable"
    const val ERROR = "error"
}

/** Result of one launch attempt. Immutable and JSON-friendly. */
data class LaunchResult(
    val success: Boolean,
    val status: String,
    val appName: String? = null,
    val packageName: String? = null,
    val errorCode: String? = null,
    val message: String? = null,
    val confidence: Double? = null,
    val resolvedBy: String? = null,
    val candidates: List<AppCandidate> = emptyList(),
    val suggestions: List<String> = emptyList()
) {
    /** Exact payload expected by the `launch_android_app` tool contract. */
    fun toToolPayload(): Map<String, Any?> {
        val payload = linkedMapOf<String, Any?>(
            "success" to success,
            "status" to status,
            "app_name" to appName,
            "package_name" to packageName,
            "error" to errorCode
        )
        if (candidates.isNotEmpty()) payload["candidates"] = candidates.map { it.appName }
        if (suggestions.isNotEmpty()) payload["suggestions"] = suggestions
        return payload
    }
}

/** Android package-name grammar (verified before any launch attempt). */
internal val PACKAGE_NAME_PATTERN = Regex("^[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+$")

/** Allowed characters for an app label request coming from the web layer. */
internal val APP_NAME_INPUT_PATTERN = Regex("^[\\p{L}\\p{M}\\p{N} ._'&+()\\-]+$")

const val MAX_APP_NAME_LENGTH = 100
