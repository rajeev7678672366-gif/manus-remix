package com.rajeevranjan.manusremix.launcher

/**
 * Stable, machine-readable error codes for the native app launching engine.
 * The TypeScript bridge maps these codes to user-facing wording so raw
 * exception text is never shown to the model or the user.
 */
enum class AppLaunchError(val code: String) {
    INVALID_REQUEST("INVALID_REQUEST"),
    NOT_INSTALLED("NOT_INSTALLED"),
    NOT_LAUNCHABLE("NOT_LAUNCHABLE"),
    AMBIGUOUS_APP("AMBIGUOUS_APP"),
    LAUNCH_ACTIVITY_NOT_FOUND("LAUNCH_ACTIVITY_NOT_FOUND"),
    ACTIVITY_NOT_FOUND("ACTIVITY_NOT_FOUND"),
    SECURITY_BLOCKED("SECURITY_BLOCKED"),
    DUPLICATE_COMMAND("DUPLICATE_COMMAND"),
    CANCELLED("CANCELLED"),
    TIMEOUT("TIMEOUT"),
    UNAVAILABLE("UNAVAILABLE"),
    UNSUPPORTED_PLATFORM("UNSUPPORTED_PLATFORM"),
    UNTRUSTED_SOURCE("UNTRUSTED_SOURCE"),
    APP_NAME_MISMATCH("APP_NAME_MISMATCH"),
    INTERNAL_ERROR("INTERNAL_ERROR")
}
