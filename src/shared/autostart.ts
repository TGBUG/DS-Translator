// Windows Run-key helpers kept free of Electron so they can be unit-tested on
// any platform.

export const AUTOSTART_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
export const AUTOSTART_VALUE_NAME = 'DS-Translator'

/**
 * electron-builder's portable target extracts the app to a fresh temp directory
 * on every launch. Autostart must point at the stable portable launcher it
 * provides via PORTABLE_EXECUTABLE_FILE rather than that transient executable.
 */
export function autoStartExecutable(
  execPath: string,
  portableExecutableFile: string | undefined
): string {
  const portable = portableExecutableFile?.trim()
  return portable ? portable : execPath
}

export function windowsAutoStartCommand(execPath: string): string {
  return '"' + execPath + '" --hidden'
}

export function autoStartEntryMatchesOutput(stdout: string, executablePath: string): boolean {
  const haystack = stdout.toLowerCase()
  return (
    haystack.includes(AUTOSTART_VALUE_NAME.toLowerCase()) &&
    haystack.includes(executablePath.toLowerCase()) &&
    haystack.includes('--hidden')
  )
}

/**
 * reg.exe has no stable exit code that distinguishes "value already absent"
 * from a real failure. Its English and Chinese "not found" messages are
 * matched so absent entries can be treated as the desired end state while other
 * failures are surfaced to the user.
 */
export function isAutoStartValueMissingError(detail: string): boolean {
  return /unable to find|not found|cannot find|找不到/i.test(detail)
}
