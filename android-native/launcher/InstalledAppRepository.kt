package com.rajeevranjan.manusremix.launcher

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import java.util.concurrent.atomic.AtomicReference

/** Read-only view of the device app catalog used by [AppLauncherService]. */
interface InstalledAppsProvider {
    fun getInstalledApps(): List<AppInfo>
    fun isInstalled(packageName: String): Boolean
}

/**
 * Cached, read-only catalog of installed apps that expose a launcher activity.
 *
 * Discovery uses the standard MAIN/LAUNCHER intent query, which respects
 * Android 11+ package visibility: only apps declared in the manifest
 * `<queries>` block (or otherwise visible) are returned. `QUERY_ALL_PACKAGES`
 * is never requested.
 *
 * The catalog is built off the main thread, cached for [CACHE_TTL_MS], and
 * invalidated when packages are added/removed/replaced.
 */
class InstalledAppRepository(
    context: Context,
    private val clock: () -> Long = { System.currentTimeMillis() }
) : InstalledAppsProvider {
    private val appContext = context.applicationContext ?: context

    private data class Snapshot(val apps: List<AppInfo>, val builtAt: Long)

    private val snapshot = AtomicReference<Snapshot?>(null)
    private val lock = Any()

    @Volatile
    private var receiverRegistered = false

    private val packageReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            invalidate()
        }
    }

    override fun getInstalledApps(): List<AppInfo> {
        val cached = snapshot.get()
        val now = clock()
        if (cached != null && now - cached.builtAt in 0..CACHE_TTL_MS) {
            return cached.apps
        }
        return refresh()
    }

    fun refresh(): List<AppInfo> {
        synchronized(lock) {
            val apps = queryLauncherApps()
            snapshot.set(Snapshot(apps, clock()))
            return apps
        }
    }

    fun invalidate() {
        snapshot.set(null)
    }

    fun getLaunchableApps(): List<AppInfo> = getInstalledApps().filter { it.isLaunchable }

    override fun isInstalled(packageName: String): Boolean {
        if (!PACKAGE_NAME_PATTERN.matches(packageName)) return false
        return getInstalledApps().any { it.packageName.equals(packageName, ignoreCase = true) }
    }

    fun registerPackageChangeListener() {
        if (receiverRegistered) return
        try {
            val filter = IntentFilter().apply {
                addAction(Intent.ACTION_PACKAGE_ADDED)
                addAction(Intent.ACTION_PACKAGE_REMOVED)
                addAction(Intent.ACTION_PACKAGE_REPLACED)
                addAction(Intent.ACTION_PACKAGE_CHANGED)
                addDataScheme("package")
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                appContext.registerReceiver(packageReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("UnspecifiedRegisterReceiverFlag")
                appContext.registerReceiver(packageReceiver, filter)
            }
            receiverRegistered = true
        } catch (_: Exception) {
            // Listener is an optimization only; cache TTL still guarantees freshness.
        }
    }

    fun unregisterPackageChangeListener() {
        if (!receiverRegistered) return
        try {
            appContext.unregisterReceiver(packageReceiver)
        } catch (_: Exception) {
        }
        receiverRegistered = false
    }

    @Suppress("DEPRECATION")
    private fun queryLauncherApps(): List<AppInfo> {
        val pm = appContext.packageManager
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val resolved = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(0))
            } else {
                pm.queryIntentActivities(intent, 0)
            }
        } catch (_: Exception) {
            emptyList()
        }

        val result = ArrayList<AppInfo>(resolved.size)
        for (info in resolved) {
            val activity = info.activityInfo ?: continue
            val application = activity.applicationInfo ?: continue
            if (!activity.exported || !activity.enabled || !application.enabled) continue
            val label = try {
                info.loadLabel(pm)?.toString()?.trim().orEmpty()
            } catch (_: Exception) {
                ""
            }
            if (label.isEmpty()) continue
            result.add(
                AppInfo(
                    appName = label,
                    packageName = activity.packageName,
                    isLaunchable = true,
                    activityName = activity.name
                )
            )
        }
        // One entry per package; keep the first launcher activity Android resolved.
        return result.distinctBy { it.packageName }.sortedBy { it.appName.lowercase() }
    }

    companion object {
        /** Cached catalog age before a rebuild. Package broadcasts invalidate sooner. */
        const val CACHE_TTL_MS = 60_000L
    }
}
