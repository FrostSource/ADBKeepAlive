# ADB Keep Alive

ADB Keep Alive is a desktop VS Code extension that watches for wireless ADB devices and keeps approved connections warm while you work.

## What It Does

- Detects modern Wireless debugging transports and legacy `adb connect` sessions
- Prompts with `Keep Alive`, `Always for This Device`, and `Not Now`
- Stores per-device `Always` approvals in VS Code global state
- Shows a status bar item for service health and session override state
- Runs `adb -s <serial> shell true` on a configurable interval for approved devices
- Includes diagnostics and output commands for troubleshooting

## Requirements

- VS Code desktop
- A working local `adb` installation
- Wireless debugging already enabled on the Android device, or an existing legacy `adb connect` session

The extension does not re-enable Android Wireless debugging after a full disconnect. It only helps keep already-approved network ADB sessions alive.

## How ADB Is Found

ADB Keep Alive looks for `adb` in this order:

1. `adbKeepAlive.adbPath`
2. `adb` on your system `PATH`
3. Common Android SDK locations for your OS

If no working executable is found, the extension shows an error in the status bar and offers output/diagnostics actions.

## Commands

- `ADB Keep Alive: Show Status Menu`
- `ADB Keep Alive: Toggle Session Override`
- `ADB Keep Alive: Start Service`
- `ADB Keep Alive: Stop Service`
- `ADB Keep Alive: Restart ADB Server`
- `ADB Keep Alive: Clear Remembered Devices`
- `ADB Keep Alive: Open Output`
- `ADB Keep Alive: Copy Diagnostics`

## Settings

- `adbKeepAlive.adbPath`: Optional absolute path to `adb`
- `adbKeepAlive.keepAliveIntervalSeconds`: Keep-alive interval in seconds
- `adbKeepAlive.devicePollIntervalSeconds`: Device polling interval in seconds
- `adbKeepAlive.showStatusBarWhenIdle`: Show the status bar item while idle
- `adbKeepAlive.verboseLogging`: Enable detailed output logging
- `adbKeepAlive.revealOutputOnError`: Reveal the output channel on new errors

## Diagnostics And Stored Data

The extension stores remembered device approvals in VS Code global state. It does not upload device data anywhere.

When you run `ADB Keep Alive: Copy Diagnostics`, the extension copies a report that includes:

- extension version and VS Code version
- platform and workspace paths
- current configuration values
- tracked device state and recent log lines

## Troubleshooting

- If the status bar shows an error, run `ADB Keep Alive: Open Output` first.
- Click the status bar item to open the action menu for restart, diagnostics, and service controls.
- If `adb` is installed but not found, set `adbKeepAlive.adbPath` explicitly.
- If a device reconnects with a new transport, the extension will try to promote temporary host/mDNS identities to a stable serial-based identity when possible.
- If a connection drops completely because the phone disabled Wireless debugging or changed networks, reconnect it manually first.

## Publishing

This repo uses the local `@vscode/vsce` dependency instead of assuming a global `vsce` install.

```powershell
npm run package:vsix
npx @vscode/vsce login <publisher-id>
npx @vscode/vsce publish
```
