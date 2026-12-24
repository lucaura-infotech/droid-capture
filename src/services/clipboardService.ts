import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { DroidCaptureError } from '../utils/errorHandler';

interface ClipboardCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
  /** Feed the file through stdin instead of passing its path. */
  readonly useStdin?: boolean;
}

/** VS Code's clipboard API is text-only, so images go through each platform's own tool. */
export function clipboardCommands(platform: NodeJS.Platform, filePath: string, env: NodeJS.ProcessEnv = process.env): ClipboardCommand[] {
  if (platform === 'win32') {
    // The path travels in an environment variable, so it is never parsed as PowerShell.
    const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms,System.Drawing; " +
      '$image=[System.Drawing.Image]::FromFile($env:DROIDCAPTURE_IMAGE); ' +
      'try { $data=New-Object System.Windows.Forms.DataObject; $data.SetImage($image); ' +
      '[System.Windows.Forms.Clipboard]::SetDataObject($data,$true,5,100) } finally { $image.Dispose() }';
    return [{
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      env: { DROIDCAPTURE_IMAGE: filePath },
    }];
  }
  if (platform === 'darwin') {
    return [{
      command: 'osascript',
      args: ['-e', 'on run argv', '-e', 'set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)', '-e', 'end run', filePath],
    }];
  }
  const wayland: ClipboardCommand = { command: 'wl-copy', args: ['--type', 'image/png'], useStdin: true };
  const x11: ClipboardCommand = { command: 'xclip', args: ['-selection', 'clipboard', '-t', 'image/png', '-i', filePath] };
  return env['WAYLAND_DISPLAY'] ? [wayland, x11] : [x11, wayland];
}

export async function copyImageToClipboard(filePath: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const problems: string[] = [];
  for (const candidate of clipboardCommands(platform, filePath)) {
    try {
      await runClipboardCommand(candidate, filePath);
      return;
    } catch (error) {
      problems.push(`${candidate.command}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new DroidCaptureError(
    'CLIPBOARD_FAILED',
    platform === 'linux'
      ? 'The screenshot could not be copied. Install "wl-clipboard" (Wayland) or "xclip" (X11) and try again.'
      : 'The screenshot could not be copied to the clipboard.',
    problems.join('\n'),
  );
}

function runClipboardCommand(candidate: ClipboardCommand, filePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // stdout is ignored because xclip stays in the background holding it open.
    const child = spawn(candidate.command, candidate.args, {
      windowsHide: true,
      env: { ...process.env, ...candidate.env },
      stdio: [candidate.useStdin ? 'pipe' : 'ignore', 'ignore', 'pipe'],
    });
    let errors = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('timed out'));
    }, 15_000);
    child.stderr?.on('data', (chunk: Buffer) => { errors += chunk.toString('utf8'); });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      child.stderr?.destroy();
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(errors.trim() || `exited with code ${code}`));
      }
    });
    if (candidate.useStdin && child.stdin) {
      child.stdin.on('error', reject);
      createReadStream(filePath).on('error', reject).pipe(child.stdin);
    }
  });
}
