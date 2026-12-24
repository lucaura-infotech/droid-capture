// Copies VS Code's icon font into media/, so the webview has no runtime dependency on node_modules.
const fs = require('node:fs');
const path = require('node:path');
const from = path.join(__dirname, '..', 'node_modules', '@vscode', 'codicons', 'dist');
const to = path.join(__dirname, '..', 'media', 'codicons');
fs.mkdirSync(to, { recursive: true });
for (const file of ['codicon.css', 'codicon.ttf']) {
  fs.copyFileSync(path.join(from, file), path.join(to, file));
}
