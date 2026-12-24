import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { DashboardState } from '../models/dashboard';
import type { Logger } from '../utils/errorHandler';
import { parseWebviewMessage, type WebviewMessage } from './webviewMessages';

export interface DashboardController {
  getState(): DashboardState;
  handleMessage(message: WebviewMessage): Promise<void>;
  onVisibilityChanged(visible: boolean): void;
}

/** Hosts the sidebar. It only renders state and forwards validated messages. */
export class DashboardProvider implements vscode.WebviewViewProvider {
  static readonly viewId = 'droidCapture.dashboard';
  private view?: vscode.WebviewView;
  private updateQueued = false;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly controller: DashboardController,
    private readonly logger: Logger,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const mediaRoot = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [mediaRoot] };
    view.webview.onDidReceiveMessage((raw: unknown) => {
      const message = parseWebviewMessage(raw);
      if (message) {
        void this.controller.handleMessage(message);
      } else {
        this.logger.warn('Ignored an unrecognized message from the sidebar.');
      }
    });
    view.onDidChangeVisibility(() => this.controller.onVisibilityChanged(view.visible));
    view.onDidDispose(() => {
      this.view = undefined;
      this.controller.onVisibilityChanged(false);
    });
    view.webview.html = this.render(view.webview, mediaRoot);
    this.controller.onVisibilityChanged(true);
  }

  /** Coalesces bursts of changes into one message. */
  update(): void {
    if (!this.view || this.updateQueued) {
      return;
    }
    this.updateQueued = true;
    setImmediate(() => {
      this.updateQueued = false;
      void this.view?.webview.postMessage({ type: 'state', state: this.controller.getState() });
    });
  }

  private render(webview: vscode.Webview, mediaRoot: vscode.Uri): string {
    const nonce = randomBytes(16).toString('base64');
    const uri = (...parts: string[]): string => webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, ...parts)).toString();
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource}`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
    return renderDashboardHtml({ csp, nonce, codicons: uri('codicons', 'codicon.css'), styles: uri('styles.css'), script: uri('dashboard.js') });
  }
}

export function renderDashboardHtml(parts: { csp: string; nonce: string; codicons: string; styles: string; script: string }): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${parts.csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${parts.codicons}">
  <link rel="stylesheet" href="${parts.styles}">
  <title>DroidCapture</title>
</head>
<body>
  <header class="header">
    <svg class="logo" viewBox="0 0 24 24" aria-hidden="true"><path d="M17 8V4.5A2 2 0 0 0 15 2.5H7a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h2.5"/><path d="M9.5 5.5h3"/><path d="M12.5 13h1.6l.9-1.5h3l.9 1.5h1.6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z"/><circle cx="16.5" cy="16.8" r="1.9"/></svg>
    <div class="header-text"><h1>DroidCapture</h1><span id="adb-version" class="muted"></span></div>
    <button id="refresh-devices" class="icon-button" title="Refresh devices" aria-label="Refresh devices"><span class="codicon codicon-refresh" aria-hidden="true"></span></button>
  </header>
  <main>
    <section aria-labelledby="devices-title">
      <h2 id="devices-title">Connected devices</h2>
      <div id="devices"></div>
    </section>
    <section aria-label="Capture">
      <div id="actions" class="actions">
        <button id="screenshot" class="button primary"><span class="codicon codicon-device-camera" aria-hidden="true"></span><span class="label">Take Screenshot</span></button>
        <button id="record" class="button secondary"><span class="codicon codicon-record" aria-hidden="true"></span><span class="label">Start Recording</span></button>
      </div>
      <div id="recording-status" class="recording-status" hidden><span class="dot" aria-hidden="true"></span><span id="recording-label"></span><span id="timer" class="timer" role="timer"></span></div>
      <div id="notice" aria-live="polite"></div>
    </section>
    <section aria-labelledby="history-title">
      <div class="section-header"><h2 id="history-title">Capture history</h2>
        <button id="open-folder" class="icon-button" title="Open captures folder" aria-label="Open captures folder"><span class="codicon codicon-folder-opened" aria-hidden="true"></span></button>
        <button id="refresh-history" class="icon-button" title="Refresh history" aria-label="Refresh history"><span class="codicon codicon-refresh" aria-hidden="true"></span></button>
      </div>
      <div id="history"></div>
    </section>
    <section aria-labelledby="settings-title">
      <div class="section-header"><h2 id="settings-title">Settings</h2>
        <button id="open-settings" class="icon-button" title="Open all DroidCapture settings" aria-label="Open all DroidCapture settings"><span class="codicon codicon-settings-gear" aria-hidden="true"></span></button>
      </div>
      <div id="settings"></div>
    </section>
  </main>
  <script nonce="${parts.nonce}" src="${parts.script}"></script>
</body>
</html>`;
}
