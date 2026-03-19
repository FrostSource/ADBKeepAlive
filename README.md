# ADB Keep Alive

ADB Keep Alive is a desktop VS Code extension that watches for wireless ADB devices and offers to keep them alive in the background.

## Features

- Detects modern Wireless debugging transports and legacy `adb connect` sessions
- Prompts with `Keep Alive`, `Always for This Device`, and `Not Now`
- Stores per-device "always" approvals in VS Code global state
- Shows a status bar item for service health and session override state
- Uses `adb -s <serial> shell true` on a configurable interval while a device is approved

## Commands

- `ADB Keep Alive: Toggle Session Override`
- `ADB Keep Alive: Start Service`
- `ADB Keep Alive: Stop Service`
- `ADB Keep Alive: Clear Remembered Devices`
- `ADB Keep Alive: Open Output`

## Notes

The extension helps preserve active network ADB sessions. It does not re-enable Android's Wireless debugging toggle after the device or network drops the connection entirely.
