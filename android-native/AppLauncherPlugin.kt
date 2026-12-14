package com.rajeevranjan.manusremix

import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.text.Normalizer
import java.util.Locale

/** Only resolves exact installed launcher labels or package IDs; never accepts intents or URLs. */
@CapacitorPlugin(name = "AppLauncher")
class AppLauncherPlugin : Plugin() {
    private fun normalize(value: String): String = Normalizer.normalize(value.trim(), Normalizer.Form.NFKC)
        .lowercase(Locale.ROOT).replace(Regex("\\s+"), " ")

    @PluginMethod
    fun open(call: PluginCall) {
        val name = call.getString("name")?.trim() ?: ""
        if (name.length !in 1..100 || name.any { it.isISOControl() } ||
            !name.matches(Regex("[\\p{L}\\p{M}\\p{N} ._'&+()-]+"))) {
            call.reject("Invalid app name")
            return
        }
        val pm = context.packageManager
        val query = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        @Suppress("DEPRECATION")
        val activities = if (Build.VERSION.SDK_INT >= 33) {
            pm.queryIntentActivities(query, PackageManager.ResolveInfoFlags.of(0))
        } else {
            pm.queryIntentActivities(query, 0)
        }
        val needle = normalize(name)
        val matches = activities.filter {
            val info = it.activityInfo ?: return@filter false
            info.exported && info.enabled && info.applicationInfo.enabled &&
                (normalize(it.loadLabel(pm).toString()) == needle || normalize(info.packageName) == needle)
        }.distinctBy { it.activityInfo.packageName }
        if (matches.isEmpty()) {
            call.resolve(JSObject().put("status", "not_found"))
            return
        }
        if (matches.size > 1) {
            val options = JSArray()
            matches.sortedBy { it.activityInfo.packageName }.forEach {
                options.put(JSObject().put("label", it.loadLabel(pm).toString()).put("packageName", it.activityInfo.packageName))
            }
            call.resolve(JSObject().put("status", "ambiguous").put("matches", options))
            return
        }
        val match = matches.single()
        // Launch the exact activity whose visible label matched, not another activity
        // that happens to be the package's default launcher.
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .setClassName(match.activityInfo.packageName, match.activityInfo.name)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            activity.startActivity(intent)
            call.resolve(JSObject().put("status", "launched").put("label", match.loadLabel(pm).toString()))
        } catch (_: ActivityNotFoundException) {
            call.resolve(JSObject().put("status", "unavailable"))
        } catch (_: SecurityException) {
            call.resolve(JSObject().put("status", "unavailable"))
        }
    }
}
