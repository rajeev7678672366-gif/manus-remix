package com.rajeevranjan.manusremix.integration

import com.rajeevranjan.manusremix.agent.AppLaunchIntentHandler
import com.rajeevranjan.manusremix.launcher.AppInfo
import com.rajeevranjan.manusremix.launcher.AppLaunchError
import com.rajeevranjan.manusremix.launcher.AppLauncherService
import com.rajeevranjan.manusremix.launcher.AppLogger
import com.rajeevranjan.manusremix.launcher.LaunchResult
import com.rajeevranjan.manusremix.launcher.LaunchStatus
import com.rajeevranjan.manusremix.launcher.MAX_APP_NAME_LENGTH
import java.util.Locale
import java.util.concurrent.locks.ReentrantLock

/**
 * Platform-neutral bridge between the Capacitor plugin and the launcher core.
 *
 * Every method returns a plain map so it can be unit tested on the JVM and
 * converted to a Capacitor `JSObject` by the thin plugin wrapper.
 */
class NativeAppLauncherBridge(
    private val service: AppLauncherService,
    private val intentHandler: AppLaunchIntentHandler,
    private val logger: AppLogger = AppLogger.NOOP
) {
    private val launchLock = ReentrantLock()

    fun open(name: String?, userCommand: String?, commandId: String?): Map<String, Any?> {
        val raw = name?.trim().orEmpty()
        if (raw.isEmpty() || raw.length > MAX_APP_NAME_LENGTH || raw.any { it.isISOControl() }) {
            return invalid("Invalid app name.")
        }
        // The native layer independently re-verifies that the original user
        // command asked to launch this app; a model-supplied app name alone is
        // never enough to start an activity.
        val decision = intentHandler.evaluate(raw, userCommand)
        when (decision) {
            is AppLaunchIntentHandler.Decision.Reject ->
                return reject(decision.errorCode, decision.message)
            is AppLaunchIntentHandler.Decision.Info ->
                return reject(AppLaunchError.APP_NAME_MISMATCH.code, "The user asked for information, not a launch.")
            is AppLaunchIntentHandler.Decision.Launch -> {
                // The verified user command is authoritative; launch what the user actually said.
                return executeLaunch(decision.requestedAppName, commandId)
            }
        }
    }

    fun launchByPackage(packageName: String?, commandId: String?): Map<String, Any?> {
        val pkg = packageName?.trim().orEmpty()
        if (!launchLock.tryLock()) {
            return busyPayload()
        }
        try {
            return launcherPayload(service.launchAppByPackage(pkg, commandId))
        } catch (e: Exception) {
            logger.log("ERROR", "launchByPackage failed: ${e.javaClass.simpleName}")
            return errorPayload(AppLaunchError.INTERNAL_ERROR.code, "Unable to open the app.")
        } finally {
            launchLock.unlock()
        }
    }

    fun find(name: String?): Map<String, Any?> {
        val raw = name?.trim().orEmpty()
        if (raw.isEmpty() || raw.length > MAX_APP_NAME_LENGTH || raw.any { it.isISOControl() }) {
            return invalid("Invalid app name.")
        }
        return try {
            val result = service.findInstalledApp(raw)
            val payload = linkedMapOf<String, Any?>()
            payload["status"] = when {
                result.status == LaunchStatus.RESOLVED -> "installed"
                result.status == LaunchStatus.NOT_LAUNCHABLE -> "not_launchable"
                result.status == LaunchStatus.AMBIGUOUS -> "ambiguous"
                else -> "not_installed"
            }
            payload["success"] = result.status == LaunchStatus.RESOLVED
            payload["label"] = result.appName
            payload["appName"] = result.appName
            payload["packageName"] = result.packageName
            payload["confidence"] = result.confidence
            payload["resolvedBy"] = result.resolvedBy
            payload["errorCode"] = result.errorCode
            payload["message"] = result.message
            if (result.candidates.isNotEmpty()) {
                payload["matches"] = result.candidates.map { mapOf("label" to it.appName, "packageName" to it.packageName) }
            }
            payload
        } catch (e: Exception) {
            logger.log("ERROR", "find failed: ${e.javaClass.simpleName}")
            errorPayload(AppLaunchError.INTERNAL_ERROR.code, "Unable to look up the app.")
        }
    }

    fun isInstalled(name: String?): Boolean {
        val raw = name?.trim().orEmpty()
        if (raw.isEmpty() || raw.length > MAX_APP_NAME_LENGTH) return false
        return try {
            service.isAppInstalled(raw)
        } catch (_: Exception) {
            false
        }
    }

    fun listLaunchableApps(limit: Int = 100): List<Map<String, Any?>> {
        val safeLimit = limit.coerceIn(1, 200)
        return try {
            service.getInstalledLaunchableApps().take(safeLimit).map { app: AppInfo ->
                mapOf("label" to app.appName, "packageName" to app.packageName)
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun executeLaunch(name: String, commandId: String?): Map<String, Any?> {
        if (!launchLock.tryLock()) {
            return busyPayload()
        }
        try {
            return launcherPayload(service.launchApp(name, commandId))
        } catch (e: Exception) {
            logger.log("ERROR", "launch failed: ${e.javaClass.simpleName}")
            return errorPayload(AppLaunchError.INTERNAL_ERROR.code, "Unable to open the app.")
        } finally {
            launchLock.unlock()
        }
    }

    private fun busyPayload(): Map<String, Any?> = linkedMapOf(
        "status" to LaunchStatus.ALREADY_LAUNCHING,
        "success" to true,
        "label" to null,
        "appName" to null,
        "packageName" to null,
        "errorCode" to AppLaunchError.DUPLICATE_COMMAND.code,
        "message" to "A launch is already in progress."
    )

    private fun launcherPayload(result: LaunchResult): Map<String, Any?> {
        val status = when (result.status) {
            LaunchStatus.LAUNCHED, LaunchStatus.ALREADY_LAUNCHING, LaunchStatus.RESOLVED -> result.status
            LaunchStatus.NOT_LAUNCHABLE -> LaunchStatus.NOT_LAUNCHABLE
            LaunchStatus.AMBIGUOUS -> LaunchStatus.AMBIGUOUS
            else -> result.status
        }
        // Legacy status vocabulary kept alongside the rich one for older web bundles.
        val legacyStatus = when (status) {
            LaunchStatus.LAUNCHED, LaunchStatus.ALREADY_LAUNCHING, LaunchStatus.RESOLVED -> "launched"
            LaunchStatus.NOT_INSTALLED -> "not_found"
            LaunchStatus.NOT_LAUNCHABLE -> "not_launchable"
            LaunchStatus.AMBIGUOUS -> "ambiguous"
            LaunchStatus.INVALID_REQUEST -> "invalid_request"
            else -> if (result.success) "launched" else "unavailable"
        }
        val payload = linkedMapOf<String, Any?>(
            "status" to legacyStatus,
            "richStatus" to status,
            "success" to (result.success && status != LaunchStatus.ALREADY_LAUNCHING),
            "alreadyLaunching" to (status == LaunchStatus.ALREADY_LAUNCHING),
            "label" to result.appName,
            "appName" to result.appName,
            "packageName" to result.packageName,
            "errorCode" to result.errorCode,
            "message" to result.message,
            "confidence" to result.confidence,
            "resolvedBy" to result.resolvedBy
        )
        if (result.candidates.isNotEmpty()) {
            payload["matches"] = result.candidates.map {
                mapOf(
                    "label" to it.appName,
                    "packageName" to it.packageName,
                    "confidence" to it.confidence
                )
            }
        }
        if (result.suggestions.isNotEmpty()) {
            payload["suggestions"] = result.suggestions
        }
        return payload
    }

    private fun invalid(message: String): Map<String, Any?> = linkedMapOf(
        "status" to "invalid_request",
        "richStatus" to LaunchStatus.INVALID_REQUEST,
        "success" to false,
        "label" to null,
        "appName" to null,
        "packageName" to null,
        "errorCode" to AppLaunchError.INVALID_REQUEST.code,
        "message" to message
    )

    private fun reject(code: String, message: String): Map<String, Any?> = linkedMapOf(
        "status" to "unavailable",
        "richStatus" to LaunchStatus.UNAVAILABLE,
        "success" to false,
        "label" to null,
        "appName" to null,
        "packageName" to null,
        "errorCode" to code,
        "message" to message
    )

    private fun errorPayload(code: String, message: String): Map<String, Any?> = linkedMapOf(
        "status" to "unavailable",
        "richStatus" to LaunchStatus.ERROR,
        "success" to false,
        "label" to null,
        "appName" to null,
        "packageName" to null,
        "errorCode" to code,
        "message" to message
    )

    companion object {
        fun normalizeCommandKey(value: String): String =
            value.trim().lowercase(Locale.ROOT).replace(Regex("\\s+"), " ")
    }
}
