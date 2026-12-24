export type DeviceStatus = 'connected' | 'unauthorized' | 'offline' | 'noPermissions' | 'unavailable';
export type ConnectionType = 'usb' | 'wifi';

/** One entry of `adb devices -l`. */
export interface AdbDevice {
  readonly id: string;
  readonly status: DeviceStatus;
  /** The state exactly as ADB reported it, e.g. "recovery". */
  readonly rawState: string;
  readonly connection: ConnectionType;
  readonly model?: string;
  readonly transportId?: string;
}

/** Facts that need a round trip to the device. */
export interface DeviceDetails {
  readonly androidVersion?: string;
  readonly manufacturer?: string;
  readonly model?: string;
  /** Stable across USB and Wi-Fi, unlike the ADB device ID. */
  readonly hardwareSerial?: string;
}

export interface Device extends AdbDevice {
  readonly name: string;
  readonly androidVersion?: string;
  readonly hardwareSerial?: string;
  /** host:port of a wireless device, where known. */
  readonly address?: string;
}
