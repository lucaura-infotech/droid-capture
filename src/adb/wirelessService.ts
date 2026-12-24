import type { ConnectionType } from '../models/device';
import type { Logger } from '../utils/errorHandler';
import { describeForLog } from '../utils/errorHandler';
import type { AdbManager } from './adbManager';

const MDNS_SUFFIX = /\._adb(?:-tls-connect)?\._tcp\.?$/;
const HOST_AND_PORT = /^(?:\[[0-9A-Fa-f:.%\w]+\]|[A-Za-z0-9.-]+):\d{1,5}$/;

/** Wireless devices are listed as host:port or, when auto-discovered, by mDNS service name. */
export function getConnectionType(deviceId: string): ConnectionType {
  return HOST_AND_PORT.test(deviceId) || MDNS_SUFFIX.test(deviceId) ? 'wifi' : 'usb';
}

/** Parses `adb mdns services` into instance name -> host:port. */
export function parseMdnsServices(output: string): Map<string, string> {
  const services = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^(.+?)\s+_adb-tls-connect\._tcp\.?\s+(\S+:\d+)\s*$/.exec(line);
    if (match?.[1] && match[2]) {
      services.set(match[1], match[2]);
    }
  }
  return services;
}

/** Finds the network address of already-connected wireless devices. */
export class WirelessService {
  private readonly cache = new Map<string, string>();

  constructor(private readonly adb: AdbManager, private readonly logger: Logger) {}

  async getAddresses(deviceIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const addresses = new Map<string, string>();
    const unresolved: string[] = [];
    for (const id of deviceIds) {
      if (HOST_AND_PORT.test(id)) {
        addresses.set(id, id);
      } else if (MDNS_SUFFIX.test(id)) {
        const known = this.cache.get(id);
        if (known === undefined) {
          unresolved.push(id);
        } else if (known) {
          addresses.set(id, known);
        }
      }
    }
    if (unresolved.length > 0) {
      let services = new Map<string, string>();
      try {
        services = parseMdnsServices((await this.adb.runChecked(['mdns', 'services'], { timeoutMs: 5_000, quiet: true })).toString('utf8'));
      } catch (error) {
        // The address is a nicety, and older ADB versions lack this command.
        this.logger.warn(`Could not look up wireless addresses: ${describeForLog(error)}`);
      }
      for (const id of unresolved) {
        const address = services.get(id.replace(MDNS_SUFFIX, '')) ?? '';
        this.cache.set(id, address);
        if (address) {
          addresses.set(id, address);
        }
      }
    }
    return addresses;
  }

  /** Forgets devices that are gone, so a reconnect on another port is looked up again. */
  retain(deviceIds: ReadonlySet<string>): void {
    for (const id of this.cache.keys()) {
      if (!deviceIds.has(id)) {
        this.cache.delete(id);
      }
    }
  }
}
