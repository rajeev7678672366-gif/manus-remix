/**
 * Error codes shared by the `launch_android_app` tool handler. Kept in a
 * dependency-light module so tests can import them without the native bridge.
 */
export const APP_LAUNCH_USER_ERRORS = {
  MISSING_COMMAND: 'An explicit user app launch command is required.',
  APP_NAME_MISMATCH: 'The requested app does not match the user command.',
  INFO_REQUEST: 'The user asked about an app; nothing was launched.',
  INVALID_ARGUMENT: 'An app name is required.',
  UNTRUSTED_SOURCE: 'An app can only be opened from an explicit user command.',
} as const;
