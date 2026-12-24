import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const WINDOWS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';
const WINDOWS_DOWNLOADS = '{374DE290-123F-4565-9164-39C4925E467B}';

/** Reads the value from `reg query`, expanding variables such as %USERPROFILE%. */
export function parseWindowsDownloads(output: string, env: NodeJS.ProcessEnv): string | undefined {
  const value = /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(output)?.[1];
  const expanded = value?.replace(/%([^%]+)%/g, (all, name: string) => env[name] ?? all);
  return expanded && path.win32.isAbsolute(expanded) && !expanded.includes('%') ? expanded : undefined;
}

/** Reads XDG_DOWNLOAD_DIR from ~/.config/user-dirs.dirs. */
export function parseXdgDownloads(content: string, home: string): string | undefined {
  const value = /^\s*XDG_DOWNLOAD_DIR="(.+)"\s*$/m.exec(content)?.[1]?.replace(/^\$HOME(?=\/|$)/, home);
  return value && path.posix.isAbsolute(value) ? value : undefined;
}

/** The user's Downloads folder, which Windows and Linux allow to be moved. */
export async function getDownloadsFolder(): Promise<string> {
  const home = os.homedir();
  const fallback = path.join(home, 'Downloads');
  try {
    if (process.platform === 'win32') {
      const reg = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'reg.exe');
      const { stdout } = await promisify(execFile)(reg, ['query', WINDOWS_KEY, '/v', WINDOWS_DOWNLOADS], { windowsHide: true, timeout: 3_000 });
      return parseWindowsDownloads(stdout, process.env) ?? fallback;
    }
    if (process.platform === 'linux') {
      const config = process.env['XDG_CONFIG_HOME'] ?? path.join(home, '.config');
      return parseXdgDownloads(await fs.readFile(path.join(config, 'user-dirs.dirs'), 'utf8'), home) ?? fallback;
    }
  } catch {
    // The folder was never moved, so there is no record of it.
  }
  return fallback;
}
