package com.rajeevranjan.manusremix.launcher

/** Tiny logging seam so the launcher core stays testable on the JVM. */
fun interface AppLogger {
    fun log(level: String, message: String)

    companion object {
        val NOOP: AppLogger = AppLogger { _, _ -> }
    }
}
