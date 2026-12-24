import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DroidCaptureError } from '../utils/errorHandler';

export interface LocatorEnvironment {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  isFile(candidate: string): Promise<boolean>;
}

const defaultEnvironment: LocatorEnvironment = {
  platform: process.platform,
  env: process.env,
  home: os.homedir(),
  isFile: async (candidate) => {
    try {
      return (await fs.stat(candidate)).isFile();
    } catch {
      return false; // Not there or not readable: either way it is not a usable candidate.
    }
  },
};

const INSTALL_HINTS: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'Quick install: run "winget install Google.PlatformTools" in a terminal, then restart VS Code.',
  darwin: 'Quick install: run "brew install --cask android-platform-tools" in a terminal, then restart VS Code.',
  linux: 'Quick install: run "sudo apt install adb" (or your distribution\'s equivalent), then restart VS Code.',
};

export function adbMissingMessage(platform: NodeJS.Platform = process.platform): string {
  const hint = INSTALL_HINTS[platform];
  return `Android Debug Bridge (ADB) was not found. Install Android SDK Platform-Tools, or set the path to ADB in settings.${hint ? ` ${hint}` : ''}`;
}

export const ADB_MISSING_MESSAGE = adbMissingMessage();

/**
 * Finds the ADB executable and returns an absolute path. Resolving it here, instead of letting
 * the OS search for "adb", keeps Windows from running an adb.exe out of the current directory,
 * and finds the SDK when VS Code was started without the shell's PATH (common on macOS).
 */
export async function locateAdb(configured: string, host: LocatorEnvironment = defaultEnvironment): Promise<string> {
  const p = host.platform === 'win32' ? path.win32 : path.posix;
  const executable = host.platform === 'win32' ? 'adb.exe' : 'adb';
  const setting = configured.trim().replace(/^"(.*)"$/, '$1');

  if (setting && setting !== 'adb' && setting !== 'adb.exe') {
    const expanded = /^~[\\/]/.test(setting) ? p.join(host.home, setting.slice(2)) : setting;
    if (!p.isAbsolute(expanded)) {
      throw new DroidCaptureError('ADB_NOT_FOUND', 'The ADB path setting must be "adb" or an absolute path.', setting);
    }
    if (host.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(expanded)) {
      throw new DroidCaptureError('ADB_NOT_FOUND', 'The ADB path must point to adb.exe, not to a script.', expanded);
    }
    const candidates = [expanded, p.join(expanded, executable), ...(host.platform === 'win32' ? [`${expanded}.exe`] : [])];
    for (const candidate of candidates) {
      if (await host.isFile(candidate)) {
        return candidate;
      }
    }
    throw new DroidCaptureError('ADB_NOT_FOUND', 'No ADB executable exists at the path in settings. Correct the path, or set it back to "adb".', expanded);
  }

  for (const directory of searchDirectories(host, p)) {
    const candidate = p.join(directory, executable);
    if (await host.isFile(candidate)) {
      return candidate;
    }
  }
  throw new DroidCaptureError('ADB_NOT_FOUND', adbMissingMessage(host.platform));
}

function searchDirectories(host: LocatorEnvironment, p: path.PlatformPath): string[] {
  const { env, home, platform } = host;
  const pathVariable = env['PATH'] ?? env['Path'] ?? '';
  const directories = pathVariable
    .split(p.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter((entry) => p.isAbsolute(entry));
  for (const sdk of [env['ANDROID_HOME'], env['ANDROID_SDK_ROOT']]) {
    if (sdk && p.isAbsolute(sdk)) {
      directories.push(p.join(sdk, 'platform-tools'));
    }
  }
  if (platform === 'win32') {
    directories.push(p.join(env['LOCALAPPDATA'] ?? p.join(home, 'AppData', 'Local'), 'Android', 'Sdk', 'platform-tools'));
  } else if (platform === 'darwin') {
    directories.push(p.join(home, 'Library', 'Android', 'sdk', 'platform-tools'), '/opt/homebrew/bin', '/usr/local/bin');
  } else {
    directories.push(p.join(home, 'Android', 'Sdk', 'platform-tools'), '/usr/lib/android-sdk/platform-tools', '/usr/bin');
  }
  return directories;
}
