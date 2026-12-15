package com.rajeevranjan.manusremix.agent

import com.rajeevranjan.manusremix.launcher.AppLaunchError
import com.rajeevranjan.manusremix.launcher.LaunchResult
import com.rajeevranjan.manusremix.launcher.LaunchStatus
import java.text.Normalizer
import java.util.Locale

/**
 * Guards the agent-facing launch entry point.
 *
 * The model may call `launch_android_app` with any `app_name`; this handler
 * only accepts the request when the original, user-submitted command text
 * names that same app. A tool argument that was invented by the model (for
 * example from page content or a hallucination) is rejected instead of being
 * launched.
 */
class AppLaunchIntentHandler(
    private val extractRequestedApp: (String) -> String?,
    private val extractInfoTarget: (String) -> String? = { null },
    private val isQuestionOrInfoQuery: (String) -> Boolean = { false }
) {
    sealed class Decision {
        data class Launch(val requestedAppName: String) : Decision()
        data class Info(val requestedAppName: String) : Decision()
        data class Reject(val errorCode: String, val message: String) : Decision()
    }

    private fun normalize(value: String): String = Normalizer.normalize(value.trim(), Normalizer.Form.NFKC)
        .lowercase(Locale.ROOT)
        .replace(Regex("[\\p{P}\\p{S}]+"), " ")
        .replace(Regex("\\s+"), " ")
        .trim()

    private fun compact(value: String): String = normalize(value).replace(" ", "")

    private fun matches(requested: String, argument: String): Boolean {
        val a = compact(requested)
        val b = compact(argument)
        if (a.isEmpty() || b.isEmpty()) return false
        if (a == b) return true
        return a.contains(b) || b.contains(a)
    }

    fun evaluate(appNameArgument: String, userCommand: String?): Decision {
        val argument = appNameArgument.trim()
        if (argument.isEmpty()) {
            return Decision.Reject(AppLaunchError.INVALID_REQUEST.code, "An app name is required.")
        }
        if (userCommand.isNullOrBlank()) {
            return Decision.Reject(
                AppLaunchError.UNTRUSTED_SOURCE.code,
                "An app can only be opened from an explicit user command."
            )
        }
        val command = userCommand.trim()
        if (isQuestionOrInfoQuery(command)) {
            return Decision.Reject(
                AppLaunchError.APP_NAME_MISMATCH.code,
                "The user asked a question; no app was launched."
            )
        }
        val requested = extractRequestedApp(command)
        if (requested == null) {
            val infoTarget = extractInfoTarget(command)
            if (infoTarget != null && matches(infoTarget, argument)) {
                return Decision.Info(infoTarget)
            }
            return Decision.Reject(
                AppLaunchError.APP_NAME_MISMATCH.code,
                "An explicit user app launch command is required."
            )
        }
        if (!matches(requested, argument)) {
            return Decision.Reject(
                AppLaunchError.APP_NAME_MISMATCH.code,
                "The requested app does not match the user's command."
            )
        }
        return Decision.Launch(requested)
    }
}

/** A pre-model check: what kind of app request is this message? */
sealed class AppIntent {
    data class Launch(val appName: String) : AppIntent()
    data class Info(val appName: String) : AppIntent()
    data class AmbiguousCommand(val appName: String?) : AppIntent()
    object None : AppIntent()
}

/** Formats a tool result into the JSON-friendly map the agent expects. */
object AppLaunchTool {
    const val TOOL_NAME = "launch_android_app"

    fun toPayload(result: LaunchResult): Map<String, Any?> = result.toToolPayload()

    fun precheckResult(appName: String?, candidates: List<String> = emptyList()): Map<String, Any?> = mapOf(
        "success" to false,
        "status" to LaunchStatus.AMBIGUOUS,
        "app_name" to appName,
        "package_name" to null,
        "error" to AppLaunchError.AMBIGUOUS_APP.code,
        "candidates" to candidates
    )
}
