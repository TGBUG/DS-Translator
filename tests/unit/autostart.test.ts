import { describe, expect, it } from 'vitest'
import {
  AUTOSTART_RUN_KEY,
  AUTOSTART_VALUE_NAME,
  autoStartEntryMatchesOutput,
  autoStartExecutable,
  isAutoStartValueMissingError,
  windowsAutoStartCommand
} from '../../src/shared/autostart'

describe('Windows autostart helpers', () => {
  it('uses the stable portable launcher instead of the extracted temp executable', () => {
    expect(autoStartExecutable('C:\\Temp\\extract\\DS-Translator.exe', 'D:\\Apps\\DS-Translator.exe')).toBe(
      'D:\\Apps\\DS-Translator.exe'
    )
  })

  it('falls back to process.execPath for installed and unpacked builds', () => {
    expect(autoStartExecutable('C:\\Apps\\DS-Translator.exe', undefined)).toBe(
      'C:\\Apps\\DS-Translator.exe'
    )
    expect(autoStartExecutable('C:\\Apps\\DS-Translator.exe', '  ')).toBe(
      'C:\\Apps\\DS-Translator.exe'
    )
  })

  it('builds a quoted hidden launch command', () => {
    expect(windowsAutoStartCommand('C:\\Program Files\\DS-Translator.exe')).toBe(
      '"C:\\Program Files\\DS-Translator.exe" --hidden'
    )
  })

  it('matches only the current executable and requires --hidden', () => {
    const exe = 'C:\\Apps\\DS-Translator.exe'
    const ok =
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n' +
      '    DS-Translator    REG_SZ    "' +
      exe +
      '" --hidden\r\n'
    expect(autoStartEntryMatchesOutput(ok, exe)).toBe(true)
    expect(autoStartEntryMatchesOutput(ok, 'C:\\Old\\DS-Translator.exe')).toBe(false)
    expect(autoStartEntryMatchesOutput(ok.replace(' --hidden', ''), exe)).toBe(false)
    expect(autoStartEntryMatchesOutput('', exe)).toBe(false)
  })

  it('recognizes missing-value messages from English and Chinese Windows', () => {
    expect(
      isAutoStartValueMissingError(
        'ERROR: The system was unable to find the specified registry key or value.'
      )
    ).toBe(true)
    expect(isAutoStartValueMissingError('错误: 系统找不到指定的注册表项或值。')).toBe(true)
    expect(isAutoStartValueMissingError('ERROR: Access is denied.')).toBe(false)
    expect(AUTOSTART_RUN_KEY).toContain('CurrentVersion\\Run')
    expect(AUTOSTART_VALUE_NAME).toBe('DS-Translator')
  })
})
