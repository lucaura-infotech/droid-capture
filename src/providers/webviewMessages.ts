const SIMPLE = [
  'ready', 'refreshDevices', 'connectWireless', 'takeScreenshot', 'startRecording', 'stopRecording', 'refreshHistory', 'openCapturesFolder',
  'openWorkspace', 'installGuide', 'showLog', 'dismissNotice', 'editCaptureFolder', 'editAdbPath', 'editBitRate', 'openSettings',
] as const;
const CAPTURE = ['openCapture', 'revealCapture', 'copyCapture', 'deleteCapture'] as const;

export type SimpleMessageType = (typeof SIMPLE)[number];
export type CaptureMessageType = (typeof CAPTURE)[number];
export type WebviewMessage =
  | { type: SimpleMessageType }
  | { type: 'selectDevice'; id: string }
  | { type: CaptureMessageType; name: string };

const includes = <T extends string>(list: readonly T[], value: string): value is T => (list as readonly string[]).includes(value);

/** The webview is untrusted: only known message shapes pass, and captures are named, never given as paths. */
export function parseWebviewMessage(value: unknown): WebviewMessage | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { type, id, name } = value as Record<string, unknown>;
  if (typeof type !== 'string') {
    return undefined;
  }
  if (includes(SIMPLE, type)) {
    return { type };
  }
  if (type === 'selectDevice' && typeof id === 'string' && id.length <= 256) {
    return { type, id };
  }
  if (includes(CAPTURE, type) && typeof name === 'string' && name.length <= 255 && !/[\\/\0]/.test(name)) {
    return { type, name };
  }
  return undefined;
}
