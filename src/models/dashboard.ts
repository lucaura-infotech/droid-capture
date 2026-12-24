import type { ConnectionType, DeviceStatus } from './device';

export type RecordingPhase = 'idle' | 'starting' | 'recording' | 'stopping' | 'saving';

export interface DashboardDevice {
  id: string;
  name: string;
  status: DeviceStatus;
  statusLabel: string;
  connection: ConnectionType;
  androidVersion?: string;
  address?: string;
}

export interface DashboardCapture {
  name: string;
  kind: 'screenshot' | 'recording';
  capturedLabel: string;
  sizeLabel: string;
}

export interface DashboardNotice {
  kind: 'success' | 'error';
  message: string;
}

/** Everything the webview renders. Plain data only: it crosses the postMessage boundary. */
export interface DashboardState {
  adb: { version?: string; missing: boolean; error?: string };
  loadingDevices: boolean;
  refreshing: boolean;
  devices: DashboardDevice[];
  selectedId?: string;
  capturingScreenshot: boolean;
  recording: { phase: RecordingPhase; elapsedMs: number; limitMs: number; deviceName?: string };
  history: { items: DashboardCapture[]; total: number; loading: boolean; error?: string };
  needsWorkspace: boolean;
  notice?: DashboardNotice;
  settings: { captureFolder: string; adbPath: string; bitRateLabel: string };
  revealLabel: string;
}
