package com.rajeevranjan.manusremix

import android.util.Log
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.rajeevranjan.manusremix.agent.AppLaunchIntentHandler
import com.rajeevranjan.manusremix.integration.NativeAppLauncherBridge
import com.rajeevranjan.manusremix.launcher.AppLaunchIntentExtractor
import com.rajeevranjan.manusremix.launcher.AppLogger
import com.rajeevranjan.manusremix.launcher.AppLauncherService

/**
 * Capacitor plugin exposing Deku AI's native app launching engine to the
 * existing WebView app. Only verified launcher intents for installed apps are
 * ever started; arbitrary intents, URLs and components are not accepted.
 */
@CapacitorPlugin(name = "AppLauncher")
class AppLauncherPlugin : Plugin() {
    private val logger = AppLogger { level, message ->
        when (level) {
            "ERROR" -> Log.e(TAG, message)
            "WARN" -> Log.w(TAG, message)
            else -> Log.i(TAG, message)
        }
    }

    private var service: AppLauncherService? = null
    private var launcherBridge: NativeAppLauncherBridge? = null

    override fun load() {
        val hostContext = getContext()
        if (hostContext == null) {
            Log.e(TAG, "Capacitor context unavailable; launcher disabled.")
            return
        }
        val appContext = hostContext.applicationContext ?: hostContext
        val launcherService = AppLauncherService(appContext, logger)
        service = launcherService
        launcherBridge = NativeAppLauncherBridge(
            service = launcherService,
            intentHandler = AppLaunchIntentHandler(
                extractRequestedApp = { AppLaunchIntentExtractor.extractLaunchTarget(it) },
                extractInfoTarget = { AppLaunchIntentExtractor.extractInfoTarget(it) },
                isQuestionOrInfoQuery = { AppLaunchIntentExtractor.isQuestionOrInfoQuery(it) }
            ),
            logger = logger
        )
    }

    override fun handleOnDestroy() {
        service?.close()
        super.handleOnDestroy()
    }

    @PluginMethod
    fun open(call: PluginCall) {
        val name = call.getString("name")
        val userCommand = call.getString("userCommand")
        val commandId = call.getString("commandId")
        val result = launcherBridge?.open(name, userCommand, commandId)
            ?: mapOf("status" to "unavailable", "success" to false, "message" to "Launcher unavailable.")
        call.resolve(toJSObject(result))
    }

    @PluginMethod
    fun launchByPackage(call: PluginCall) {
        val result = launcherBridge?.launchByPackage(call.getString("packageName"), call.getString("commandId"))
            ?: mapOf("status" to "unavailable", "success" to false)
        call.resolve(toJSObject(result))
    }

    @PluginMethod
    fun find(call: PluginCall) {
        val result = launcherBridge?.find(call.getString("name"))
            ?: mapOf("status" to "not_installed", "success" to false)
        call.resolve(toJSObject(result))
    }

    @PluginMethod
    fun isInstalled(call: PluginCall) {
        call.resolve(JSObject().put("installed", launcherBridge?.isInstalled(call.getString("name")) ?: false))
    }

    @PluginMethod
    fun getLaunchableApps(call: PluginCall) {
        val apps = JSArray()
        launcherBridge?.listLaunchableApps()?.forEach { entry ->
            val item = JSObject()
            val label = entry["label"] as? String ?: ""
            val packageName = entry["packageName"] as? String ?: ""
            item.put("label", label)
            item.put("packageName", packageName)
            apps.put(item)
        }
        call.resolve(JSObject().put("apps", apps))
    }

    private fun toJSObject(map: Map<String, Any?>): JSObject {
        val out = JSObject()
        for ((key, value) in map) {
            when (value) {
                null -> {}
                is String -> out.put(key, value)
                is Boolean -> out.put(key, value)
                is Int -> out.put(key, value)
                is Long -> out.put(key, value)
                is Double -> out.put(key, value)
                is Float -> out.put(key, value.toDouble())
                is List<*> -> {
                    val array = JSArray()
                    for (item in value) {
                        when (item) {
                            null -> array.put(null as Any?)
                            is String -> array.put(item)
                            is Boolean -> array.put(item)
                            is Map<*, *> -> array.put(toJSObject(item.entries.associate { it.key.toString() to it.value }))
                            else -> array.put(item.toString())
                        }
                    }
                    out.put(key, array)
                }
                is Map<*, *> -> out.put(key, toJSObject(value.entries.associate { it.key.toString() to it.value }))
                else -> out.put(key, value.toString())
            }
        }
        return out
    }

    companion object {
        private const val TAG = "DekuAppLauncher"
    }
}
