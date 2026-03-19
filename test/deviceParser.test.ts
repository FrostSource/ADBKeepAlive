import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyConnectionType,
  fallbackStableIdFromTransport,
  parseAdbDevicesList
} from "../src/core/deviceParser";

test("parseAdbDevicesList classifies wireless and usb transports", () => {
  const devices = parseAdbDevicesList(`List of devices attached\n192.168.0.10:5555 device product:panther model:Pixel_7 device:panther transport_id:3\nadb-43081FDAS000VS-QXjCrW._adb-tls-connect._tcp device product:oriole model:Pixel_6 device:oriole transport_id:4\nABC123 device product:panther model:Pixel_8 device:panther transport_id:1\nemulator-5554 device product:sdk model:Pixel_8_Pro device:emu transport_id:2\n`);

  assert.equal(devices.length, 4);
  assert.equal(devices[0].connectionType, "wireless-legacy");
  assert.equal(devices[0].eligibleForKeepAlive, true);
  assert.equal(devices[0].displayName, "Pixel 7");
  assert.equal(devices[1].connectionType, "wireless-tls");
  assert.equal(devices[1].transportId, "4");
  assert.equal(devices[2].connectionType, "usb");
  assert.equal(devices[2].eligibleForKeepAlive, false);
  assert.equal(devices[3].connectionType, "emulator");
  assert.equal(devices[3].eligibleForKeepAlive, false);
});

test("fallbackStableIdFromTransport normalizes mDNS and legacy hosts", () => {
  assert.equal(
    fallbackStableIdFromTransport(
      "adb-43081FDAS000VS-QXjCrW._adb-tls-connect._tcp",
      classifyConnectionType("adb-43081FDAS000VS-QXjCrW._adb-tls-connect._tcp")
    ),
    "mdns:adb-43081fdas000vs"
  );

  assert.equal(
    fallbackStableIdFromTransport(
      "192.168.0.10:5555",
      classifyConnectionType("192.168.0.10:5555")
    ),
    "host:192.168.0.10"
  );

  assert.equal(
    fallbackStableIdFromTransport(
      "[fe80::1234]:5555",
      classifyConnectionType("[fe80::1234]:5555")
    ),
    "host:fe80::1234"
  );
});
