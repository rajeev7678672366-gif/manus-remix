package com.rajeevranjan.manusremix.launcher

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Outcome of asking Android to start a verified launcher intent. */
sealed class LaunchOutcome {
    object Launched : LaunchOutcome()
    object ActivityNotFound : LaunchOutcome()
    object SecurityBlocked : LaunchOutcome()
    object TimedOut : LaunchOutcome()
    object Cancelled : LaunchOutcome()
    data class Failed(val reason: String? = null) : LaunchOutcome()
}

/**
 * Android-facing seam used by [AppLaunchExecutor]. Keeping the platform calls
 * behind this interface lets the executor's decision logic be unit tested on a
 * plain JVM.
 */
interface AppLaunchDriver {
    /** PackageManager says this package has a resolvable launch intent. */
    fun hasLaunchIntent(packageName: String): Boolean

    /** Package is visible to Deku (installed and not hidden by package visibility). */
    fun isVisible(packageName: String): Boolean

    /** Display label for a package, if resolvable. */
    fun labelOf(packageName: String): String?

    /** Starts the verified launcher intent. Never accepts arbitrary intents. */
    fun launch(packageName: String): LaunchOutcome
}

/**
 * Production driver: resolves `getLaunchIntentForPackage`, adds
 * `FLAG_ACTIVITY_NEW_TASK`, and dispatches `startActivity` on the main thread
 * (Capacitor plugin methods run off the main thread).
 */
class AndroidAppLaunchDriver(
    context: Context,
    private val logger: AppLogger = AppLogger.NOOP,
    private val startActivityDispatcher: ((Intent) -> Unit)? = null
) : AppLaunchDriver {
    private val appContext = context.applicationContext ?: context

    override fun hasLaunchIntent(packageName: String): Boolean = try {
        appContext.packageManager.getLaunchIntentForPackage(packageName)?.component != null
    } catch (_: Exception) {
        false
    }

    override fun isVisible(packageName: String): Boolean = try {
        @Suppress("DEPRECATION")
        appContext.packageManager.getApplicationInfo(packageName, 0)
        true
    } catch (_: PackageManager.NameNotFoundException) {
        false
    } catch (_: Exception) {
        false
    }

    @Suppress("DEPRECATION")
    override fun labelOf(packageName: String): String? = try {
        val info = appContext.packageManager.getApplicationInfo(packageName, 0)
        appContext.packageManager.getApplicationLabel(info)?.toString()?.takeIf { it.isNotBlank() }
    } catch (_: Exception) {
        null
    }

    override fun launch(packageName: String): LaunchOutcome {
        val intent = try {
            appContext.packageManager.getLaunchIntentForPackage(packageName)
        } catch (e: Exception) {
            logger.log("ERROR", "getLaunchIntentForPackage failed: ${e.javaClass.simpleName}")
            return LaunchOutcome.Failed(e.javaClass.simpleName)
        } ?: return LaunchOutcome.ActivityNotFound
        if (intent.component == null || intent.component?.packageName != packageName) {
            return LaunchOutcome.ActivityNotFound
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            when (dispatchStartActivity(intent)) {
                DispatchResult.Started -> LaunchOutcome.Launched
                DispatchResult.TimedOut -> LaunchOutcome.TimedOut
                DispatchResult.Interrupted -> LaunchOutcome.Cancelled
            }
        } catch (_: ActivityNotFoundException) {
            LaunchOutcome.ActivityNotFound
        } catch (_: SecurityException) {
            LaunchOutcome.SecurityBlocked
        } catch (e: Exception) {
            logger.log("ERROR", "startActivity failed: ${e.javaClass.simpleName}")
            LaunchOutcome.Failed(e.javaClass.simpleName)
        }
    }

    private enum class DispatchResult { Started, TimedOut, Interrupted }

    private fun dispatchStartActivity(intent: Intent): DispatchResult {
        val dispatcher = startActivityDispatcher
        if (dispatcher != null) {
            dispatcher(intent)
            return DispatchResult.Started
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            appContext.startActivity(intent)
            return DispatchResult.Started
        }
        var failure: Throwable? = null
        val done = CountDownLatch(1)
        val mainHandler = Handler(Looper.getMainLooper())
        val posted = mainHandler.post {
            try {
                appContext.startActivity(intent)
            } catch (t: Throwable) {
                failure = t
            } finally {
                done.countDown()
            }
        }
        if (!posted) {
            throw IllegalStateException("Main thread unavailable for launch.")
        }
        val finished = try {
            done.await(START_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            return DispatchResult.Interrupted
        }
        if (!finished) {
            logger.log("ERROR", "startActivity dispatch timed out.")
            return DispatchResult.TimedOut
        }
        failure?.let { throw it }
        return DispatchResult.Started
    }

    companion object {
        const val START_TIMEOUT_MS = 4_000L
    }
}
