import assert from "node:assert/strict";
import test from "node:test";

import { buildStatusBarModel } from "../src/core/statusPresentation";
import type { ServiceSnapshot } from "../src/core/types";

function makeSnapshot(overrides: Partial<ServiceSnapshot> = {}): ServiceSnapshot {
  return {
    state: {
      enabled: true,
      activeDeviceCount: 0,
      ...(overrides.state ?? {})
    },
    sessionOverrideEnabled: false,
    connectedEligibleCount: 0,
    rememberedDeviceCount: 0,
    activeDevices: [],
    ...overrides
  };
}

test("status presentation prefers error state", () => {
  const model = buildStatusBarModel(
    makeSnapshot({ state: { enabled: true, activeDeviceCount: 1, lastError: "adb missing" } }),
    true
  );

  assert.equal(model.kind, "error");
  assert.match(model.tooltip, /adb missing/);
});

test("status presentation shows off and on states", () => {
  const offModel = buildStatusBarModel(
    makeSnapshot({ state: { enabled: false, activeDeviceCount: 0 } }),
    true
  );
  const onModel = buildStatusBarModel(
    makeSnapshot({
      state: { enabled: true, activeDeviceCount: 2 },
      sessionOverrideEnabled: true,
      rememberedDeviceCount: 1
    }),
    true
  );

  assert.equal(offModel.kind, "off");
  assert.match(offModel.text, /Off/);
  assert.equal(onModel.kind, "on");
  assert.match(onModel.text, /On \(2\)/);
  assert.match(onModel.tooltip, /Session override is on/);
});

test("status presentation can hide idle watching state", () => {
  const model = buildStatusBarModel(
    makeSnapshot({
      state: { enabled: true, activeDeviceCount: 0 },
      connectedEligibleCount: 0
    }),
    false
  );

  assert.equal(model.kind, "watching");
  assert.equal(model.visible, false);
});
