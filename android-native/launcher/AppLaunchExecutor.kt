package com.rajeevranjan.manusremix.launcher

/**
 * Executes a verified launch for a package that is already present in the
 * installed-app catalog.
 *
 * Safety properties:
 *  - Only packages matching the Android package grammar are accepted.
 *  - The package must be visible and expose a launcher activity.
 *  - The actual intent is built exclusively by [AppLaunchDriver] from
 *    PackageManager's launcher intent; arbitrary intents/URLs/components are
 *    never accepted.
 */
class AppLaunchExecutor(
    private val driver: AppLaunchDriver,
    private val logger: AppLogger = AppLogger.NOOP
) {
    fun launch(packageName: String): LaunchResult {
        if (!PACKAGE_NAME_PATTERN.matches(packageName)) {
            return LaunchResult(
                success = false,
                status = LaunchStatus.INVALID_REQUEST,
                errorCode = AppLaunchError.INVALID_REQUEST.code,
                message = "Invalid package name."
            )
        }

        val hasIntent = try {
            driver.hasLaunchIntent(packageName)
        } catch (e: Exception) {
            logger.log("ERROR", "hasLaunchIntent failed: ${e.javaClass.simpleName}")
            false
        }
        if (!hasIntent) {
            val visible = try {
                driver.isVisible(packageName)
            } catch (_: Exception) {
                false
            }
            val label = labelOf(packageName)
            return if (visible) {
                LaunchResult(
                    success = false,
                    status = LaunchStatus.NOT_LAUNCHABLE,
                    appName = label,
                    packageName = packageName,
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

        val label = labelOf(packageName)
        val outcome = try {
            driver.launch(packageName)
        } catch (e: Exception) {
            logger.log("ERROR", "launch failed: ${e.javaClass.simpleName}")
            return LaunchResult(
                success = false,
                status = LaunchStatus.ERROR,
                appName = label,
                packageName = packageName,
                errorCode = AppLaunchError.INTERNAL_ERROR.code,
                message = "Unable to open the app."
            )
        }

        return when (outcome) {
            LaunchOutcome.Launched -> LaunchResult(
                success = true,
                status = LaunchStatus.LAUNCHED,
                appName = label ?: packageName,
                packageName = packageName,
                message = "Launched."
            )
            LaunchOutcome.ActivityNotFound -> LaunchResult(
                success = false,
                status = LaunchStatus.UNAVAILABLE,
                appName = label,
                packageName = packageName,
                errorCode = AppLaunchError.ACTIVITY_NOT_FOUND.code,
                message = "The app's launch activity could not be opened."
            )
            LaunchOutcome.SecurityBlocked -> LaunchResult(
                success = false,
                status = LaunchStatus.UNAVAILABLE,
                appName = label,
                packageName = packageName,
                errorCode = AppLaunchError.SECURITY_BLOCKED.code,
                message = "The system blocked launching this app."
            )
            LaunchOutcome.TimedOut -> LaunchResult(
                success = false,
                status = LaunchStatus.TIMEOUT,
                appName = label,
                packageName = packageName,
                errorCode = AppLaunchError.TIMEOUT.code,
                message = "Opening the app timed out."
            )
            LaunchOutcome.Cancelled -> LaunchResult(
                success = false,
                status = LaunchStatus.CANCELLED,
                appName = label,
                packageName = packageName,
                errorCode = AppLaunchError.CANCELLED.code,
                message = "App launch was cancelled."
            )
            is LaunchOutcome.Failed -> LaunchResult(
                success = false,
                status = LaunchStatus.ERROR,
                appName = label,
                packageName = packageName,
                errorCode = AppLaunchError.INTERNAL_ERROR.code,
                message = "Unable to open the app."
            )
        }
    }

    private fun labelOf(packageName: String): String? = try {
        driver.labelOf(packageName)?.takeIf { it.isNotBlank() }
    } catch (_: Exception) {
        null
    }
}
