import { EventEmitter } from 'node:events';
import type { AdbDevice, Device, DeviceDetails, DeviceStatus } from '../models/device';
import { describeForLog, deviceError, DroidCaptureError, toDroidCaptureError, type Logger } from '../utils/errorHandler';
import type { AdbManager } from './adbManager';
import { getConnectionType, WirelessService } from './wirelessService';

const STATES = 'device|offline|unauthorized|authorizing|connecting|recovery|rescue|sideload|bootloader|host|detached|no permissions';
/** The serial is matched lazily because mDNS names may contain spaces. */
const DEVICE_LINE = new RegExp(`^(\\S.*?)\\s+(${STATES})(?=\\s|;|$)(.*)$`);

function toStatus(state: string): DeviceStatus {
  switch (state) {
    case 'device': return 'connected';
    case 'unauthorized':
    case 'authorizing': return 'unauthorized';
    case 'offline':
    case 'connecting': return 'offline';
    case 'no permissions': return 'noPermissions';
    default: return 'unavailable';
  }
}

/** Parses `adb devices -l`. Emulators are left out: DroidCapture is for physical devices. */
export function parseDevices(output: string): AdbDevice[] {
  const devices: AdbDevice[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('*') || line.startsWith('List of devices')) {
      continue;
    }
    const match = DEVICE_LINE.exec(line);
    const id = match?.[1];
    const rawState = match?.[2];
    if (!id || !rawState || id.startsWith('emulator-')) {
      continue;
    }
    const rest = match[3] ?? '';
    devices.push({
      id,
      rawState,
      status: toStatus(rawState),
      connection: getConnectionType(id),
      model: /\bmodel:(\S+)/.exec(rest)?.[1]?.replace(/_/g, ' '),
      transportId: /\btransport_id:(\d+)/.exec(rest)?.[1],
    });
  }
  return devices;
}

/**
 * Picks the active device. An explicit choice always wins while it is listed; otherwise a
 * device is only chosen when there is no ambiguity.
 */
export function resolveSelection<T extends AdbDevice>(devices: readonly T[], preferredId: string | undefined): T | undefined {
  const preferred = devices.find((device) => device.id === preferredId);
  if (preferred) {
    return preferred;
  }
  const connected = devices.filter((device) => device.status === 'connected');
  if (connected.length === 1) {
    return connected[0];
  }
  return devices.length === 1 ? devices[0] : undefined;
}

/** Throws the matching actionable error unless the device can be captured. */
export function assertUsable(device: AdbDevice): void {
  switch (device.status) {
    case 'connected': return;
    case 'unauthorized': throw deviceError('DEVICE_UNAUTHORIZED');
    case 'offline': throw deviceError('DEVICE_OFFLINE');
    case 'noPermissions': throw deviceError('DEVICE_NO_PERMISSIONS');
    case 'unavailable':
      throw new DroidCaptureError('DEVICE_OFFLINE', `The device is in "${device.rawState}" mode. Start Android normally and try again.`);
  }
}

export interface DetectorState {
  readonly loading: boolean;
  readonly adbVersion?: string;
  readonly error?: DroidCaptureError;
  readonly devices: readonly Device[];
}

// One constant script, so it takes a single round trip.
const DETAILS_SCRIPT = 'getprop ro.build.version.release; getprop ro.product.manufacturer; getprop ro.product.model; getprop ro.serialno';

/** Keeps the list of devices and the selection up to date. Emits "change". */
export class DeviceDetector extends EventEmitter<{ change: [] }> {
  private current: DetectorState = { loading: true, devices: [] };
  private readonly details = new Map<string, DeviceDetails>();
  private inFlight?: Promise<void>;
  private pollTimer?: NodeJS.Timeout;
  private polling = false;
  private readonly wireless: WirelessService;

  constructor(
    private readonly adb: AdbManager,
    private readonly logger: Logger,
    private preferredId: string | undefined,
    private readonly pollIntervalMs = 3_000,
  ) {
    super();
    this.wireless = new WirelessService(adb, logger);
  }

  get state(): DetectorState {
    return this.current;
  }

  get selected(): Device | undefined {
    return resolveSelection(this.current.devices, this.preferredId);
  }

  select(id: string): void {
    if (!this.current.devices.some((device) => device.id === id)) {
      throw new DroidCaptureError('NO_DEVICE', 'That device is no longer connected. Refresh the device list.');
    }
    if (this.preferredId !== id) {
      this.preferredId = id;
      this.emit('change');
    }
  }

  /** Never rejects; failures end up in `state.error`. Concurrent calls share one refresh. */
  refresh(): Promise<void> {
    this.inFlight ??= this.doRefresh().finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  /** Makes the next refresh check the ADB executable again, for example after a settings change. */
  resetAdb(): void {
    this.current = { ...this.current, adbVersion: undefined };
  }

  setPolling(enabled: boolean): void {
    if (this.polling === enabled) {
      return;
    }
    this.polling = enabled;
    clearTimeout(this.pollTimer);
    if (enabled) {
      void this.poll();
    }
  }

  dispose(): void {
    this.setPolling(false);
    this.removeAllListeners();
  }

  private async poll(): Promise<void> {
    await this.refresh();
    if (this.polling) {
      clearTimeout(this.pollTimer);
      this.pollTimer = setTimeout(() => void this.poll(), this.pollIntervalMs);
    }
  }

  private async doRefresh(): Promise<void> {
    let next: DetectorState;
    try {
      const adbVersion = this.current.adbVersion ?? await this.adb.getVersion();
      const listed = parseDevices((await this.adb.runChecked(['devices', '-l'], { quiet: true })).toString('utf8'));
      next = { loading: false, adbVersion, devices: await this.enrich(listed) };
    } catch (error) {
      next = { loading: false, error: toDroidCaptureError(error), devices: [] };
    }
    const changed = JSON.stringify(serializable(next)) !== JSON.stringify(serializable(this.current));
    this.current = next;
    if (changed) {
      if (next.error) {
        this.logger.error(`Device detection failed: ${describeForLog(next.error)}`);
      } else {
        this.logger.info(`Devices: ${next.devices.map((d) => `${d.id} (${d.rawState}, ${d.connection})`).join(', ') || 'none'}`);
      }
      this.emit('change');
    }
  }

  private async enrich(listed: readonly AdbDevice[]): Promise<Device[]> {
    const keyOf = (device: AdbDevice): string => `${device.id}#${device.transportId ?? ''}`;
    const connected = listed.filter((device) => device.status === 'connected');
    const [addresses] = await Promise.all([
      this.wireless.getAddresses(connected.map((device) => device.id)),
      ...connected.filter((device) => !this.details.has(keyOf(device))).map(async (device) => {
        const details = await this.readDetails(device.id);
        if (details) {
          this.details.set(keyOf(device), details);
        }
      }),
    ]);

    const liveKeys = new Set(listed.map(keyOf));
    for (const key of this.details.keys()) {
      if (!liveKeys.has(key)) {
        this.details.delete(key);
      }
    }
    this.wireless.retain(new Set(listed.map((device) => device.id)));

    return listed.map((device) => {
      const details = this.details.get(keyOf(device));
      const model = details?.model ?? device.model;
      const manufacturer = details?.manufacturer;
      const showMaker = manufacturer && model && !model.toLowerCase().startsWith(manufacturer.toLowerCase());
      return {
        ...device,
        name: model ? (showMaker ? `${manufacturer[0]?.toUpperCase()}${manufacturer.slice(1)} ${model}` : model) : 'Android device',
        androidVersion: details?.androidVersion,
        hardwareSerial: details?.hardwareSerial,
        address: addresses.get(device.id),
      };
    });
  }

  private async readDetails(deviceId: string): Promise<DeviceDetails | undefined> {
    try {
      const output = await this.adb.runOnDeviceChecked(deviceId, ['shell', DETAILS_SCRIPT], { timeoutMs: 5_000, quiet: true });
      const [androidVersion, manufacturer, model, hardwareSerial] = output.toString('utf8').split(/\r?\n/).map((line) => line.trim() || undefined);
      return { androidVersion, manufacturer, model, hardwareSerial };
    } catch (error) {
      this.logger.warn(`Could not read details of ${deviceId}: ${describeForLog(error)}`);
      return undefined;
    }
  }
}

function serializable(state: DetectorState): unknown {
  return { ...state, error: state.error && [state.error.code, state.error.message] };
}
