package com.rajeevranjan.manusremix.launcher

import android.content.Context
import java.util.concurrent.atomic.AtomicLong

/**
 * Deku AI native app launching service.
 *
 * Orchestrates: cached discovery → name resolution → duplicate-command guard →
 * validated launch. All methods are synchronous and safe to call from a
 * background thread (Capacitor plugin methods run on a background thread).
 */
class AppLauncherService(
    private val logger: AppLogger = AppLogger.NOOP,
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val appsProvider: InstalledAppsProvider,
    private val executor: AppLaunchExecutor
) {
    /** Production constructor: wires the real PackageManager-backed repository and driver. */
    constructor(
        context: Context,
        logger: AppLogger = AppLogger.NOOP,
        clock: () -> Long = { System.currentTimeMillis() }
    ) : this(
        logger = logger,
        clock = clock,
        appsProvider = InstalledAppRepository(context.applicationContext ?: context, clock),
        executor = AppLaunchExecutor(
            AndroidAppLaunchDriver(context.applicationContext ?: context, logger),
            logger
        )
    )

    init {
        (appsProvider as? InstalledAppRepository)?.registerPackageChangeListener()
    }

    private var lastLaunch: LastLaunch? = null

    private data class LastLaunch(
        val packageName: String,
        val fingerprint: String,
        val at: Long
    )

    fun close() {
        (appsProvider as? InstalledAppRepository)?.unregisterPackageChangeListener()
    }

    fun findInstalledApp(appName: String): LaunchResult {
        val resolution = AppNameResolver.resolve(appName, appsProvider.getInstalledApps())
        return resolutionToResult(resolution)
    }

    fun getInstalledLaunchableApps(): List<AppInfo> =
        appsProvider.getInstalledApps().filter { it.isLaunchable }

    fun isAppInstalled(appName: String): Boolean {
        val query = appName.trim()
        if (query.isEmpty()) return false
        if (PACKAGE_NAME_PATTERN.matches(query)) {
            return appsProvider.isInstalled(query)
        }
        return AppNameResolver.resolve(query, appsProvider.getInstalledApps()).app != null
    }

    fun launchApp(appName: String): LaunchResult = launchApp(appName, commandId = null)

    fun launchApp(appName: String, commandId: String?): LaunchResult {
        val query = appName.trim()
        if (query.isEmpty() || query.length > MAX_APP_NAME_LENGTH || query.any { it.isISOControl() }) {
            return LaunchResult(
                success = false,
                status = LaunchStatus.INVALID_REQUEST,
                errorCode = AppLaunchError.INVALID_REQUEST.code,
                message = "Invalid app name."
            )
        }

        val resolution = AppNameResolver.resolve(query, appsProvider.getInstalledApps())
        val resolved = resolutionToResult(resolution)
        if (resolution.status != LaunchStatus.RESOLVED) {
            return resolved
        }
        val app = resolution.app ?: return resolved

        val resolvedBy = resolution.resolvedBy.orEmpty()
        detectDuplicate(app, commandId, resolvedBy)?.let { duplicate ->
            logger.log("INFO", "Duplicate launch suppressed for ${app.packageName}")
            return duplicate.copy(
                appName = app.appName,
                packageName = app.packageName,
                resolvedBy = resolution.resolvedBy,
                confidence = resolution.confidence
            )
        }

        val launchResult = executor.launch(app.packageName).copy(
            appName = app.appName,
            resolvedBy = resolution.resolvedBy,
            confidence = resolution.confidence
        )

        if (launchResult.success) {
            lastLaunch = LastLaunch(app.packageName, fingerprint(app, resolvedBy), clock())
        }
        logger.log(
            if (launchResult.success) "INFO" else "WARN",
            "launch ${app.packageName} -> ${launchResult.status} (${launchResult.errorCode ?: "ok"})"
        )
        return launchResult
    }

    fun launchAppByPackage(packageName: String): LaunchResult = launchAppByPackage(packageName, commandId = null)

    fun launchAppByPackage(packageName: String, commandId: String?): LaunchResult {
        val pkg = packageName.trim()
        if (!PACKAGE_NAME_PATTERN.matches(pkg)) {
            return LaunchResult(
                success = false,
                status = LaunchStatus.INVALID_REQUEST,
                errorCode = AppLaunchError.INVALID_REQUEST.code,
                message = "Invalid package name."
            )
        }
        // Only packages the catalog has confirmed as launchable may be launched.
        val verified = appsProvider.getInstalledApps().firstOrNull { it.packageName == pkg }
        if (verified == null) {
            val visible = try {
                appsProvider.isInstalled(pkg)
            } catch (_: Exception) {
                false
            }
            return if (visible) {
                LaunchResult(
                    success = false,
                    status = LaunchStatus.NOT_LAUNCHABLE,
                    packageName = pkg,
                    errorCode = AppLaunchError.NOT_LAUNCHABLE.code,
                    message = "App is installed but has no launchable activity."
                )
            } else {
                LaunchResult(
                    success = false,
                    status = LaunchStatus.NOT_INSTALLED,
                    errorCode = AppLaunchError.NOT_INSTALLED.code,
                    message = "App is not installed on this device."
                )
            }
        }
        detectDuplicate(verified, commandId, "package")?.let { duplicate ->
            return duplicate.copy(
                appName = verified.appName,
                packageName = verified.packageName,
                resolvedBy = "package",
                confidence = 1.0
            )
        }
        val result = executor.launch(verified.packageName).copy(resolvedBy = "package", confidence = 1.0)
        if (result.success) {
            lastLaunch = LastLaunch(verified.packageName, fingerprint(verified, "package"), clock())
        }
        return result
    }

    /**
     * Short-lived idempotency guard:
     *  - the same explicit commandId inside the window never launches twice
     *  - two rapid identical launches of the same app inside the window are treated as one
     */
    private fun detectDuplicate(app: AppInfo, commandId: String?, resolvedBy: String): LaunchResult? {
        val previous = lastLaunch ?: return null
        if (previous.packageName != app.packageName) return null
        val elapsed = clock() - previous.at
        if (elapsed !in 0..DUPLICATE_WINDOW_MS) return null
        val sameFingerprint = fingerprint(app, resolvedBy) == previous.fingerprint
        if (commandId != null || sameFingerprint) {
            return LaunchResult(
                success = true,
                status = LaunchStatus.ALREADY_LAUNCHING,
                errorCode = AppLaunchError.DUPLICATE_COMMAND.code,
                message = "App was already opened a moment ago."
            )
        }
        return null
    }

    private fun fingerprint(app: AppInfo, resolvedBy: String): String = "${app.packageName}|$resolvedBy"

    private fun resolutionToResult(resolution: NameResolution): LaunchResult =
        when (resolution.status) {
            LaunchStatus.RESOLVED -> LaunchResult(
                success = true,
                status = LaunchStatus.RESOLVED,
                appName = resolution.app?.appName,
                packageName = resolution.app?.packageName,
                confidence = resolution.confidence,
                resolvedBy = resolution.resolvedBy
            )
            LaunchStatus.NOT_LAUNCHABLE -> LaunchResult(
                success = false,
                status = LaunchStatus.NOT_LAUNCHABLE,
                appName = resolution.app?.appName,
                packageName = resolution.app?.packageName,
                errorCode = AppLaunchError.NOT_LAUNCHABLE.code,
                message = "App is installed but has no launchable activity.",
                confidence = resolution.confidence,
                resolvedBy = resolution.resolvedBy
            )
            LaunchStatus.AMBIGUOUS -> LaunchResult(
                success = false,
                status = LaunchStatus.AMBIGUOUS,
                errorCode = AppLaunchError.AMBIGUOUS_APP.code,
                message = "Multiple installed apps match this request.",
                candidates = resolution.candidates
            )
            LaunchStatus.INVALID_REQUEST -> LaunchResult(
                success = false,
                status = LaunchStatus.INVALID_REQUEST,
                errorCode = AppLaunchError.INVALID_REQUEST.code,
                message = "Invalid app name."
            )
            else -> LaunchResult(
                success = false,
                status = LaunchStatus.NOT_INSTALLED,
                errorCode = AppLaunchError.NOT_INSTALLED.code,
                message = "App is not installed on this device.",
                suggestions = resolution.suggestions
            )
        }

    companion object {
        /** Two identical launch commands within this window are treated as one. */
        const val DUPLICATE_WINDOW_MS = 2_500L

        private val requestCounter = AtomicLong(0)
        fun nextRequestId(): String = "launch_${System.currentTimeMillis()}_${requestCounter.incrementAndGet()}"
    }
}
