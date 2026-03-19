import type { ConnectionType, DeviceState, ParsedAdbDevice } from "./types";

const TLS_SERVICE_SUFFIX = "._adb-tls-connect._tcp";
const IPV6_SERIAL_PATTERN = /^\[(.+)]:(\d+)$/;

export function parseAdbDevicesList(output: string): ParsedAdbDevice[] {
  const devices: ParsedAdbDevice[] = [];

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (
      !line ||
      line === "List of devices attached" ||
      line.startsWith("*")
    ) {
      continue;
    }

    const tokens = line.split(/\s+/);
    if (tokens.length < 2) {
      continue;
    }

    const transportSerial = tokens[0];
    const state = normalizeState(tokens[1]);
    const metadata: Record<string, string> = {};

    for (const token of tokens.slice(2)) {
      const separatorIndex = token.indexOf(":");
      if (separatorIndex <= 0) {
        continue;
      }

      const key = token.slice(0, separatorIndex);
      const value = token.slice(separatorIndex + 1);
      metadata[key] = value;
    }

    const connectionType = classifyConnectionType(transportSerial);
    const model = metadata.model;
    const product = metadata.product;
    const deviceName = metadata.device;

    devices.push({
      transportSerial,
      displayName:
        humanizeLabel(model) ??
        humanizeLabel(deviceName) ??
        humanizeLabel(product) ??
        transportSerial,
      connectionType,
      state,
      metadata,
      eligibleForKeepAlive: isWirelessConnectionType(connectionType),
      transportId: metadata.transport_id,
      model,
      product,
      deviceName
    });
  }

  return devices;
}

export function classifyConnectionType(transportSerial: string): ConnectionType {
  if (transportSerial.startsWith("emulator-")) {
    return "emulator";
  }

  if (transportSerial.endsWith(TLS_SERVICE_SUFFIX)) {
    return "wireless-tls";
  }

  if (looksLikeNetworkSerial(transportSerial)) {
    return "wireless-legacy";
  }

  return "usb";
}

export function isWirelessConnectionType(connectionType: ConnectionType): boolean {
  return (
    connectionType === "wireless-tls" || connectionType === "wireless-legacy"
  );
}

export function fallbackStableIdFromTransport(
  transportSerial: string,
  connectionType: ConnectionType
): string {
  switch (connectionType) {
    case "wireless-tls":
      return `mdns:${normalizeMdnsInstanceName(transportSerial)}`;
    case "wireless-legacy":
      return `host:${extractNetworkHost(transportSerial)}`;
    case "emulator":
      return `emulator:${transportSerial.toLowerCase()}`;
    case "usb":
      return `transport:${transportSerial.toLowerCase()}`;
    default:
      return `unknown:${transportSerial.toLowerCase()}`;
  }
}

export function normalizeStableValue(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizeMdnsInstanceName(transportSerial: string): string {
  const instanceName = transportSerial
    .replace(TLS_SERVICE_SUFFIX, "")
    .trim()
    .toLowerCase();

  if (!instanceName.startsWith("adb-")) {
    return instanceName;
  }

  const parts = instanceName.split("-");
  if (parts.length >= 3) {
    return parts.slice(0, -1).join("-");
  }

  return instanceName;
}

export function extractNetworkHost(transportSerial: string): string {
  const ipv6Match = transportSerial.match(IPV6_SERIAL_PATTERN);
  if (ipv6Match) {
    return ipv6Match[1].toLowerCase();
  }

  const lastColonIndex = transportSerial.lastIndexOf(":");
  if (lastColonIndex <= 0) {
    return transportSerial.toLowerCase();
  }

  return transportSerial.slice(0, lastColonIndex).toLowerCase();
}

function looksLikeNetworkSerial(transportSerial: string): boolean {
  if (transportSerial.match(IPV6_SERIAL_PATTERN)) {
    return true;
  }

  const lastColonIndex = transportSerial.lastIndexOf(":");
  if (lastColonIndex <= 0 || lastColonIndex === transportSerial.length - 1) {
    return false;
  }

  const port = transportSerial.slice(lastColonIndex + 1);
  return /^\d+$/.test(port);
}

function normalizeState(state: string): DeviceState {
  switch (state) {
    case "device":
    case "offline":
    case "unauthorized":
    case "recovery":
    case "bootloader":
    case "sideload":
    case "host":
      return state;
    default:
      return "unknown";
  }
}

function humanizeLabel(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  return value.replace(/_/g, " ").trim();
}
