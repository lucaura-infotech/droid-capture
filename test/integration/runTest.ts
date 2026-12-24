import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

/** Runs suite.ts inside VS Code, against the scripted ADB and a temporary workspace. */
async function main(): Promise<void> {
  const project = path.resolve(__dirname, '..', '..', '..');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidcapture-vscode-'));
  const workspace = path.join(root, 'workspace');
  const adbDir = path.join(root, 'adb');
  await Promise.all([workspace, path.join(adbDir, 'fs'), path.join(adbDir, 'proc')].map((dir) => fs.mkdir(dir, { recursive: true })));
  await fs.writeFile(path.join(adbDir, 'scenario.json'), '{}');
  try {
    await runTests({
      // Set VSCODE_PATH to use an installed copy instead of downloading one.
      vscodeExecutablePath: process.env['VSCODE_PATH'],
      extensionDevelopmentPath: project,
      extensionTestsPath: path.join(__dirname, 'suite.js'),
      launchArgs: [workspace, '--disable-extensions', '--disable-workspace-trust', `--user-data-dir=${path.join(root, 'user')}`, `--extensions-dir=${path.join(root, 'extensions')}`],
      extensionTestsEnv: { DROIDCAPTURE_FAKE_ADB: path.join(project, 'test', 'helpers', 'fakeAdb.js'), FAKE_ADB_DIR: adbDir },
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
